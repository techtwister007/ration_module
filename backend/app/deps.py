"""Request context: current user + active workspace (X-Workspace header) + role checks."""
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from .auth import current_user
from .db import get_db
from .models import Activity, Client, Member, Project, User, Workspace

ROLE_RANK = {"editor": 1, "admin": 2, "owner": 3}


@dataclass
class Ctx:
    user: User
    ws: Workspace
    role: str
    db: Session

    def require(self, role: str) -> None:
        if ROLE_RANK.get(self.role, 0) < ROLE_RANK[role]:
            raise HTTPException(403, f"Only workspace {role}s can do this")

    def log(self, verb: str, link: str = "", client_id: str | None = None) -> None:
        self.db.add(Activity(workspace_id=self.ws.id, client_id=client_id, actor=self.user.name or self.user.email,
                             verb=verb, link=link))

    def client(self, client_id: str | None) -> Client | None:
        if not client_id:
            return None
        c = self.db.get(Client, client_id)
        if not c or c.workspace_id != self.ws.id:
            raise HTTPException(404, "Client not found")
        return c

    def project(self, pid: str) -> Project:
        p = self.db.get(Project, pid)
        if not p or p.workspace_id != self.ws.id:
            raise HTTPException(404, "Project not found")
        return p


def personal_workspace(db: Session, user: User) -> Workspace:
    ws = db.scalar(select(Workspace).where(Workspace.owner_id == user.id, Workspace.kind == "personal"))
    if not ws:
        ws = Workspace(name=f"{(user.name or user.email.split('@')[0])}'s space", kind="personal", owner_id=user.id)
        db.add(ws)
        db.flush()
        db.add(Member(workspace_id=ws.id, user_id=user.id, role="owner"))
        db.commit()
    return ws


def membership(db: Session, user: User, ws_id: str) -> Member | None:
    return db.scalar(select(Member).where(Member.workspace_id == ws_id, Member.user_id == user.id))


def get_ctx(request: Request, user: User = Depends(current_user), db: Session = Depends(get_db)) -> Ctx:
    if user.suspended:
        raise HTTPException(403, "This account is suspended. Contact support.")
    ws_id = request.headers.get("x-workspace") or request.query_params.get("ws")
    if ws_id:
        m = membership(db, user, ws_id)
        if m:
            return Ctx(user, db.get(Workspace, ws_id), m.role, db)
    ws = personal_workspace(db, user)
    return Ctx(user, ws, "owner", db)


def user_workspaces(db: Session, user: User) -> list[dict]:
    from .plans import plan_of

    personal_workspace(db, user)
    rows = db.execute(select(Workspace, Member.role).join(Member, Member.workspace_id == Workspace.id)
                      .where(Member.user_id == user.id).order_by(Workspace.created_at)).all()
    return [{"id": w.id, "name": w.name, "kind": w.kind, "role": r, "plan": plan_of(w).id,
             "white_label": w.white_label or {}} for w, r in rows]
