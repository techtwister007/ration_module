import logging
import mimetypes
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import worker
from .auth import current_user
from .config import get_settings
from .db import init_db
from .models import User
from .routers import auth, billing, clips, projects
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

for r in (auth.router, projects.router, clips.router, billing.router):
    app.include_router(r)


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/files/{key:path}")
def files(key: str, request: Request, user: User = Depends(current_user)):
    # files are namespaced by owner: uploads/<uid>/..., exports/<uid>/..., thumbs/<project>.jpg
    parts = key.split("/")
    if parts[0] in ("uploads", "exports") and (len(parts) < 2 or parts[1] != user.id) and not user.is_admin:
        raise HTTPException(404)
    if parts[0] == "thumbs":
        from .db import SessionLocal
        from .models import Project

        db = SessionLocal()
        try:
            p = db.get(Project, parts[-1].split(".")[0])
            if not p or (p.user_id != user.id and not user.is_admin):
                raise HTTPException(404)
        finally:
            db.close()
    try:
        path = get_storage().path(key)
    except ValueError as e:
        raise HTTPException(404) from e
    if not path.is_file():
        raise HTTPException(404)
    media_type = mimetypes.guess_type(path.name)[0] or ("video/mp4" if parts[0] == "uploads" else None)
    headers = {"Cache-Control": "private, max-age=3600"}
    if request.query_params.get("download"):
        name = request.query_params.get("name", path.name)
        return FileResponse(path, media_type=media_type, filename=name, headers=headers)
    return FileResponse(path, media_type=media_type, headers=headers)


@app.exception_handler(HTTPException)
async def http_exc(_req, exc: HTTPException):
    detail = exc.detail
    if isinstance(detail, dict):
        return JSONResponse(detail, status_code=exc.status_code)
    return JSONResponse({"message": detail or "Error"}, status_code=exc.status_code)


# serve the built PWA (frontend/dist) from the same origin in production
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
