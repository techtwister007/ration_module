"""Plans, checkout (Razorpay or manual), admin tools."""
import hashlib
import hmac
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from ..auth import admin_user, current_user
from ..config import get_settings
from ..db import get_db
from ..models import Payment, Project, ProviderCall, User
from ..plans import PAID_PLANS, all_plans, trial_spend_today, usage_summary

router = APIRouter(prefix="/api", tags=["billing"])


def activate(db: Session, user: User, plan_id: str, days: int = 30) -> None:
    now = datetime.now(timezone.utc)
    exp = user.plan_expires_at
    if exp and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    base = exp if (user.plan == plan_id and exp and exp > now) else now
    user.plan, user.plan_expires_at = plan_id, base + timedelta(days=days)
    db.commit()


@router.get("/plans")
def plans():
    return {"plans": all_plans()}


@router.get("/usage")
def usage(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return usage_summary(db, user)


class CheckoutIn(BaseModel):
    plan: str


@router.post("/billing/checkout")
def checkout(body: CheckoutIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    plan = PAID_PLANS.get(body.plan)
    if not plan:
        raise HTTPException(404, "Unknown plan")
    s = get_settings()
    if s.payment_provider == "razorpay" and s.razorpay_key_id:
        r = httpx.post("https://api.razorpay.com/v1/orders", auth=(s.razorpay_key_id, s.razorpay_key_secret),
                       json={"amount": plan.price_inr * 100, "currency": "INR",
                             "notes": {"user_id": user.id, "plan": plan.id}}, timeout=20)
        if r.status_code >= 300:
            raise HTTPException(502, "Payment provider error, please try again")
        order = r.json()
        db.add(Payment(user_id=user.id, plan=plan.id, amount_paise=plan.price_inr * 100, provider="razorpay",
                       provider_order_id=order["id"]))
        db.commit()
        return {"provider": "razorpay", "order_id": order["id"], "amount": order["amount"], "currency": "INR",
                "key_id": s.razorpay_key_id, "plan": plan.id, "email": user.email, "name": user.name}
    if s.env == "dev":  # local testing without a payment gateway
        activate(db, user, plan.id)
        return {"provider": "dev", "activated": True, "usage": usage_summary(db, user)}
    raise HTTPException(503, "Payments are not enabled yet. Contact support to upgrade.")


class VerifyIn(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str


def _mark_paid(db: Session, order_id: str, payment_id: str) -> User | None:
    pay = db.scalar(select(Payment).where(Payment.provider_order_id == order_id))
    if not pay:
        return None
    if pay.status != "paid":
        pay.status, pay.provider_payment_id = "paid", payment_id
        user = db.get(User, pay.user_id)
        activate(db, user, pay.plan)
        return user
    return db.get(User, pay.user_id)


@router.post("/billing/verify")
def verify(body: VerifyIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    secret = get_settings().razorpay_key_secret.encode()
    expected = hmac.new(secret, f"{body.razorpay_order_id}|{body.razorpay_payment_id}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, body.razorpay_signature):
        raise HTTPException(400, "Payment verification failed")
    u = _mark_paid(db, body.razorpay_order_id, body.razorpay_payment_id)
    if not u or u.id != user.id:
        raise HTTPException(404, "Order not found")
    return {"ok": True, "usage": usage_summary(db, user)}


@router.post("/billing/webhook/razorpay")
async def razorpay_webhook(request: Request, db: Session = Depends(get_db)):
    """Set the webhook secret = RAZORPAY_KEY_SECRET in the Razorpay dashboard (event: payment.captured)."""
    raw = await request.body()
    sig = request.headers.get("x-razorpay-signature", "")
    expected = hmac.new(get_settings().razorpay_key_secret.encode(), raw, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(400, "bad signature")
    ev = await request.json()
    ent = ev.get("payload", {}).get("payment", {}).get("entity", {})
    if ev.get("event") in ("payment.captured", "order.paid") and ent.get("order_id"):
        _mark_paid(db, ent["order_id"], ent.get("id", ""))
    return {"ok": True}


# ------------------------------------------------------------------ admin
class GrantIn(BaseModel):
    email: str
    plan: str
    days: int = 30


@router.post("/admin/grant")
def grant(body: GrantIn, _: User = Depends(admin_user), db: Session = Depends(get_db)):
    u = db.scalar(select(User).where(User.email == body.email.lower()))
    if not u:
        raise HTTPException(404, "User not found")
    if body.plan == "trial":
        u.plan, u.plan_expires_at = "trial", None
        db.commit()
    elif body.plan in PAID_PLANS:
        activate(db, u, body.plan, body.days)
    else:
        raise HTTPException(422, "Unknown plan")
    return {"ok": True}


@router.get("/admin/stats")
def stats(_: User = Depends(admin_user), db: Session = Depends(get_db)):
    since = datetime.now(timezone.utc) - timedelta(days=7)
    rows = db.execute(select(
        ProviderCall.kind, ProviderCall.provider, ProviderCall.op, func.count(),
        func.sum(case((ProviderCall.ok.is_(True), 1), else_=0)), func.avg(ProviderCall.ms),
        func.sum(ProviderCall.cost_usd)).where(ProviderCall.created_at >= since)
        .group_by(ProviderCall.kind, ProviderCall.provider, ProviderCall.op)).all()
    recent_errors = db.scalars(select(ProviderCall).where(ProviderCall.ok.is_(False))
                               .order_by(ProviderCall.created_at.desc()).limit(20)).all()
    return {
        "providers": [{"kind": k, "provider": p, "op": o, "calls": n, "success_rate": round((ok or 0) / n * 100, 1),
                       "avg_ms": int(ms or 0), "cost_usd": round(c or 0, 4)} for k, p, o, n, ok, ms, c in rows],
        "recent_errors": [{"provider": e.provider, "op": e.op, "error": e.error,
                           "at": e.created_at.isoformat()} for e in recent_errors],
        "users": db.scalar(select(func.count()).select_from(User)),
        "paid_users": db.scalar(select(func.count()).select_from(User).where(User.plan != "trial")),
        "projects": db.scalar(select(func.count()).select_from(Project)),
        "trial_spend_24h_usd": round(trial_spend_today(db), 4),
        "trial_daily_budget_usd": get_settings().trial_daily_budget_usd,
    }
