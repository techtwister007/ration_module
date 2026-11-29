"""File storage behind a tiny interface. Local disk now; an S3/R2 adapter can
implement the same three methods later."""
import shutil
from pathlib import Path

from .config import get_settings


class LocalStorage:
    def __init__(self, root: Path):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def path(self, key: str) -> Path:
        p = (self.root / key).resolve()
        if not str(p).startswith(str(self.root.resolve())):
            raise ValueError("bad storage key")
        p.parent.mkdir(parents=True, exist_ok=True)
        return p

    def put_file(self, key: str, src: Path) -> str:
        dst = self.path(key)
        if src.resolve() != dst:
            shutil.copyfile(src, dst)
        return key

    def exists(self, key: str) -> bool:
        return bool(key) and self.path(key).exists()

    def delete_prefix(self, prefix: str) -> None:
        p = self.path(prefix)
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            p.unlink()


_storage: LocalStorage | None = None


def get_storage() -> LocalStorage:
    global _storage
    if _storage is None:
        _storage = LocalStorage(get_settings().data_dir / "files")
    return _storage


def work_dir(*parts: str) -> Path:
    p = get_settings().data_dir / "work"
    for part in parts:
        p = p / part
    p.mkdir(parents=True, exist_ok=True)
    return p
