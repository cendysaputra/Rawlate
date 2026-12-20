from __future__ import annotations

import os
import pwd
from pathlib import Path

import pytest

import entrypoint

needs_root = pytest.mark.skipif(os.geteuid() != 0, reason="chown to another user needs root")


def test_writable_paths_follow_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("ENGINE_MODEL_DIR", str(tmp_path / "data" / "models"))
    monkeypatch.delenv("DATABASE_URL", raising=False)
    trees, single = entrypoint.writable_paths()
    assert trees[:2] == [tmp_path / "data", tmp_path / "data" / "models"]
    assert trees[2] == entrypoint.APP_DIR / "engine" / "result"
    assert single[:2] == [tmp_path / "data", tmp_path / "data" / "rawlate.db"]


@needs_root
def test_hand_over_owns_trees_but_not_link_targets(tmp_path: Path) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_text("x")
    data = tmp_path / "data"
    (data / "jobs" / "a").mkdir(parents=True)
    (data / "jobs" / "a" / "1.png").write_bytes(b"x")
    (data / "jobs" / "a" / "1.png").chmod(0o444)
    (data / "link").symlink_to(outside)
    models = tmp_path / "models"  # created
    db_dir = tmp_path / "db"
    db_dir.mkdir()
    (db_dir / "r.db").write_bytes(b"")
    entrypoint.hand_over([data, models], [db_dir, db_dir / "r.db", db_dir / "r.db-wal"], 54321, 54321)
    for path in (data, data / "jobs", data / "jobs" / "a", data / "jobs" / "a" / "1.png", models, db_dir, db_dir / "r.db"):
        st = path.stat()
        assert (st.st_uid, st.st_gid) == (54321, 54321), path
    assert (data / "jobs" / "a" / "1.png").stat().st_mode & 0o600 == 0o600
    assert outside.stat().st_uid == os.geteuid()
    assert tmp_path.stat().st_uid == os.geteuid()


def test_hand_over_refuses_broad_folders(tmp_path: Path) -> None:
    for trees, single in (([entrypoint.APP_DIR], []), ([tmp_path], [Path("/")]), ([tmp_path], [entrypoint.APP_DIR])):
        with pytest.raises(OSError, match="not a data folder"):
            entrypoint.hand_over(trees, single, os.geteuid(), os.getegid())


def test_main_stays_root_when_folders_cannot_be_handed_over(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[object] = []
    monkeypatch.setattr(entrypoint.os, "geteuid", lambda: 0)
    monkeypatch.setattr(entrypoint.pwd, "getpwnam", lambda name: pwd.struct_passwd(("rawlate", "x", 54321, 54321, "", "/home/rawlate", "/bin/sh")))
    monkeypatch.setattr(entrypoint, "writable_paths", lambda: ([], []))
    monkeypatch.setattr(entrypoint.os, "setuid", lambda uid: calls.append(("setuid", uid)))
    monkeypatch.setattr(entrypoint.os, "setgid", lambda gid: calls.append(("setgid", gid)))
    monkeypatch.setattr(entrypoint.os, "setgroups", lambda groups: calls.append(("setgroups", groups)))
    monkeypatch.setattr(entrypoint.os, "execvp", lambda file, args: calls.append(("exec", args)))
    monkeypatch.setattr(entrypoint.os, "environ", {})

    def refuse(*args: object) -> None:
        raise OSError("read-only file system")

    monkeypatch.setattr(entrypoint, "hand_over", refuse)
    entrypoint.main(["uvicorn", "app.main:app"])
    assert calls == [("exec", ["uvicorn", "app.main:app"])]

    calls.clear()
    monkeypatch.setattr(entrypoint, "hand_over", lambda *args: None)
    entrypoint.main(["uvicorn", "app.main:app"])
    assert calls == [("setgroups", []), ("setgid", 54321), ("setuid", 54321), ("exec", ["uvicorn", "app.main:app"])]
    assert entrypoint.os.environ["HOME"] == "/home/rawlate"

    calls.clear()
    entrypoint.os.environ["RAWLATE_RUN_AS_ROOT"] = "1"
    entrypoint.main(["uvicorn", "app.main:app"])
    assert calls == [("exec", ["uvicorn", "app.main:app"])]


def test_proxy_header_is_trusted_only_on_railway() -> None:
    env: dict[str, str] = {}
    entrypoint.trust_platform_proxy(env)
    assert "FORWARDED_ALLOW_IPS" not in env  # uvicorn default: 127.0.0.1
    env = {"RAILWAY_PROJECT_ID": "abc"}
    entrypoint.trust_platform_proxy(env)
    assert env["FORWARDED_ALLOW_IPS"] == "*"
    env = {"RAILWAY_PROJECT_ID": "abc", "FORWARDED_ALLOW_IPS": "10.0.0.1"}
    entrypoint.trust_platform_proxy(env)
    assert env["FORWARDED_ALLOW_IPS"] == "10.0.0.1"  # the owner's choice wins
