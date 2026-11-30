"""Owner console: business metrics, users, plans/coupons, live provider settings, jobs, audit, DMCA."""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from .. import store
from ..auth import admin_user, make_token
from ..config import get_settings
from ..db import get_db
from ..deps import personal_workspace
from ..models import (AuditLog, Coupon, Feedback, Job, Member, Payment, Project, ProviderCall, User, Workspace)
from ..notify import notify
from ..pipeline import cleanup_project_files
from ..plans import PAID_IDS, plan_of, plans, trial_budget, trial_spend_today, usage_summary
from .billing import activate

router = APIRouter(prefix="/api/admin", tags=["admin"])


def audit(db: Session, admin: User, action: str, target: str = "", data: dict | None = None) -> None:
    db.add(AuditLog(admin_id=admin.id, action=action, target=target, data=data or {}))


def _days(n: int) -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=n)


@router.get("/overview")
def overview(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    now = datetime.now(timezone.utc)
    users = db.scalar(select(func.count()).select_from(User)) or 0
    paid_ws = [w for w in db.scalars(select(Workspace).where(Workspace.plan.in_(PAID_IDS))).all()
               if plan_of(w).id != "trial"]
    ps = plans()
    mrr = sum(ps[w.plan].price_inr for w in paid_ws)
    rev30 = (db.scalar(select(func.coalesce(func.sum(Payment.amount_paise), 0)).where(
        Payment.status == "paid", Payment.created_at >= _days(30))) or 0) / 100
    cost30 = db.scalar(select(func.coalesce(func.sum(ProviderCall.cost_usd), 0.0)).where(
        ProviderCall.created_at >= _days(30))) or 0.0
    active7 = db.scalar(select(func.count()).select_from(User).where(User.last_seen_at >= _days(7))) or 0
    signups = []
    for i in range(13, -1, -1):
        d0 = (now - timedelta(days=i)).replace(hour=0, minute=0, second=0, microsecond=0)
        n = db.scalar(select(func.count()).select_from(User).where(User.created_at >= d0,
                                                                   User.created_at < d0 + timedelta(days=1))) or 0
        r = (db.scalar(select(func.coalesce(func.sum(Payment.amount_paise), 0)).where(
            Payment.status == "paid", Payment.created_at >= d0, Payment.created_at < d0 + timedelta(days=1))) or 0) / 100
        signups.append({"date": d0.date().isoformat(), "signups": n, "revenue": r})
    return {
        "users": users, "new_7d": db.scalar(select(func.count()).select_from(User).where(User.created_at >= _days(7))),
        "active_7d": active7, "paying_workspaces": len(paid_ws), "mrr_inr": mrr, "revenue_30d_inr": rev30,
        "api_cost_30d_usd": round(cost30, 3), "api_cost_30d_inr": round(cost30 * 85, 1),
        "conversion_pct": round(len(paid_ws) / users * 100, 1) if users else 0,
        "projects": db.scalar(select(func.count()).select_from(Project)),
        "trial_spend_24h_usd": round(trial_spend_today(db), 4), "trial_daily_budget_usd": trial_budget(),
        "queue": {s: db.scalar(select(func.count()).select_from(Job).where(Job.status == s)) or 0
                  for s in ("queued", "running", "failed")},
        "series": signups,
    }


@router.get("/providers")
def providers(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    rows = db.execute(select(
        ProviderCall.kind, ProviderCall.provider, ProviderCall.op, func.count(),
        func.sum(case((ProviderCall.ok.is_(True), 1), else_=0)), func.avg(ProviderCall.ms),
        func.sum(ProviderCall.cost_usd)).where(ProviderCall.created_at >= _days(7))
        .group_by(ProviderCall.kind, ProviderCall.provider, ProviderCall.op)).all()
    errs = db.scalars(select(ProviderCall).where(ProviderCall.ok.is_(False))
                      .order_by(ProviderCall.created_at.desc()).limit(25)).all()
    return {"providers": [{"kind": k, "provider": p, "op": o, "calls": n, "success_rate": round((ok or 0) / n * 100, 1),
                           "avg_ms": int(ms or 0), "cost_usd": round(c or 0, 4)} for k, p, o, n, ok, ms, c in rows],
            "recent_errors": [{"provider": e.provider, "op": e.op, "error": e.error, "at": e.created_at.isoformat()}
                              for e in errs]}


@router.get("/users")
def users(q: str = "", _: User = Depends(admin_user), db: Session = Depends(get_db)):
    qry = select(User)
    if q.strip():
        qry = qry.where(or_(User.email.ilike(f"%{q.strip()}%"), User.name.ilike(f"%{q.strip()}%")))
    out = []
    for u in db.scalars(qry.order_by(User.created_at.desc()).limit(100)):
        ws = personal_workspace(db, u)
        teams = db.scalars(select(Workspace).where(Workspace.owner_id == u.id, Workspace.kind == "team")).all()
        cost = db.scalar(select(func.coalesce(func.sum(ProviderCall.cost_usd), 0.0)).where(
            ProviderCall.workspace_id.in_([ws.id] + [t.id for t in teams]))) or 0
        us = usage_summary(db, ws)
        out.append({"id": u.id, "email": u.email, "name": u.name, "plan": us["plan"]["id"],
                    "videos_used": us["videos_used"], "videos_left": us["videos_left"],
                    "teams": [{"id": t.id, "name": t.name, "plan": plan_of(t).id} for t in teams],
                    "cost_usd": round(cost, 4), "suspended": u.suspended, "is_admin": u.is_admin,
                    "last_seen": u.last_seen_at.isoformat() if u.last_seen_at else None,
                    "created_at": u.created_at.isoformat()})
    return {"users": out}


class UserAction(BaseModel):
    action: str  # grant | bonus | suspend | unsuspend | impersonate | reset_trial
    plan: str = "starter"
    days: int = Field(default=30, ge=1, le=366)
    videos: int = Field(default=1, ge=1, le=1000)
    workspace_id: str | None = None


@router.post("/users/{uid}/action")
def user_action(uid: str, body: UserAction, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    u = db.get(User, uid)
    if not u:
        raise HTTPException(404)
    ws = db.get(Workspace, body.workspace_id) if body.workspace_id else personal_workspace(db, u)
    out: dict = {"ok": True}
    if body.action == "grant":
        if body.plan not in PAID_IDS:
            raise HTTPException(422, "Unknown plan")
        activate(db, ws, body.plan, body.days)
    elif body.action == "bonus":
        ws.bonus_videos += body.videos
        notify([u.id], "gift", f"🎁 You got {body.videos} bonus videos", "", "/")
    elif body.action == "reset_trial":
        ws.plan, ws.plan_expires_at = "trial", None
    elif body.action in ("suspend", "unsuspend"):
        if u.id == admin.id:
            raise HTTPException(400, "You can't suspend yourself")
        u.suspended = body.action == "suspend"
    elif body.action == "impersonate":
        out["token"] = make_token(u.id, days=1)
    else:
        raise HTTPException(422, "Unknown action")
    audit(db, admin, f"user.{body.action}", u.email, body.model_dump())
    db.commit()
    return out


# ------------------------------------------------------------------ coupons
class CouponIn(BaseModel):
    code: str = Field(min_length=3, max_length=32, pattern=r"^[A-Za-z0-9_-]+$")
    kind: str
    value: int = Field(ge=1, le=100000)
    max_uses: int = Field(default=100, ge=1, le=1000000)
    expires_days: int | None = Field(default=None, ge=1, le=3650)


@router.get("/coupons")
def coupons(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    return {"coupons": [{"code": c.code, "kind": c.kind, "value": c.value, "used": c.used, "max_uses": c.max_uses,
                         "active": c.active, "expires_at": c.expires_at.isoformat() if c.expires_at else None}
                        for c in db.scalars(select(Coupon).order_by(Coupon.created_at.desc()))]}


@router.post("/coupons")
def create_coupon(body: CouponIn, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    if body.kind not in ("percent", "fixed", "videos"):
        raise HTTPException(422, "kind must be percent, fixed or videos")
    code = body.code.upper()
    if db.get(Coupon, code):
        raise HTTPException(409, "Code exists")
    db.add(Coupon(code=code, kind=body.kind, value=body.value, max_uses=body.max_uses,
                  expires_at=datetime.now(timezone.utc) + timedelta(days=body.expires_days) if body.expires_days else None))
    audit(db, admin, "coupon.create", code, body.model_dump())
    db.commit()
    return {"ok": True}


@router.delete("/coupons/{code}")
def disable_coupon(code: str, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    c = db.get(Coupon, code.upper())
    if c:
        c.active = False
        audit(db, admin, "coupon.disable", code)
        db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ live settings
SETTING_KEYS = ("providers", "limits", "banner", "plans")


@router.get("/settings")
def get_settings_(_: User = Depends(admin_user)):
    s = get_settings()
    defaults = {k: getattr(s, k) for k in ("metadata_providers", "caption_providers", "video_sources", "transcribers",
                                           "clip_pickers", "llm_model", "groq_stt_model")}
    return {"settings": {k: store.get(k, {}) for k in SETTING_KEYS}, "defaults": defaults,
            "plans": {pid: {"price_inr": p.price_inr, "videos": p.videos, "max_minutes": p.max_minutes,
                            "exports_per_video": p.exports_per_video, "seats": p.seats} for pid, p in plans().items()}}


class SettingIn(BaseModel):
    key: str
    value: dict


@router.put("/settings")
def put_setting(body: SettingIn, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    if body.key not in SETTING_KEYS:
        raise HTTPException(422, "Unknown setting")
    if body.key == "providers":
        from ..providers.registry import _REGISTRY

        for k, v in body.value.items():
            if k in _REGISTRY and v:
                bad = [x for x in str(v).split(",") if x.strip() and x.strip() not in _REGISTRY[k]]
                if bad:
                    raise HTTPException(422, f"Unknown provider '{bad[0]}' for {k}")
    store.put(body.key, body.value)
    audit(db, admin, f"settings.{body.key}", "", body.value)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ jobs
@router.get("/jobs")
def jobs(status: str = "", _: User = Depends(admin_user), db: Session = Depends(get_db)):
    q = select(Job)
    if status:
        q = q.where(Job.status == status)
    return {"jobs": [{"id": j.id, "kind": j.kind, "ref_id": j.ref_id, "status": j.status, "attempts": j.attempts,
                      "error": j.error, "created_at": j.created_at.isoformat()}
                     for j in db.scalars(q.order_by(Job.created_at.desc()).limit(100))]}


@router.post("/jobs/{jid}/{action}")
def job_action(jid: str, action: str, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    j = db.get(Job, jid)
    if not j or action not in ("retry", "cancel"):
        raise HTTPException(404)
    if action == "retry":
        j.status, j.error = "queued", ""
    elif j.status == "queued":
        j.status = "cancelled"
    audit(db, admin, f"job.{action}", jid)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ compliance + comms
class TakedownIn(BaseModel):
    video: str = Field(min_length=3, max_length=300)  # YouTube URL/ID or project id
    reason: str = Field(default="", max_length=500)


@router.post("/takedown")
def takedown(body: TakedownIn, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    from ..models import Transcript
    from ..providers.youtube import parse_video_id

    key = parse_video_id(body.video) or body.video.strip()
    ps = db.scalars(select(Project).where(or_(Project.source_key == key, Project.id == key))).all()
    for p in ps:
        cleanup_project_files(p)
        notify([p.user_id], "takedown", "A project was removed",
               f"“{p.title[:80]}” was removed after a copyright request.", "/")
        db.delete(p)
    tr = db.get(Transcript, key)
    if tr:
        db.delete(tr)
    audit(db, admin, "takedown", key, {"reason": body.reason, "projects": len(ps)})
    db.commit()
    return {"removed": len(ps)}


class BroadcastIn(BaseModel):
    segment: str = "all"  # all | trial | paid | inactive
    title: str = Field(min_length=1, max_length=120)
    body: str = Field(default="", max_length=1000)
    link: str = Field(default="/", max_length=200)
    email: bool = False


@router.post("/broadcast")
def broadcast(body: BroadcastIn, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    users = db.scalars(select(User).where(User.suspended.is_(False))).all()
    ids = []
    for u in users:
        ws = personal_workspace(db, u)
        paid = plan_of(ws).id != "trial" or any(plan_of(w).id != "trial" for w in db.scalars(
            select(Workspace).join(Member, Member.workspace_id == Workspace.id).where(Member.user_id == u.id)))
        last = u.last_seen_at.replace(tzinfo=timezone.utc) if u.last_seen_at and not u.last_seen_at.tzinfo else u.last_seen_at
        if (body.segment == "trial" and paid) or (body.segment == "paid" and not paid) or \
                (body.segment == "inactive" and last and last > _days(14)):
            continue
        ids.append(u.id)
    notify(ids, "broadcast", body.title, body.body, body.link, email=body.email)
    audit(db, admin, "broadcast", body.segment, body.model_dump())
    db.commit()
    return {"sent": len(ids)}


@router.get("/payments")
def all_payments(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Payment).order_by(Payment.created_at.desc()).limit(200)).all()
    return {"payments": [{"id": p.id, "user_id": p.user_id, "plan": p.plan, "amount": p.amount_paise / 100,
                          "status": p.status, "provider": p.provider, "invoice_no": p.invoice_no, "coupon": p.coupon,
                          "date": p.created_at.isoformat()} for p in rows]}


@router.post("/payments/{pid}/refund")
def refund(pid: str, admin: User = Depends(admin_user), db: Session = Depends(get_db)):
    import httpx

    p = db.get(Payment, pid)
    if not p or p.status != "paid":
        raise HTTPException(404)
    s = get_settings()
    if p.provider == "razorpay" and s.razorpay_key_id:
        r = httpx.post(f"https://api.razorpay.com/v1/payments/{p.provider_payment_id}/refund",
                       auth=(s.razorpay_key_id, s.razorpay_key_secret), json={}, timeout=20)
        if r.status_code >= 300:
            raise HTTPException(502, f"Razorpay refund failed: {r.text[:200]}")
    p.status = "refunded"
    ws = db.get(Workspace, p.workspace_id)
    if ws and ws.plan == p.plan:
        ws.plan, ws.plan_expires_at = "trial", None
    audit(db, admin, "payment.refund", pid)
    db.commit()
    return {"ok": True}


@router.get("/feedback")
def feedback(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Feedback).order_by(Feedback.created_at.desc()).limit(200)).all()
    scores = [f.score for f in rows if f.score is not None]
    nps = round((sum(s >= 9 for s in scores) - sum(s <= 6 for s in scores)) / len(scores) * 100) if scores else None
    return {"nps": nps, "items": [{"score": f.score, "text": f.text, "at": f.created_at.isoformat(),
                                   "user": (db.get(User, f.user_id).email if db.get(User, f.user_id) else "")}
                                  for f in rows]}


@router.get("/audit")
def audit_log(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(200)).all()
    return {"items": [{"admin": (db.get(User, a.admin_id).email if db.get(User, a.admin_id) else a.admin_id),
                       "action": a.action, "target": a.target, "at": a.created_at.isoformat()} for a in rows]}
