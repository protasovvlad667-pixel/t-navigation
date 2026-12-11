from datetime import UTC, datetime
from sqlalchemy import (
    Column, Integer, String, Float, Boolean, DateTime, Date, Text, ForeignKey, Index, JSON, Table
)
from sqlalchemy.orm import relationship
from .database import Base


def utc_now():
    return datetime.now(UTC).replace(tzinfo=None)


plan_programs = Table(
    "plan_programs", Base.metadata,
    Column("plan_id", ForeignKey("user_plans.id", ondelete="CASCADE"), primary_key=True),
    Column("program_id", ForeignKey("programs.id", ondelete="CASCADE"), primary_key=True),
    Index("ix_plan_programs_program_id", "program_id"),
)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(255), unique=True, index=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    display_name = Column(String(120), nullable=False, default="Друг")
    role = Column(String(32), nullable=False, default="school")  # school | spo | parent
    created_at = Column(DateTime, default=utc_now)

    profiles = relationship("Profile", back_populates="user", foreign_keys="Profile.user_id")


class DemoState(Base):
    __tablename__ = "demo_state"

    key = Column(String(32), primary_key=True)
    value = Column(String(32), nullable=False)


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    digest = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    role = Column(String(32), nullable=False)
    expires_at = Column(DateTime, nullable=False, index=True)


class Profile(Base):
    __tablename__ = "profiles"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    parent_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    label = Column(String(120), nullable=False, default="Основной профиль")
    role = Column(String(32), nullable=False, default="school")  # school | spo | parent
    grade = Column(Integer, nullable=True)  # 5..11 for schoolkids
    fgos_code = Column(String(32), nullable=True)  # e.g. 09.02.07
    fgos_name = Column(String(200), nullable=True)
    industry = Column(String(120), nullable=False, default="Информационные технологии и разработка")
    target_profession = Column(String(120), nullable=True)
    goal_mode = Column(String(32), nullable=False, default="college")  # college | vuz | internship | combo
    vuz_admission_track = Column(String(32), nullable=True)  # ege | olympiad | vi_spo | target | quota_grant | combo
    city = Column(String(120), nullable=False, default="Москва")
    relocation_pref = Column(String(24), nullable=False, default="home")  # home | relocate | online
    needs_dorm = Column(Boolean, nullable=False, default=False)
    format_pref = Column(String(64), nullable=False, default="Любой")
    gpa = Column(Float, nullable=True)  # 3.0..5.0
    ege_subjects = Column(JSON, nullable=False, default=list)  # list[str]
    mock_ege_score = Column(Integer, nullable=True)  # 0..310
    paid_internship_only = Column(Boolean, nullable=False, default=False)
    has_resume = Column(Boolean, nullable=False, default=False)
    budget_rub = Column(Integer, nullable=False, default=0)  # 0 = только бюджет/бесплатно
    hours_per_week = Column(Integer, nullable=False, default=5)
    target_year = Column(Integer, nullable=False, default=2027)
    interests = Column(JSON, nullable=False, default=list)  # list[str]
    skills = Column(JSON, nullable=False, default=list)  # list[str]
    quiz_answers = Column(JSON, nullable=False, default=list)  # list[int]
    updated_at = Column(DateTime, default=utc_now, onupdate=utc_now)

    user = relationship("User", back_populates="profiles", foreign_keys=[user_id])
    achievements = relationship("Achievement", back_populates="profile", cascade="all, delete-orphan")
    plans = relationship("UserPlan", back_populates="profile", cascade="all, delete-orphan")


class Topic(Base):
    __tablename__ = "topics"

    id = Column(Integer, primary_key=True, index=True)
    slug = Column(String(80), unique=True, index=True, nullable=False)
    title = Column(String(160), nullable=False)
    category = Column(String(80), nullable=False, default="ИТ и связь")
    base_hours = Column(Integer, nullable=False, default=8)
    description = Column(Text, nullable=False, default="")

    actions = relationship("ActionTemplate", back_populates="topic")


class Program(Base):
    __tablename__ = "programs"

    id = Column(Integer, primary_key=True, index=True)
    slug = Column(String(100), unique=True, index=True, nullable=False)
    type = Column(String(32), nullable=False)  # college | vuz_vi | vuz_ege | internship | course | olympiad
    title = Column(String(220), nullable=False)
    institution = Column(String(200), nullable=False)
    industry = Column(String(120), nullable=False, default="ИТ и связь")
    city = Column(String(120), nullable=False, default="Москва")
    format = Column(String(64), nullable=False, default="Очно")
    allowed_roles = Column(JSON, nullable=False, default=list)  # ["school", "spo"]
    allowed_fgos = Column(JSON, nullable=False, default=list)  # ["09.02.07", ...]
    min_grade = Column(Integer, nullable=True)
    max_grade = Column(Integer, nullable=True)
    min_gpa = Column(Float, nullable=True)
    min_exam_score = Column(Integer, nullable=True)
    annual_cost_rub = Column(Integer, nullable=False, default=0)
    living_cost_10m_rub = Column(Integer, nullable=False, default=0)
    budget_places = Column(Integer, nullable=False, default=0)
    deadline_date = Column(Date, nullable=False)
    benefit_note = Column(Text, nullable=False, default="")
    summary = Column(Text, nullable=False, default="")
    source_url = Column(String(500), nullable=False, default="")
    last_checked_at = Column(DateTime, default=utc_now)
    rules_hash = Column(String(64), nullable=False, default="")
    is_synthetic = Column(Boolean, default=False)
    is_partner = Column(Boolean, default=False)
    is_tbank_eco = Column(Boolean, default=False)
    status = Column(String(32), default="active")  # active | paused

    requirements = relationship("ProgramRequirement", back_populates="program", cascade="all, delete-orphan")
    snapshots = relationship("RuleSnapshot", back_populates="program", cascade="all, delete-orphan")


class ProgramRequirement(Base):
    __tablename__ = "program_requirements"

    id = Column(Integer, primary_key=True, index=True)
    program_id = Column(Integer, ForeignKey("programs.id"), nullable=False, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    is_mandatory = Column(Boolean, default=True)
    required_hours = Column(Integer, nullable=False, default=8)
    note = Column(String(255), nullable=False, default="")

    program = relationship("Program", back_populates="requirements")
    topic = relationship("Topic")


class ActionTemplate(Base):
    __tablename__ = "action_templates"

    id = Column(Integer, primary_key=True, index=True)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False, index=True)
    title = Column(String(220), nullable=False)
    action_type = Column(String(32), nullable=False, default="mini_project")  # mini_project | t_edu_course | practice | admin_step
    hours = Column(Integer, nullable=False, default=4)
    deliverable = Column(Text, nullable=False, default="")
    url = Column(String(500), nullable=False, default="")
    is_tbank_eco = Column(Boolean, default=False)

    topic = relationship("Topic", back_populates="actions")


class RuleSnapshot(Base):
    __tablename__ = "rule_snapshots"

    id = Column(Integer, primary_key=True, index=True)
    program_id = Column(Integer, ForeignKey("programs.id"), nullable=False, index=True)
    checked_at = Column(DateTime, default=utc_now)
    rules_hash = Column(String(64), nullable=False)
    extracted_json = Column(JSON, nullable=False, default=dict)
    diff_summary = Column(Text, nullable=False, default="Первичная фиксация правил")
    parser_mode = Column(String(32), nullable=False, default="seed")  # llm | fallback | seed

    program = relationship("Program", back_populates="snapshots")


class Achievement(Base):
    __tablename__ = "achievements"

    id = Column(Integer, primary_key=True, index=True)
    profile_id = Column(Integer, ForeignKey("profiles.id"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    kind = Column(String(32), nullable=False, default="github")  # github | olympiad | certificate
    proof_url_or_code = Column(String(500), nullable=False, default="")
    verification_status = Column(String(32), nullable=False, default="pending")  # verified | pending | rejected
    verification_details = Column(Text, nullable=False, default="")
    covered_topic_slugs = Column(JSON, nullable=False, default=list)
    bonus_points = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=utc_now)

    profile = relationship("Profile", back_populates="achievements")


class UserPlan(Base):
    __tablename__ = "user_plans"

    id = Column(Integer, primary_key=True, index=True)
    profile_id = Column(Integer, ForeignKey("profiles.id"), nullable=False, index=True)
    selected_program_ids = Column(JSON, nullable=False, default=list)
    status = Column(String(32), nullable=False, default="ok")  # ok | overload | needs_review
    total_hours = Column(Integer, nullable=False, default=0)
    remaining_hours = Column(Integer, nullable=False, default=0)
    saved_hours = Column(Integer, nullable=False, default=0)
    saved_percent = Column(Integer, nullable=False, default=0)
    weeks_needed = Column(Integer, nullable=False, default=0)
    weeks_available = Column(Integer, nullable=False, default=0)
    alert_title = Column(String(220), nullable=True)
    alert_message = Column(Text, nullable=True)
    overload_options = Column(JSON, nullable=False, default=list)
    shared_topics = Column(JSON, nullable=False, default=list)
    archived_at = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, default=utc_now, onupdate=utc_now)

    profile = relationship("Profile", back_populates="plans")
    programs = relationship("Program", secondary=plan_programs)
    steps = relationship("PlanStep", back_populates="plan", cascade="all, delete-orphan", order_by="PlanStep.order_index")


class PlanStep(Base):
    __tablename__ = "plan_steps"

    id = Column(Integer, primary_key=True, index=True)
    plan_id = Column(Integer, ForeignKey("user_plans.id"), nullable=False, index=True)
    order_index = Column(Integer, nullable=False, default=0)
    topic_id = Column(Integer, ForeignKey("topics.id"), nullable=False)
    topic_slug = Column(String(80), nullable=False)
    topic_title = Column(String(160), nullable=False)
    action_title = Column(String(220), nullable=False)
    action_type = Column(String(32), nullable=False, default="mini_project")
    deliverable = Column(Text, nullable=False, default="")
    action_url = Column(String(500), nullable=False, default="")
    is_tbank_eco = Column(Boolean, default=False)
    program_ids = Column(JSON, nullable=False, default=list)
    program_titles = Column(JSON, nullable=False, default=list)
    hours = Column(Integer, nullable=False, default=4)
    week_number = Column(Integer, nullable=False, default=1)
    due_date = Column(Date, nullable=True)
    status = Column(String(32), nullable=False, default="todo")  # todo | done | deferred
    is_mandatory = Column(Boolean, default=True)
    is_shared = Column(Boolean, default=False)
    added_by_rule_change = Column(Boolean, default=False)
    covered_by_achievement = Column(String(200), nullable=True)

    plan = relationship("UserPlan", back_populates="steps")


class ProgramSourceCheck(Base):
    __tablename__ = "program_source_checks"

    program_id = Column(Integer, ForeignKey("programs.id"), primary_key=True)
    attempted_at = Column(DateTime, nullable=False)
    content_hash = Column(String(64), nullable=True)
    status = Column(String(32), nullable=False)
    changed_at = Column(DateTime, nullable=True)
    rules_verified_at = Column(DateTime, nullable=True)


class DirectoryEntry(Base):
    __tablename__ = "directory_entries"

    id = Column(String(160), primary_key=True)
    payload = Column(JSON, nullable=False)


class DirectorySync(Base):
    __tablename__ = "directory_sync"

    id = Column(String(40), primary_key=True)
    status = Column(String(24), nullable=False, default="pending")
    attempted_at = Column(DateTime, nullable=True)
    succeeded_at = Column(DateTime, nullable=True)


class ProfileShare(Base):
    __tablename__ = "profile_shares"

    code_hash = Column(String(64), primary_key=True)
    profile_id = Column(Integer, ForeignKey("profiles.id"), nullable=False)
    expires_at = Column(DateTime, nullable=False)


class MetroSourceCheck(Base):
    __tablename__ = "metro_source_checks"

    source_id = Column(String(96), primary_key=True)
    state = Column(String(24), nullable=False, default="queued")
    attempted_at = Column(DateTime, nullable=True)
    observed_at = Column(DateTime, nullable=True)
    next_check_at = Column(DateTime, nullable=True, index=True)
    fingerprint = Column(String(64), nullable=True)
    pages = Column(JSON, nullable=False, default=list)
    changes = Column(JSON, nullable=False, default=list)


class MetroSourceIssue(Base):
    __tablename__ = "metro_source_issues"

    source_id = Column(String(96), primary_key=True)
    details = Column(JSON, nullable=False, default=list)


class AdmissionPdfReview(Base):
    """Очередь Human-in-the-Loop (HITL) для сложных PDF-документов правил приёма."""

    __tablename__ = "admission_pdf_reviews"

    id = Column(Integer, primary_key=True, index=True)
    source_id = Column(String(96), nullable=True, index=True)
    institution_title = Column(String(240), nullable=False, default="Учебное заведение")
    document_title = Column(String(260), nullable=False, default="Правила приёма (PDF)")
    source_url = Column(String(500), nullable=False, default="")
    kind = Column(String(24), nullable=False, default="university")  # university | college
    content_sha256 = Column(String(64), nullable=False, index=True)
    status = Column(String(24), nullable=False, default="pending_review", index=True)  # pending_review | auto_verified | approved | rejected
    parser_mode = Column(String(32), nullable=False, default="pdf_deterministic")
    pages_count = Column(Integer, nullable=False, default=0)
    chars_per_page = Column(Integer, nullable=False, default=0)
    confidence = Column(Float, nullable=False, default=0.0)
    jev_assessment = Column(JSON, nullable=False, default=dict)
    extracted_facts = Column(JSON, nullable=False, default=list)
    extracted_programs = Column(JSON, nullable=False, default=list)
    review_reason = Column(Text, nullable=False, default="")
    reviewed_by = Column(String(120), nullable=True)
    review_note = Column(Text, nullable=True)
    reviewed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)
