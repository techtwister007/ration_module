"""Live settings editable from the owner console (cached ~15 s). Lets you switch
providers/models, budgets, plan prices and the announcement banner without a deploy."""
import threading
import time

_cache: dict[str, tuple[float, dict]] = {}
_lock = threading.Lock()
TTL = 15.0


def get(key: str, default: dict | None = None) -> dict:
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < TTL:
            return hit[1]
    from .db import SessionLocal
    from .models import Setting

    db = SessionLocal()
    try:
        row = db.get(Setting, key)
        val = dict(row.value) if row else dict(default or {})
    except Exception:  # table may not exist yet during startup
        val = dict(default or {})
    finally:
        db.close()
    with _lock:
        _cache[key] = (now, val)
    return val


def put(key: str, value: dict) -> None:
    from .db import SessionLocal
    from .models import Setting

    db = SessionLocal()
    try:
        row = db.get(Setting, key)
        if row:
            row.value = value
        else:
            db.add(Setting(key=key, value=value))
        db.commit()
    finally:
        db.close()
    with _lock:
        _cache.pop(key, None)


def clear() -> None:
    with _lock:
        _cache.clear()
