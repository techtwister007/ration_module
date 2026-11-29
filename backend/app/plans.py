"""Plans and quota enforcement. Prices are placeholders — edit PLANS only."""
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import get_settings
from .models import ProviderCall, UsageEvent, User


@dataclass(frozen=True)
class Plan:
    id: str
    name: str
    price_inr: int              # per 30 days
    videos: int                 # per period (trial: lifetime)
    max_minutes: int            # max source length processed
    exports_per_video: int
    max_height: int             # 720 or 1080
    watermark: bool
    accurate_captions: bool     # re-transcribe clip audio with STT for exact timings
    lifetime: bool = False


def _trial() -> Plan:
    s = get_settings()
    return Plan("trial", "Free trial", 0, s.trial_videos, s.trial_max_minutes,
                s.trial_exports_per_video, 720, True, False, lifetime=True)


PAID_PLANS: dict[str, Plan] = {
    "starter": Plan("starter", "Starter", 499, 15, 60, 10, 1080, False, True),
    "pro": Plan("pro", "Pro", 999, 40, 120, 20, 1080, False, True),
}


def all_plans() -> list[dict]:
    return [asdict(_trial())] + [asdict(p) for p in PAID_PLANS.values()]


def plan_of(user: User) -> Plan:
    if user.plan in PAID_PLANS:
        exp = user.plan_expires_at
        if exp and exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        if exp is None or exp > datetime.now(timezone.utc):
            return PAID_PLANS[user.plan]
    return _trial()


def _period_start(user: User, plan: Plan) -> datetime | None:
    if plan.lifetime:
        return None
    exp = user.plan_expires_at
    if exp is None:
        return datetime.now(timezone.utc) - timedelta(days=30)
    if exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    return exp - timedelta(days=30)


def videos_used(db: Session, user: User) -> int:
    plan = plan_of(user)
    q = select(func.count()).select_from(UsageEvent).where(
        UsageEvent.user_id == user.id, UsageEvent.kind == "video")
    start = _period_start(user, plan)
    if start is not None:
        q = q.where(UsageEvent.created_at >= start)
    return db.scalar(q) or 0


def exports_used(db: Session, user: User, project_id: str) -> int:
    return db.scalar(select(func.count()).select_from(UsageEvent).where(
        UsageEvent.user_id == user.id, UsageEvent.kind == "export",
        UsageEvent.ref_id.like(f"{project_id}:%"))) or 0


def usage_summary(db: Session, user: User) -> dict:
    plan = plan_of(user)
    used = videos_used(db, user)
    return {
        "plan": asdict(plan),
        "videos_used": used,
        "videos_left": max(plan.videos - used, 0),
        "plan_expires_at": user.plan_expires_at.isoformat() if user.plan_expires_at and plan.id != "trial" else None,
    }


class QuotaError(Exception):
    def __init__(self, message: str, code: str = "quota"):
        super().__init__(message)
        self.code = code


def trial_spend_today(db: Session) -> float:
    since = datetime.now(timezone.utc) - timedelta(days=1)
    return db.scalar(select(func.coalesce(func.sum(ProviderCall.cost_usd), 0.0)).where(
        ProviderCall.is_trial.is_(True), ProviderCall.created_at >= since)) or 0.0


def check_new_video(db: Session, user: User, duration_s: float | None = None) -> Plan:
    plan = plan_of(user)
    if videos_used(db, user) >= plan.videos:
        if plan.id == "trial":
            raise QuotaError("Your free trial videos are used up. Upgrade to keep clipping.", "trial_exhausted")
        raise QuotaError("You've used all videos in your plan for this period.", "plan_exhausted")
    if duration_s and duration_s > plan.max_minutes * 60 + 59:
        raise QuotaError(
            f"This video is {int(duration_s // 60)} min. Your plan processes up to {plan.max_minutes} min — "
            "pick a shorter timeframe or upgrade.", "too_long")
    if plan.id == "trial" and trial_spend_today(db) >= get_settings().trial_daily_budget_usd:
        raise QuotaError("Free trial capacity is full for today. Please try again tomorrow or upgrade.",
                         "trial_capacity")
    return plan


def consume_video(db: Session, user: User, project_id: str, minutes: float) -> None:
    db.add(UsageEvent(user_id=user.id, kind="video", ref_id=project_id, minutes=minutes))


def check_and_consume_export(db: Session, user: User, project_id: str, clip_id: str) -> Plan:
    plan = plan_of(user)
    already = db.scalar(select(func.count()).select_from(UsageEvent).where(
        UsageEvent.user_id == user.id, UsageEvent.kind == "export",
        UsageEvent.ref_id == f"{project_id}:{clip_id}")) or 0
    if already:  # re-exporting an edited clip is free
        return plan
    if exports_used(db, user, project_id) >= plan.exports_per_video:
        raise QuotaError(
            f"Your plan allows {plan.exports_per_video} exports per video. Upgrade for more.", "exports_exhausted")
    db.add(UsageEvent(user_id=user.id, kind="export", ref_id=f"{project_id}:{clip_id}"))
    return plan
