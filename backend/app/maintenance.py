"""Database initialization and isolated catalog jobs."""

import argparse
import asyncio
import fcntl
import json
import logging
import sys
from contextlib import contextmanager
from pathlib import Path
from random import uniform
from time import monotonic

from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from fastapi import HTTPException
from sqlalchemy import inspect, text

from . import models
from .config import BASE_DIR, DEMO_ENABLED, METRO_CHECK_INTERVAL_SECONDS, MONITOR_INTERVAL_SECONDS, PRODUCTION, validate_config
from .database import Base, SessionLocal, engine
from .directory import DEMO_SLUGS, seed_internship_cache, sync_internships, sync_metro_internships
from .hitl_pipeline import seed_sample_hitl_reviews
from .seed import seed_database

logger = logging.getLogger(__name__)


@contextmanager
def database_lock(name, key, *, wait=False):
    """One running job per database, including across web and worker processes."""
    if engine.dialect.name == "postgresql":
        with engine.connect() as conn:
            function = "pg_advisory_lock" if wait else "pg_try_advisory_lock"
            result = conn.scalar(text(f"SELECT {function}(:key)"), {"key": key})
            conn.commit()
            if not wait and not result:
                yield False
                return
            try:
                yield True
            finally:
                conn.execute(text("SELECT pg_advisory_unlock(:key)"), {"key": key})
                conn.commit()
        return

    database = Path(engine.url.database or ":memory:").resolve()
    filename = database.with_name(f"{database.name}.{name}.lock")
    with filename.open("a") as lockfile:
        try:
            fcntl.flock(lockfile, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(lockfile, fcntl.LOCK_UN)


def migrate_and_seed():
    with database_lock("schema", 201, wait=True), engine.begin() as connection:
        if engine.dialect.name == "sqlite":
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        config = Config(str(BASE_DIR / "alembic.ini"))
        config.attributes["connection"] = connection
        schema = inspect(connection)
        existing = set(schema.get_table_names())
        if "alembic_version" not in existing and existing:
            added_columns = {"profiles": {"vuz_admission_track"}}
            baseline = {
                table.name: set(table.columns.keys()) - added_columns.get(table.name, set())
                for table in Base.metadata.sorted_tables
                if table.name not in {"auth_sessions", "demo_state", "plan_programs", "admission_pdf_reviews"}
            }
            if not all(name in existing and {c["name"] for c in schema.get_columns(name)} == columns
                       for name, columns in baseline.items()):
                raise RuntimeError("Legacy database schema differs from the migration baseline")
            command.stamp(config, "0001")
        command.upgrade(config, "head")
    with database_lock("schema", 201, wait=True), SessionLocal() as db:
        seed_database(db)
        seed_internship_cache(db)
        seed_sample_hitl_reviews(db)


def initialize_database():
    validate_config()
    if not PRODUCTION:
        migrate_and_seed()
        return
    config = Config(str(BASE_DIR / "alembic.ini"))
    with engine.connect() as connection:
        revision = MigrationContext.configure(connection).get_current_revision()
    if revision != ScriptDirectory.from_config(config).get_current_head():
        raise RuntimeError("Run python -m app.maintenance prepare before starting production")


async def refresh_sources():
    from .agent import run_monitoring_agent

    failures = 0
    while True:
        started = monotonic()
        try:
            with database_lock("monitor", 202) as acquired:
                if acquired:
                    with SessionLocal() as db:
                        ids = [row.id for row in db.query(models.Program.id).filter(
                            models.Program.is_synthetic.is_(False), models.Program.status == "active",
                            models.Program.slug.notin_(DEMO_SLUGS),
                        )]
                        if ids:
                            await run_monitoring_agent(db, ids, use_llm=False)
            logger.info("Program refresh completed in %.2fs", monotonic() - started)
            failures = 0
        except Exception:
            failures += 1
            logger.exception("Catalog job failed (%s consecutive failures)", failures)
        delay = min(MONITOR_INTERVAL_SECONDS, 30 * 2 ** min(failures - 1, 8)) if failures else MONITOR_INTERVAL_SECONDS
        await asyncio.sleep(delay + uniform(0, min(delay * .15, 60)))


async def sync_reference_directory():
    from .education_sync import refresh_education

    with database_lock("education", 206) as acquired:
        return await refresh_education() if acquired else {}


async def refresh_reference_directory():
    while True:
        outcomes = {}
        try:
            outcomes = await sync_reference_directory()
            logger.info("Education directory refresh: %s", outcomes or "already running")
        except Exception:
            logger.exception("Education directory refresh failed")
        await asyncio.sleep(86400 if outcomes and "unavailable" not in outcomes.values() else 900)


async def sync_vacancy_feeds(*, region=None):
    with database_lock("internships", 205) as acquired:
        if not acquired:
            return []
        if region in (None, "metros"):
            await sync_metro_internships()
        with SessionLocal() as db:
            if region in (None, "national"):
                await sync_internships(db)
            query = db.query(models.DirectorySync).filter(models.DirectorySync.id.startswith("trudvsem"))
            if region == "metros":
                query = query.filter(models.DirectorySync.id != "trudvsem")
            elif region == "national":
                query = query.filter(models.DirectorySync.id == "trudvsem")
            return [(row.id, row.status, row.succeeded_at) for row in query.order_by(models.DirectorySync.id)]


async def refresh_vacancies():
    failures = 0
    while True:
        started = monotonic()
        try:
            statuses = await sync_vacancy_feeds()
            if statuses:
                logger.info("Vacancy refresh completed in %.2fs: %s", monotonic() - started, statuses)
            failures = failures + 1 if any(status != "updated" for _, status, _ in statuses) else 0
        except Exception:
            failures += 1
            logger.exception("Vacancy job failed (%s consecutive failures)", failures)
        period = MONITOR_INTERVAL_SECONDS
        delay = min(period, 300 * 2 ** min(failures - 1, 5)) if failures else period
        await asyncio.sleep(delay + uniform(0, min(delay * .15, 60)))


async def worker():
    from .metro_monitor import refresh_metro

    with database_lock("worker", 203) as acquired:
        if not acquired:
            logger.info("Catalog worker already running")
            return
        jobs = []
        if MONITOR_INTERVAL_SECONDS:
            jobs.extend((refresh_sources(), refresh_reference_directory(), refresh_vacancies()))
        if METRO_CHECK_INTERVAL_SECONDS:
            jobs.append(refresh_metro())
        await asyncio.gather(*jobs)


async def benchmark():
    with database_lock("benchmark", 204) as acquired:
        if not acquired:
            raise HTTPException(429, "Бенчмарк уже запущен.")
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "app.maintenance", "benchmark",
            cwd=BASE_DIR, stdout=asyncio.subprocess.PIPE,
        )
        try:
            stdout, _ = await asyncio.wait_for(process.communicate(), 25)
        except (TimeoutError, asyncio.CancelledError) as error:
            if process.returncode is None:
                process.kill()
                await process.wait()
            if isinstance(error, TimeoutError):
                raise HTTPException(504, "Бенчмарк не успел завершиться.") from error
            raise
        if process.returncode:
            raise HTTPException(503, "Бенчмарк временно недоступен.")
        return json.loads(stdout)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("job", choices=("prepare", "worker", "education", "internships", "benchmark"))
    parser.add_argument("--scope", choices=("national", "metros"), help="Limit internship synchronization")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    validate_config()
    if args.job == "prepare":
        migrate_and_seed()
    elif args.job == "worker":
        initialize_database()
        asyncio.run(worker())
    elif args.job == "education":
        outcomes = asyncio.run(sync_reference_directory())
        if not outcomes:
            parser.error("Education directory synchronization is already running")
        for kind, status in outcomes.items():
            print(f"{kind}: {status}")
        if "unavailable" in outcomes.values():
            raise SystemExit(1)
    elif args.job == "internships":
        initialize_database()

        statuses = asyncio.run(sync_vacancy_feeds(region=args.scope))
        if not statuses:
            parser.error("Catalog synchronization is already running")
        for key, status, last_checked in statuses:
            print(f"{key}: {status} ({last_checked})")
    elif DEMO_ENABLED:
        from .engine import run_metrics_benchmark

        with SessionLocal() as db:
            print(json.dumps(run_metrics_benchmark(db)))
    else:
        parser.error("Benchmark requires the local demo environment")


if __name__ == "__main__":
    main()
