"""
Human-in-the-Loop (HITL) пайплайн для сложных PDF-правил приёма вузов и колледжей.

Как работает конвейер (Контур 1 — только публичные документы, 0% ПДн):
1. Постраничный разбор PDF через `pypdf` с фиксацией точного номера страницы (`page`)
   и цитаты-первоисточника (`quote`) для каждого факта (сроки, стоимость, КЦП, экзамены).
2. Детекция сканов без текстового слоя (`chars_per_page < 80`) и неоднозначностей.
3. Триаж через TypeSafe AI (Jev — System One):
   - `is_admission_rules` (релевантность)
   - `prompt_injection_risk` (защита от инъекций в недоверенном PDF)
   - `document_category` (тип документа)
   - `extraction_clarity` (читаемость для автопубликации)
4. Маршрутизация:
   - `auto_verified` — только при высокой уверенности парсера И Jev и отсутствии рисков;
   - `pending_review` — сложный/сканированный/спорный PDF направляется в очередь HITL
     модератору с цитатами и номерами страниц;
   - `rejected` — нерелевантный документ.
"""
from __future__ import annotations

import hashlib
import logging
from io import BytesIO
from typing import Any, Dict, List, Optional

from pypdf import PdfReader
from sqlalchemy.orm import Session

from .admission_parser import (
    PROGRAM,
    SKIP,
    _campaign_year,
    _program,
    clean,
    evidence_date,
)
from .models import AdmissionPdfReview, utc_now
from .system_one import triage_admission_document_with_jev
from .ugs_codes import parse_specialty_code

logger = logging.getLogger(__name__)

MAX_PDF_PAGES = 80
SCAN_CHARS_THRESHOLD = 80


def extract_pdf_with_citations(
    body: bytes,
    *,
    url: str = "",
    kind: str = "university",
    label: str = "Правила приёма (PDF)",
) -> Dict[str, Any]:
    """Извлекает факты приёма и коды программ из PDF с точным номером страницы и цитатой."""
    pages_count = 0
    total_chars = 0
    facts: Dict[str, Dict[str, Any]] = {}
    programs: Dict[tuple, Dict[str, Any]] = {}
    excerpt_lines: List[str] = []
    doc_year = _campaign_year(label)

    try:
        reader = PdfReader(BytesIO(body))
        pages_count = len(reader.pages)
        for page_idx, page in enumerate(reader.pages[:MAX_PDF_PAGES], start=1):
            raw_text = page.extract_text() or ""
            total_chars += len(raw_text.strip())
            lines = [clean(line) for line in raw_text.splitlines() if clean(line)]
            if doc_year is None and page_idx <= 3:
                doc_year = next((y for ln in lines[:30] if (y := _campaign_year(ln))), None)

            for line in lines:
                if len(excerpt_lines) < 60 and 12 <= len(line) <= 320 and not SKIP.search(line):
                    excerpt_lines.append(f"[стр. {page_idx}] {line}")

                if not (14 <= len(line) <= 460) or SKIP.search(line):
                    continue

                tag = evidence_date(line, kind)
                if tag and sum(1 for f in facts.values() if f["kind"] == tag) < 8 and len(facts) < 36:
                    facts.setdefault(
                        line,
                        {
                            "kind": tag,
                            "text": line,
                            "quote": line[:260],
                            "page": page_idx,
                            "year": _campaign_year(line) or doc_year,
                            "url": url,
                        },
                    )

                if kind != "career" and PROGRAM.search(line):
                    prog = _program(line, url, doc_year)
                    if prog and len(programs) < 120:
                        key = (prog["code"], prog["title"])
                        ugs = parse_specialty_code(prog["code"])
                        enriched = {
                            **prog,
                            "page": page_idx,
                            **({
                                "ugs_title": ugs["ugs_title"],
                                "profession": ugs["profession"],
                                "level": ugs["level"],
                                "level_label": ugs["level_label"],
                                "industry": ugs["industry"],
                            } if ugs else {}),
                        }
                        programs.setdefault(key, enriched)
    except Exception as exc:
        logger.warning("PDF citation extraction failed (%s)", type(exc).__name__)

    effective_pages = min(pages_count, MAX_PDF_PAGES) if pages_count else 0
    chars_per_page = int(total_chars / effective_pages) if effective_pages else 0
    suspected_scan = effective_pages > 0 and chars_per_page < SCAN_CHARS_THRESHOLD

    return {
        "content_sha256": hashlib.sha256(body).hexdigest(),
        "pages_count": pages_count,
        "chars_per_page": chars_per_page,
        "suspected_scan": suspected_scan,
        "year": doc_year,
        "facts": list(facts.values()),
        "programs": list(programs.values()),
        "excerpt": "\n".join(excerpt_lines)[:3200],
    }


def extract_text_with_citations(
    text: str,
    *,
    url: str = "",
    kind: str = "university",
    label: str = "Правила приёма",
) -> Dict[str, Any]:
    """Извлекает факты из переданного текста документа правил приёма (с поддержкой маркеров страниц)."""
    raw_lines = [clean(line) for line in (text or "").splitlines() if clean(line)]
    doc_year = _campaign_year(label) or next((y for ln in raw_lines[:30] if (y := _campaign_year(ln))), None)
    facts: Dict[str, Dict[str, Any]] = {}
    programs: Dict[tuple, Dict[str, Any]] = {}
    current_page = 1

    for line in raw_lines:
        if line.lower().startswith(("стр.", "страница ", "page ")):
            digits = "".join(ch for ch in line[:18] if ch.isdigit())
            if digits:
                current_page = max(1, int(digits))
            continue
        if not (14 <= len(line) <= 460) or SKIP.search(line):
            continue
        tag = evidence_date(line, kind)
        if tag and sum(1 for f in facts.values() if f["kind"] == tag) < 8 and len(facts) < 36:
            facts.setdefault(
                line,
                {
                    "kind": tag,
                    "text": line,
                    "quote": line[:260],
                    "page": current_page,
                    "year": _campaign_year(line) or doc_year,
                    "url": url,
                },
            )
        if kind != "career" and PROGRAM.search(line):
            prog = _program(line, url, doc_year)
            if prog and len(programs) < 120:
                ugs = parse_specialty_code(prog["code"])
                enriched = {
                    **prog,
                    "page": current_page,
                    **({
                        "ugs_title": ugs["ugs_title"],
                        "profession": ugs["profession"],
                        "level": ugs["level"],
                        "level_label": ugs["level_label"],
                        "industry": ugs["industry"],
                    } if ugs else {}),
                }
                programs.setdefault((prog["code"], prog["title"]), enriched)

    total_chars = sum(len(line) for line in raw_lines)
    return {
        "content_sha256": hashlib.sha256((text or "").encode("utf-8")).hexdigest(),
        "pages_count": current_page,
        "chars_per_page": total_chars // max(1, current_page),
        "suspected_scan": total_chars < 60,
        "year": doc_year,
        "facts": list(facts.values()),
        "programs": list(programs.values()),
        "excerpt": "\n".join(raw_lines[:60])[:3200],
    }


async def evaluate_document_for_hitl(
    *,
    body: Optional[bytes] = None,
    text: Optional[str] = None,
    institution_title: str,
    document_title: str,
    source_url: str = "",
    kind: str = "university",
    source_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Полный прогон документа через HITL-пайплайн:
    1) Детерминированное извлечение фактов с номерами страниц и цитатами;
    2) System One триаж через Jev (категория, релевантность, prompt-injection guardrail, ясность);
    3) Маршрутизация `auto_verified` vs `pending_review` (HITL) vs `rejected`.
    """
    if body is not None:
        parsed = extract_pdf_with_citations(body, url=source_url, kind=kind, label=document_title)
    else:
        parsed = extract_text_with_citations(text or "", url=source_url, kind=kind, label=document_title)

    facts = parsed["facts"]
    programs = parsed["programs"]
    suspected_scan = parsed["suspected_scan"]

    jev = None
    if parsed["excerpt"]:
        jev = await triage_admission_document_with_jev(
            parsed["excerpt"],
            title=document_title,
            url=source_url,
            kind=kind,
        )

    parser_mode = "pdf_jev_hitl" if jev else "pdf_deterministic"
    # Базовая детерминированная оценка уверенности по плотности и разнообразию фактов
    distinct_kinds = len({f["kind"] for f in facts})
    det_conf = 0.25 if suspected_scan else min(0.88, 0.35 + 0.12 * len(facts) + 0.08 * distinct_kinds)
    if not facts:
        det_conf = min(det_conf, 0.30)

    if jev:
        is_rules = float(jev.get("is_admission_rules") or 0.0)
        inj_risk = float(jev.get("prompt_injection_risk") or 0.0)
        clarity = float(jev.get("extraction_clarity") or 0.0)
        confidence = round(max(0.0, min(1.0, 0.45 * det_conf + 0.35 * is_rules + 0.20 * clarity - 0.5 * inj_risk)), 3)

        if inj_risk >= 0.45:
            status = "pending_review"
            review_reason = (
                f"Обнаружен потенциальный риск prompt injection ({int(inj_risk * 100)}%) — "
                "автоматическая публикация заблокирована, требуется ручная проверка модератором."
            )
        elif suspected_scan or (parsed["pages_count"] > 0 and len(facts) == 0):
            status = "pending_review"
            review_reason = (
                "Документ похож на скан-копию или содержит мало извлечённых фактов — "
                "направлен в очередь HITL на ручную сверку (или OCR)."
            )
        elif is_rules < 0.38:
            status = "rejected"
            review_reason = (
                f"System One (Jev) определил документ как нерелевантный правилам приёма "
                f"(вероятность {int(is_rules * 100)}%, категория: {jev.get('document_category')})."
            )
        elif len(facts) >= 2 and confidence >= 0.78 and is_rules >= 0.75 and clarity >= 0.65:
            status = "auto_verified"
            review_reason = (
                f"Высокая уверенность парсера и System One (Jev: {int(confidence * 100)}%); "
                f"подтверждено {len(facts)} фактов с цитатами и номерами страниц."
            )
        else:
            status = "pending_review"
            review_reason = (
                f"Средняя уверенность разбора ({int(confidence * 100)}%) или сложная структура PDF — "
                "направлено модератору (Human-in-the-Loop) для подтверждения фактов по цитатам."
            )
    else:
        confidence = round(det_conf, 3)
        if suspected_scan:
            status = "pending_review"
            review_reason = "Документ похож на скан-копию без текстового слоя — требуется ручная сверка (HITL)."
        elif len(facts) == 0:
            status = "pending_review"
            review_reason = "Не удалось извлечь структурированные даты, цены или экзамены — направлено в очередь HITL."
        elif len(facts) >= 3 and distinct_kinds >= 2:
            status = "auto_verified"
            review_reason = f"Детерминированный парсер извлёк {len(facts)} фактов по {distinct_kinds} категориям с номерами страниц."
        else:
            status = "pending_review"
            review_reason = "Извлечено недостаточно подтверждённых фактов для автопубликации — требуется сверка модератором."

    return {
        "source_id": source_id,
        "institution_title": institution_title[:240] or "Учебное заведение",
        "document_title": document_title[:260] or "Правила приёма (PDF)",
        "source_url": source_url[:500],
        "kind": kind if kind in ("university", "college") else "university",
        "content_sha256": parsed["content_sha256"],
        "status": status,
        "parser_mode": parser_mode,
        "pages_count": parsed["pages_count"],
        "chars_per_page": parsed["chars_per_page"],
        "confidence": confidence,
        "jev_assessment": jev or {},
        "extracted_facts": facts,
        "extracted_programs": programs,
        "review_reason": review_reason,
    }


def upsert_hitl_review(db: Session, payload: Dict[str, Any]) -> AdmissionPdfReview:
    """Создаёт или обновляет карточку HITL-проверки по SHA-256 содержимого PDF."""
    existing = (
        db.query(AdmissionPdfReview)
        .filter(AdmissionPdfReview.content_sha256 == payload["content_sha256"])
        .first()
    )
    if existing:
        # Не сбрасываем уже принятое ручное решение модератора, если документ не изменился
        if existing.status not in ("approved", "rejected"):
            existing.status = payload["status"]
            existing.parser_mode = payload["parser_mode"]
            existing.confidence = payload["confidence"]
            existing.jev_assessment = payload["jev_assessment"]
            existing.extracted_facts = payload["extracted_facts"]
            existing.extracted_programs = payload["extracted_programs"]
            existing.review_reason = payload["review_reason"]
        db.flush()
        return existing

    row = AdmissionPdfReview(
        source_id=payload.get("source_id"),
        institution_title=payload["institution_title"],
        document_title=payload["document_title"],
        source_url=payload.get("source_url") or "",
        kind=payload.get("kind") or "university",
        content_sha256=payload["content_sha256"],
        status=payload["status"],
        parser_mode=payload["parser_mode"],
        pages_count=payload.get("pages_count") or 0,
        chars_per_page=payload.get("chars_per_page") or 0,
        confidence=payload.get("confidence") or 0.0,
        jev_assessment=payload.get("jev_assessment") or {},
        extracted_facts=payload.get("extracted_facts") or [],
        extracted_programs=payload.get("extracted_programs") or [],
        review_reason=payload.get("review_reason") or "",
        created_at=utc_now(),
    )
    db.add(row)
    db.flush()
    return row


def serialize_hitl_review(row: AdmissionPdfReview) -> Dict[str, Any]:
    return {
        "id": row.id,
        "source_id": row.source_id,
        "institution_title": row.institution_title,
        "document_title": row.document_title,
        "source_url": row.source_url,
        "kind": row.kind,
        "content_sha256": row.content_sha256[:12],
        "status": row.status,
        "parser_mode": row.parser_mode,
        "pages_count": row.pages_count,
        "chars_per_page": row.chars_per_page,
        "confidence": round(float(row.confidence or 0.0), 3),
        "jev_assessment": row.jev_assessment or {},
        "extracted_facts": row.extracted_facts or [],
        "extracted_programs": row.extracted_programs or [],
        "review_reason": row.review_reason,
        "reviewed_by": row.reviewed_by,
        "review_note": row.review_note,
        "reviewed_at": row.reviewed_at.isoformat() + "Z" if row.reviewed_at else None,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


def seed_sample_hitl_reviews(db: Session) -> None:
    """Создаёт 3 показательных примера PDF-проверок при пустой таблице HITL."""
    if db.query(AdmissionPdfReview.id).first() is not None:
        return

    samples = [
        {
            "source_id": "sample-bmstu-pdf",
            "institution_title": "МГТУ им. Н.Э. Баумана",
            "document_title": "Правила приёма на программы бакалавриата и специалитета 2027 (Приложение №4, сложная таблица ВИ после СПО)",
            "source_url": "https://bmstu.ru/abitur/general/rules",
            "kind": "university",
            "content_sha256": hashlib.sha256(b"seed-hitl-bmstu-2027-v1").hexdigest(),
            "status": "pending_review",
            "parser_mode": "pdf_jev_hitl",
            "pages_count": 48,
            "chars_per_page": 1120,
            "confidence": 0.68,
            "jev_assessment": {
                "model": "jev-latest",
                "is_admission_rules": 0.96,
                "prompt_injection_risk": 0.01,
                "document_category": "exam_requirements",
                "category_confidence": 0.92,
                "extraction_clarity": 0.55,
            },
            "extracted_facts": [
                {
                    "kind": "deadline",
                    "text": "Приём документов для поступающих по внутренним вступительным испытаниям после СПО завершается 15 июля 2027 года.",
                    "quote": "Приём документов для поступающих по внутренним вступительным испытаниям после СПО завершается 15 июля 2027 года.",
                    "page": 14,
                    "year": 2027,
                },
                {
                    "kind": "exams",
                    "text": "Профильные вступительные испытания для выпускников 09.02.07: Прикладная математика, Основы алгоритмизации и программирования, Русский язык.",
                    "quote": "Профильные вступительные испытания для выпускников 09.02.07: Прикладная математика, Основы алгоритмизации и программирования, Русский язык.",
                    "page": 31,
                    "year": 2027,
                },
            ],
            "extracted_programs": [
                {"code": "09.03.01", "title": "Информатика и вычислительная техника", "page": 31},
                {"code": "09.03.04", "title": "Программная инженерия", "page": 32},
            ],
            "review_reason": "Сложная многостраничная таблица соответствия кодов ФГОС СПО на стр. 31–32 (ясность извлечения 55%) — направлено на сверку модератору (HITL).",
        },
        {
            "source_id": "sample-college-scan-pdf",
            "institution_title": "Колледж информационных технологий и связи",
            "document_title": "Приказ об утверждении стоимости платных образовательных услуг на 2027/28 учебный год (скан с печатью)",
            "source_url": "https://www.ks54.ru/abiturientam",
            "kind": "college",
            "content_sha256": hashlib.sha256(b"seed-hitl-college-scan-2027-v1").hexdigest(),
            "status": "pending_review",
            "parser_mode": "pdf_jev_hitl",
            "pages_count": 4,
            "chars_per_page": 42,
            "confidence": 0.34,
            "jev_assessment": {
                "model": "jev-latest",
                "is_admission_rules": 0.81,
                "prompt_injection_risk": 0.0,
                "document_category": "tuition_fees",
                "category_confidence": 0.86,
                "extraction_clarity": 0.20,
            },
            "extracted_facts": [
                {
                    "kind": "cost",
                    "text": "Стоимость обучения по договору на 2027/28 учебный год: 165 000 ₽ в год (фрагмент таблицы на стр. 2).",
                    "quote": "Стоимость обучения по договору на 2027/28 учебный год: 165 000 ₽ в год",
                    "page": 2,
                    "year": 2027,
                }
            ],
            "extracted_programs": [
                {"code": "09.02.07", "title": "Информационные системы и программирование", "page": 2},
            ],
            "review_reason": "Документ похож на скан-копию без полного текстового слоя (42 симв./стр.) — требуется ручная сверка суммы и сроков оплаты.",
        },
        {
            "source_id": "sample-itmo-pdf",
            "institution_title": "Университет ИТМО",
            "document_title": "Контрольные цифры приёма и календарь подачи документов 2027",
            "source_url": "https://abit.itmo.ru/page/admission_rules",
            "kind": "university",
            "content_sha256": hashlib.sha256(b"seed-hitl-itmo-2027-v1").hexdigest(),
            "status": "auto_verified",
            "parser_mode": "pdf_jev_hitl",
            "pages_count": 12,
            "chars_per_page": 2450,
            "confidence": 0.93,
            "jev_assessment": {
                "model": "jev-latest",
                "is_admission_rules": 0.98,
                "prompt_injection_risk": 0.0,
                "document_category": "budget_places",
                "category_confidence": 0.95,
                "extraction_clarity": 0.92,
            },
            "extracted_facts": [
                {
                    "kind": "deadline",
                    "text": "Начало приёма документов на программы бакалавриата — 20 июня 2027 года, завершение по ЕГЭ — 25 июля 2027 года.",
                    "quote": "Начало приёма документов на программы бакалавриата — 20 июня 2027 года, завершение по ЕГЭ — 25 июля 2027 года.",
                    "page": 3,
                    "year": 2027,
                },
                {
                    "kind": "places",
                    "text": "Контрольные цифры приёма (бюджетных мест) по укрупнённой группе 09.00.00: 685 мест.",
                    "quote": "Контрольные цифры приёма (бюджетных мест) по укрупнённой группе 09.00.00: 685 мест.",
                    "page": 6,
                    "year": 2027,
                },
                {
                    "kind": "exams",
                    "text": "Победители и призёры олимпиад из перечня РСОШ 1–2 уровня могут претендовать на поступление БВИ при подтверждении ЕГЭ от 75 баллов.",
                    "quote": "Победители и призёры олимпиад из перечня РСОШ 1–2 уровня могут претендовать на поступление БВИ при подтверждении ЕГЭ от 75 баллов.",
                    "page": 9,
                    "year": 2027,
                },
            ],
            "extracted_programs": [
                {"code": "09.03.02", "title": "Информационные системы и технологии", "page": 6},
                {"code": "09.03.04", "title": "Программная инженерия", "page": 6},
            ],
            "review_reason": "Высокая уверенность парсера и System One (Jev: 93%); подтверждено 3 факта с цитатами и номерами страниц.",
        },
    ]

    for item in samples:
        upsert_hitl_review(db, item)
    db.commit()
