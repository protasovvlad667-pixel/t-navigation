import logging
from hashlib import sha256
from time import monotonic
from secrets import compare_digest, token_urlsafe
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Optional
from uuid import uuid4
from fastapi import FastAPI, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy import delete
from sqlalchemy.orm import Session, selectinload
from sqlalchemy.exc import IntegrityError

from .database import get_db
from .maintenance import benchmark, database_lock, initialize_database
from .models import (
    AdmissionPdfReview, AuthSession, User, Profile, Program, Topic, UserPlan, PlanStep,
    Achievement, RuleSnapshot, ProgramSourceCheck, ProfileShare, utc_now,
)
from .schemas import (
    RegisterRequest, LoginRequest, AccountUpdateRequest, ProfilePayload, PlanBuildRequest,
    HoursUpdateRequest, StepToggleRequest, AchievementCreateRequest,
    SyntheticVuzSwitchRequest, AgentCheckRequest, QuizRequest, ProfileImportRequest,
    AchievementClassifyRequest, HitlAnalyzeRequest, HitlDecisionRequest,
)
from .auth import EXAMPLE_COOKIE, InvalidSession, create_session, get_optional_user, hash_password, revoke_session, verify_password
from .catalog_data import (
    INDUSTRIES, QUIZ_QUESTIONS, QUIZ_INTERESTS, VUZ_ADMISSION_TRACKS,
    EGE_SUBJECTS, INDUSTRY_EGE_SUBJECTS,
    SKILLS_CATALOG, FGOS_SPECIALTIES, CITIES,
    evaluate_quiz, evaluate_adaptive_quiz, normalize_industry,
)
from .engine import (
    evaluate_programs, build_or_recalculate_plan,
    verify_achievement_ib, infer_achievement_topics, _infer_achievement_topics_explicit,
)
from .hitl_pipeline import evaluate_document_for_hitl, serialize_hitl_review, upsert_hitl_review
from .hybrid_search import VECTOR_DIM
from .public_http import PublicHTTP, SourceUnavailable, bounded_body, source_host
from .system_one import classify_achievement_with_jev, sanitize_for_external_ai, system_one_status
from .synthetic_vuz import (
    SYNTHETIC_VERSIONS, get_synthetic_version, set_synthetic_version, render_synthetic_html
)
from .agent import run_monitoring_agent, generate_soft_advice_llm, monitor_lock
from .config import DEMO_ADMIN_SECRET, DEMO_ENABLED, LLM_AVAILABLE, LLM_MODEL, PRODUCTION
from .directory import router as directory_router
from .request_security import RequestSecurity, client_ip, limits


logger = logging.getLogger(__name__)
quiz_advice_cache = {}
QUIZ_ADVICE_CACHE_MAX = 500


@asynccontextmanager
async def lifespan(_app: FastAPI):
    initialize_database()
    yield


app = FastAPI(
    title="Т-Навигация API",
    description="Навигатор образовательных и карьерных маршрутов",
    version="2.0.0",
    lifespan=lifespan,
    docs_url=None if PRODUCTION else "/docs",
    redoc_url=None if PRODUCTION else "/redoc",
    openapi_url=None if PRODUCTION else "/openapi.json",
)
app.include_router(directory_router)
app.add_middleware(RequestSecurity)


@app.exception_handler(InvalidSession)
async def invalid_session(_request: Request, error: InvalidSession):
    response = JSONResponse({"detail": error.detail}, status_code=401, headers={"Cache-Control": "no-store"})
    if error.cookie:
        response.delete_cookie(error.cookie, path="/", httponly=True, secure=PRODUCTION, samesite="strict")
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, _error: RequestValidationError):
    return JSONResponse({"detail": "Проверьте заполнение полей."}, status_code=422)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    if request.url.path.startswith(("/api/auth/", "/api/session", "/api/profiles", "/api/plans", "/api/presets/")):
        response.headers["Cache-Control"] = "no-store"
    if PRODUCTION:
        response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    return response


def require_demo():
    if not DEMO_ENABLED:
        raise HTTPException(status_code=404, detail="Стенд отключён")


def require_demo_admin(request: Request):
    require_demo()
    limits.check((("demo-admin", client_ip(request)), 20, 60))
    supplied = request.headers.get("X-Demo-Key", "")
    if not DEMO_ADMIN_SECRET or not compare_digest(supplied.encode(), DEMO_ADMIN_SECRET.encode()):
        raise HTTPException(403, "Требуется ключ администратора стенда")


def _serialize_profile(p: Profile) -> dict:
    return {
        "id": p.id,
        "user_id": p.user_id,
        "parent_user_id": p.parent_user_id,
        "label": p.label,
        "role": p.role,
        "grade": p.grade,
        "fgos_code": p.fgos_code,
        "fgos_name": p.fgos_name,
        "industry": normalize_industry(p.industry),
        "target_profession": p.target_profession,
        "goal_mode": p.goal_mode,
        "vuz_admission_track": p.vuz_admission_track,
        "city": p.city,
        "relocation_pref": p.relocation_pref or "home",
        "needs_dorm": bool(p.needs_dorm),
        "format_pref": p.format_pref,
        "gpa": p.gpa,
        "ege_subjects": p.ege_subjects or [],
        "mock_ege_score": p.mock_ege_score,
        "paid_internship_only": bool(p.paid_internship_only),
        "has_resume": bool(p.has_resume),
        "budget_rub": p.budget_rub,
        "hours_per_week": p.hours_per_week,
        "target_year": p.target_year,
        "interests": p.interests or [],
        "skills": p.skills or [],
        "quiz_answers": p.quiz_answers or [],
    }


def _serialize_plan(db: Session, plan: UserPlan) -> dict:
    checks = {c.program_id: c for c in db.query(ProgramSourceCheck).filter(ProgramSourceCheck.program_id.in_(plan.selected_program_ids or [])).all()}
    steps = (
        db.query(PlanStep)
        .filter(PlanStep.plan_id == plan.id)
        .order_by(PlanStep.order_index)
        .all()
    )
    sel_progs = (
        db.query(Program)
        .filter(Program.id.in_(plan.selected_program_ids or []))
        .all()
    )
    done_count = sum(1 for s in steps if s.status == "done")
    return {
        "id": plan.id,
        "profile_id": plan.profile_id,
        "selected_program_ids": plan.selected_program_ids or [],
        "selected_programs": [
            {
                "id": pr.id,
                "slug": pr.slug,
                "type": pr.type,
                "title": pr.title,
                "institution": pr.institution,
                "city": pr.city,
                "deadline_date": pr.deadline_date.isoformat(),
                "annual_cost_rub": pr.annual_cost_rub,
                "source_url": pr.source_url,
                "last_checked_at": (
                    checks[pr.id].rules_verified_at.isoformat() if pr.id in checks and checks[pr.id].rules_verified_at else
                    pr.last_checked_at.isoformat() if pr.is_synthetic and pr.last_checked_at else None
                ),
                "source_state": checks[pr.id].status if pr.id in checks else "unverified",
                "is_synthetic": pr.is_synthetic,
                "is_tbank_eco": pr.is_tbank_eco,
            }
            for pr in sel_progs
        ],
        "status": plan.status,
        "total_hours": plan.total_hours,
        "remaining_hours": plan.remaining_hours,
        "saved_hours": plan.saved_hours,
        "saved_percent": plan.saved_percent,
        "weeks_needed": plan.weeks_needed,
        "weeks_available": plan.weeks_available,
        "done_count": done_count,
        "total_steps": len(steps),
        "alert_title": plan.alert_title,
        "alert_message": plan.alert_message,
        "overload_options": plan.overload_options or [],
        "shared_topics": plan.shared_topics or [],
        "updated_at": plan.updated_at.isoformat() if plan.updated_at else None,
        "steps": [
            {
                "id": st.id,
                "topic_slug": st.topic_slug,
                "topic_title": st.topic_title,
                "action_title": st.action_title,
                "action_type": st.action_type,
                "deliverable": st.deliverable,
                "action_url": st.action_url,
                "is_tbank_eco": st.is_tbank_eco,
                "program_ids": st.program_ids or [],
                "program_titles": st.program_titles or [],
                "hours": st.hours,
                "week_number": st.week_number,
                "due_date": st.due_date.isoformat() if st.due_date else None,
                "status": st.status,
                "is_mandatory": st.is_mandatory,
                "is_shared": st.is_shared,
                "added_by_rule_change": st.added_by_rule_change,
                "covered_by_achievement": st.covered_by_achievement,
            }
            for st in steps
        ],
    }


def _serialize_achievement(a: Achievement) -> dict:
    return {
        "id": a.id,
        "profile_id": a.profile_id,
        "title": a.title,
        "kind": a.kind,
        "proof_url_or_code": a.proof_url_or_code,
        "verification_status": a.verification_status,
        "verification_details": a.verification_details,
        "covered_topic_slugs": a.covered_topic_slugs or [],
        "bonus_points": a.bonus_points,
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


def _active_plan(db: Session, profile_id: int) -> Optional[UserPlan]:
    return (
        db.query(UserPlan)
        .filter(UserPlan.profile_id == profile_id, UserPlan.archived_at.is_(None))
        .order_by(UserPlan.id.desc())
        .first()
    )


def _serialize_plan_history(db: Session, profile_id: int) -> list[dict]:
    archived = (
        db.query(UserPlan)
        .filter(UserPlan.profile_id == profile_id, UserPlan.archived_at.isnot(None))
        .order_by(UserPlan.archived_at.desc(), UserPlan.id.desc())
        .limit(10)
        .all()
    )
    items = []
    for pl in archived:
        steps = db.query(PlanStep).filter(PlanStep.plan_id == pl.id).all()
        progs = db.query(Program).filter(Program.id.in_(pl.selected_program_ids or [])).all()
        items.append({
            "id": pl.id,
            "archived_at": pl.archived_at.isoformat() if pl.archived_at else None,
            "done_count": sum(1 for s in steps if s.status == "done"),
            "total_steps": len(steps),
            "programs": [
                {"id": pr.id, "institution": pr.institution, "title": pr.title, "city": pr.city, "type": pr.type}
                for pr in progs
            ],
        })
    return items


# --- Health & Synthetic University HTML ---

@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/synthetic-vuz", response_class=HTMLResponse, dependencies=[Depends(require_demo)])
def synthetic_vuz_page(db: Session = Depends(get_db)):
    """Публичная HTML-страница тестового вуза «Сириус-Тех» для парсинга агентом."""
    return HTMLResponse(content=render_synthetic_html(get_synthetic_version(db)))


# --- Справочники и профориентационный тест ---

@app.get("/api/catalog/meta")
def catalog_meta(db: Session = Depends(get_db)):
    from .directory import russian_cities_base

    topics = db.query(Topic).all()
    all_cities, _, _ = russian_cities_base()
    top_cities = [c["name"] for c in all_cities[:120]] if all_cities else CITIES
    return {
        "demo_enabled": DEMO_ENABLED,
        "llm_available": LLM_AVAILABLE,
        "industries": INDUSTRIES,
        "quiz_questions": QUIZ_QUESTIONS,
        "quiz_interests": QUIZ_INTERESTS,
        "vuz_admission_tracks": VUZ_ADMISSION_TRACKS,
        "ege_subjects": EGE_SUBJECTS,
        "industry_ege_subjects": INDUSTRY_EGE_SUBJECTS,
        "skills_catalog": SKILLS_CATALOG,
        "fgos_specialties": FGOS_SPECIALTIES,
        "cities": top_cities,
        "cities_total": len(all_cities) or len(CITIES),
        "topics": [{"id": t.id, "slug": t.slug, "title": t.title, "category": t.category, "hours": t.base_hours} for t in topics],
    }


@app.post("/api/quiz/evaluate")
async def quiz_evaluate(req: QuizRequest, request: Request, db: Session = Depends(get_db)):
    if req.selected_interests:
        result = evaluate_adaptive_quiz(req.selected_interests, req.selected_options)
        cache_key = (req.role, tuple(req.selected_interests), tuple(req.selected_options))
    else:
        result = evaluate_quiz(req.answers)
        cache_key = (req.role, tuple(req.answers))
    if req.use_llm and LLM_AVAILABLE:
        user = get_optional_user(db, request)
        if not user or _guest(user) or _example(user):
            raise HTTPException(401, "Войдите, чтобы получить подсказку ИИ.")
        limits.check((("quiz-llm-ip", client_ip(request)), 12, 60), (("quiz-llm-user", user.id), 5, 60))
        cached = quiz_advice_cache.get(cache_key)
        if cached and cached[0] > monotonic():
            result["ai_tip"] = cached[1]
            return result
        started = monotonic()
        advice = await generate_soft_advice_llm(
            role=req.role,
            interests=result["detected_interests"],
            industry=result["recommendations"][0]["name"],
            programs=[r["name"] for r in result["recommendations"]],
        )
        if advice:
            if len(quiz_advice_cache) >= QUIZ_ADVICE_CACHE_MAX:
                # Кэш ограничен: выкидываем самые старые записи, чтобы процесс не рос бесконечно.
                expired = sorted(quiz_advice_cache, key=lambda k: quiz_advice_cache[k][0])[:len(quiz_advice_cache) // 2]
                for key in expired:
                    quiz_advice_cache.pop(key, None)
            quiz_advice_cache[cache_key] = (monotonic() + 1800, advice)
            result["ai_tip"] = advice
        logger.info("Quiz LLM finished in %.2fs (received advice=%s)", monotonic() - started, bool(advice))
    return result


# --- Авторизация и демо-пресеты «See it work» ---

TEMPLATE_EMAILS = {
    "spo_combo": "spo@tnavigation.ru",
    "school_it": "school@tnavigation.ru",
    "parent_view": "parent@tnavigation.ru",
}


def _example(user: User) -> bool:
    return user.email.endswith("@example.invalid")


def _guest(user: User) -> bool:
    return user.email.endswith("@guest.invalid")


def _user_json(user: User) -> dict:
    return {"id": user.id, "email": user.email, "display_name": user.display_name, "role": user.role}


def _profiles(db: Session, user: User, *, with_achievements=False) -> list:
    query = db.query(Profile)
    if with_achievements:
        query = query.options(selectinload(Profile.achievements))
    return query.filter(
        (Profile.user_id == user.id) | (Profile.parent_user_id == user.id)
    ).order_by(Profile.id).all()


def _owned_profile(db: Session, profile_id: int, user: Optional[User], *, write=False) -> Profile:
    if not user:
        raise HTTPException(401, "Войдите, чтобы открыть профиль.")
    prof = db.get(Profile, profile_id, with_for_update=write, populate_existing=write)
    if not prof or user.id not in (prof.user_id, prof.parent_user_id):
        raise HTTPException(status_code=404, detail="Профиль не найден")
    return prof


def _owned_plan(db: Session, plan_id: int, request: Request) -> tuple:
    user = get_optional_user(db, request)
    if not user:
        raise HTTPException(401, "Войдите, чтобы открыть план.")
    plan = db.get(UserPlan, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail="План не найден")
    profile = _owned_profile(db, plan.profile_id, user, write=True)
    db.refresh(plan)
    return plan, profile


def _new_visitor(db: Session, role: str, example: bool = False) -> User:
    domain = "example.invalid" if example else "guest.invalid"
    user = User(email=f"{uuid4().hex}@{domain}", password_hash="", display_name="Гость", role=role)
    db.add(user)
    db.flush()
    return user


@app.get("/api/session")
def api_session(request: Request, db: Session = Depends(get_db)):
    user = get_optional_user(db, request)
    if not user:
        return {"user": None, "profiles": [], "is_example": False}
    return {
        "user": None if _guest(user) else _user_json(user),
        "profiles": [_serialize_profile(p) for p in _profiles(db, user)],
        "is_example": _example(user),
    }


@app.post("/api/auth/register")
def auth_register(
    req: RegisterRequest, request: Request, response: Response, db: Session = Depends(get_db),
):
    email = req.email.lower().strip()
    limits.check((("register", client_ip(request)), 6, 600))
    if email.endswith(("@example.invalid", "@guest.invalid")) or email in TEMPLATE_EMAILS.values():
        raise HTTPException(status_code=400, detail="Выберите другой email")
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=400, detail="Пользователь с таким email уже существует")

    try:
        visitor = get_optional_user(db, request)
    except HTTPException:
        if req.guest_profile_id:
            raise
        visitor = None
    prof = None
    if req.guest_profile_id and visitor and _guest(visitor):
        prof = _owned_profile(db, req.guest_profile_id, visitor)
    user = visitor if prof else User()
    if prof:
        db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
    user.email = email
    user.password_hash = hash_password(req.password)
    user.display_name = req.display_name.strip() or "Пользователь"
    user.role = req.role
    db.add(user)
    try:
        db.flush()
        if not prof:
            prof = Profile(
                user_id=user.id,
                label="Ребёнок" if req.role == "parent" else "Мой маршрут",
                role=req.role,
                grade=None if req.role == "spo" else 9,
                goal_mode="combo" if req.role == "spo" else "college",
                gpa=None,
            )
            db.add(prof)
        token = create_session(db, user, request, response)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Пользователь с таким email уже существует")
    return {
        "token": token,
        "user": _user_json(user),
        "profile": _serialize_profile(prof),
        "profiles": [_serialize_profile(p) for p in _profiles(db, user)],
    }


@app.post("/api/auth/login")
def auth_login(req: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    email = req.email.lower().strip()
    ip = client_ip(request)
    fingerprint = sha256(email.encode()).digest()
    limits.check((("login-ip", ip), 30, 60), (("login-account", fingerprint), 8, 300))
    limits.check_login_delay(fingerprint)
    user = db.query(User).filter(User.email == email).first()
    stored_hash = user.password_hash if user and user.email not in TEMPLATE_EMAILS.values() else ""
    if not verify_password(req.password, stored_hash):
        limits.login_failed(fingerprint)
        logger.info("Login failed from %s", ip)
        raise HTTPException(status_code=401, detail="Неверный email или пароль")
    limits.login_succeeded(fingerprint)
    token = create_session(db, user, request, response)
    db.commit()
    return {
        "token": token,
        "user": _user_json(user),
        "profiles": [_serialize_profile(p) for p in _profiles(db, user)],
    }


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response, example_only: bool = False, db: Session = Depends(get_db)):
    revoke_session(db, request, response, cookie=EXAMPLE_COOKIE if example_only else None)
    db.commit()
    return {"status": "ok"}


@app.patch("/api/auth/me")
def update_account(req: AccountUpdateRequest, request: Request, db: Session = Depends(get_db)):
    """Обновление отображаемого имени и роли в личном кабинете авторизованного пользователя."""
    user = get_optional_user(db, request)
    if not user or _guest(user) or _example(user):
        raise HTTPException(401, "Войдите в аккаунт, чтобы изменить данные профиля.")
    if req.display_name is not None:
        cleaned = req.display_name.strip()
        if not cleaned:
            raise HTTPException(422, "Укажите имя.")
        user.display_name = cleaned
    if req.role is not None and req.role != user.role:
        user.role = req.role
        user_profs = _profiles(db, user)
        if user_profs:
            primary = user_profs[0]
            primary.role = req.role
            if req.role == "spo":
                primary.grade = None
                primary.goal_mode = "combo" if primary.goal_mode == "college" else primary.goal_mode
                primary.vuz_admission_track = None if primary.goal_mode == "internship" else (primary.vuz_admission_track or "vi_spo")
            elif req.role == "school":
                primary.grade = primary.grade or 9
                primary.fgos_code = None
                if primary.goal_mode in ("internship", "combo"):
                    primary.goal_mode = "college"
                primary.vuz_admission_track = "ege" if primary.goal_mode == "vuz" else None
            elif req.role == "parent":
                if not primary.label or primary.label == "Мой маршрут":
                    primary.label = "Ребёнок"
    db.commit()
    return {
        "user": _user_json(user),
        "profiles": [_serialize_profile(p) for p in _profiles(db, user)],
    }


@app.post("/api/presets/{preset_key}", dependencies=[Depends(require_demo)])
def load_preset(preset_key: str, request: Request, response: Response, db: Session = Depends(get_db)):
    """
    Быстрые пресеты «See it work» в 1 клик без регистрации:
    - spo_combo: Студент ИТ-колледжа 09.02.07 -> Сириус-Тех (Синтетический вуз) + Стажировка Т-Банк
    - school_it: Школьник 9 класс -> ИТ-колледж + курс Т-Образования
    - parent_view: Родитель -> 2 профиля детей с финансовым калькулятором
    """
    limits.check((("demo-preset", client_ip(request)), 20, 300))
    email = TEMPLATE_EMAILS.get(preset_key)
    template = db.query(User).filter(User.email == email).first() if email else None
    if not template:
        raise HTTPException(status_code=404, detail="Пример не найден")

    user = _new_visitor(db, template.role, example=True)
    profiles = []
    for original in _profiles(db, template, with_achievements=True):
        fields = _serialize_profile(original)
        fields.pop("id")
        fields.pop("updated_at", None)
        fields.pop("user_id", None)
        fields.pop("parent_user_id", None)
        prof = Profile(user_id=user.id, **fields)
        db.add(prof)
        db.flush()
        profiles.append(prof)
        for achievement in original.achievements:
            db.add(Achievement(
                profile_id=prof.id, title=achievement.title, kind=achievement.kind,
                proof_url_or_code=achievement.proof_url_or_code,
                verification_status=achievement.verification_status,
                verification_details=achievement.verification_details,
                covered_topic_slugs=achievement.covered_topic_slugs,
                bonus_points=achievement.bonus_points,
            ))
    db.flush()
    active_profile = profiles[0]

    if preset_key == "spo_combo":
        program_ids = [row.id for row in db.query(Program.id).filter(
            Program.slug.in_(["synthetic-sirius-tech", "tbank-intern-python"]),
        )]
        plan = build_or_recalculate_plan(db, active_profile, program_ids, commit=False)
        for step in plan.steps:
            if step.topic_slug in ("git_workflow", "math_vi"):
                step.status = "done"
        db.flush()
        plan = build_or_recalculate_plan(db, active_profile, program_ids, commit=False)
    else:
        ev = evaluate_programs(db, active_profile, include_rejected=False)
        plan = build_or_recalculate_plan(
            db, active_profile, [card["id"] for card in ev["recommended"][:2]], commit=False,
        )

    eval_res = evaluate_programs(db, active_profile, include_rejected=True)
    achs = db.query(Achievement).filter(Achievement.profile_id == active_profile.id).all()

    token = create_session(db, user, request, response, example=True)
    db.commit()
    return {
        "token": token,
        "user": {"id": user.id, "email": user.email, "display_name": user.display_name, "role": user.role},
        "profiles": [_serialize_profile(p) for p in profiles],
        "active_profile": _serialize_profile(active_profile),
        "evaluation": eval_res,
        "plan": _serialize_plan(db, plan),
        "achievements": [_serialize_achievement(a) for a in achs],
    }


# --- Профиль и подбор программ ---

@app.post("/api/profiles")
def upsert_profile(
    payload: ProfilePayload,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    user = get_optional_user(db, request)
    token = None
    if payload.id:
        prof = _owned_profile(db, payload.id, user, write=True)
    else:
        if not user or (_guest(user) and payload.role != user.role):
            user = _new_visitor(db, payload.role)
            token = create_session(db, user, request, response)
        if payload.role == "parent" and sum(p.role == "parent" for p in _profiles(db, user)) >= 2:
            raise HTTPException(status_code=400, detail="Можно добавить до двух профилей детей")
        prof = Profile(user_id=user.id)
        db.add(prof)

    for field in (
        "label", "role", "grade", "fgos_code", "fgos_name",
        "target_profession", "goal_mode", "vuz_admission_track", "city",
        "relocation_pref", "needs_dorm", "format_pref", "gpa",
        "ege_subjects", "mock_ege_score", "paid_internship_only", "has_resume",
        "budget_rub", "hours_per_week", "target_year", "interests", "skills", "quiz_answers"
    ):
        setattr(prof, field, getattr(payload, field))
    prof.industry = normalize_industry(payload.industry)
    if user and _guest(user) and payload.role != user.role:
        user.role = payload.role
    db.flush()
    evaluation = evaluate_programs(db, prof, include_rejected=True)
    plan = _active_plan(db, prof.id)
    if plan and plan.selected_program_ids:
        eligible = {entry["id"] for entry in evaluation["recommended"]}
        if set(plan.selected_program_ids) <= eligible:
            plan = build_or_recalculate_plan(db, prof, plan.selected_program_ids, commit=False)
        else:
            plan.status = "needs_review"
            plan.alert_title = "Проверьте цели после изменения анкеты"
            plan.alert_message = "Часть целей вышла за заданные условия. Выберите подходящие варианты, чтобы обновить план."
    db.commit()
    achs = db.query(Achievement).filter(Achievement.profile_id == prof.id).order_by(Achievement.id.desc()).all()
    return {
        "profile": _serialize_profile(prof),
        "profiles": [_serialize_profile(p) for p in _profiles(db, user)],
        "evaluation": evaluation,
        "plan": _serialize_plan(db, plan) if plan else None,
        "plan_history": _serialize_plan_history(db, prof.id),
        "achievements": [_serialize_achievement(a) for a in achs],
        "token": token,
    }


@app.get("/api/profiles/{profile_id}")
def get_profile_bundle(
    profile_id: int, request: Request, db: Session = Depends(get_db),
):
    prof = _owned_profile(db, profile_id, get_optional_user(db, request))
    eval_res = evaluate_programs(db, prof, include_rejected=True)
    plan = _active_plan(db, prof.id)
    achs = db.query(Achievement).filter(Achievement.profile_id == prof.id).order_by(Achievement.id.desc()).all()
    return {
        "profile": _serialize_profile(prof),
        "evaluation": eval_res,
        "plan": _serialize_plan(db, plan) if plan else None,
        "plan_history": _serialize_plan_history(db, prof.id),
        "achievements": [_serialize_achievement(a) for a in achs],
    }


@app.post("/api/profiles/{profile_id}/archive-plan")
def archive_active_plan(
    profile_id: int, request: Request, db: Session = Depends(get_db),
):
    """Переносит текущий план в историю («Я передумал / сменить цель»), сохраняя весь прогресс в архиве."""
    user = get_optional_user(db, request)
    prof = _owned_profile(db, profile_id, user, write=True)
    active = _active_plan(db, prof.id)
    if active:
        active.archived_at = utc_now()
        db.commit()
    achs = db.query(Achievement).filter(Achievement.profile_id == prof.id).order_by(Achievement.id.desc()).all()
    return {
        "profile": _serialize_profile(prof),
        "evaluation": evaluate_programs(db, prof, include_rejected=True),
        "plan": None,
        "plan_history": _serialize_plan_history(db, prof.id),
        "achievements": [_serialize_achievement(a) for a in achs],
    }


@app.post("/api/plans/{plan_id}/restore")
def restore_archived_plan(
    plan_id: int, request: Request, db: Session = Depends(get_db),
):
    """Возвращает план из истории в активные; прежний активный план сохраняется в историю."""
    plan, prof = _owned_plan(db, plan_id, request)
    current = _active_plan(db, prof.id)
    if current and current.id != plan.id:
        current.archived_at = utc_now()
    plan.archived_at = None
    db.commit()
    achs = db.query(Achievement).filter(Achievement.profile_id == prof.id).order_by(Achievement.id.desc()).all()
    return {
        "profile": _serialize_profile(prof),
        "evaluation": evaluate_programs(db, prof, include_rejected=True),
        "plan": _serialize_plan(db, plan),
        "plan_history": _serialize_plan_history(db, prof.id),
        "achievements": [_serialize_achievement(a) for a in achs],
    }


@app.post("/api/profiles/{profile_id}/share")
def share_profile(
    profile_id: int, request: Request, db: Session = Depends(get_db),
):
    user = get_optional_user(db, request)
    profile = _owned_profile(db, profile_id, user)
    if profile.role != "school" or _example(user):
        raise HTTPException(status_code=422, detail="Поделиться можно своей школьной подборкой")
    code = token_urlsafe(15)
    now = datetime.now()
    db.query(ProfileShare).filter((ProfileShare.expires_at <= now) | (ProfileShare.profile_id == profile_id)).delete()
    db.add(ProfileShare(code_hash=sha256(code.encode()).hexdigest(), profile_id=profile_id, expires_at=now + timedelta(hours=24)))
    db.commit()
    return {"code": code}


@app.post("/api/profile-import")
def import_profile(
    payload: ProfileImportRequest, request: Request, response: Response, db: Session = Depends(get_db),
):
    user = get_optional_user(db, request)
    if user and _example(user):
        raise HTTPException(status_code=422, detail="Закройте пример, чтобы добавить ребёнка")
    key = sha256(payload.code.strip().encode()).hexdigest()
    share = db.get(ProfileShare, key)
    original = db.get(Profile, share.profile_id) if share else None
    if not original or share.expires_at <= datetime.now():
        raise HTTPException(status_code=404, detail="Код недействителен или уже использован")
    token = None
    if not user:
        user = _new_visitor(db, "parent")
        token = create_session(db, user, request, response)
    if sum(p.role == "parent" for p in _profiles(db, user)) >= 2:
        raise HTTPException(status_code=400, detail="Можно добавить до двух профилей детей")
    if db.query(ProfileShare).filter(ProfileShare.code_hash == key).delete() != 1:
        raise HTTPException(status_code=404, detail="Код уже использован")
    prof = Profile(
        user_id=user.id, role="parent", label="Ребёнок",
        industry=normalize_industry(original.industry), grade=original.grade, city=original.city,
        target_year=original.target_year, goal_mode=original.goal_mode,
        vuz_admission_track=original.vuz_admission_track,
        relocation_pref=original.relocation_pref or "home",
        needs_dorm=bool(original.needs_dorm),
        budget_rub=original.budget_rub, hours_per_week=original.hours_per_week,
    )
    db.add(prof)
    db.flush()
    original_plan = _active_plan(db, original.id)
    if original_plan:
        allowed = {row["id"] for row in evaluate_programs(db, prof, include_rejected=False, include_directory=False)["recommended"]}
        registry_ids = {
            row[0] for row in db.query(Program.id).filter(
                Program.id.in_(original_plan.selected_program_ids or []),
                Program.status == "registry",
            )
        }
        programs = [program_id for program_id in original_plan.selected_program_ids if program_id in (allowed | registry_ids)]
        if programs:
            build_or_recalculate_plan(db, prof, programs, commit=False)
    db.commit()
    return {"profile": _serialize_profile(prof), "token": token}


@app.post("/api/programs/evaluate")
def api_evaluate_programs(payload: ProfilePayload, db: Session = Depends(get_db)):
    """Оценка и сравнение стратегий без регистрации."""
    temp_prof = Profile(
        id=None,
        role=payload.role,
        grade=payload.grade,
        fgos_code=payload.fgos_code,
        industry=normalize_industry(payload.industry),
        goal_mode=payload.goal_mode,
        vuz_admission_track=payload.vuz_admission_track,
        city=payload.city,
        relocation_pref=payload.relocation_pref,
        needs_dorm=payload.needs_dorm,
        format_pref=payload.format_pref,
        gpa=payload.gpa,
        ege_subjects=payload.ege_subjects,
        mock_ege_score=payload.mock_ege_score,
        paid_internship_only=payload.paid_internship_only,
        has_resume=payload.has_resume,
        budget_rub=payload.budget_rub,
        hours_per_week=payload.hours_per_week,
        target_year=payload.target_year,
        interests=payload.interests,
        skills=payload.skills,
    )
    return evaluate_programs(db, temp_prof, include_rejected=True)


# --- Построение и динамическая перестройка плана ---

@app.post("/api/plans/build")
def api_build_plan(
    req: PlanBuildRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    user = get_optional_user(db, request)
    token = None
    if req.profile_id:
        prof = _owned_profile(db, req.profile_id, user, write=True)
    elif req.profile:
        if not user:
            user = _new_visitor(db, req.profile.role)
            token = create_session(db, user, request, response)
        prof = Profile(
            user_id=user.id,
            **{**req.profile.model_dump(exclude={"id"}), "industry": normalize_industry(req.profile.industry)},
        )
        db.add(prof)
        db.flush()
    else:
        raise HTTPException(status_code=400, detail="Выберите профиль")

    from .directory import materialize_directory_program

    evaluation = evaluate_programs(db, prof, include_rejected=False, include_directory=False)
    eligible = {c["id"] for c in evaluation["recommended"]}
    curated_ids = list(dict.fromkeys(req.program_ids))
    if curated_ids and not set(curated_ids) <= eligible:
        raise HTTPException(status_code=422, detail="Выберите от одной до трёх подходящих целей")

    directory_ids = list(dict.fromkeys(d.strip() for d in req.directory_ids if d and d.strip()))
    if len(curated_ids) + len(directory_ids) > 3:
        raise HTTPException(status_code=422, detail="Для общего плана можно выбрать не более трёх целей")

    registry_ids = [materialize_directory_program(db, dir_id, prof).id for dir_id in directory_ids]
    ids = list(dict.fromkeys([*curated_ids, *registry_ids]))
    if not ids:
        ids = [c["id"] for c in evaluation["recommended"][:2]]
    if not ids:
        raise HTTPException(status_code=422, detail="Выберите от одной до трёх подходящих целей")

    plan = build_or_recalculate_plan(db, prof, ids, trigger_reason="goals_changed")
    return {
        "profile": _serialize_profile(prof),
        "plan": _serialize_plan(db, plan),
        "plan_history": _serialize_plan_history(db, prof.id),
        "token": token,
    }


@app.patch("/api/plans/{plan_id}/hours")
def api_update_plan_hours(
    plan_id: int, req: HoursUpdateRequest, request: Request, db: Session = Depends(get_db),
):
    plan, prof = _owned_plan(db, plan_id, request)
    prof.hours_per_week = req.hours_per_week
    db.flush()
    updated = build_or_recalculate_plan(
        db, prof, plan.selected_program_ids or [], trigger_reason="hours_changed"
    )
    return {
        "profile": _serialize_profile(prof),
        "plan": _serialize_plan(db, updated),
        "evaluation": evaluate_programs(db, prof, include_rejected=True),
    }


@app.patch("/api/plans/{plan_id}/steps/{step_id}")
def api_toggle_step(
    plan_id: int, step_id: int, req: StepToggleRequest, request: Request, db: Session = Depends(get_db),
):
    plan, prof = _owned_plan(db, plan_id, request)
    step = db.query(PlanStep).filter(PlanStep.id == step_id, PlanStep.plan_id == plan_id).first()
    if not step:
        raise HTTPException(status_code=404, detail="Шаг не найден")
    if step.covered_by_achievement:
        raise HTTPException(status_code=422, detail="Шаг зачтён подтверждённым достижением")
    step.status = req.status
    db.flush()
    updated = build_or_recalculate_plan(db, prof, plan.selected_program_ids or [])
    return {"plan": _serialize_plan(db, updated)}


# --- Портфолио достижений и ИБ-верификация ---

@app.post("/api/profiles/{profile_id}/achievements")
async def api_add_achievement(
    profile_id: int,
    req: AchievementCreateRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    user = get_optional_user(db, request)
    prof_read = _owned_profile(db, profile_id, user)

    ib_res = await verify_achievement_ib(
        req.kind,
        req.proof_url_or_code,
        req.covered_topic_slugs,
        title=req.title,
        industry=prof_read.industry,
        user_name=(user.display_name if user else ""),
    )
    prof = _owned_profile(db, profile_id, user, write=True)
    ach = Achievement(
        profile_id=prof.id,
        title=req.title.strip(),
        kind=req.kind,
        proof_url_or_code=req.proof_url_or_code.strip(),
        verification_status=ib_res["status"],
        verification_details=ib_res["details"],
        covered_topic_slugs=ib_res["covered_topics"],
        bonus_points=ib_res["bonus_points"],
    )
    db.add(ach)
    db.flush()

    # Автоматическая перестройка плана: закрываем освоенные темы сразу после добавления диплома, сертификата или GitHub
    plan_data = None
    plan = _active_plan(db, prof.id)
    credits_plan = ach.verification_status == "verified" or (
        ach.verification_status == "pending"
        and ach.kind in ("olympiad", "certificate")
        and bool(ach.covered_topic_slugs)
    )
    if plan and credits_plan:
        updated = build_or_recalculate_plan(
            db, prof, plan.selected_program_ids or [], trigger_reason="achievement_added", commit=False
        )
        plan_data = _serialize_plan(db, updated)
    elif plan:
        plan_data = _serialize_plan(db, plan)

    db.commit()
    return {
        "achievement": _serialize_achievement(ach),
        "plan": plan_data,
        "evaluation": evaluate_programs(db, prof, include_rejected=True),
    }


@app.post("/api/achievements/{ach_id}/demo-verify", dependencies=[Depends(require_demo)])
def api_demo_verify_achievement(
    ach_id: int, request: Request, db: Session = Depends(get_db),
):
    """Демо-кнопка симуляции подтверждения диплома от реестра РСОШ/ГИР."""
    limits.check((("demo-verify", client_ip(request)), 20, 60))
    ach = db.query(Achievement).filter(Achievement.id == ach_id).first()
    user = get_optional_user(db, request)
    if not ach or not user or not _example(user):
        raise HTTPException(status_code=404, detail="Достижение не найдено")
    prof = _owned_profile(db, ach.profile_id, user, write=True)
    db.refresh(ach)
    if ach.kind != "olympiad" or ach.verification_status != "pending":
        raise HTTPException(status_code=422, detail="Выберите диплом, ожидающий подтверждения")
    ach.verification_status = "verified"
    ach.verification_details = "Подтверждено сверкой с реестром РСОШ/ГИР (демо-симуляция). Льгота +10 баллов активирована."
    ach.bonus_points = max(ach.bonus_points or 0, 10)
    if not ach.covered_topic_slugs:
        ach.covered_topic_slugs = infer_achievement_topics(ach.title, ach.kind, prof.industry) or ["algorithms"]
    db.flush()

    plan = _active_plan(db, prof.id)
    plan_data = None
    if plan:
        updated = build_or_recalculate_plan(
            db, prof, plan.selected_program_ids or [], trigger_reason="achievement_added", commit=False
        )
        plan_data = _serialize_plan(db, updated)

    db.commit()
    return {"achievement": _serialize_achievement(ach), "plan": plan_data}


# --- Демо-стенд защиты: Синтетический вуз + ИИ-агент + Бенчмарк метрик ---

@app.get("/api/demo/synthetic-vuz", dependencies=[Depends(require_demo)])
def api_get_synthetic_status(db: Session = Depends(get_db)):
    prog = db.query(Program).filter(Program.slug == "synthetic-sirius-tech").first()
    snaps = []
    if prog:
        snaps = (
            db.query(RuleSnapshot)
            .filter(RuleSnapshot.program_id == prog.id)
            .order_by(RuleSnapshot.id.desc())
            .limit(8)
            .all()
        )
    return {
        "current_version": get_synthetic_version(db),
        "versions": [
            {"version": k, "label": v["label"], "deadline_date": v["deadline_date"], "min_exam_score": v["min_exam_score"], "announcement": v["announcement"]}
            for k, v in SYNTHETIC_VERSIONS.items()
        ],
        "source_url": "/synthetic-vuz",
        "llm_model": LLM_MODEL if LLM_AVAILABLE else None,
        "snapshots": [
            {
                "id": s.id,
                "checked_at": s.checked_at.isoformat(),
                "rules_hash": s.rules_hash,
                "diff_summary": s.diff_summary,
                "parser_mode": s.parser_mode,
                "extracted_json": s.extracted_json,
            }
            for s in snaps
        ],
    }


@app.post("/api/demo/synthetic-vuz", dependencies=[Depends(require_demo_admin)])
async def api_switch_synthetic_vuz(req: SyntheticVuzSwitchRequest, db: Session = Depends(get_db)):
    async with monitor_lock:
        with database_lock("monitor", 202) as acquired:
            if not acquired:
                raise HTTPException(409, "Мониторинг уже выполняется.")
            spec = set_synthetic_version(db, req.version)
            db.commit()
    return {"status": "updated", "current_version": req.version, "spec": spec}


@app.post("/api/agent/check", dependencies=[Depends(require_demo_admin)])
async def api_run_agent(req: AgentCheckRequest, db: Session = Depends(get_db)):
    async with monitor_lock:
        with database_lock("monitor", 202) as acquired:
            if not acquired:
                raise HTTPException(409, "Мониторинг уже выполняется.")
            return await run_monitoring_agent(db, program_ids=req.program_ids, use_llm=req.use_llm and LLM_AVAILABLE)


@app.post("/api/metrics/benchmark", dependencies=[Depends(require_demo_admin)])
async def api_metrics_benchmark():
    return await benchmark()


# --- System One (TypeSafe AI Jev), Гибридный поиск и Human-in-the-Loop (HITL) для PDF-правил ---

def _require_registered_or_admin(db: Session, request: Request) -> str:
    """Возвращает имя модератора (без email/ПДн); запрещает анонимные и гостевые сессии."""
    supplied = request.headers.get("X-Demo-Key", "")
    if DEMO_ENABLED and DEMO_ADMIN_SECRET and compare_digest(supplied.encode(), DEMO_ADMIN_SECRET.encode()):
        return "Куратор стенда"
    user = get_optional_user(db, request)
    if not user:
        raise HTTPException(status_code=401, detail="Войдите в аккаунт для загрузки и модерации PDF-правил.")
    if _guest(user) or _example(user):
        raise HTTPException(status_code=403, detail="Загрузка и модерация PDF доступны зарегистрированным пользователям.")
    return (user.display_name or "Куратор")[:80]


def _hitl_counts(db: Session) -> dict:
    rows = db.query(AdmissionPdfReview.status).all()
    counts = {"pending_review": 0, "auto_verified": 0, "approved": 0, "rejected": 0, "total": len(rows)}
    for (st,) in rows:
        if st in counts:
            counts[st] += 1
    return counts


@app.get("/api/ai/status")
def api_ai_status(db: Session = Depends(get_db)):
    return {
        "system_one": system_one_status(),
        "hybrid_search": {
            "engine": "Okapi BM25 + Dense Semantic Embeddings + RRF (k=60)",
            "vector_dim": VECTOR_DIM,
            "bm25_k1": 1.5,
            "bm25_b": 0.75,
        },
        "hitl": _hitl_counts(db),
    }


@app.post("/api/ai/classify-achievement")
async def api_classify_achievement(
    req: AchievementClassifyRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Классифицирует обезличенное название диплома/сертификата: детерминированные правила + Jev (System One)."""
    limits.check((("classify-ach", client_ip(request)), 20, 60))
    user = get_optional_user(db, request)
    user_name = user.display_name if user else ""
    _, pii_redacted = sanitize_for_external_ai(req.title, user_name=user_name)
    explicit = _infer_achievement_topics_explicit(req.title, req.kind)
    fallback = infer_achievement_topics(req.title, req.kind, req.industry)

    jev = await classify_achievement_with_jev(
        req.title,
        kind=req.kind,
        industry=req.industry,
        user_name=user_name,
    )
    source = "deterministic"
    topics = list(fallback)
    if jev and jev.get("topics"):
        if not explicit:
            topics = list(jev["topics"])
            if req.kind == "olympiad" and "olymp_practice" not in topics and len(topics) < 3:
                if any(s in topics for s in ("informatics_oge_ege", "algorithms", "math_vi", "physics_engineering")):
                    topics.append("olymp_practice")
            source = "jev_system_one"
        else:
            topics = list(explicit)
            for slug in jev["topics"]:
                if slug not in topics and jev.get("primary_confidence", 0.0) >= 0.75 and len(topics) < 3:
                    topics.append(slug)
            source = "deterministic+jev"

    return {
        "topics": topics[:3],
        "explicit_topics": explicit,
        "source": source,
        "pii_redacted": pii_redacted or bool(jev and jev.get("pii_redacted")),
        "jev": jev,
    }


@app.get("/api/hitl/reviews")
def api_list_hitl_reviews(
    status: Optional[str] = None,
    db: Session = Depends(get_db),
):
    query = db.query(AdmissionPdfReview)
    if status in {"pending_review", "auto_verified", "approved", "rejected"}:
        query = query.filter(AdmissionPdfReview.status == status)
    rows = query.order_by(AdmissionPdfReview.id.desc()).limit(60).all()
    return {
        "items": [serialize_hitl_review(row) for row in rows],
        "counts": _hitl_counts(db),
        "system_one": system_one_status(),
    }


@app.post("/api/hitl/ingest-pdf")
async def api_ingest_hitl_pdf(
    request: Request,
    institution_title: str = "Учебное заведение",
    document_title: str = "Правила приёма (PDF)",
    kind: str = "university",
    source_url: str = "",
    db: Session = Depends(get_db),
):
    """Загружает PDF-файл правил приёма (до 5 МБ), разбирает постранично с цитатами и прогоняет через Jev HITL."""
    _require_registered_or_admin(db, request)
    limits.check((("hitl-ingest", client_ip(request)), 10, 60))
    body = await request.body()
    if not body or not body.startswith(b"%PDF-"):
        raise HTTPException(status_code=422, detail="Загрузите корректный PDF-файл (заголовок %PDF-).")
    if len(body) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Размер PDF не должен превышать 5 МБ.")
    clean_kind = kind if kind in ("university", "college") else "university"
    evaluation = await evaluate_document_for_hitl(
        body=body,
        institution_title=institution_title.strip()[:240] or "Учебное заведение",
        document_title=document_title.strip()[:260] or "Правила приёма (PDF)",
        source_url=source_url.strip()[:500],
        kind=clean_kind,
    )
    row = upsert_hitl_review(db, evaluation)
    db.commit()
    return {"review": serialize_hitl_review(row), "counts": _hitl_counts(db)}


@app.post("/api/hitl/analyze")
async def api_analyze_hitl_document(
    req: HitlAnalyzeRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Разбирает текст документа правил приёма или публичный URL PDF (строго через SSRF-границу PublicHTTP)."""
    _require_registered_or_admin(db, request)
    limits.check((("hitl-analyze", client_ip(request)), 10, 60))

    pdf_bytes: Optional[bytes] = None
    doc_text: Optional[str] = req.text.strip() or None
    if not doc_text and req.source_url.strip():
        url = req.source_url.strip()
        host = source_host(url)
        if not host:
            raise HTTPException(status_code=422, detail="Укажите корректный публичный HTTPS-адрес документа.")
        scope = {host, host.removeprefix("www.")} if host.startswith("www.") else {host}
        try:
            async with PublicHTTP(user_agent="T-Navigation-HITL/2.0") as client:
                async with client.stream(url, scope) as response:
                    response.raise_for_status()
                    raw = await bounded_body(response, 5 * 1024 * 1024)
            if raw.startswith(b"%PDF"):
                pdf_bytes = raw
            else:
                from bs4 import BeautifulSoup
                soup = BeautifulSoup(raw.decode("utf-8", "replace"), "html.parser")
                for tag in soup.select("script, style, nav, footer, header, noscript"):
                    tag.decompose()
                doc_text = "\n".join(ln.strip() for ln in soup.get_text("\n").splitlines() if ln.strip())[:45000]
        except (SourceUnavailable, Exception) as exc:
            logger.info("HITL URL fetch unavailable (%s)", type(exc).__name__)
            raise HTTPException(status_code=422, detail="Не удалось безопасно загрузить документ по указанной ссылке.")

    evaluation = await evaluate_document_for_hitl(
        body=pdf_bytes,
        text=doc_text,
        institution_title=req.institution_title.strip(),
        document_title=req.document_title.strip(),
        source_url=req.source_url.strip(),
        kind=req.kind,
    )
    row = upsert_hitl_review(db, evaluation)
    db.commit()
    return {"review": serialize_hitl_review(row), "counts": _hitl_counts(db)}


@app.post("/api/hitl/reviews/{review_id}/decision")
def api_hitl_decision(
    review_id: int,
    req: HitlDecisionRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    """Сохраняет решение модератора по PDF-документу в очереди Human-in-the-Loop."""
    reviewer = _require_registered_or_admin(db, request)
    limits.check((("hitl-decision", client_ip(request)), 30, 60))
    row = db.query(AdmissionPdfReview).filter(AdmissionPdfReview.id == review_id).first()
    if not row:
        raise HTTPException(status_code=404, detail="Документ не найден в очереди модерации.")
    row.status = req.decision
    row.reviewed_by = reviewer
    row.review_note = req.note.strip() or None
    row.reviewed_at = utc_now()
    db.commit()
    return {"review": serialize_hitl_review(row), "counts": _hitl_counts(db)}
