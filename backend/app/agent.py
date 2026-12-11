"""
ИИ-агент мониторинга публичных источников (Контур 1 — 0% ПДн!).
Архитектура Model-Agnostic:
- Подключается к любому OpenAI-совместимому API (в MVP — OpenAI gpt-5.4-mini;
  в контуре Т-Банка — self-hosted T-Pro/T-Lite или GigaChat/YandexGPT заменой .env).
- Имеет встроенный детерминированный HTML-fallback, чтобы живое демо в Сириусе
  работало на 100% даже при сбое внешней сети/прокси.
- Вычисляет diff, сохраняет RuleSnapshot и автоматически перестраивает планы
  всех затронутых пользователей БЕЗ потери выполненного прогресса.
"""
import asyncio
import hashlib
import json
import logging
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

import certifi
import aiohttp
import httpx
from bs4 import BeautifulSoup
from openai import AsyncOpenAI
from sqlalchemy.orm import Session, joinedload, selectinload

from .config import (
    LLM_API_KEY, LLM_BASE_URL, LLM_CONFIGURED, LLM_MODEL,
    LOCAL_DNS_PROXY_SUBNET, METRO_DIRECT_HOSTS, METRO_DIRECT_PROXY_URL,
)
from .models import Program, ProgramRequirement, ProgramSourceCheck, Topic, RuleSnapshot, UserPlan, plan_programs, utc_now
from .seed import compute_rules_hash
from .public_http import PublicHTTP, SourceUnavailable, bounded_body, source_host
from .synthetic_vuz import render_synthetic_html, get_synthetic_version
from .engine import build_or_recalculate_plan

logger = logging.getLogger(__name__)
monitor_lock = asyncio.Lock()


def _get_llm_client() -> Optional[AsyncOpenAI]:
    if not LLM_CONFIGURED:
        return None
    http_client = httpx.AsyncClient(timeout=20.0, verify=certifi.where())
    return AsyncOpenAI(
        api_key=LLM_API_KEY,
        base_url=LLM_BASE_URL,
        http_client=http_client,
    )


def _fallback_parse_synthetic_html(html: str, valid_slugs: List[str]) -> Dict[str, Any]:
    """Детерминированный fallback-парсер на BeautifulSoup (гарантия надёжности демо)."""
    soup = BeautifulSoup(html, "html.parser")
    body = soup.find("body")
    deadline = body.get("data-deadline", "2027-03-10") if body else "2027-03-10"
    min_score = int(body.get("data-min-score", "235")) if body else 235
    cost = int(body.get("data-cost", "0")) if body else 0
    fgos_raw = body.get("data-fgos", "") if body else ""
    allowed_fgos = [x.strip() for x in fgos_raw.split(",") if x.strip()]

    topics = []
    for li in soup.select("#requirements-list li"):
        slug = li.get("data-topic", "")
        if slug in valid_slugs:
            topics.append({
                "slug": slug,
                "hours": int(li.get("data-hours", "8")),
                "is_mandatory": li.get("data-mandatory", "true").lower() == "true",
                "note": li.get_text(" ", strip=True)[:160],
            })

    alert_el = soup.select_one(".alert")
    announcement = alert_el.get_text(" ", strip=True) if alert_el else ""
    return {
        "deadline_date": deadline,
        "min_exam_score": min_score,
        "annual_cost_rub": cost,
        "allowed_fgos": allowed_fgos,
        "required_topics": topics,
        "announcement_summary": announcement[:240],
    }


async def _extract_with_llm(page_text: str, valid_topics: List[dict]) -> Optional[Dict[str, Any]]:
    """
    Отправляет ТОЛЬКО публичный текст страницы вуза (0% ПДн!) в LLM
    и получает строгий JSON со структурированными правилами приёма.
    """
    client = _get_llm_client()
    if not client:
        return None

    topics_desc = "\n".join(f"- {t['slug']}: {t['title']}" for t in valid_topics)
    system_prompt = (
        "Ты ИИ-агент мониторинга официальных правил приёма вузов и колледжей. "
        "Извлеки из текста страницы приёмной комиссии структурированные данные СТРОГО в формате JSON.\n"
        "Допустимые slug тем из канонического словаря:\n"
        f"{topics_desc}\n\n"
        "Верни JSON-объект со следующими ключами:\n"
        "{\n"
        '  "deadline_date": "YYYY-MM-DD",\n'
        '  "min_exam_score": int или null,\n'
        '  "annual_cost_rub": int,\n'
        '  "allowed_fgos": ["09.02.07", ...],\n'
        '  "required_topics": [{"slug": "...", "hours": int, "is_mandatory": bool, "note": "..."}],\n'
        '  "announcement_summary": "короткая суть правил в 1 предложение на русском"\n'
        "}\n"
        "Не придумывай темы вне словаря. Если чего-то нет в тексте, не галлюцинируй."
    )

    try:
        response = await client.chat.completions.create(
            model=LLM_MODEL,
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": f"Публичный текст страницы приёмной комиссии:\n\n{page_text[:4500]}"},
            ],
            response_format={"type": "json_object"},
        )
        content = response.choices[0].message.content or "{}"
        parsed = json.loads(content)
        # Базовая валидация схемы
        if not isinstance(parsed, dict) or not parsed.get("deadline_date") or not parsed.get("required_topics"):
            return None
        valid_slug_set = {t["slug"] for t in valid_topics}
        clean_topics = []
        for rt in parsed.get("required_topics", []):
            if isinstance(rt, dict) and rt.get("slug") in valid_slug_set:
                clean_topics.append({
                    "slug": rt["slug"],
                    "hours": int(rt.get("hours") or 8),
                    "is_mandatory": bool(rt.get("is_mandatory", True)),
                    "note": str(rt.get("note") or "")[:160],
                })
        if not clean_topics:
            return None
        parsed["required_topics"] = clean_topics
        return parsed
    except Exception as e:
        logger.warning("LLM extraction failed (%s, HTTP status %s)", type(e).__name__, getattr(e, "status_code", None))
        return None
    finally:
        await client.close()


async def generate_soft_advice_llm(role: str, interests: List[str], industry: str, programs: List[str]) -> Optional[str]:
    """
    Опциональный мягкий слой пояснений на ОБЕЗЛИЧЕННЫХ тегах (0% ПДн: без ФИО, школы, контактов).
    """
    client = _get_llm_client()
    if not client:
        return None
    try:
        prompt = (
            f"Роль: {role}. Интересы: {', '.join(interests) or 'не указаны'}. "
            f"Направление: {industry}. Подобранные программы: {', '.join(programs[:3])}. "
            "Напишите короткий практичный совет на 2 предложения на русском с обращением на «Вы»: с чего лучше начать на этой неделе. Без выдуманных фактов и цифр."
        )
        resp = await client.chat.completions.create(
            model=LLM_MODEL,
            messages=[
                {"role": "system", "content": "Вы вежливый наставник сервиса Т-Навигация. Обращайтесь к пользователю на «Вы», пишите кратко и по делу на русском."},
                {"role": "user", "content": prompt},
            ],
        )
        return (resp.choices[0].message.content or "").strip()
    except Exception as e:
        logger.warning("LLM advice unavailable (%s, HTTP status %s)", type(e).__name__, getattr(e, "status_code", None))
        return None
    finally:
        await client.close()


def _build_diff_summary(old_data: dict, new_data: dict, topic_titles: Dict[str, str]) -> Tuple[str, List[str]]:
    changes = []
    added_slugs = []

    old_deadline = old_data.get("deadline_date")
    new_deadline = new_data.get("deadline_date")
    if old_deadline and new_deadline and old_deadline != new_deadline:
        changes.append(f"дедлайн изменился: {old_deadline} → {new_deadline}")

    if old_data.get("annual_cost_rub") != new_data.get("annual_cost_rub"):
        changes.append(f"стоимость обучения: {old_data.get('annual_cost_rub')} → {new_data.get('annual_cost_rub')} ₽")

    old_score = old_data.get("min_exam_score")
    new_score = new_data.get("min_exam_score")
    if old_score != new_score and new_score is not None:
        changes.append(f"проходной балл: {old_score} → {new_score}")

    old_fgos = set(old_data.get("allowed_fgos") or [])
    new_fgos = set(new_data.get("allowed_fgos") or [])
    removed_fgos = old_fgos - new_fgos
    added_fgos = new_fgos - old_fgos
    if removed_fgos:
        changes.append(f"исключены коды ФГОС: {', '.join(sorted(removed_fgos))}")
    if added_fgos:
        changes.append(f"добавлены коды ФГОС: {', '.join(sorted(added_fgos))}")

    old_topics = set(old_data.get("topics") or [])
    new_topics = set(new_data.get("topics") or [])
    for slug in sorted(new_topics - old_topics):
        added_slugs.append(slug)
        changes.append(f"добавлена тема «{topic_titles.get(slug, slug)}»")
    for slug in sorted(old_topics - new_topics):
        changes.append(f"убрана тема «{topic_titles.get(slug, slug)}»")

    for slug in sorted(old_topics & new_topics):
        before = (old_data.get("topic_load") or {}).get(slug)
        after = (new_data.get("topic_load") or {}).get(slug)
        if before is not None and after is not None and before != after:
            changes.append(f"обновлена нагрузка по теме «{topic_titles.get(slug, slug)}»")
    if old_data.get("announcement") and old_data["announcement"] != new_data.get("announcement"):
        changes.append("обновлено объявление приёмной комиссии")
    if not changes:
        return "Уточнены параметры правил", []
    return "Обнаружены изменения: " + "; ".join(changes), added_slugs


def _rules_match(extracted, canonical):
    def signature(rules):
        return (
            rules.get("deadline_date"), rules.get("min_exam_score"), rules.get("annual_cost_rub"),
            sorted(rules.get("allowed_fgos") or []),
            sorted((t["slug"], t["hours"], t["is_mandatory"]) for t in rules["required_topics"]),
        )
    try:
        return signature(extracted) == signature(canonical)
    except (TypeError, KeyError):
        return False


def _source_deadline(soup, program):
    """Use only a date explicitly attached to the exact program in structured markup."""
    name = " ".join(program.title.casefold().split())
    if not name:
        return None
    dates = set()
    for element in soup.select("script[type='application/ld+json']"):
        try:
            root = json.loads(element.string or "")
        except (ValueError, TypeError):
            continue
        nodes = root if isinstance(root, list) else [root]
        if isinstance(root, dict) and isinstance(root.get("@graph"), list):
            nodes = root["@graph"]
        for node in nodes:
            if not isinstance(node, dict):
                continue
            types = node.get("@type", [])
            types = [types] if isinstance(types, str) else types
            if not isinstance(types, list) or not any(
                t in types for t in ("EducationalOccupationalProgram", "JobPosting")
            ):
                continue
            title = node.get("name") or node.get("title")
            if not isinstance(title, str) or " ".join(title.casefold().split()) != name:
                continue
            value = node.get("applicationDeadline") or (node.get("validThrough") if program.type == "internship" else None)
            if isinstance(value, str):
                try:
                    dates.add(date.fromisoformat(value[:10]))
                except ValueError:
                    pass
    return next(iter(dates)) if len(dates) == 1 else None


async def _fetch_sources(programs):
    urls = {p.source_url for p in programs if not p.is_synthetic and p.source_url.startswith(("https://", "http://"))}
    if not urls:
        return {}
    slots = asyncio.Semaphore(4)
    async with PublicHTTP(
        user_agent="T-Navigation-Monitor/2.0",
        proxy_subnet=LOCAL_DNS_PROXY_SUBNET,
        proxy=METRO_DIRECT_PROXY_URL,
        proxy_hosts=METRO_DIRECT_HOSTS,
    ) as client:
        async def fetch(url):
            try:
                host = source_host(url)
                if not host:
                    return url, (None, None, None)
                scope = {host, host.removeprefix("www.")} if host.startswith("www.") else {host}
                async with slots, client.stream(url, scope) as response:
                    response.raise_for_status()
                    if "html" not in response.headers.get("Content-Type", "").lower():
                        return url, (None, None, None)
                    content = await bounded_body(response, 3_000_000)
                    soup = BeautifulSoup(content.decode(response.charset or "utf-8", "replace"), "html.parser")
                markup = BeautifulSoup("", "html.parser")
                for tag in soup.select("script[type='application/ld+json']"):
                    markup.append(BeautifulSoup(str(tag), "html.parser"))
                for tag in soup.select("script, style, nav, footer, header, noscript"):
                    tag.decompose()
                section = soup.select_one("main, [role=main], article") or soup
                plain = " ".join(section.get_text(" ", strip=True).split())
                if len(plain) < 120 or len(plain) < 400 and any(x in plain.lower() for x in ("captcha", "access denied", "доступ ограничен")):
                    return url, (None, None, None)
                links = sorted({str(a["href"]) for a in section.select("a[href]") if ".pdf" in str(a["href"]).lower()})
                fingerprint = hashlib.sha256(json.dumps([plain, links], ensure_ascii=False).encode()).hexdigest()
                return url, (fingerprint, plain[:1200], markup)
            except (aiohttp.ClientError, SourceUnavailable, TimeoutError, OSError, LookupError, ValueError) as error:
                logger.debug("Source check unavailable for %s (%s)", source_host(url), type(error).__name__)
                return url, (None, None, None)
        results = dict(await asyncio.gather(*(fetch(url) for url in urls)))
        reachable = sum(1 for fp, _, _ in results.values() if fp is not None)
        logger.info("Program source check finished: %s checked, %s reachable, %s unavailable", len(results), reachable, len(results) - reachable)
        return results


async def run_monitoring_agent(
    db: Session,
    program_ids: Optional[List[int]] = None,
    use_llm: bool = True,
) -> dict:
    """
    Запускает цикл проверки источников:
    1) Для Синтетического вуза читает живую HTML-страницу (/synthetic-vuz), парсит через LLM (gpt-5.4-mini) или fallback.
    2) Отслеживает снимки внешних страниц и отмечает изменения для сверки.
    3) Перестраивает планы после изменения структурированных правил стенда.
    """
    query = db.query(Program).options(joinedload(Program.requirements).joinedload(ProgramRequirement.topic))
    if program_ids:
        query = query.filter(Program.id.in_(program_ids))
    else:
        query = query.filter(Program.is_synthetic.is_(True))

    programs = query.all()
    all_topics = db.query(Topic).all()
    topic_by_slug = {t.slug: t for t in all_topics}
    topic_titles = {t.slug: t.title for t in all_topics}
    valid_topics_meta = [{"slug": t.slug, "title": t.title} for t in all_topics]

    external_results = await _fetch_sources(programs)
    events = []
    recalculated_plans = 0

    for prog in programs:
        now = utc_now()

        if prog.is_synthetic:
            version = get_synthetic_version(db)
            html = render_synthetic_html(version)
            soup = BeautifulSoup(html, "html.parser")
            plain_text = soup.get_text("\n", strip=True)

            extracted = None
            parser_mode = "fallback"
            if use_llm:
                extracted = await _extract_with_llm(plain_text, valid_topics_meta)
            canonical = _fallback_parse_synthetic_html(html, list(topic_by_slug.keys()))
            if extracted and _rules_match(extracted, canonical):
                parser_mode = "llm_confirmed"
            else:
                parser_mode = "fallback_html"
            extracted = canonical

            normalized = {
                "deadline_date": extracted["deadline_date"],
                "min_gpa": prog.min_gpa,
                "min_exam_score": extracted.get("min_exam_score"),
                "annual_cost_rub": int(extracted.get("annual_cost_rub") or 0),
                "allowed_fgos": sorted(extracted.get("allowed_fgos") or []),
                "topics": sorted(rt["slug"] for rt in extracted["required_topics"]),
                "topic_load": {rt["slug"]: [rt["hours"], rt["is_mandatory"]] for rt in extracted["required_topics"]},
                "announcement": extracted["announcement_summary"],
                "synthetic_version": version,
            }
            new_hash = compute_rules_hash(normalized)
            old_snapshot = (
                db.query(RuleSnapshot)
                .filter(RuleSnapshot.program_id == prog.id)
                .order_by(RuleSnapshot.id.desc())
                .first()
            )
            old_data = old_snapshot.extracted_json if old_snapshot else {}

            prog.last_checked_at = now
            if new_hash != prog.rules_hash:
                diff_summary, added_slugs = _build_diff_summary(old_data, normalized, topic_titles)
                # Применяем новые правила в БД
                try:
                    prog.deadline_date = date.fromisoformat(normalized["deadline_date"])
                except Exception:
                    pass
                prog.min_exam_score = normalized["min_exam_score"]
                prog.annual_cost_rub = normalized["annual_cost_rub"]
                prog.allowed_fgos = normalized["allowed_fgos"]
                if extracted.get("announcement_summary"):
                    prog.benefit_note = extracted["announcement_summary"]
                prog.rules_hash = new_hash

                # Обновляем требования
                for old_req in list(prog.requirements):
                    db.delete(old_req)
                db.flush()
                for rt in extracted["required_topics"]:
                    t_obj = topic_by_slug.get(rt["slug"])
                    if t_obj:
                        db.add(ProgramRequirement(
                            program_id=prog.id,
                            topic_id=t_obj.id,
                            is_mandatory=rt["is_mandatory"],
                            required_hours=rt["hours"],
                            note=rt.get("note") or f"Извлечено агентом ({parser_mode})",
                        ))

                db.add(RuleSnapshot(
                    program_id=prog.id,
                    checked_at=now,
                    rules_hash=new_hash,
                    extracted_json=normalized,
                    diff_summary=diff_summary,
                    parser_mode=parser_mode,
                ))
                db.flush()
                db.expire(prog, ["requirements"])

                affected_plans = (
                    db.query(UserPlan).options(joinedload(UserPlan.profile), selectinload(UserPlan.steps))
                    .join(plan_programs).filter(plan_programs.c.program_id == prog.id, UserPlan.archived_at.is_(None))
                )
                for plan in affected_plans:
                    done_before = sum(step.status == "done" for step in plan.steps)
                    build_or_recalculate_plan(
                        db, plan.profile, plan.selected_program_ids,
                        alert_title=f"Правила «{prog.institution}» обновились — план пересобран",
                        alert_message=f"{diff_summary}. Все выполненные шаги ({done_before}) сохранены!",
                        added_topic_slugs=added_slugs, commit=False,
                    )
                    recalculated_plans += 1

                events.append({
                    "program_id": prog.id,
                    "institution": prog.institution,
                    "changed": True,
                    "parser_mode": parser_mode,
                    "synthetic_version": version,
                    "diff_summary": diff_summary,
                    "added_topics": [topic_titles.get(s, s) for s in added_slugs],
                    "new_hash": new_hash,
                    "checked_at": now.isoformat(),
                })
            else:
                events.append({
                    "program_id": prog.id,
                    "institution": prog.institution,
                    "changed": False,
                    "parser_mode": parser_mode,
                    "synthetic_version": version,
                    "diff_summary": "Изменений не обнаружено — правила актуальны",
                    "added_topics": [],
                    "new_hash": new_hash,
                    "checked_at": now.isoformat(),
                })
        else:
            fingerprint, excerpt, markup = external_results.get(prog.source_url, (None, None, None))
            check = db.get(ProgramSourceCheck, prog.id)
            if not check:
                check = ProgramSourceCheck(program_id=prog.id)
                db.add(check)
            check.attempted_at = now
            changed = bool(fingerprint and check.content_hash and fingerprint != check.content_hash)
            deadline = _source_deadline(markup, prog) if markup else None
            if deadline:
                check.rules_verified_at = now
            deadline_changed = deadline is not None and deadline != prog.deadline_date
            if not fingerprint:
                check.status = "unavailable"
                summary = "Источник недоступен. Сохранены предыдущие данные."
            else:
                if changed:
                    check.changed_at = now
                check.status = "review" if check.changed_at else "source_only"
                if changed or not check.content_hash:
                    db.add(RuleSnapshot(
                        program_id=prog.id, checked_at=now, rules_hash=fingerprint,
                        extracted_json={"source_excerpt": excerpt},
                        diff_summary="Изменился текст источника" if changed else "Первый снимок источника",
                        parser_mode="source_text",
                    ))
                check.content_hash = fingerprint
                summary = "Текст источника изменился. Условия требуют сверки." if check.changed_at else "Страница доступна. Условия приёма требуют сверки."
            if deadline_changed:
                summary = f"Обнаружены изменения: срок подачи {prog.deadline_date.isoformat()} → {deadline.isoformat()}"
                prog.deadline_date = deadline
                normalized = {
                    "deadline_date": deadline.isoformat(), "min_gpa": prog.min_gpa,
                    "min_exam_score": prog.min_exam_score, "annual_cost_rub": prog.annual_cost_rub,
                    "allowed_fgos": sorted(prog.allowed_fgos or []),
                    "topics": sorted(r.topic.slug for r in prog.requirements),
                }
                prog.rules_hash = compute_rules_hash(normalized)
                db.add(RuleSnapshot(
                    program_id=prog.id, checked_at=now,
                    rules_hash=prog.rules_hash, extracted_json=normalized,
                    diff_summary=summary, parser_mode="structured_source",
                ))
                db.flush()
            if changed or deadline_changed:
                affected_plans = (db.query(UserPlan).options(joinedload(UserPlan.profile))
                                  .join(plan_programs).filter(plan_programs.c.program_id == prog.id, UserPlan.archived_at.is_(None)))
                for plan in affected_plans:
                    if deadline_changed:
                        build_or_recalculate_plan(
                            db, plan.profile, plan.selected_program_ids, commit=False,
                            alert_title=f"Изменился срок подачи · {prog.institution}",
                            alert_message=f"{summary}. Все выполненные шаги сохранены.",
                        )
                        recalculated_plans += 1
                    else:
                        if plan.status == "ok":
                            plan.status = "needs_review"
                        plan.alert_title = f"Обновилась страница «{prog.institution}»"
                        plan.alert_message = "Сверьте условия по ссылке в целях. Шаги плана сохранены."
            events.append({
                "program_id": prog.id, "institution": prog.institution,
                "changed": changed or deadline_changed, "parser_mode": "structured_source" if deadline_changed else check.status,
                "diff_summary": summary,
                "added_topics": [], "new_hash": fingerprint or "", "checked_at": now.isoformat(),
            })

    db.commit()
    return {
        "checked_count": len(events),
        "recalculated_plans": recalculated_plans,
        "llm_model": LLM_MODEL,
        "llm_configured": LLM_CONFIGURED,
        "events": events,
    }
