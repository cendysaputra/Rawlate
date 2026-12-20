"""Docker entrypoint: give the writable folders to the app user, then drop root.

Started as root (the default in Docker and on Railway), it makes the storage
folder, the engine model folder and the SQLite folder belong to APP_USER, so
volumes written by older root containers keep working, then runs the command
as APP_USER. If a folder cannot be handed over (read-only mount, chown not
allowed), it warns and keeps running as root, as before. RAWLATE_RUN_AS_ROOT=1
skips the switch.

Usage: python entrypoint.py uvicorn app.main:app ...
"""

from __future__ import annotations

import os
import pwd
import stat
import sys
from collections.abc import MutableMapping
from pathlib import Path

APP_USER = "rawlate"
APP_DIR = Path(__file__).resolve().parent


def writable_paths() -> tuple[list[Path], list[Path]]:
    """(folders handed over with their contents, single files or folders handed over alone)."""
    sys.path.insert(0, str(APP_DIR))
    try:
        from app.config import Settings

        settings = Settings()
        storage, models, database_url = settings.storage_dir, settings.model_dir, settings.database_url
    except Exception as e:  # noqa: BLE001  # the app reports bad settings itself
        print(f"entrypoint: settings not readable ({type(e).__name__}); using defaults", file=sys.stderr)
        storage = APP_DIR / "storage"
        models = APP_DIR / "engine" / "models"
        database_url = f"sqlite:///{storage / 'rawlate.db'}"
    trees = [storage, models, APP_DIR / "engine" / "result"]
    single: list[Path] = []
    if database_url.startswith("sqlite:///"):
        db = Path(database_url.removeprefix("sqlite:///"))
        db = db if db.is_absolute() else APP_DIR / db
        single.append(db.parent)
        single += [db.parent / (db.name + suffix) for suffix in ("", "-wal", "-shm", "-journal")]
    return trees, single


def _too_broad(path: Path) -> bool:
    """Never hand over the app, the system, or a parent of either."""
    resolved = path.resolve()
    return resolved == APP_DIR or resolved in APP_DIR.parents or resolved in (Path("/"), Path("/usr"), Path("/etc"))


def _own(path: Path, uid: int, gid: int) -> None:
    st = os.lstat(path)
    if stat.S_ISLNK(st.st_mode):
        return  # leave links and what they point to alone
    if st.st_uid != uid or st.st_gid != gid:
        os.chown(path, uid, gid, follow_symlinks=False)
    need = 0o700 if stat.S_ISDIR(st.st_mode) else 0o600
    if st.st_mode & need != need:
        os.chmod(path, stat.S_IMODE(st.st_mode) | need)


def hand_over(trees: list[Path], single: list[Path], uid: int, gid: int) -> None:
    """Make the paths belong to uid:gid; raises OSError when it cannot."""
    for path in [*trees, *single]:
        if _too_broad(path):
            raise OSError(f"{path} is not a data folder")
    for path in single:
        if path.exists() and not path.is_symlink():
            _own(path, uid, gid)
    for root in trees:
        root.mkdir(parents=True, exist_ok=True)
        _own(root, uid, gid)
        for folder, dirs, files in os.walk(root):  # does not follow links
            for name in dirs + files:
                _own(Path(folder) / name, uid, gid)


def trust_platform_proxy(env: MutableMapping[str, str]) -> None:
    """On Railway every request comes through its proxy: trust its X-Forwarded-For.

    Anywhere else the variable stays unset, so uvicorn trusts 127.0.0.1 only and a
    client that reaches the port directly cannot choose its own address.
    """
    if "FORWARDED_ALLOW_IPS" in env:
        return
    if any(env.get(name) for name in ("RAILWAY_ENVIRONMENT", "RAILWAY_ENVIRONMENT_NAME", "RAILWAY_PROJECT_ID")):
        env["FORWARDED_ALLOW_IPS"] = "*"


def main(argv: list[str]) -> None:
    if not argv:
        sys.exit("entrypoint: no command given")
    trust_platform_proxy(os.environ)
    if os.geteuid() == 0 and os.environ.get("RAWLATE_RUN_AS_ROOT", "").strip().lower() not in ("1", "true", "yes"):
        try:
            user = pwd.getpwnam(APP_USER)
        except KeyError:
            user = None
            print(f"entrypoint: user {APP_USER} not found; running as root", file=sys.stderr)
        if user is not None:
            try:
                hand_over(*writable_paths(), user.pw_uid, user.pw_gid)
            except OSError as e:
                print(f"entrypoint: cannot hand folders to {APP_USER} ({e}); running as root", file=sys.stderr)
            else:
                os.setgroups([])
                os.setgid(user.pw_gid)
                os.setuid(user.pw_uid)
                os.environ.update(HOME=user.pw_dir, USER=APP_USER, LOGNAME=APP_USER)
    os.execvp(argv[0], argv)


if __name__ == "__main__":
    main(sys.argv[1:])
