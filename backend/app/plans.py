"""Plans and quota enforcement — per WORKSPACE (a creator's personal space or an agency).

Pricing rule of thumb: worst-case API cost per video ≈ ₹11, so every plan's
price / videos stays well above that (no loss even for heavy users)."""
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import store
from .config import get_settings
from .models import ProviderCall, UsageEvent, Workspace


@dataclass(frozen=True)
class Plan:
    id: str
    name: str
    price_inr: int
    videos: int                 # per 30 days (trial: lifetime)
    max_minutes: int
    exports_per_video: int
    max_height: int
    watermark: bool
    accurate_captions: bool
    seats: int
    max_clients: int            # 0 = none, -1 = unlimited
    brand_kits: int             # -1 = unlimited
    white_label: bool
    review_portal: bool
    bulk: bool
    lifetime: bool = False
    tagline: str = ""


def _base_plans() -> dict[str, Plan]:
    s = get_settings()
    return {
        "trial": Plan("trial", "Free trial", 0, s.trial_videos, s.trial_max_minutes, s.trial_exports_per_video,
                      720, True, False, 1, 0, 1, False, False, False, lifetime=True, tagline="Try it free"),
        "starter": Plan("starter", "Starter", 499, 15, 60, 10, 1080, False, True, 1, 0, 1, False, False, False,
                        tagline="For creators posting weekly"),
        "pro": Plan("pro", "Pro", 999, 40, 120, 20, 1080, False, True, 2, 0, 3, False, False, True,
                    tagline="For daily creators"),
        "agency": Plan("agency", "Agency", 2999, 120, 180, 30, 1080, False, True, 5, -1, -1, True, True, True,
                       tagline="Unlimited clients, one shared pool"),
    }


def plans() -> dict[str, Plan]:
    """Base plans with live overrides from the owner console (settings key 'plans')."""
    over = store.get("plans", {})
    out = {}
    for pid, p in _base_plans().items():
        o = {k: v for k, v in (over.get(pid) or {}).items() if k in Plan.__dataclass_fields__ and k != "id"}
        out[pid] = replace(p, **o) if o else p
    return out


PAID_IDS = ("starter", "pro", "agency")


def all_plans() -> list[dict]:
    return [asdict(p) for p in plans().values()]


def _utc(d: datetime | None) -> datetime | None:
    if d and d.tzinfo is None:
        return d.replace(tzinfo=timezone.utc)
    return d


def plan_of(ws: Workspace) -> Plan:
    ps = plans()
    if ws.plan in PAID_IDS:
        exp = _utc(ws.plan_expires_at)
        if exp is None or exp > datetime.now(timezone.utc):
            return ps[ws.plan]
    return ps["trial"]


def period_start(ws: Workspace, plan: Plan) -> datetime | None:
    if plan.lifetime:
        return None
    exp = _utc(ws.plan_expires_at)
    if exp is None:
        return datetime.now(timezone.utc) - timedelta(days=30)
    return exp - timedelta(days=30)


def _count(db: Session, ws: Workspace, plan: Plan, client_id: str | None = None, month: bool = False) -> int:
    q = select(func.count()).select_from(UsageEvent).where(UsageEvent.workspace_id == ws.id, UsageEvent.kind == "video")
    if client_id:
        q = q.where(UsageEvent.client_id == client_id)
    start = datetime.now(timezone.utc) - timedelta(days=30) if month else period_start(ws, plan)
    if start is not None:
        q = q.where(UsageEvent.created_at >= start)
    return db.scalar(q) or 0


def videos_used(db: Session, ws: Workspace) -> int:
    return _count(db, ws, plan_of(ws))


def usage_summary(db: Session, ws: Workspace) -> dict:
    plan = plan_of(ws)
    used = videos_used(db, ws)
    total = plan.videos + (ws.bonus_videos or 0)
    exp = _utc(ws.plan_expires_at)
    return {
        "plan": asdict(plan),
        "videos_used": used,
        "videos_total": total,
        "videos_left": max(total - used, 0),
        "bonus_videos": ws.bonus_videos or 0,
        "plan_expires_at": exp.isoformat() if exp and plan.id != "trial" else None,
        "expired": bool(ws.plan in PAID_IDS and exp and exp <= datetime.now(timezone.utc)),
    }


class QuotaError(Exception):
    def __init__(self, message: str, code: str = "quota"):
        super().__init__(message)
        self.code = code


def trial_spend_today(db: Session) -> float:
    since = datetime.now(timezone.utc) - timedelta(days=1)
    return db.scalar(select(func.coalesce(func.sum(ProviderCall.cost_usd), 0.0)).where(
        ProviderCall.is_trial.is_(True), ProviderCall.created_at >= since)) or 0.0


def trial_budget() -> float:
    return float(store.get("limits", {}).get("trial_daily_budget_usd", get_settings().trial_daily_budget_usd))


def check_new_video(db: Session, ws: Workspace, client=None, count: int = 1) -> Plan:
    plan = plan_of(ws)
    used = videos_used(db, ws)
    total = plan.videos + (ws.bonus_videos or 0)
    if used + count > total:
        if plan.id == "trial":
            raise QuotaError("Your free videos are used up. Upgrade to keep clipping — or invite a friend for a "
                             "bonus video.", "trial_exhausted")
        raise QuotaError(f"Not enough videos left in your plan ({max(total - used, 0)} left).", "plan_exhausted")
    if client is not None and client.monthly_video_limit:
        cu = _count(db, ws, plan, client.id, month=True)
        if cu + count > client.monthly_video_limit:
            raise QuotaError(f"{client.name} has reached its limit of {client.monthly_video_limit} videos this "
                             "month. Raise it in Clients.", "client_limit")
    if plan.id == "trial" and trial_spend_today(db) >= trial_budget():
        raise QuotaError("Free trial capacity is full for today. Please try again tomorrow or upgrade.",
                         "trial_capacity")
    return plan


def consume_video(db: Session, ws: Workspace, user_id: str, project_id: str, client_id: str | None) -> None:
    db.add(UsageEvent(user_id=user_id, workspace_id=ws.id, client_id=client_id, kind="video", ref_id=project_id))


def check_and_consume_export(db: Session, ws: Workspace, user_id: str, project_id: str, clip_id: str) -> Plan:
    plan = plan_of(ws)
    ref = f"{project_id}:{clip_id}"
    if db.scalar(select(func.count()).select_from(UsageEvent).where(
            UsageEvent.workspace_id == ws.id, UsageEvent.kind == "export", UsageEvent.ref_id == ref)):
        return plan  # re-exporting an edited clip is free
    used = db.scalar(select(func.count()).select_from(UsageEvent).where(
        UsageEvent.workspace_id == ws.id, UsageEvent.kind == "export",
        UsageEvent.ref_id.like(f"{project_id}:%"))) or 0
    if used >= plan.exports_per_video:
        raise QuotaError(f"Your plan allows {plan.exports_per_video} exports per video. Upgrade for more.",
                         "exports_exhausted")
    db.add(UsageEvent(user_id=user_id, workspace_id=ws.id, kind="export", ref_id=ref))
    return plan
