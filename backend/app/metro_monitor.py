"""Periodic scans of admissions and career sites in the two MVP cities."""
import argparse
import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from urllib.parse import urljoin, urlsplit, urlunsplit

import aiohttp
from protego import Protego
from sqlalchemy import or_
from sqlalchemy.orm import Session

from .admission_parser import PARSER_REVISION, fingerprint, matches_education_level, parse_document, parse_html
from .config import LOCAL_DNS_PROXY_SUBNET, METRO_CHECK_INTERVAL_SECONDS, METRO_DIRECT_HOSTS, METRO_DIRECT_PROXY_URL
from .database import SessionLocal
from .directory import education_rows
from .hitl_pipeline import evaluate_document_for_hitl, upsert_hitl_review
from .metro_sources import METROS, MetroSource, host_key, source_directory
from .models import MetroSourceCheck, MetroSourceIssue
from .public_http import PublicHTTP, SourceUnavailable as Unavailable, bounded_body

logger = logging.getLogger(__name__)
AGENT = "TNavigationCatalog"
MAX_HTML = 4_000_000
MAX_DOC = 8_000_000
LARGE_PUBLIC_PAGES = {"student.sber.ru": 16_000_000}


def utc_now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(value):
    return value.isoformat(timespec="seconds") + "Z" if value else None


def _failure(error):
    if isinstance(error, Unavailable):
        return error.reason
    if isinstance(error, TimeoutError):
        return "timeout"
    if "CERTIFICATE_VERIFY_FAILED" in str(error):
        return "certificate"
    return "network"


class PublicReader:
    def __init__(self, client, concurrency=20):
        self.client = client
        self.slots = asyncio.Semaphore(concurrency)
        self.robot_tasks = {}
        self.host_locks = {}

    async def close(self):
        tasks = [task for task in self.robot_tasks.values() if not task.done()]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def allowed_url(self, url, domains):
        return self.client.allowed(url, domains)

    async def robots(self, origin, domains):
        try:
            status, _, body, _ = await self.get(origin + "/robots.txt", domains, policy=False)
        except (Unavailable, aiohttp.ClientError, OSError, TimeoutError) as error:
            return Unavailable("Не удалось получить robots.txt", _failure(error))
        if status in (404, 410):
            return True
        if status in (401, 403, 429):
            return Unavailable("Сайт ограничивает автоматические запросы", "restricted")
        if status != 200:
            return Unavailable("Не удалось получить правила обхода сайта", "robots_unreachable")
        return Protego.parse(body.decode("utf-8-sig", "replace"))

    @asynccontextmanager
    async def access(self, host):
        lock = self.host_locks.setdefault(host, asyncio.Lock())
        async with lock, self.slots:
            yield

    async def get(self, url, domains, *, max_bytes=MAX_HTML, policy=True, headers=None):
        if not await self.allowed_url(url, domains):
            raise Unavailable("Адрес вне сайта источника или недоступен", "address")

        async def check_policy(target):
            if not policy:
                return
            parts = urlsplit(target)
            origin = f"{parts.scheme}://{parts.netloc}"
            if origin not in self.robot_tasks:
                self.robot_tasks[origin] = asyncio.create_task(self.robots(origin, domains))
            robots = await asyncio.shield(self.robot_tasks[origin])
            if isinstance(robots, Unavailable):
                raise robots
            if isinstance(robots, Protego) and not robots.can_fetch(target, AGENT):
                raise Unavailable("Страница закрыта для автоматической проверки", "robots_denied")

        async with asyncio.timeout(25):
            await check_policy(url)
            async with self.client.stream(
                url, domains, headers=headers, before_redirect=check_policy, access=self.access,
            ) as response:
                metadata = {k.lower(): v for k, v in response.headers.items()}
                metadata["encoding"] = response.charset or "utf-8"
                body = await bounded_body(response, max_bytes) if response.status == 200 else b""
                return response.status, str(response.url), body, metadata


class Scan:
    def __init__(self, reader, source: MetroSource, previous):
        self.reader = reader
        self.source = source
        self.domains = {host_key(u) for u in (source.url, source.first_page, source.recovered_url, source.reference_url) if u}
        self.previous = {page["requested"]: page for page in previous}
        self.current = {}
        self.visited = set()
        self.failures = set()
        self.successes = set()
        self.issues = {}
        self.hitl_items = []

    async def fetch(self, url, label="", document=False, explicit=False, reference=False):
        if url in self.visited:
            return
        if not reference and not matches_education_level(self.source.kind, url, label):
            return
        if not await self.reader.allowed_url(url, self.domains):
            self.issues[url] = "address"
            return
        self.visited.add(url)
        old = self.previous.get(url)
        headers = {}
        if old and old.get("parser_revision") == PARSER_REVISION:
            if old.get("etag"):
                headers["If-None-Match"] = old["etag"]
            if old.get("modified"):
                headers["If-Modified-Since"] = old["modified"]
        try:
            max_bytes = MAX_DOC if document else LARGE_PUBLIC_PAGES.get(urlsplit(url).hostname, MAX_HTML)
            status, actual, body, meta = await self.reader.get(
                url, self.domains, max_bytes=max_bytes, headers=headers,
            )
            if reference and (urlsplit(actual).path, urlsplit(actual).query) != (urlsplit(url).path, urlsplit(url).query):
                self.issues[url] = "reference_redirect"
                return
            if status == 304 and old:
                parsed = dict(old)
            elif status != 200:
                self.failures.add(url)
                self.issues[url] = "restricted" if status in (401, 403, 429) else "not_found" if status in (404, 410) else "http_error"
                return
            elif body.startswith((b"%PDF", b"PK\x03\x04", b"\xd0\xcf\x11\xe0")):
                parsed = await asyncio.to_thread(parse_document, body, actual, self.source.kind, label)
                if body.startswith(b"%PDF") and self.source.kind in ("university", "college") and len(self.hitl_items) < 2:
                    hitl_eval = await evaluate_document_for_hitl(
                        body=body,
                        institution_title=self.source.title,
                        document_title=label or parsed["title"],
                        source_url=actual,
                        kind=self.source.kind,
                        source_id=self.source.id,
                    )
                    self.hitl_items.append(hitl_eval)
            elif "html" in meta.get("content-type", "") and not document:
                parsed = await asyncio.to_thread(
                    parse_html, body.decode(meta["encoding"], "replace"), actual, self.source.kind, explicit,
                )
            else:
                self.failures.add(url)
                self.issues[url] = "format"
                return
        except (Unavailable, aiohttp.ClientError, OSError, TimeoutError, LookupError, ValueError) as error:
            logger.debug("%s: %r", url, error)
            self.failures.add(url)
            self.issues[url] = _failure(error)
            return
        if not reference and not matches_education_level(self.source.kind, actual, parsed["title"]):
            return
        self.current[url] = {
            **parsed, "requested": url, "checked_at": iso(utc_now()), "parser_revision": PARSER_REVISION,
            "reference": reference,
            "etag": meta.get("etag") or (old or {}).get("etag"),
            "modified": meta.get("last-modified") or (old or {}).get("modified"),
        }
        self.successes.add(url)

    def candidates(self, documents):
        combined = {}
        for page in self.current.values():
            for link in page["links"]:
                if link["document"] == documents and link["url"] not in self.visited:
                    combined.setdefault(link["url"], link)
        return sorted(
            combined.values(), key=lambda l: (
                (self.previous.get(l["url"]) or {}).get("checked_at", ""), -l["score"], l["url"],
            ),
        )

    async def visit(self, candidates, budget):
        visited = 0
        for link in candidates:
            initial = len(self.visited)
            await self.fetch(link["url"], link["label"], link["document"], explicit=True)
            visited += len(self.visited) - initial
            if visited >= budget:
                break

    async def education_sections(self):
        # A campus listed under a shared university subdirectory may have different fees and programmes.
        root = next((
            page["url"] for requested, page in self.current.items()
            if urlsplit(requested).path in ("", "/") and urlsplit(page["url"]).path in ("", "/")
        ), None)
        if not root:
            return
        has_programs = any(page["programs"] for page in self.current.values())
        has_cost = any(
            fact["kind"] == "cost" for page in self.current.values() for fact in page["facts"]
        ) or any(
            field["kind"] == "cost"
            for page in self.current.values() for program in page["programs"] for field in program["attributes"]
        )
        for path, missing in (("/sveden/education/", not has_programs), ("/sveden/paid_edu/", not has_cost)):
            if missing:
                await self.fetch(urljoin(root, path), explicit=True)

    async def initial_site(self, initial):
        source = self.source
        await self.fetch(initial, source.title, urlsplit(initial).path.lower().endswith(".pdf"), explicit=bool(source.first_page))
        if not self.successes:
            target = urlsplit(source.url)
            safe_variants = (
                source.recovered_url,
                urlunsplit(("https", target.netloc, target.path or "/", target.query, "")),
                source.url,
            )
            for candidate in dict.fromkeys(u for u in safe_variants if u and u != initial):
                await self.fetch(candidate)
                if self.successes:
                    break

    async def run(self):
        source = self.source
        initial = source.first_page or source.recovered_url or source.url
        try:
            # Leave time for the institution's registry card if its site will not respond.
            await asyncio.wait_for(self.initial_site(initial), timeout=18)
        except TimeoutError:
            self.note_timeout(initial)
        if self.successes:
            await self.visit(self.candidates(False), 2 if source.kind == "career" else 4)
            if source.kind in ("college", "university"):
                if len(self.successes) < 3 and not self.candidates(True):
                    root = next(iter(self.current.values()))["url"]
                    await self.fetch(urljoin(root, "/sveden/abiturients"), explicit=True)
                await self.education_sections()
            await self.visit(self.candidates(True), 5 if source.first_page else 3)
        elif source.reference_url:
            await self.fetch(source.reference_url, "Официальная карточка в мониторинге", reference=True)
        return self.result()

    def note_timeout(self, initial):
        pending = self.visited - self.successes - self.issues.keys()
        if not pending and not self.successes and not self.issues:
            pending.add(initial)
        for url in pending:
            self.issues[url] = "timeout"
        self.failures.update(pending)

    def result(self):
        prior = dict(self.previous)
        prior.update(self.current)
        # Pages rotate in batches. Keep their most recently observed facts during outages.
        pages = sorted(prior.values(), key=lambda p: p["checked_at"], reverse=True)[:100]
        useful = [
            p for p in self.current.values()
            if not p.get("reference") and (p["facts"] or p["programs"] or p.get("postings") or p["kind"] == "document")
        ]
        primary_success = any(not page.get("reference") for page in self.current.values())
        state = "conditions" if useful else "page_only" if primary_success else "reference_only" if self.successes else "unavailable"
        if self.failures.intersection(self.previous) and self.successes:
            state = "partial"
        return state, pages, bool(useful)


def record_scan(row: MetroSourceCheck, result, now):
    state, pages, useful = result[:3]
    old_by_url = {page["requested"]: page for page in (row.pages or [])}
    new_by_url = {page["requested"]: page for page in pages}
    changes = []
    for url, page in new_by_url.items():
        old = old_by_url.get(url)
        comparable = old and (page["kind"] == "document" or old.get("parser_revision") == page.get("parser_revision"))
        if comparable and old["hash"] != page["hash"]:
            old_facts = {fact["text"] for fact in old["facts"]}
            new_facts = {fact["text"] for fact in page["facts"]}
            added_facts = [fact for fact in page["facts"] if fact["text"] not in old_facts]
            removed_facts = [fact for fact in old["facts"] if fact["text"] not in new_facts]
            changes.append({
                "url": page["url"], "title": page["title"], "kind": page["kind"],
                "detected_at": iso(now), "facts": added_facts[:4], "removed_facts": removed_facts[:4],
            })
    row.state = state
    row.attempted_at = now
    if useful:
        row.observed_at = now
    row.pages = pages
    row.fingerprint = fingerprint(sorted((p["requested"], p["hash"]) for p in pages)) if pages else None
    row.changes = (changes + (row.changes or []))[:12]
    period = METRO_CHECK_INTERVAL_SECONDS or 21600
    row.next_check_at = now + timedelta(seconds=min(period, 7200) if state in ("unavailable", "partial", "reference_only") else period)


def seed_queue(db: Session, sources: dict):
    known = {row[0] for row in db.query(MetroSourceCheck.source_id)}
    db.add_all(MetroSourceCheck(source_id=key, state="queued") for key in sources if key not in known)
    db.commit()


async def _scan_one(reader, source, previous):
    scan = Scan(reader, source, previous)
    try:
        result = await asyncio.wait_for(scan.run(), timeout=45)
        return (*result, scan.issues, scan.hitl_items)
    except TimeoutError:
        scan.note_timeout(source.first_page or source.recovered_url or source.url)
        return (*scan.result(), scan.issues, scan.hitl_items)
    except Exception:
        logger.exception("Could not check %s", source.id)
        return "unavailable", previous, False, {source.first_page or source.url: "network"}, []


async def run_batch(sources, *, size=36, priority_only=False):
    with SessionLocal() as db:
        now = utc_now()
        due = db.query(MetroSourceCheck).filter(
            MetroSourceCheck.source_id.in_(sources),
            or_(MetroSourceCheck.next_check_at.is_(None), MetroSourceCheck.next_check_at <= now),
        ).all()
        due.sort(key=lambda r: (
            r.attempted_at is not None, r.next_check_at or now,
            not bool(sources[r.source_id].first_page), r.source_id,
        ))
        if priority_only:
            due = [row for row in due if sources[row.source_id].first_page]
        snapshots = []
        lease = now + timedelta(minutes=2)
        for row in due[:size]:
            claimed = db.query(MetroSourceCheck).filter(
                MetroSourceCheck.source_id == row.source_id,
                or_(MetroSourceCheck.next_check_at.is_(None), MetroSourceCheck.next_check_at <= now),
            ).update({MetroSourceCheck.next_check_at: lease}, synchronize_session=False)
            if claimed:
                snapshots.append((row.source_id, row.pages or []))
        db.commit()
    if not snapshots:
        return 0
    async with PublicHTTP(
        user_agent=f"{AGENT}/1.0", proxy_subnet=LOCAL_DNS_PROXY_SUBNET,
        proxy=METRO_DIRECT_PROXY_URL, proxy_hosts=METRO_DIRECT_HOSTS,
    ) as client:
        reader = PublicReader(client)
        try:
            scans = await asyncio.gather(*(_scan_one(reader, sources[key], saved) for key, saved in snapshots))
        finally:
            await reader.close()
    with SessionLocal() as db:
        now = utc_now()
        for (key, _), result in zip(snapshots, scans):
            row = db.get(MetroSourceCheck, key)
            if row and row.next_check_at == lease:
                record_scan(row, result, now)
                issue = db.get(MetroSourceIssue, key)
                if not issue:
                    issue = MetroSourceIssue(source_id=key)
                    db.add(issue)
                issue.details = [{"url": url, "reason": reason} for url, reason in result[3].items()][:12]
                for hitl_eval in (result[4] if len(result) > 4 else ()):
                    upsert_hitl_review(db, hitl_eval)
        db.commit()
    logger.info("MVP city scan: %s (%s)", len(scans), ", ".join(sorted({r[0] for r in scans})))
    return len(scans)


async def refresh_metro():
    while True:
        try:
            sources = source_directory(education_rows())
            with SessionLocal() as db:
                seed_queue(db, sources)
            count = await run_batch(sources)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("City admissions monitor failed")
            count = 0
        await asyncio.sleep(2 if count else 60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--city", choices=METROS)
    parser.add_argument("--priority", action="store_true", help="Только ссылки на известные страницы приёмных и работодателей")
    parser.add_argument("--batch", type=int, default=36)
    args = parser.parse_args()
    from .maintenance import initialize_database
    initialize_database()
    sources = source_directory(education_rows())
    if args.city:
        sources = {key: item for key, item in sources.items() if args.city in item.regions}
    with SessionLocal() as db:
        seed_queue(db, sources)
    logging.basicConfig(level=logging.INFO)
    count = asyncio.run(run_batch(sources, size=max(1, args.batch), priority_only=args.priority))
    print(f"Проверено источников: {count}")


if __name__ == "__main__":
    main()
