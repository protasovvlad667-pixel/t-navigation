from typing import List, Literal, Optional, Annotated
from pydantic import BaseModel, Field, model_validator


PositiveId = Annotated[int, Field(gt=0, le=2_147_483_647)]
ShortText = Annotated[str, Field(min_length=1, max_length=120)]
TopicSlug = Annotated[str, Field(min_length=1, max_length=80)]
VuzAdmissionTrack = Literal["ege", "olympiad", "vi_spo", "target", "quota_grant", "combo"]
RelocationPref = Literal["home", "relocate", "online"]


class RegisterRequest(BaseModel):
    email: str = Field(max_length=255, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(min_length=8, max_length=128)
    display_name: str = Field(default="Пользователь", max_length=60)
    guest_profile_id: Optional[PositiveId] = None
    role: Literal["school", "spo", "parent"] = "school"


class LoginRequest(BaseModel):
    email: str = Field(max_length=255, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
    password: str = Field(max_length=128)


class AccountUpdateRequest(BaseModel):
    display_name: Optional[str] = Field(default=None, min_length=1, max_length=60)
    role: Optional[Literal["school", "spo", "parent"]] = None


class ProfilePayload(BaseModel):
    id: Optional[PositiveId] = None
    label: str = Field(default="Основной профиль", max_length=120)
    role: Literal["school", "spo", "parent"] = "school"
    grade: Optional[int] = Field(default=9, ge=7, le=11)
    fgos_code: Optional[str] = Field(default=None, max_length=32)
    fgos_name: Optional[str] = Field(default=None, max_length=200)
    industry: str = Field(default="Информационные технологии и разработка", max_length=120)
    target_profession: Optional[str] = Field(default=None, max_length=160)
    goal_mode: Literal["college", "vuz", "internship", "combo"] = "college"
    vuz_admission_track: Optional[VuzAdmissionTrack] = None
    city: str = Field(default="Москва", max_length=120)
    relocation_pref: RelocationPref = "home"
    needs_dorm: bool = False
    format_pref: str = Field(default="Любой", max_length=64)
    gpa: Optional[float] = Field(default=None, ge=2, le=5)
    ege_subjects: List[ShortText] = Field(default_factory=list, max_length=12)
    mock_ege_score: Optional[int] = Field(default=None, ge=0, le=310)
    paid_internship_only: bool = False
    has_resume: bool = False
    budget_rub: int = Field(default=0, ge=0, le=100_000_000)
    hours_per_week: int = Field(default=5, ge=1, le=25)
    target_year: int = Field(default=2027, ge=2026, le=2100)
    interests: List[ShortText] = Field(default_factory=list, max_length=40)
    skills: List[ShortText] = Field(default_factory=list, max_length=40)
    quiz_answers: List[Annotated[int, Field(ge=0, le=10)]] = Field(default_factory=list, max_length=6)


class PlanBuildRequest(BaseModel):
    profile_id: Optional[PositiveId] = None
    profile: Optional[ProfilePayload] = None
    program_ids: List[PositiveId] = Field(default_factory=list, max_length=3)
    directory_ids: List[ShortText] = Field(default_factory=list, max_length=3)
    trigger_reason: Optional[str] = Field(default=None, max_length=120)


class HoursUpdateRequest(BaseModel):
    hours_per_week: int = Field(ge=1, le=25)


class StepToggleRequest(BaseModel):
    status: Literal["todo", "done"]


class AchievementCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    kind: Literal["github", "olympiad", "certificate"] = "github"
    proof_url_or_code: str = Field(default="", max_length=500)
    covered_topic_slugs: List[TopicSlug] = Field(default_factory=list, max_length=30)


class SyntheticVuzSwitchRequest(BaseModel):
    version: Literal["v1", "v2", "v3"]


class AgentCheckRequest(BaseModel):
    program_ids: Optional[List[PositiveId]] = Field(default=None, max_length=40)
    use_llm: bool = False


class QuizRequest(BaseModel):
    answers: List[Annotated[int, Field(ge=0, le=5)]] = Field(default_factory=list, max_length=3)
    selected_interests: List[ShortText] = Field(default_factory=list, max_length=3)
    selected_options: List[ShortText] = Field(default_factory=list, max_length=6)
    role: Literal["school", "spo", "parent"] = "school"
    use_llm: bool = False

    @model_validator(mode="after")
    def validate_quiz_mode(self):
        if self.selected_interests:
            if not (1 <= len(self.selected_interests) <= 3):
                raise ValueError("Выберите от 1 до 3 интересов")
            if not self.selected_options:
                raise ValueError("Ответьте на вопросы теста")
            return self
        if len(self.answers) != 3:
            raise ValueError("Необходимо ответить на 3 вопроса или выбрать до 3 интересов")
        return self


class ProfileImportRequest(BaseModel):
    code: str = Field(min_length=12, max_length=80)


class AchievementClassifyRequest(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    kind: Literal["github", "olympiad", "certificate"] = "olympiad"
    industry: Optional[str] = Field(default=None, max_length=120)


class HitlAnalyzeRequest(BaseModel):
    institution_title: str = Field(min_length=2, max_length=240)
    document_title: str = Field(default="Правила приёма (PDF)", min_length=2, max_length=260)
    kind: Literal["university", "college"] = "university"
    source_url: str = Field(default="", max_length=500)
    text: str = Field(default="", max_length=48000)

    @model_validator(mode="after")
    def validate_source_or_text(self):
        if not self.text.strip() and not self.source_url.strip():
            raise ValueError("Укажите текст документа или ссылку на PDF правил приёма")
        return self


class HitlDecisionRequest(BaseModel):
    decision: Literal["approved", "rejected", "pending_review"]
    note: str = Field(default="", max_length=600)
