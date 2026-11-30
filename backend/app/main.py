import asyncio
import hashlib
import logging
import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func, select

from . import worker
from .auth import current_user, read_token
from .config import get_settings
from .db import SessionLocal, init_db
from .deps import membership
from .models import Clip, Member, Notification, Project, User
from .routers import admin, auth, billing, calendar, clips, insights, projects, team, social
from .storage import get_storage

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if settings.env != "dev" and settings.secret_key == "change-me-in-production":
        raise RuntimeError("Set SECRET_KEY (a long random string) before running in production")
    init_db()
    if settings.worker_inline:
        worker.start_threads(2)
    yield
    worker.stop()


app = FastAPI(title=settings.app_name, lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_list, allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"])

for r in (auth.router, team.router, projects.router, insights.router, clips.router, calendar.router, billing.router,
          admin.router, social.router):
    app.include_router(r)


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/files/{key:path}")
def files(key: str, request: Request):
    """Files are namespaced `<area>/<workspace_id>/...`. Access = a media token for that workspace
    (works in <video src> and for review-portal guests) or a logged-in member."""
    parts = key.split("/")
    if len(parts) < 3:
        raise HTTPException(404)
    ws_id = parts[1]
    ok = False
    tok = request.query_params.get("token")
    if tok and read_token(tok, "media") == ws_id:
        ok = True
    else:
        h = request.headers.get("authorization", "")
        uid = read_token(h[7:]) if h.lower().startswith("bearer ") else None
        if uid:
            db = SessionLocal()
            try:
                u = db.get(User, uid)
                ok = bool(u and (u.is_admin or membership(db, u, ws_id)))
            finally:
                db.close()
    if not ok:
        raise HTTPException(404)
    try:
        path = get_storage().path(key)
    except ValueError as e:
        raise HTTPException(404) from e
    if not path.is_file() or path.suffix == ".part":
        raise HTTPException(404)
    media_type = mimetypes.guess_type(path.name)[0] or ("video/mp4" if parts[0] in ("uploads", "previews") else None)
    headers = {"Cache-Control": "private, max-age=3600"}
    if request.query_params.get("download"):
        return FileResponse(path, media_type=media_type, filename=request.query_params.get("name", path.name),
                            headers=headers)
    return FileResponse(path, media_type=media_type, headers=headers)


@app.get("/api/events")
async def events(request: Request, user: User = Depends(current_user)):
    """Server-Sent Events: pushes a 'sync' event whenever anything in the user's workspaces changes
    (project progress, exports, previews, notifications). Replaces aggressive polling."""
    async def gen():
        last = ""
        idle = 0
        while not await request.is_disconnected():
            db = SessionLocal()
            try:
                ws_ids = [m.workspace_id for m in db.scalars(select(Member).where(Member.user_id == user.id))]
                pr = db.execute(select(func.count(), func.max(Project.updated_at), func.sum(Project.progress)).where(
                    Project.workspace_id.in_(ws_ids))).one()
                cl = db.execute(select(func.count(), func.max(Clip.updated_at), func.sum(Clip.export_progress)).join(
                    Project).where(Project.workspace_id.in_(ws_ids))).one()
                unread = db.scalar(select(func.count()).select_from(Notification).where(
                    Notification.user_id == user.id, Notification.read.is_(False))) or 0
            finally:
                db.close()
            sig = hashlib.md5(f"{pr}{cl}{unread}".encode()).hexdigest()
            if sig != last:
                last = sig
                yield f"event: sync\ndata: {{\"unread\": {unread}}}\n\n"
                idle = 0
            else:
                idle += 1
                if idle % 15 == 0:
                    yield ": ping\n\n"
            await asyncio.sleep(1.2)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.exception_handler(HTTPException)
async def http_exc(_req, exc: HTTPException):
    if isinstance(exc.detail, dict):
        return JSONResponse(exc.detail, status_code=exc.status_code)
    return JSONResponse({"message": exc.detail or "Error"}, status_code=exc.status_code)


_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.is_dir():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str):
        f = _dist / full_path
        if full_path and f.is_file():
            headers = {"Cache-Control": "no-cache"} if f.name in ("sw.js", "manifest.webmanifest") else {}
            return FileResponse(f, headers=headers)
        if full_path.startswith("api/"):
            raise HTTPException(404)
        return FileResponse(_dist / "index.html", headers={"Cache-Control": "no-cache"})
