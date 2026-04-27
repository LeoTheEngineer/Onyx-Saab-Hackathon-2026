from __future__ import annotations

import os
from pathlib import Path
from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker, Session


class DBBase(DeclarativeBase):
    pass


_engine = None
_SessionLocal = None


def _ensure_columns(engine) -> None:
    """
    Add nullable columns introduced by later features to pre-existing tables.

    SQLAlchemy `create_all` only creates new tables; it does not migrate
    existing tables when a model gains a new column. For the hackathon we
    keep things simple: any new column must be nullable, and we ALTER TABLE
    here at startup. Idempotent.
    """
    additions: list[tuple[str, str, str]] = [
        # (table_name, column_name, sql_type)
        ("match_results", "brain_version_id", "VARCHAR"),
        ("match_results", "is_live_augmented", "BOOLEAN"),
        ("training_jobs", "brain_id", "VARCHAR"),
        ("training_jobs", "source_version_id", "VARCHAR"),
        ("training_jobs", "attack_set_id", "VARCHAR"),
        ("training_jobs", "result_brain_version_id", "VARCHAR"),
        ("training_jobs", "save_mode", "VARCHAR"),
        ("training_jobs", "phase", "VARCHAR"),
        ("brain_versions", "rules_json", "TEXT"),
        # Coordinated-decision extensions on the playbook (recommendations
        # #1, #4, #5). Both nullable so old rows are preserved unchanged.
        ("defense_playbooks", "posture_json", "TEXT"),
        ("defense_playbooks", "mutex_groups_json", "TEXT"),
    ]
    insp = inspect(engine)
    for table, column, sql_type in additions:
        if not insp.has_table(table):
            continue
        existing = {c["name"] for c in insp.get_columns(table)}
        if column in existing:
            continue
        with engine.begin() as conn:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}"))


def init_db(db_url: str | None = None):
    global _engine, _SessionLocal
    url = db_url or os.environ.get("DATABASE_URL", "sqlite:///data/simulations.db")
    is_sqlite = url.startswith("sqlite")
    if is_sqlite:
        db_path = url.replace("sqlite:///", "")
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
        _engine = create_engine(
            url,
            echo=False,
            connect_args={"check_same_thread": False, "timeout": 15},
        )
        # WAL mode lets the backend and migration scripts read/write concurrently
        # without "database is locked" errors during hackathon dev.
        @event.listens_for(_engine, "connect")
        def _set_sqlite_pragma(dbapi_conn, _):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA synchronous=NORMAL")
            cur.execute("PRAGMA busy_timeout=15000")
            cur.close()
    else:
        _engine = create_engine(url, echo=False)
    _SessionLocal = sessionmaker(bind=_engine)
    DBBase.metadata.create_all(_engine)
    _ensure_columns(_engine)


def get_session() -> Session:
    if _SessionLocal is None:
        init_db()
    return _SessionLocal()
