"""Plans, checkout (Razorpay / dev), coupons, invoices."""
import hashlib
import hmac
from datetime import datetime, timedelta, timezone
from html import escape

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import Ctx, get_ctx
from ..models import Coupon, CouponUse, Payment, Workspace
from ..notify import notify
from ..plans import PAID_IDS, all_plans, plans, usage_summary

router = APIRouter(prefix="/api", tags=["billing"])


def activate(db: Session, ws: Workspace, plan_id: str, days: int = 30) -> None:
    now = datetime.now(timezone.utc)
    exp = ws.plan_expires_at
    if exp and exp.tzinfo is None:
        exp = exp.replace(tzinfo=timezone.utc)
    base = exp if (ws.plan == plan_id and exp and exp > now) else now
    ws.plan, ws.plan_expires_at, ws.reminded = plan_id, base + timedelta(days=days), {}
    db.commit()


@router.get("/plans")
def list_plans():
    return {"plans": all_plans(), "gst_percent": get_settings().gst_percent}


@router.get("/usage")
def usage(ctx: Ctx = Depends(get_ctx)):
    return usage_summary(ctx.db, ctx.ws)


def _coupon(db: Session, code: str, user_id: str) -> Coupon | None:
    if not code:
        return None
    c = db.get(Coupon, code.strip().upper())
    now = datetime.now(timezone.utc)
    exp = c.expires_at.replace(tzinfo=timezone.utc) if c and c.expires_at and not c.expires_at.tzinfo else (c.expires_at if c else None)
    if not c or not c.active or c.used >= c.max_uses or (exp and exp < now):
        raise HTTPException(422, "This coupon is invalid or expired.")
    if db.scalar(select(CouponUse).where(CouponUse.code == c.code, CouponUse.user_id == user_id)):
        raise HTTPException(422, "You've already used this coupon.")
    return c


def quote(plan_id: str, coupon: Coupon | None) -> dict:
    p = plans().get(plan_id)
    if not p or plan_id not in PAID_IDS:
        raise HTTPException(404, "Unknown plan")
    base = p.price_inr * 100
    disc = 0
    if coupon and coupon.kind == "percent":
        disc = base * min(coupon.value, 100) // 100
    elif coupon and coupon.kind == "fixed":
        disc = min(coupon.value * 100, base)
    sub = base - disc
    gst_pct = get_settings().gst_percent
    total = sub  # prices are GST-inclusive; tax shown on invoice
    tax = round(total - total / (1 + gst_pct / 100))
    return {"plan": plan_id, "base_paise": base, "discount_paise": disc, "total_paise": total, "gst_paise": tax,
            "gst_percent": gst_pct}


class QuoteIn(BaseModel):
    plan: str
    coupon: str = ""


@router.post("/billing/quote")
def get_quote(body: QuoteIn, ctx: Ctx = Depends(get_ctx)):
    c = _coupon(ctx.db, body.coupon, ctx.user.id)
    if c and c.kind == "videos":
        raise HTTPException(422, "This is a bonus-video code — redeem it on the Account page.")
    return quote(body.plan, c)


class CheckoutIn(BaseModel):
    plan: str
    coupon: str = ""
    billing: dict = Field(default_factory=dict)


def _invoice_no(db: Session) -> str:
    n = db.scalar(select(func.count()).select_from(Payment).where(Payment.status == "paid")) or 0
    return f"INV-{datetime.now(timezone.utc):%Y%m}-{n + 1:05d}"


def _mark_paid(db: Session, order_id: str, payment_id: str) -> Payment | None:
    pay = db.scalar(select(Payment).where(Payment.provider_order_id == order_id))
    if not pay:
        return None
    if pay.status != "paid":
        pay.status, pay.provider_payment_id, pay.invoice_no = "paid", payment_id, _invoice_no(db)
        if pay.coupon:
            cp = db.get(Coupon, pay.coupon)
            if cp:
                cp.used += 1
                db.add(CouponUse(code=cp.code, user_id=pay.user_id))
        ws = db.get(Workspace, pay.workspace_id)
        activate(db, ws, pay.plan)
        notify([pay.user_id], "payment", "🎉 Payment received — plan active", f"{pay.plan.title()} for 30 days",
               "/account", email=True, cta="View invoice")
    return pay


@router.post("/billing/checkout")
def checkout(body: CheckoutIn, ctx: Ctx = Depends(get_ctx)):
    ctx.require("owner")
    coupon = _coupon(ctx.db, body.coupon, ctx.user.id)
    q = quote(body.plan, coupon)
    s = get_settings()
    billing = {k: str(v)[:200] for k, v in (body.billing or {}).items() if k in ("name", "gstin", "address")}
    import uuid

    pay = Payment(id=uuid.uuid4().hex, user_id=ctx.user.id, workspace_id=ctx.ws.id, plan=body.plan, amount_paise=q["total_paise"],
                  discount_paise=q["discount_paise"], coupon=coupon.code if coupon else "", provider="dev",
                  billing=billing)
    if s.payment_provider == "razorpay" and s.razorpay_key_id:
        r = httpx.post("https://api.razorpay.com/v1/orders", auth=(s.razorpay_key_id, s.razorpay_key_secret),
                       json={"amount": q["total_paise"], "currency": "INR",
                             "notes": {"workspace_id": ctx.ws.id, "plan": body.plan}}, timeout=20)
        if r.status_code >= 300:
            raise HTTPException(502, "Payment provider error, please try again")
        order = r.json()
        pay.provider, pay.provider_order_id = "razorpay", order["id"]
        ctx.db.add(pay)
        ctx.db.commit()
        return {"provider": "razorpay", "order_id": order["id"], "amount": order["amount"], "currency": "INR",
                "key_id": s.razorpay_key_id, "plan": body.plan, "email": ctx.user.email, "name": ctx.user.name}
    if s.env == "dev":
        pay.provider_order_id = f"dev_{pay.id}"
        ctx.db.add(pay)
        ctx.db.commit()
        _mark_paid(ctx.db, pay.provider_order_id, "dev")
        return {"provider": "dev", "activated": True, "usage": usage_summary(ctx.db, ctx.ws)}
    raise HTTPException(503, f"Payments are not enabled yet. Email {s.support_email} to upgrade.")


class VerifyIn(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str


@router.post("/billing/verify")
def verify(body: VerifyIn, ctx: Ctx = Depends(get_ctx)):
    secret = get_settings().razorpay_key_secret.encode()
    expected = hmac.new(secret, f"{body.razorpay_order_id}|{body.razorpay_payment_id}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, body.razorpay_signature):
        raise HTTPException(400, "Payment verification failed")
    pay = _mark_paid(ctx.db, body.razorpay_order_id, body.razorpay_payment_id)
    if not pay or pay.workspace_id != ctx.ws.id:
        raise HTTPException(404, "Order not found")
    return {"ok": True, "usage": usage_summary(ctx.db, ctx.ws)}


@router.post("/billing/webhook/razorpay")
async def razorpay_webhook(request: Request, db: Session = Depends(get_db)):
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


class RedeemIn(BaseModel):
    code: str


@router.post("/billing/redeem")
def redeem(body: RedeemIn, ctx: Ctx = Depends(get_ctx)):
    c = _coupon(ctx.db, body.code, ctx.user.id)
    if c.kind != "videos":
        raise HTTPException(422, "This is a discount code — use it at checkout.")
    ctx.ws.bonus_videos += c.value
    c.used += 1
    ctx.db.add(CouponUse(code=c.code, user_id=ctx.user.id))
    ctx.db.commit()
    return {"ok": True, "added": c.value, "usage": usage_summary(ctx.db, ctx.ws)}


@router.get("/billing/payments")
def payments(ctx: Ctx = Depends(get_ctx)):
    rows = ctx.db.scalars(select(Payment).where(Payment.workspace_id == ctx.ws.id, Payment.status.in_(("paid", "refunded")))
                          .order_by(Payment.created_at.desc())).all()
    return {"payments": [{"id": p.id, "plan": p.plan, "amount": p.amount_paise / 100, "status": p.status,
                          "invoice_no": p.invoice_no, "date": p.created_at.isoformat()} for p in rows]}


@router.get("/billing/invoice/{pid}", response_class=HTMLResponse)
def invoice(pid: str, ctx: Ctx = Depends(get_ctx)):
    p = ctx.db.get(Payment, pid)
    if not p or p.workspace_id != ctx.ws.id or p.status not in ("paid", "refunded"):
        raise HTTPException(404)
    s = get_settings()
    total = p.amount_paise / 100
    tax = total - total / (1 + s.gst_percent / 100)
    b = p.billing or {}
    rows = (f"<tr><td>{escape(p.plan.title())} plan — 30 days</td><td style='text-align:right'>"
            f"₹{(total + p.discount_paise / 100) / (1 + s.gst_percent / 100):.2f}</td></tr>")
    if p.discount_paise:
        rows += f"<tr><td>Discount ({escape(p.coupon)})</td><td style='text-align:right'>−₹{p.discount_paise / 100 / (1 + s.gst_percent / 100):.2f}</td></tr>"
    html = f"""<!doctype html><html><head><meta charset="utf-8"><title>Invoice {escape(p.invoice_no)}</title>
<style>body{{font-family:Inter,Arial,sans-serif;max-width:720px;margin:40px auto;color:#111;padding:0 16px}}
table{{width:100%;border-collapse:collapse;margin-top:24px}}td{{padding:10px 0;border-bottom:1px solid #eee}}
.muted{{color:#666;font-size:13px}}h1{{font-size:22px}}.tot td{{font-weight:700;border:0}}
@media print{{button{{display:none}}}}</style></head><body>
<button onclick="print()" style="float:right;padding:8px 14px;border-radius:10px;border:1px solid #ddd;background:#fff">Print / Save PDF</button>
<h1>Tax invoice</h1><div class="muted">{escape(p.invoice_no)} · {p.created_at:%d %b %Y}</div>
<p><b>{escape(s.company_name)}</b><br>{escape(s.company_address)}{'<br>GSTIN: ' + escape(s.company_gstin) if s.company_gstin else ''}</p>
<p class="muted">Billed to</p><p><b>{escape(b.get('name') or ctx.user.name)}</b><br>{escape(ctx.user.email)}
{'<br>' + escape(b['address']) if b.get('address') else ''}{'<br>GSTIN: ' + escape(b['gstin']) if b.get('gstin') else ''}</p>
<table>{rows}<tr><td>GST ({s.gst_percent:g}%)</td><td style="text-align:right">₹{tax:.2f}</td></tr>
<tr class="tot"><td>Total paid</td><td style="text-align:right">₹{total:.2f}</td></tr></table>
<p class="muted">Payment ID: {escape(p.provider_payment_id)} · Status: {escape(p.status)}</p></body></html>"""
    return HTMLResponse(html)
