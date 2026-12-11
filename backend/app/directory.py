"""Public directory and synchronization of live internship listings."""
import asyncio
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import aiohttp
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session, load_only

from .admission_parser import PROGRAM, matches_education_level, program_code
from .database import get_db
from .import_directory import SOURCES, public_url, read_snapshot
from .education_sync import snapshot_path
from .catalog_data import INDUSTRIES, normalize_industry
from .models import (
    DirectoryEntry, DirectorySync, MetroSourceCheck, MetroSourceIssue,
    Profile, Program, ProgramRequirement, ProgramSourceCheck, Topic,
)
from .metro_sources import METROS, OFFICIAL_SITE_BY_ID, REGION_CODES, source_directory
from .russia_cities import (
    REGION_CAPITALS,
    build_russian_cities_catalog,
    clean_city_name,
    infer_university_city,
    is_institution_compatible_with_industry,
    is_internship_matching_industry,
    match_industry_score,
    norm_key,
    short_institution_title,
)

from .config import TRUDVSEM_PROXY_URL
from .hybrid_search import HybridSearchIndex, rank_dynamic_items
from .public_http import PublicHTTP, SourceUnavailable, source_host
from .system_one import classify_search_intent_with_jev
from .ugs_codes import parse_specialty_code

router = APIRouter(prefix="/api/catalog")
logger = logging.getLogger(__name__)
INTERNSHIPS = "https://opendata.trudvsem.ru/api/v1/vacancies"
WORK_PORTAL = "https://trudvsem.ru"
WORK_HOST = "opendata.trudvsem.ru"
WORK_LINK_HOSTS = {"trudvsem.ru", "www.trudvsem.ru"}
WORK_SYNC = "trudvsem"
QUERIES = ("стажировка", "стажер", "стажёр", "стажёрка")
DEMO_SLUGS = {"college-moscow-commercial", "vuz-commercial-partner"}


def metro_region(value: str) -> str:
    compact = value.casefold().replace("‑", "-").replace("–", "-").strip()
    if compact in ("москва", "г. москва", "город москва"):
        return "Москва"
    if compact in ("санкт-петербург", "г. санкт-петербург", "город санкт-петербург"):
        return "Санкт-Петербург"
    return value


def normalize(value: str) -> str:
    return value.casefold().replace("ё", "е")


@lru_cache(maxsize=2)
def _load_education_bundle(path: Path, modified: int):
    raw_records = [
        {**row, "website": row["website"] or OFFICIAL_SITE_BY_ID.get(row["id"])}
        for row in read_snapshot(path)["records"]
    ]
    cities_by_region: dict[str, set[str]] = {}
    for reg, cap in REGION_CAPITALS.items():
        cities_by_region.setdefault(reg, set()).add(cap)
    for row in raw_records:
        reg = (row.get("region") or "").strip()
        if not reg:
            continue
        if row.get("kind") == "college":
            cleaned = clean_city_name(row.get("city"), reg)
            if cleaned:
                cities_by_region.setdefault(reg, set()).add(cleaned)
    region_city_lists = {
        reg: sorted(cset, key=lambda c: (-len(c), c))
        for reg, cset in cities_by_region.items()
    }
    enriched = []
    for row in raw_records:
        reg = (row.get("region") or "").strip()
        if row.get("kind") == "university":
            city_clean = clean_city_name(row.get("city"), reg) or infer_university_city(
                row.get("title", ""), reg, region_city_lists.get(reg, []),
            )
            city_display = row.get("city") or (f"г. {city_clean}" if city_clean and city_clean not in ("Москва", "Санкт-Петербург", "Севастополь") else city_clean)
        else:
            city_clean = clean_city_name(row.get("city"), reg) or REGION_CAPITALS.get(reg, "")
            city_display = row.get("city") or city_clean
        enriched.append({**row, "city": city_display, "clean_city": city_clean})

    cities_list, canonical_map, region_map = build_russian_cities_catalog(enriched)
    by_city_kind: dict[tuple[str, str], list[dict]] = {}
    by_region_kind: dict[tuple[str, str], list[dict]] = {}
    for row in enriched:
        kind = row.get("kind") or ""
        city_key = norm_key(row.get("clean_city") or row.get("city"))
        reg = row.get("region") or ""
        if city_key:
            by_city_kind.setdefault((kind, city_key), []).append(row)
        if reg:
            by_region_kind.setdefault((kind, reg), []).append(row)
    return enriched, cities_list, canonical_map, region_map, by_city_kind, by_region_kind


def education_rows():
    path = snapshot_path()
    return _load_education_bundle(path, path.stat().st_mtime_ns)[0] if path.exists() else []


def _education_indexes():
    path = snapshot_path()
    if not path.exists():
        return {}, {}
    bundle = _load_education_bundle(path, path.stat().st_mtime_ns)
    return bundle[4], bundle[5]


@lru_cache(maxsize=4)
def _hybrid_education_index(path: Path, modified: int, kind: str) -> tuple[list[dict], HybridSearchIndex]:
    rows = [row for row in _load_education_bundle(path, modified)[0] if row["kind"] == kind]
    docs = [
        (
            row["id"],
            " ".join(
                filter(
                    None,
                    (
                        row.get("title"),
                        short_institution_title(row.get("title", "")),
                        row.get("clean_city"),
                        row.get("city"),
                        row.get("region"),
                    ),
                )
            ),
        )
        for row in rows
    ]
    return rows, HybridSearchIndex(docs)


def russian_cities_base():
    path = snapshot_path()
    if not path.exists():
        return [], {}, {}
    bundle = _load_education_bundle(path, path.stat().st_mtime_ns)
    return bundle[1], bundle[2], bundle[3]


def resolve_russian_city(city: str | None) -> tuple[str, str]:
    """Возвращает (канонический город, регион РФ) для любого города или синонима."""
    if not city:
        return "", ""
    _, canonical_map, region_map = russian_cities_base()
    cleaned = clean_city_name(city)
    for candidate in (norm_key(city), norm_key(cleaned)):
        if candidate in canonical_map:
            return canonical_map[candidate], region_map.get(candidate, "")
    return cleaned or city.strip(), ""


def _internship_counts_by_region(db: Session) -> dict[str, int]:
    counts: dict[str, int] = {}
    for row in db.query(DirectoryEntry):
        reg = metro_region((row.payload or {}).get("region") or "")
        if reg:
            counts[reg] = counts.get(reg, 0) + 1
    for item in _career_vacancies(db, ""):
        reg = item.get("region") or ""
        if reg:
            counts[reg] = counts.get(reg, 0) + 1
    return counts


def cities_catalog(db: Session) -> list[dict]:
    """Полный список всех городов России с количеством вузов, колледжей и стажировок."""
    base_cities, _, _ = russian_cities_base()
    intern_counts = _internship_counts_by_region(db)
    return [
        {**item, "internships": intern_counts.get(item["region"], 0)}
        for item in base_cities
    ]


def _is_college_at_vuz(title: str, kind: str) -> bool:
    if kind != "college":
        return False
    low = normalize(title)
    has_vuz = any(w in low for w in ("университет", "институт", "академи"))
    has_college = any(w in low for w in ("колледж", "техникум", "училищ", "лицей"))
    return has_vuz and not has_college


def aggregate_city_opportunities(
    db: Session,
    city: str | None,
    industry: str | None = None,
    goal_mode: str | None = None,
    limit: int = 12,
    paid_only: bool = False,
    online_only: bool = False,
) -> dict:
    """Агрегирует реальные вузы, колледжи и стажировки по любому выбранному городу РФ."""
    canonical_city, region = resolve_russian_city(city)
    if not canonical_city and not online_only:
        return {
            "city": "",
            "region": "",
            "universities_count": 0,
            "colleges_count": 0,
            "internships_count": 0,
            "universities": [],
            "colleges": [],
            "internships": [],
        }

    target_key = norm_key(canonical_city) if canonical_city else ""
    by_city_kind, by_region_kind = _education_indexes()

    city_colleges = list(by_city_kind.get(("college", target_key), ())) if target_key else []
    region_colleges = list(by_region_kind.get(("college", region), ())) if region else []
    city_univs = list(by_city_kind.get(("university", target_key), ())) if target_key else []
    region_univs = list(by_region_kind.get(("university", region), ())) if region else []

    # Для вузов: сначала вузы самого города, а если в небольшом городе их нет — вузы региона
    univ_pool_all = city_univs if city_univs else region_univs
    college_pool_all = city_colleges if city_colleges else region_colleges

    # Отсеиваем явно непрофильные узкоспециализированные организации (например, медколледж или музучилище для ИТ)
    if industry:
        univ_filtered = [r for r in univ_pool_all if is_institution_compatible_with_industry(r.get("title", ""), industry)]
        college_filtered = [r for r in college_pool_all if is_institution_compatible_with_industry(r.get("title", ""), industry)]
        univ_pool = univ_filtered if univ_filtered else univ_pool_all
        college_pool = college_filtered if college_filtered else college_pool_all
    else:
        univ_pool = univ_pool_all
        college_pool = college_pool_all

    def _rank_edu(rows: list[dict], exact_scope: bool) -> list[dict]:
        scored = []
        for r in rows:
            ind_score = match_industry_score(r.get("title", ""), industry)
            has_site = 1 if r.get("website") else 0
            is_branch = 1 if "филиал" in normalize(r.get("title", "")) else 0
            college_at_vuz = _is_college_at_vuz(r.get("title", ""), r.get("kind", ""))
            short_name = short_institution_title(r.get("title", ""))
            # Для колледжей при равной релевантности показываем профильные колледжи раньше отделений при вузах
            scored.append((ind_score, -int(college_at_vuz), -is_branch, has_site, short_name, college_at_vuz, r))
        scored.sort(key=lambda t: (-t[0], -t[1], -t[2], -t[3], normalize(t[4])))
        return [
            {
                "id": r["id"],
                "short_title": short_name,
                "title": r["title"],
                "city": canonical_city if exact_scope else (r.get("clean_city") or r.get("city") or canonical_city),
                "region": r.get("region") or region,
                "website": r.get("website"),
                "source_url": r["source_url"],
                "matches_industry": ind_score > 0,
                "in_region_fallback": not exact_scope,
                "is_college_at_vuz": college_at_vuz,
            }
            for ind_score, _, _, _, short_name, college_at_vuz, r in scored[:limit]
        ]

    # Стажировки по региону города (или по всей РФ при выборе удалённого формата)
    intern_rows = [
        {**row.payload, "region": metro_region(row.payload.get("region") or "")}
        for row in db.query(DirectoryEntry)
    ]
    intern_rows.extend(_career_vacancies(db, "" if online_only else region))
    if online_only:
        remote_only = [
            item for item in intern_rows
            if any(w in normalize(f"{item.get('format', '')} {item.get('title', '')} {item.get('region', '')}") for w in ("удален", "онлайн", "гибрид", "дистанц"))
        ]
        matched_interns_all = remote_only
    else:
        matched_interns_all = [
            item for item in intern_rows
            if (region and item.get("region") == region)
            or (target_key and target_key in norm_key(f"{item.get('city', '')} {item.get('region', '')}"))
        ]
    if industry:
        matched_interns = [
            it for it in matched_interns_all
            if is_internship_matching_industry(it.get("title", ""), it.get("institution", ""), industry)
        ]
    else:
        matched_interns = matched_interns_all
    if paid_only:
        matched_interns = [
            it for it in matched_interns
            if (it.get("salary") or "").strip()
            and not any(w in (it.get("title", "") + " " + (it.get("salary") or "")).lower() for w in ("без оплат", "неоплачива"))
        ]
    intern_scored = [
        (match_industry_score(f"{it.get('title', '')} {it.get('institution', '')}", industry), it)
        for it in matched_interns
    ]
    intern_scored.sort(key=lambda t: (-t[0], normalize(t[1].get("title") or "")))
    top_interns = [
        {
            "id": it["id"],
            "title": it.get("title", ""),
            "institution": it.get("institution", ""),
            "region": it.get("region", ""),
            "salary": it.get("salary") or "",
            "format": it.get("format") or "",
            "source_url": it.get("source_url", ""),
            "matches_industry": sc > 0,
        }
        for sc, it in intern_scored[:limit]
    ]

    return {
        "city": canonical_city,
        "region": region,
        "universities_count": len(univ_pool),
        "colleges_count": len(college_pool),
        "internships_count": len(matched_interns),
        "universities_scope": "city" if city_univs else "region",
        "colleges_scope": "city" if city_colleges else "region",
        "universities": _rank_edu(univ_pool, bool(city_univs)),
        "colleges": _rank_edu(college_pool, bool(city_colleges)),
        "internships": top_interns,
    }


# Канонические темы подготовки для сборки плана по любому вузу, колледжу или стажировке из реестра РФ
_INDUSTRY_CORE_TOPICS: dict[str, list[tuple[str, int, str]]] = {
    "Информационные технологии и разработка": [
        ("python_basics", 8, "Базовое программирование и решение задач"),
        ("informatics_oge_ege", 8, "Профильная информатика и алгоритмика"),
        ("web_html_css_js", 6, "Практика создания веб-приложений"),
        ("git_workflow", 4, "Оформление проектов в портфолио"),
    ],
    "Инженерия, робототехника и производство": [
        ("physics_engineering", 10, "Профильная физика и инженерные задачи"),
        ("math_vi", 8, "Прикладная математика"),
        ("arch_drafting", 6, "Черчение и 3D-моделирование"),
    ],
    "Дизайн и цифровые медиа": [
        ("design_figma", 8, "Композиция, интерфейсы и работа в Figma"),
        ("creative_portfolio", 8, "Подготовка творческого портфолио"),
        ("web_html_css_js", 6, "Основы вёрстки и цифрового продукта"),
    ],
    "Экономика, финансы и бизнес-аналитика": [
        ("finance_economics", 8, "Основы экономики и финансовые расчёты"),
        ("math_vi", 8, "Математика и анализ данных"),
        ("social_studies_exam", 6, "Обществознание и правовые основы"),
    ],
    "Управление проектами и маркетинг": [
        ("product_management", 8, "Проектный менеджмент и аналитика"),
        ("social_studies_exam", 8, "Обществознание и маркетинг"),
        ("public_speaking", 4, "Презентация проектных решений"),
    ],
    "Педагогика и образование": [
        ("pedagogy_methods", 8, "Основы педагогики и методики обучения"),
        ("child_psychology", 6, "Возрастная психология"),
        ("public_speaking", 4, "Коммуникация и проведение занятий"),
    ],
    "Медицина и здравоохранение": [
        ("bio_chem_med", 10, "Профильная биология и химия"),
        ("russian_exam", 6, "Русский язык для вступительных испытаний"),
        ("child_psychology", 4, "Подготовка к профильному тестированию"),
    ],
    "Психология и социальная поддержка": [
        ("child_psychology", 8, "Основы психологии и общения"),
        ("social_studies_exam", 8, "Обществознание"),
        ("bio_chem_med", 6, "Основы биологии человека"),
    ],
    "Юриспруденция и право": [
        ("social_studies_exam", 10, "Право, обществознание и разбор кейсов"),
        ("russian_exam", 6, "Русский язык и юридическая грамотность"),
        ("public_speaking", 4, "Аргументация и защита позиции"),
    ],
    "Архитектура и строительство": [
        ("arch_drafting", 10, "Черчение, композиция и проектирование"),
        ("math_vi", 8, "Математика и геометрия"),
        ("creative_portfolio", 6, "Подготовка архитектурного портфолио"),
    ],
    "Транспорт и логистика": [
        ("logistics_ops", 8, "Основы логистики и транспортных сетей"),
        ("physics_engineering", 8, "Физика и техника"),
        ("math_vi", 6, "Прикладная математика"),
    ],
    "Наука, биотехнологии и экология": [
        ("bio_chem_med", 10, "Естественные науки и лабораторная практика"),
        ("physics_engineering", 8, "Физика и исследовательские задачи"),
        ("math_vi", 6, "Математические методы анализа"),
    ],
    "Журналистика, коммуникации и иностранные языки": [
        ("media_writing", 8, "Тексты, интервью и редактура"),
        ("russian_exam", 6, "Русский язык и стилистика"),
        ("public_speaking", 4, "Устная коммуникация и интервью"),
    ],
    "Искусство, культура и креативные индустрии": [
        ("creative_portfolio", 10, "Творческое портфолио и эскизы"),
        ("design_figma", 6, "Композиция и визуальная подача"),
        ("public_speaking", 4, "Защита творческого проекта"),
    ],
    "Туризм, гостеприимство и кулинария": [
        ("hospitality_service", 8, "Сервис, маршруты и организация гостеприимства"),
        ("social_studies_exam", 6, "Обществознание и география"),
        ("public_speaking", 4, "Клиентская коммуникация"),
    ],
    "Ветеринария и работа с животными": [
        ("bio_chem_med", 10, "Биология, анатомия и химия"),
        ("russian_exam", 6, "Русский язык"),
        ("gpa_audit", 4, "Подготовка документов и аттестата"),
    ],
}


def materialize_directory_program(db: Session, directory_id: str, profile: Profile) -> Program:
    """
    Создаёт (или возвращает) запись Program со статусом 'registry' для любого реального
    вуза, колледжа или стажировки из общероссийского реестра, чтобы собрать по нему план.
    """
    industry = normalize_industry(profile.industry)
    ind_id = next((i["id"] for i in INDUSTRIES if i["name"] == industry), 0)
    track = getattr(profile, "vuz_admission_track", None) or ""

    edu_match = next((row for row in education_rows() if row["id"] == directory_id), None)
    intern_match = None
    if edu_match is None:
        entry = db.get(DirectoryEntry, directory_id)
        if entry and isinstance(entry.payload, dict):
            intern_match = entry.payload
        else:
            for item in _career_vacancies(db, ""):
                if item["id"] == directory_id:
                    intern_match = item
                    break

    if edu_match is None and intern_match is None:
        raise HTTPException(422, "Выбранная организация не найдена в общероссийском реестре.")

    if edu_match is not None:
        raw_kind = edu_match["kind"]
        if raw_kind == "college":
            prog_type = "college"
            prog_title = f"{industry} (программа колледжа — уточняйте специальности на сайте)"
            deadline = date(profile.target_year or date.today().year + 1, 8, 15)
        else:
            prog_type = "vuz_vi" if (profile.role == "spo" and track == "vi_spo") else "vuz_ege"
            prog_title = f"{industry} (бакалавриат / специалитет — уточняйте направления на сайте)"
            deadline = date(profile.target_year or date.today().year + 1, 7, 25)
        city_name = resolve_russian_city(edu_match.get("clean_city") or edu_match.get("city"))[0] or edu_match.get("region") or profile.city
        institution = short_institution_title(edu_match["title"])
        if raw_kind == "college" and _is_college_at_vuz(edu_match["title"], raw_kind):
            institution = f"{institution} (колледж при вузе)"
        source_url = edu_match.get("website") or edu_match["source_url"]
        summary = edu_match["title"]
        benefit_note = "Точные условия приёма, проходные баллы и перечень специальностей публикует приёмная комиссия."
    else:
        prog_type = "internship"
        prog_title = intern_match.get("title") or f"Стажировка ({industry})"
        institution = intern_match.get("institution") or "Работодатель (Работа России)"
        city_name = resolve_russian_city(profile.city)[0] or intern_match.get("region") or profile.city
        source_url = intern_match.get("source_url") or WORK_PORTAL
        deadline = date(profile.target_year or date.today().year + 1, 6, 30)
        summary = f"Вакансия-стажировка ({intern_match.get('region') or city_name})"
        benefit_note = intern_match.get("salary") or "Условия стажировки уточняйте в карточке работодателя."

    slug_key = sha256(f"{directory_id}|{ind_id}|{prog_type}|{track}|{deadline.year}".encode()).hexdigest()[:16]
    slug = f"reg-{slug_key}"
    existing = db.query(Program).filter(Program.slug == slug).first()
    if existing is not None:
        return existing

    prog = Program(
        slug=slug,
        type=prog_type,
        title=prog_title[:200],
        institution=institution[:200],
        industry=industry,
        city=city_name[:100],
        format="Очно" if prog_type != "internship" else (intern_match.get("format") or "Очно / Гибрид")[:60],
        allowed_roles=["school", "spo"],
        allowed_fgos=[],
        min_grade=7 if prog_type == "college" else 10,
        max_grade=11,
        min_gpa=None,
        min_exam_score=None,
        annual_cost_rub=0,
        living_cost_10m_rub=75000,
        budget_places=0,
        deadline_date=deadline,
        benefit_note=benefit_note,
        summary=summary[:400],
        source_url=source_url[:500],
        last_checked_at=None,
        rules_hash=sha256(slug.encode()).hexdigest(),
        is_synthetic=False,
        is_partner=False,
        is_tbank_eco=False,
        status="registry",
    )
    db.add(prog)
    db.flush()

    # Подбираем канонические темы подготовки из существующей таблицы topics
    topics_by_slug = {t.slug: t for t in db.query(Topic).all()}
    desired: list[tuple[str, bool, int, str]] = []
    if prog_type == "college":
        desired.append(("gpa_audit", True, 3, "Проверка среднего балла аттестата и документов"))
    elif prog_type in ("vuz_ege", "vuz_vi"):
        desired.append(("russian_exam", True, 6, "Подготовка к обязательному экзамену по русскому языку"))
        if track == "olympiad":
            desired.append(("olymp_practice", True, 10, "Подготовка к перечневым олимпиадам (БВИ / 100 баллов)"))
    else:
        desired.append(("interview_prep", True, 4, "Подготовка резюме и отклика на стажировку"))

    for t_slug, hrs, note in _INDUSTRY_CORE_TOPICS.get(industry, _INDUSTRY_CORE_TOPICS["Информационные технологии и разработка"]):
        if not any(d[0] == t_slug for d in desired):
            desired.append((t_slug, True, hrs, note))

    added_slugs: set[str] = set()
    for t_slug, mandatory, hrs, note in desired:
        topic = topics_by_slug.get(t_slug)
        if not topic or t_slug in added_slugs:
            continue
        added_slugs.add(t_slug)
        db.add(ProgramRequirement(
            program_id=prog.id,
            topic_id=topic.id,
            is_mandatory=mandatory,
            required_hours=hrs,
            note=note,
        ))
    db.flush()
    return prog


def _entry(raw: dict) -> dict | None:
    vacancy = raw.get("vacancy") if isinstance(raw, dict) else None
    if not isinstance(vacancy, dict):
        return None
    title = vacancy.get("job-name", "")
    employment = vacancy.get("employment", "")
    if not isinstance(title, str) or not re.search(
        r"\bстаж[её]р\w*|\bстажировк\w*", f"{title} {employment}", flags=re.IGNORECASE,
    ):
        return None
    key = str(vacancy.get("id") or "")
    url = public_url(str(vacancy.get("vac_url") or ""))
    if not key or not url or source_host(url) not in WORK_LINK_HOSTS:
        return None
    url = urlunsplit(urlsplit(url)._replace(scheme="https"))
    return {
        "id": f"trudvsem:{key}", "kind": "internship", "title": title.strip(),
        "region": metro_region((vacancy.get("region") or {}).get("name") or ""),
        "institution": (vacancy.get("company") or {}).get("name") or "",
        "city": "", "source_url": url,
        "published_at": vacancy.get("creation-date"),
        "modified_at": vacancy.get("date_modify") or vacancy.get("modify-date") or vacancy.get("modified-date"),
        "salary": vacancy.get("salary"),
        "format": vacancy.get("schedule"),
    }


class IncompleteVacancyFeed(Exception):
    def __init__(self, entries):
        self.entries = entries
        super().__init__(f"Получена часть выдачи ({len(entries)} записей)")


def _complete_vacancies(content: bytearray):
    text = content.decode("utf-8", "ignore")
    start = re.search(r'"vacancies"\s*:\s*\[', text)
    if not start:
        return
    decoder = json.JSONDecoder()
    cursor = start.end()
    while cursor < len(text):
        while cursor < len(text) and (text[cursor].isspace() or text[cursor] == ","):
            cursor += 1
        try:
            row, cursor = decoder.raw_decode(text, cursor)
        except ValueError:
            return
        if not isinstance(row, dict):
            return
        yield row


async def _vacancy_page(client, slots, query, url, page_size, offset):
    params = {"limit": page_size, "text": query, "offset": offset}
    partial = {}
    for attempt in range(2):
        content = bytearray()
        try:
            async with slots, client.stream(
                url, {WORK_HOST}, params=params, https_only=True, subdomains=False, timeout=40,
            ) as response:
                response.raise_for_status()
                async for chunk in response.content.iter_chunked(65_536):
                    if len(content) + len(chunk) > 5_000_000:
                        raise SourceUnavailable("Слишком большой ответ", "size")
                    content.extend(chunk)
            payload = json.loads(content)
            break
        except (aiohttp.ClientConnectionError, aiohttp.ClientPayloadError, aiohttp.ClientResponseError,
                TimeoutError, json.JSONDecodeError) as error:
            for row in _complete_vacancies(content):
                if entry := _entry(row):
                    partial[entry["id"]] = entry
            if attempt or isinstance(error, aiohttp.ClientResponseError) and error.status not in {429, 500, 502, 503, 504}:
                if partial:
                    raise IncompleteVacancyFeed(list(partial.values())) from error
                raise
            await asyncio.sleep(1)

    if payload.get("status") not in (200, "200"):
        raise ValueError("Работа России: неожиданный статус API")
    total = int(payload["meta"]["total"])
    rows = (payload.get("results") or {}).get("vacancies")
    if rows is None and total == 0:
        rows = []
    if not isinstance(rows, list) or not rows and offset * page_size < total:
        raise ValueError("Работа России: пустая страница до конца выдачи")
    return total, [_entry(row) for row in rows]


async def _search_internships(client: PublicHTTP, query: str, url=INTERNSHIPS, slots=None) -> list:
    slots = slots or asyncio.Semaphore(4)
    page_size = 100
    total, rows = await _vacancy_page(client, slots, query, url, page_size, 0)
    entries = [row for row in rows if row]
    page_count = (total + page_size - 1) // page_size
    incomplete = page_count > 100
    for start in range(1, min(page_count, 100), 4):
        results = await asyncio.gather(*(
            _vacancy_page(client, slots, query, url, page_size, offset)
            for offset in range(start, min(start + 4, page_count, 100))
        ), return_exceptions=True)
        for result in results:
            if isinstance(result, asyncio.CancelledError):
                raise result
            if isinstance(result, Exception):
                logger.info("Internship page failed for %s: %s", query, type(result).__name__)
                if isinstance(result, IncompleteVacancyFeed):
                    entries.extend(result.entries)
                incomplete = True
            else:
                entries.extend(row for row in result[1] if row)
    if incomplete:
        raise IncompleteVacancyFeed(entries)
    return entries


def seed_internship_cache(db: Session) -> None:
    if db.get(DirectorySync, WORK_SYNC):
        return
    path = Path(__file__).resolve().parents[1] / "data" / "internships.json"
    if not path.exists():
        return
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    db.add(DirectorySync(
        id=WORK_SYNC, status="partial",
        succeeded_at=datetime.fromisoformat(snapshot["synced_at"]).replace(tzinfo=None),
    ))
    db.add_all(DirectoryEntry(id=row["id"], payload=row) for row in snapshot["items"])
    db.commit()


async def sync_internships(db: Session) -> None:
    await _sync_internship_scope(db)


async def sync_metro_internships():
    from .database import SessionLocal

    # Preserve the city feeds independently of interruptions in the national feed.
    for region, code in REGION_CODES.items():
        with SessionLocal() as db:
            await _sync_internship_scope(db, region, code)


async def _sync_internship_scope(db, region=None, region_code=None):
    key = f"{WORK_SYNC}:{region_code}" if region_code else WORK_SYNC
    url = f"{INTERNSHIPS}/region/{region_code}" if region_code else INTERNSHIPS
    slots = asyncio.Semaphore(4)
    async with PublicHTTP(proxy=TRUDVSEM_PROXY_URL, proxy_hosts={WORK_HOST}, read_timeout=28) as client:
        results = await asyncio.gather(
            *(_search_internships(client, query, url, slots) for query in QUERIES), return_exceptions=True,
        )
    state = db.get(DirectorySync, key)
    if not state:
        state = DirectorySync(id=key)
        db.add(state)
    now = datetime.now()
    by_id = {}
    succeeded = 0
    for query, result in zip(QUERIES, results):
        if isinstance(result, asyncio.CancelledError):
            raise result
        if isinstance(result, IncompleteVacancyFeed):
            rows = result.entries
        elif isinstance(result, Exception):
            logger.info("Internship query %s unavailable: %r", query, result)
            continue
        else:
            succeeded += 1
            rows = result
        for entry in rows:
            if not region or entry["region"] == region:
                by_id[entry["id"]] = {**entry, "source_feed": url, "last_checked_at": now.isoformat()}
    if not succeeded and not by_id:
        state.status = "unavailable"
    else:
        existing = {
            row.id: row for row in db.query(DirectoryEntry)
            if not region or metro_region(row.payload["region"]) == region
        }
        for entry in by_id.values():
            old = existing.pop(entry["id"], None)
            if old:
                old.payload = entry
            else:
                db.add(DirectoryEntry(id=entry["id"], payload=entry))
        if succeeded == len(QUERIES):
            for old in existing.values():
                old_region = metro_region(old.payload["region"])
                if region or old_region not in REGION_CODES or not db.get(DirectorySync, f"{WORK_SYNC}:{REGION_CODES[old_region]}"):
                    db.delete(old)
            state.status = "updated"
            state.succeeded_at = now
        else:
            state.status = "partial"
            if by_id:
                state.succeeded_at = now
    state.attempted_at = now
    db.commit()


def _timestamp(value):
    return value.isoformat(timespec="seconds") + "Z" if value else None


def _monitor_summary(check, has_site=True):
    return {
        "state": check.state if check else "queued" if has_site else "no_site",
        "attempted_at": _timestamp(check.attempted_at) if check else None,
        "observed_at": _timestamp(check.observed_at) if check else None,
        "change_at": check.changes[0]["detected_at"] if check and check.changes else None,
    }


def _source_card(source, check):
    return {
        "id": source.id, "title": source.title, "url": source.first_page or source.recovered_url or source.url,
        "regions": source.regions, "monitor": _monitor_summary(check),
    }


def _summary_checks(db, ids):
    return db.query(MetroSourceCheck).options(load_only(
        MetroSourceCheck.source_id, MetroSourceCheck.state, MetroSourceCheck.attempted_at,
        MetroSourceCheck.observed_at, MetroSourceCheck.changes,
    )).filter(MetroSourceCheck.source_id.in_(ids))


def _is_current_year(year: int | None, min_year: int) -> bool:
    return year is None or year >= min_year


def _mentions_only_outdated_year(text: str, min_year: int) -> bool:
    years = [int(y) for y in re.findall(r"\b(20\d{2})\b", text or "")]
    return bool(years) and max(years) < min_year


@router.get("/source/{source_id}")
def source_conditions(source_id: str, db: Session = Depends(get_db)):
    source = source_directory(education_rows()).get(source_id)
    if not source:
        raise HTTPException(404, "Официальный сайт в справочнике недоступен")
    check = db.get(MetroSourceCheck, source_id)
    issue = db.get(MetroSourceIssue, source_id)
    min_year = date.today().year
    sources_seen = []
    facts, documents, programs_by_title, pages = {}, {}, {}, {}
    for page in check.pages if check else []:
        if page.get("reference"):
            sources_seen.append({"url": page["url"], "checked_at": page["checked_at"]})
            continue
        if not matches_education_level(source.kind, page["url"], page["title"]):
            continue
        page_year = page.get("year")
        if page["relevant"] and _is_current_year(page_year, min_year) and not _mentions_only_outdated_year(page.get("title", ""), min_year):
            pages.setdefault(page["url"], {
                "url": page["url"], "title": page["title"], "year": page_year, "checked_at": page["checked_at"],
            })
        for row in page["facts"]:
            if not _is_current_year(row.get("year"), min_year) or _mentions_only_outdated_year(row.get("text", ""), min_year):
                continue
            facts.setdefault((row["kind"], row["text"], row["year"]), row)
        for row in page["programs"]:
            if not program_code(row["code"]) or not _is_current_year(row.get("year"), min_year):
                continue
            fields = [
                field for field in row.get("attributes", [])
                if not PROGRAM.search(field["value"])
            ]
            attrs = tuple(sorted((normalize(field["label"]), normalize(field["value"])) for field in fields))
            key = (row["code"], normalize(row["title"]), row["year"])
            variants = programs_by_title.setdefault(key, {})
            old = variants.get(attrs)
            if not old or (old["title"].isupper() and not row["title"].isupper()):
                variants[attrs] = {**row, "attributes": fields}
        if page["kind"] == "document" and page["url"] in pages:
            documents[page["url"]] = pages[page["url"]]
        for link in page["links"]:
            if link["document"] and matches_education_level(source.kind, link["url"], link["label"]):
                if _mentions_only_outdated_year(f"{link.get('label', '')} {link.get('url', '')}", min_year):
                    continue
                documents.setdefault(link["url"], {
                    "url": link["url"], "title": link["label"], "year": None, "checked_at": None,
                })
    programs = [
        row for variants in programs_by_title.values()
        for attrs, row in variants.items() if attrs or len(variants) == 1
    ]
    changes = []
    for change in (check.changes if check else []):
        if not matches_education_level(source.kind, change["url"], change["title"]):
            continue
        if _mentions_only_outdated_year(change.get("title", ""), min_year):
            continue
        fresh_facts = [
            f for f in change.get("facts", [])
            if _is_current_year(f.get("year"), min_year) and not _mentions_only_outdated_year(f.get("text", ""), min_year)
        ]
        if fresh_facts or change.get("kind") == "document":
            changes.append({**change, "facts": fresh_facts})
    return {
        **_source_card(source, check), "facts": list(facts.values())[:150],
        "programs": sorted(programs, key=lambda row: (row["code"], normalize(row["title"]))),
        "documents": list(documents.values())[:100], "pages": list(pages.values())[:12],
        "changes": changes,
        "references": sources_seen, "issues": issue.details if issue else [],
    }


@router.get("/coverage")
def coverage(region: str = Query("", max_length=160), db: Session = Depends(get_db)):
    education = education_rows()
    sources = source_directory(education)
    keys = [key for key, source in sources.items() if not region or region in source.regions]
    checks = {row.source_id: row for row in _summary_checks(db, keys)}
    groups = []
    for city in METROS:
        if region and city != region:
            continue
        education_ids = [r["id"] for r in education if r["region"] == city]
        education_checks = [checks[k] for k in education_ids if k in checks]
        municipal = [_source_card(s, checks.get(k)) for k, s in sources.items() if s.kind == "portal" and city in s.regions]
        career = [_source_card(s, checks.get(k)) for k, s in sources.items() if s.kind == "career" and city in s.regions]
        groups.append({
            "region": city,
            "education_count": len(education_ids),
            "sites_count": sum(key in sources for key in education_ids),
            "checked_count": sum(row.attempted_at is not None for row in education_checks),
            "observed_count": sum(row.observed_at is not None for row in education_checks),
            "reference_count": sum(row.state == "reference_only" for row in education_checks),
            "unavailable_count": sum(row.state == "unavailable" for row in education_checks),
            "portals": municipal, "career": career,
        })
    return {"cities": groups}


def _career_vacancies(db, region):
    if region and region not in METROS:
        return []
    sources = {
        key: item for key, item in source_directory([]).items()
        if item.kind == "career" and (not region or region in item.regions)
    }
    listings = {}
    today = date.today().isoformat()
    for check in db.query(MetroSourceCheck).filter(MetroSourceCheck.source_id.in_(sources)):
        employer = sources[check.source_id]
        for page in check.pages:
            checked_at = datetime.fromisoformat(page["checked_at"])
            if checked_at.tzinfo is None:
                checked_at = checked_at.replace(tzinfo=timezone.utc)
            if checked_at < datetime.now(timezone.utc) - timedelta(days=3):
                continue
            for posting in page.get("postings") or []:
                if posting.get("program_scope") and check.state not in ("conditions", "partial"):
                    continue
                for city in {metro_region(city) for city in posting["cities"]}:
                    if city not in employer.regions or (region and city != region):
                        continue
                    deadline = posting["valid_until"]
                    if deadline and deadline < today:
                        continue
                    program_scope = bool(posting.get("program_scope"))
                    url = posting["url"]
                    if program_scope:
                        url = urlsplit(url)._replace(query="", fragment="").geturl().rstrip("/")
                    item_key = (posting["title"], url, city)
                    if program_scope and item_key in listings and posting["url"] != url:
                        continue
                    id_ = sha256("|".join(item_key).encode()).hexdigest()[:20]
                    listings[item_key] = {
                        "id": f"job:{id_}", "kind": "internship", "title": posting["title"],
                        "city": "", "region": city, "institution": posting.get("company") or employer.title,
                        "eligibility": posting.get("eligibility"), "publisher": employer.title,
                        "source_url": url, "published_at": posting["date_posted"],
                        "valid_until": deadline, "from_employer": True, "monitor": _monitor_summary(check),
                        "program_scope": program_scope,
                    }
    return list(listings.values())


@router.get("/cities")
def list_cities(
    q: str = Query("", max_length=120),
    region: str = Query("", max_length=160),
    limit: int = Query(0, ge=0, le=2000),
    db: Session = Depends(get_db),
):
    """Список всех городов России из официальных реестров вузов, колледжей и стажировок."""
    all_cities = cities_catalog(db)
    matched = all_cities
    if region:
        reg_key = norm_key(region)
        matched = [c for c in matched if norm_key(c["region"]) == reg_key]
    if q.strip():
        q_norm = norm_key(q)
        alias_city, _ = resolve_russian_city(q)
        alias_norm = norm_key(alias_city)
        matched = [
            c for c in matched
            if q_norm in norm_key(c["name"])
            or q_norm in norm_key(c["region"])
            or (alias_norm and alias_norm == norm_key(c["name"]))
        ]
        matched.sort(key=lambda c: (
            0 if norm_key(c["name"]) == q_norm or norm_key(c["name"]) == alias_norm else
            1 if norm_key(c["name"]).startswith(q_norm) else 2,
            -c["total"],
            c["name"],
        ))
    if limit:
        matched = matched[:limit]
    return {
        "cities": matched,
        "total": len(all_cities),
        "regions_count": len(REGION_CAPITALS),
    }


@router.get("/search")
async def search(
    kind: str = Query("university", pattern="^(university|college|internship|program)$"),
    q: str = Query("", max_length=160),
    region: str = Query("", max_length=160),
    city: str = Query("", max_length=160),
    page: int = Query(1, ge=1, le=10000),
    db: Session = Depends(get_db),
):
    resolved_city, resolved_region = resolve_russian_city(city) if city.strip() else ("", "")
    effective_region = region or resolved_region
    sync = (db.get(DirectorySync, f"{WORK_SYNC}:{REGION_CODES[effective_region]}")
            if effective_region in REGION_CODES else None) or db.get(DirectorySync, WORK_SYNC)
    cached_index: HybridSearchIndex | None = None
    if kind == "internship":
        items = [{**row.payload, "region": metro_region(row.payload["region"])} for row in db.query(DirectoryEntry)]
        items.extend(_career_vacancies(db, effective_region))
        source, url = "Работа России и официальные сайты работодателей", WORK_PORTAL
    elif kind == "program":
        checks = {row.program_id: row for row in db.query(ProgramSourceCheck).all()}
        items = []
        for program in db.query(Program).filter(Program.status == "active", Program.is_synthetic.is_(False)):
            if program.slug in DEMO_SLUGS:
                continue
            check = checks.get(program.id)
            items.append({
                "id": f"program:{program.id}", "kind": kind, "type": program.type,
                "title": program.title, "institution": program.institution,
                "industry": program.industry, "summary": program.summary,
                "city": program.city, "region": "", "source_url": program.source_url,
                "source_state": check.status if check else "unverified",
                "last_checked_at": check.rules_verified_at.isoformat() if check and check.rules_verified_at else None,
            })
        source, url = "Сайты учебных заведений и организаторов", None
    else:
        path = snapshot_path()
        if path.exists():
            items, cached_index = _hybrid_education_index(path, path.stat().st_mtime_ns, kind)
        else:
            items = []
        source = "Мониторинг Минпросвещения · Если быть точным" if kind == "college" else "Мониторинг Минобрнауки · Если быть точным"
        url = SOURCES[kind]

    regions = sorted(
        {item["region"] for item in items if item["region"]} | (set(METROS) if kind != "program" else set()),
        key=lambda name: (name not in METROS, normalize(name)),
    )

    # Геофильтр по региону и городу (сначала точный город, если пусто — регион)
    target_city_key = norm_key(resolved_city) if resolved_city else ""
    if target_city_key:
        exact_indices: list[int] = []
        region_indices: list[int] = []
        for idx, item in enumerate(items):
            if region and item["region"] != region:
                continue
            item_city_key = norm_key(item.get("clean_city") or clean_city_name(item.get("city"), item.get("region", "")))
            if kind == "program":
                if target_city_key in norm_key(item.get("city")) or any(x in norm_key(item.get("city")) for x in ("онлайн", "все регионы")):
                    exact_indices.append(idx)
            elif kind == "internship":
                if item_city_key == target_city_key or (resolved_region and item.get("region") == resolved_region):
                    exact_indices.append(idx)
            else:
                if item_city_key == target_city_key:
                    exact_indices.append(idx)
                elif resolved_region and item.get("region") == resolved_region:
                    region_indices.append(idx)
        geo_indices = exact_indices if exact_indices else region_indices
    else:
        geo_indices = [idx for idx, item in enumerate(items) if not region or item["region"] == region]

    q_clean = q.strip()
    search_mode = "browse"
    search_concepts: list[str] = []
    jev_intent: dict | None = None
    code_info: dict | None = None
    search_meta_by_id: dict[str, dict] = {}

    if not q_clean:
        matching = [items[idx] for idx in geo_indices]
        matching.sort(key=lambda item: (normalize(item["title"]), item["id"]))
    else:
        # 1) Проверка поиска по федеральному коду УГС/ФГОС (например, 09.02.07, 10.05.01, 31.05.01)
        code_info = parse_specialty_code(q_clean)
        is_code_query = bool(code_info or re.search(r"\b\d{2}\.\d{2}", q_clean))
        code_hit_ids: set[str] = set()
        if kind in ("university", "college") and is_code_query:
            words = normalize(q_clean).split()
            ids = [items[idx]["id"] for idx in geo_indices if items[idx]["region"] in METROS]
            for check in db.query(MetroSourceCheck).filter(MetroSourceCheck.source_id.in_(ids)):
                blob = normalize(" ".join(
                    f"{prog['code']} {prog['title']}" for pg in check.pages
                    if matches_education_level(kind, pg["url"], pg["title"])
                    for prog in pg["programs"]
                ))
                if all(w in blob for w in words):
                    code_hit_ids.add(check.source_id)

        # 2) Выбор целевой отрасли: сначала точный код УГС, иначе опциональный System One (Jev) для свободных запросов
        boost_industry: str | None = code_info["industry"] if code_info else None
        effective_query = (
            f"{q_clean} {code_info['ugs_title']} {code_info['profession']}"
            if code_info else q_clean
        )
        if not is_code_query and len(q_clean.split()) >= 2:
            intent = await classify_search_intent_with_jev(q_clean, [ind["name"] for ind in INDUSTRIES])
            if intent and intent.get("industry") and (intent.get("industry_confidence") or 0.0) >= 0.65:
                boost_industry = intent["industry"]
                jev_intent = {
                    "industry": intent["industry"],
                    "confidence": intent["industry_confidence"],
                    "target_kind": intent.get("target_kind"),
                    "model": intent.get("model"),
                }

        # 3) Гибридный поиск: Okapi BM25 + Dense Semantic Embeddings + RRF Fusion
        if cached_index is not None:
            res = cached_index.search(
                effective_query,
                allowed_indices=set(geo_indices),
                boost_industry=boost_industry,
                top_k=max(200, page * 25),
            )
            hits = res["hits"]
            search_mode = res["mode"]
            search_concepts = res["query_concepts"]
            hit_map = {h["id"]: h for h in hits}
            matching = [items[h["idx"]] for h in hits]
            if code_hit_ids:
                existing_ids = set(hit_map.keys())
                extra_code_items = [items[idx] for idx in geo_indices if items[idx]["id"] in code_hit_ids and items[idx]["id"] not in existing_ids]
                matching = extra_code_items + matching
                for it in extra_code_items:
                    hit_map[it["id"]] = {"bm25_score": 10.0, "vector_score": 1.0, "match_kind": "code", "matched_concepts": ["Код специальности"]}
            search_meta_by_id = {
                doc_id: {
                    "bm25_score": h["bm25_score"],
                    "vector_score": h["vector_score"],
                    "match_kind": h["match_kind"],
                    "matched_concepts": h["matched_concepts"],
                }
                for doc_id, h in hit_map.items()
            }
        else:
            scoped_items = [items[idx] for idx in geo_indices]
            res = rank_dynamic_items(
                scoped_items,
                effective_query,
                lambda it: " ".join(str(it.get(k) or "") for k in ("title", "institution", "industry", "summary", "city", "region", "format")),
                boost_industry=boost_industry,
            )
            hits = res["hits"]
            search_mode = res["mode"]
            search_concepts = res["query_concepts"]
            matching = [scoped_items[h["idx"]] for h in hits]
            search_meta_by_id = {
                str(scoped_items[h["idx"]].get("id", h["idx"])): {
                    "bm25_score": h["bm25_score"],
                    "vector_score": h["vector_score"],
                    "match_kind": h["match_kind"],
                    "matched_concepts": h["matched_concepts"],
                }
                for h in hits
            }

    size = 25
    page_items = matching[(page - 1) * size : page * size]
    if kind in ("university", "college"):
        metro_sites = source_directory([item for item in page_items if item["region"] in METROS])
        ids = [item["id"] for item in page_items if item["region"] in METROS]
        checks = {row.source_id: row for row in _summary_checks(db, ids)}
        page_items = [
            {
                **{k: v for k, v in item.items() if k != "clean_city"},
                "short_title": short_institution_title(item.get("title", "")),
                "website": (metro_sites[item["id"]].first_page or metro_sites[item["id"]].recovered_url or item["website"])
                if item["id"] in metro_sites else item["website"],
                "monitor": _monitor_summary(checks.get(item["id"]), bool(item["website"])),
                **({"search_meta": search_meta_by_id[item["id"]]} if item["id"] in search_meta_by_id else {}),
            } if item["id"] in ids else {
                **{k: v for k, v in item.items() if k != "clean_city"},
                "short_title": short_institution_title(item.get("title", "")),
                **({"search_meta": search_meta_by_id[item["id"]]} if item["id"] in search_meta_by_id else {}),
            }
            for item in page_items
        ]
    elif search_meta_by_id:
        page_items = [
            {
                **{k: v for k, v in item.items() if k not in ("summary",)},
                **({"search_meta": search_meta_by_id[str(item.get("id"))]} if str(item.get("id")) in search_meta_by_id else {}),
            }
            for item in page_items
        ]
    return {
        "items": page_items, "total": len(matching),
        "regions": regions, "page_size": size, "source": source, "source_url": url,
        "year": max((row.get("year", 0) for row in items), default=0) or None,
        "sync_state": (sync.status if sync else "pending") if kind == "internship" else None,
        "synced_at": sync.succeeded_at.isoformat() if kind == "internship" and sync and sync.succeeded_at else None,
        "search_mode": search_mode,
        "search_concepts": search_concepts,
        "jev_intent": jev_intent,
        "code_info": code_info,
    }
