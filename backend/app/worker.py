"""DB-backed job queue. Runs inside the API process (WORKER_INLINE=true) or as its
own process: `python -m app.worker`. Swap for Supabase Queues / Redis later
without touching the pipeline."""
import logging
import threading
import time
from datetime import datetime, timezone

from sqlalchemy import select, update

from .db import SessionLocal, init_db
from .models import Job

log = logging.getLogger("worker")
_stop = threading.Event()


def enqueue(db, kind: str, ref_id: str) -> Job:
    job = Job(kind=kind, ref_id=ref_id)
    db.add(job)
    db.commit()
    return job


def _claim() -> Job | None:
    db = SessionLocal()
    try:
        for job in db.scalars(select(Job).where(Job.status == "queued").order_by(Job.created_at).limit(5)):
            res = db.execute(update(Job).where(Job.id == job.id, Job.status == "queued").values(
                status="running", attempts=Job.attempts + 1, updated_at=datetime.now(timezone.utc)))
            db.commit()
            if res.rowcount == 1:
                return job
        return None
    finally:
        db.close()


def _finish(job_id: str, status: str, error: str = "") -> None:
    db = SessionLocal()
    try:
        db.execute(update(Job).where(Job.id == job_id).values(status=status, error=error[:1000],
                                                               updated_at=datetime.now(timezone.utc)))
        db.commit()
    finally:
        db.close()


def run_job(job: Job) -> None:
    from . import pipeline

    try:
        fn = {"analyze": pipeline.analyze, "export": pipeline.export, "preview": pipeline.preview,
              "repurpose": pipeline.repurpose, "dub": pipeline.dub, "publish": pipeline.publish}.get(job.kind)
        if fn:
            fn(job.ref_id)
        _finish(job.id, "done")
    except Exception as e:  # pipeline already records user-facing errors
        log.exception("job crashed")
        _finish(job.id, "failed", str(e))


def recover() -> None:
    """Jobs left 'running' by a crash/restart go back to the queue (max 3 attempts)."""
    db = SessionLocal()
    try:
        for job in db.scalars(select(Job).where(Job.status == "running")):
            job.status = "queued" if job.attempts < 3 else "failed"
        db.commit()
    finally:
        db.close()


def loop(poll: float = 1.0) -> None:
    while not _stop.is_set():
        job = _claim()
        if job is None:
            _stop.wait(poll)
            continue
        run_job(job)


def cleanup_files() -> int:
    """Delete old sections, uploads and exports according to the retention settings."""
    from .config import get_settings

    s = get_settings()
    now = time.time()
    removed = 0
    rules = [(s.data_dir / "work", s.section_retention_days), (s.data_dir / "files" / "uploads", s.upload_retention_days),
             (s.data_dir / "files" / "exports", s.export_retention_days),
             (s.data_dir / "files" / "previews", s.section_retention_days)]
    for root, days in rules:
        if not root.exists():
            continue
        for f in root.rglob("*"):
            try:
                limit = 1 if f.suffix == ".part" else days
                if f.is_file() and now - f.stat().st_mtime > limit * 86400:
                    f.unlink()
                    removed += 1
            except OSError:
                pass
        for d in sorted((p for p in root.rglob("*") if p.is_dir()), key=lambda p: -len(p.parts)):
            try:
                d.rmdir()  # only removes empty dirs
            except OSError:
                pass
    return removed


def run_reminders() -> int:
    """Calendar post reminders + plan-expiry reminders. Runs every minute."""
    from datetime import timedelta

    from .models import Clip, Member, ScheduledPost, Workspace
    from .notify import notify
    from .plans import PAID_IDS

    db = SessionLocal()
    sent = 0
    try:
        now = datetime.now(timezone.utc)
        due = db.scalars(select(ScheduledPost).where(ScheduledPost.status == "planned", ScheduledPost.at <= now)).all()
        for sp in due:
            if sp.connection_id:  # auto-post: publish job (falls back to a reminder if it fails)
                sp.status, sp.publish_status = "reminded", "queued"
                db.add(Job(kind="publish", ref_id=sp.id))
                sent += 1
                continue
            clip = db.get(Clip, sp.clip_id)
            users = [m.user_id for m in db.scalars(select(Member).where(Member.workspace_id == sp.workspace_id))]
            notify(users, "post_due", f"⏰ Time to post on {sp.platform.title()}",
                   (clip.title if clip else "Your clip")[:120], f"/post/{sp.id}", email=True, cta="Open post kit")
            sp.status = "reminded"
            sent += 1
        for ws in db.scalars(select(Workspace).where(Workspace.plan.in_(PAID_IDS))).all():
            exp = ws.plan_expires_at
            if not exp:
                continue
            exp = exp if exp.tzinfo else exp.replace(tzinfo=timezone.utc)
            left = exp - now
            for key, window in (("d3", timedelta(days=3)), ("d1", timedelta(days=1)), ("expired", timedelta(0))):
                if left <= window and not (ws.reminded or {}).get(f"{key}:{exp.date()}"):
                    title = "Your plan has ended" if key == "expired" else f"Your plan ends in {'3 days' if key == 'd3' else '1 day'}"
                    notify([ws.owner_id], "plan", title, "Renew to keep your quota and 1080p exports.", "/pricing",
                           email=True, cta="Renew plan")
                    ws.reminded = {**(ws.reminded or {}), f"{key}:{exp.date()}": True}
                    sent += 1
                    break
        db.commit()
    finally:
        db.close()
    return sent


def _janitor() -> None:
    last_clean = 0.0
    while not _stop.is_set():
        try:
            run_reminders()
            if time.time() - last_clean > 3600:
                n = cleanup_files()
                last_clean = time.time()
                if n:
                    log.info("janitor removed %d old files", n)
        except Exception:
            log.exception("janitor failed")
        _stop.wait(60)


def start_threads(n: int = 2) -> None:
    recover()
    for i in range(n):
        threading.Thread(target=loop, name=f"worker-{i}", daemon=True).start()
    threading.Thread(target=_janitor, name="janitor", daemon=True).start()


def stop() -> None:
    _stop.set()


def drain(timeout: float = 600) -> None:
    """Process queued jobs synchronously (used by tests)."""
    end = time.time() + timeout
    while time.time() < end:
        job = _claim()
        if job is None:
            return
        run_job(job)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    init_db()
    recover()
    threading.Thread(target=_janitor, name="janitor", daemon=True).start()
    log.info("worker started")
    loop()
