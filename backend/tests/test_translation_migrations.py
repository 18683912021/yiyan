import os
from pathlib import Path
import sqlite3
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]


def migrate(path, revision="head"):
    env = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{path}", "LOCAL_DEV": "true"}
    return subprocess.run([sys.executable, "-m", "alembic", "upgrade", revision], cwd=ROOT, env=env, capture_output=True, text=True, check=True)


def test_empty_database_and_repeated_upgrade_are_safe(tmp_path):
    path = tmp_path / "empty.sqlite3"
    migrate(path)
    migrate(path)
    with sqlite3.connect(path) as db:
        tables = {r[0] for r in db.execute("select name from sqlite_master where type='table'")}
        assert {"users", "tokens", "interviews", "resumes", "translation_sessions", "translation_segments", "translation_glossaries"} <= tables
        assert db.execute("select version_num from alembic_version").fetchone()[0] == "0003_workspace"


def test_adopt_unversioned_legacy_database_preserves_rows(tmp_path):
    path = tmp_path / "legacy.sqlite3"
    migrate(path, "0001_legacy_baseline")
    with sqlite3.connect(path) as db:
        db.execute("insert into interviews values (?, ?, ?, ?, ?, ?, ?, ?)",
                   ("a" * 32, "synthetic@example.invalid", 1, 2, 1, "python", '[{"text":"keep me"}]', "2026-01-01 00:00:00"))
        db.execute("drop table alembic_version")
        db.commit()
    migrate(path)
    with sqlite3.connect(path) as db:
        assert db.execute("select conversation_json from interviews").fetchone()[0] == '[{"text":"keep me"}]'
        assert db.execute("select count(*) from translation_sessions").fetchone()[0] == 0
