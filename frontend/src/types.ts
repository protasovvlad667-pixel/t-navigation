export interface IndustryItem {
  id: number;
  icon: string;
  name: string;
  category?: string;
  description?: string;
  jobs: string[];
  task: string;
  has_deep_programs?: boolean;
}

export interface QuizQuestion {
  id: number;
  image: string;
  question: string;
  options: string[];
}

export interface QuizInterestOption {
  id: string;
  label: string;
  industries: Record<number, number>;
  focus: string;
}

export interface QuizInterestItem {
  id: string;
  title: string;
  hint: string;
  industries: number[];
  options: {
    task: QuizInterestOption[];
    role: QuizInterestOption[];
    result: QuizInterestOption[];
  };
}

export interface VuzAdmissionTrackItem {
  id: string;
  title: string;
  short_title: string;
  description: string;
  roles: string[];
  badge: string;
}

export interface SkillCatalogItem {
  name: string;
  category: string;
  industries: number[];
}

export interface FgosItem {
  code: string;
  name: string;
  profile: string;
}

export interface TopicMeta {
  id: number;
  slug: string;
  title: string;
  category: string;
  hours: number;
}

export interface RussianCityItem {
  name: string;
  region: string;
  universities: number;
  colleges: number;
  internships: number;
  total: number;
}

export interface CityDirectoryEduItem {
  id: string;
  short_title?: string;
  title: string;
  city: string;
  region: string;
  website?: string | null;
  source_url: string;
  matches_industry?: boolean;
  in_region_fallback?: boolean;
  is_college_at_vuz?: boolean;
}

export interface CityDirectoryInternshipItem {
  id: string;
  title: string;
  institution: string;
  region: string;
  salary?: string;
  format?: string;
  source_url: string;
  matches_industry?: boolean;
}

export interface CityDirectorySummary {
  city: string;
  region: string;
  universities_count: number;
  colleges_count: number;
  internships_count: number;
  universities_scope?: 'city' | 'region';
  colleges_scope?: 'city' | 'region';
  universities: CityDirectoryEduItem[];
  colleges: CityDirectoryEduItem[];
  internships: CityDirectoryInternshipItem[];
}

export interface CatalogMeta {
  demo_enabled: boolean;
  llm_available?: boolean;
  industries: IndustryItem[];
  quiz_questions: QuizQuestion[];
  quiz_interests: QuizInterestItem[];
  vuz_admission_tracks: VuzAdmissionTrackItem[];
  ege_subjects?: string[];
  industry_ege_subjects?: Record<string, string[]>;
  skills_catalog: SkillCatalogItem[];
  fgos_specialties: FgosItem[];
  cities: string[];
  cities_total?: number;
  topics: TopicMeta[];
}

export interface QuizResult {
  primary_type: string;
  headline: string;
  explanation: string;
  detected_interests: string[];
  ai_tip?: string;
  recommendations: {
    industry_id: number;
    name: string;
    icon: string;
    description?: string;
    jobs: string[];
    micro_task: string;
    has_deep_programs: boolean;
  }[];
}

export interface UserInfo {
  id: number;
  email: string;
  display_name: string;
  role: string;
}

export interface ProfileData {
  id?: number;
  user_id?: number | null;
  parent_user_id?: number | null;
  label: string;
  role: 'school' | 'spo' | 'parent' | string;
  grade: number | null;
  fgos_code: string | null;
  fgos_name?: string | null;
  industry: string;
  target_profession?: string | null;
  goal_mode: 'college' | 'vuz' | 'internship' | 'combo' | string;
  vuz_admission_track?: string | null;
  city: string;
  relocation_pref?: 'home' | 'relocate' | 'online';
  needs_dorm?: boolean;
  format_pref: string;
  gpa: number | null;
  ege_subjects?: string[];
  mock_ege_score?: number | null;
  paid_internship_only?: boolean;
  has_resume?: boolean;
  budget_rub: number;
  hours_per_week: number;
  target_year: number;
  interests: string[];
  skills: string[];
  quiz_answers: number[];
}

export interface ProgramTopic {
  id: number;
  slug: string;
  title: string;
  hours: number;
  is_mandatory: boolean;
  note: string;
}

export interface ProgramCard {
  id: number;
  slug: string;
  type: 'college' | 'vuz_vi' | 'vuz_ege' | 'internship' | 'course' | 'olympiad' | string;
  title: string;
  institution: string;
  industry: string;
  city: string;
  format: string;
  allowed_fgos: string[];
  fgos_match_status: string;
  min_gpa: number | null;
  min_exam_score: number | null;
  annual_cost_rub: number;
  living_cost_10m_rub: number;
  tco_year_rub: number;
  budget_places: number;
  budget_chance: string;
  deadline_date: string;
  weeks_left: number;
  required_hours: number;
  benefit_note: string;
  summary: string;
  source_url: string;
  last_checked_at: string | null;
  source_state?: string;
  rules_hash: string;
  is_synthetic: boolean;
  is_partner: boolean;
  is_tbank_eco: boolean;
  feasible: boolean;
  score: number;
  fit_reasons: string[];
  warnings: string[];
  rejection_reasons: string[];
  topics: ProgramTopic[];
}

export interface SharedTopicItem {
  slug: string;
  title: string;
  hours: number;
  programs: string[];
}

export interface EvaluationResult {
  recommended: ProgramCard[];
  rejected: ProgramCard[];
  shared_preview: {
    shared_topics: SharedTopicItem[];
    saved_hours: number;
    saved_percent: number;
  };
  verified_bonus_points: number;
  city_directory?: CityDirectorySummary | null;
}

export interface PlanStepItem {
  id: number;
  topic_slug: string;
  topic_title: string;
  action_title: string;
  action_type: string;
  deliverable: string;
  action_url: string;
  is_tbank_eco: boolean;
  program_ids: number[];
  program_titles: string[];
  hours: number;
  week_number: number;
  due_date: string | null;
  status: 'todo' | 'done' | 'deferred';
  is_mandatory: boolean;
  is_shared: boolean;
  added_by_rule_change: boolean;
  covered_by_achievement: string | null;
}

export interface OverloadOption {
  id: string;
  label: string;
  action: 'focus_program' | 'switch_program' | 'set_hours';
  target_program_id?: number;
  target_hours?: number;
}

export interface PlanData {
  id: number;
  profile_id: number;
  selected_program_ids: number[];
  selected_programs: {
    id: number;
    slug: string;
    type: string;
    title: string;
    institution: string;
    city: string;
    deadline_date: string;
    annual_cost_rub: number;
    source_url: string;
    last_checked_at: string | null;
    source_state?: string;
    is_synthetic: boolean;
    is_tbank_eco: boolean;
  }[];
  status: 'ok' | 'overload' | 'needs_review';
  total_hours: number;
  remaining_hours: number;
  saved_hours: number;
  saved_percent: number;
  weeks_needed: number;
  weeks_available: number;
  done_count: number;
  total_steps: number;
  alert_title: string | null;
  alert_message: string | null;
  overload_options: OverloadOption[];
  shared_topics: SharedTopicItem[];
  updated_at: string | null;
  steps: PlanStepItem[];
}

export interface PlanHistoryItem {
  id: number;
  archived_at: string | null;
  done_count: number;
  total_steps: number;
  programs: {
    id: number;
    institution: string;
    title: string;
    city: string;
    type: string;
  }[];
}

export interface AchievementItem {
  id: number;
  profile_id: number;
  title: string;
  kind: 'github' | 'olympiad' | 'certificate' | string;
  proof_url_or_code: string;
  verification_status: 'verified' | 'pending' | 'rejected';
  verification_details: string;
  covered_topic_slugs: string[];
  bonus_points: number;
  created_at: string | null;
}

export interface SyntheticStatus {
  current_version: string;
  versions: {
    version: string;
    label: string;
    deadline_date: string;
    min_exam_score: number;
    announcement: string;
  }[];
  source_url: string;
  llm_model: string | null;
  snapshots: {
    id: number;
    checked_at: string;
    rules_hash: string;
    diff_summary: string;
    parser_mode: string;
    extracted_json: Record<string, unknown>;
  }[];
}

export interface AgentRunResult {
  checked_count: number;
  recalculated_plans: number;
  llm_model: string;
  llm_configured: boolean;
  events: {
    program_id: number;
    institution: string;
    changed: boolean;
    parser_mode: string;
    synthetic_version?: string;
    diff_summary: string;
    added_topics: string[];
    new_hash: string;
    checked_at: string;
  }[];
}

export interface BenchmarkResult {
  profiles_tested: number;
  total_recommended_cards_checked: number;
  constraint_violations: number;
  feasible_recommendations_pct: number;
  recalculation_scenarios_tested: number;
  recalculation_success_pct: number;
  progress_preservation_pct: number;
  sample_results: {
    profile: string;
    recommended_count: number;
    rejected_count: number;
    hours_2_status: string;
    progress_preserved: string;
  }[];
  measured_at: string;
}

export type DirectoryKind = 'university' | 'college' | 'internship' | 'program';

export interface DirectoryEntry {
  id: string;
  kind: DirectoryKind;
  title: string;
  short_title?: string;
  institution?: string;
  city: string;
  region: string;
  type?: string;
  source_url: string;
  website?: string | null;
  source_state?: string;
  monitor?: SourceMonitor;
  last_checked_at?: string | null;
  salary?: string;
  modified_at?: string | null;
  valid_until?: string | null;
  from_employer?: boolean;
  program_scope?: boolean;
  eligibility?: string | null;
  publisher?: string;
  search_meta?: {
    bm25_score: number;
    vector_score: number;
    match_kind: string;
    matched_concepts: string[];
  };
}

export interface SpecialtyCodeInfo {
  code: string;
  group: string;
  ugs_title: string;
  profession: string;
  industry: string;
  level: 'college' | 'university';
  level_label: string;
}

export interface DirectoryResult {
  items: DirectoryEntry[];
  total: number;
  regions: string[];
  page_size: number;
  source: string;
  source_url: string | null;
  year: number | null;
  sync_state: 'updated' | 'partial' | 'pending' | 'unavailable' | null;
  synced_at: string | null;
  search_mode?: string;
  search_concepts?: string[];
  jev_intent?: {
    industry: string;
    confidence: number;
    target_kind?: string | null;
    model?: string | null;
  } | null;
  code_info?: SpecialtyCodeInfo | null;
}

export interface SystemOneStatus {
  enabled: boolean;
  configured: boolean;
  available: boolean;
  model: string | null;
  prompt_version: string;
  daily_used: number;
  daily_budget: number;
  circuit_open: boolean;
  pii_policy: string;
}

export interface AchievementClassifyResult {
  topics: string[];
  explicit_topics: string[];
  source: 'deterministic' | 'jev_system_one' | 'deterministic+jev';
  pii_redacted: boolean;
  jev: {
    model: string;
    latency_ms: number;
    cached: boolean;
    is_valid_prob: number;
    primary_topic: string | null;
    primary_confidence: number;
    topics: string[];
  } | null;
}

export interface HitlFact {
  kind: string;
  text: string;
  quote?: string;
  page?: number;
  year?: number | null;
  url?: string;
}

export interface HitlReviewItem {
  id: number;
  source_id: string | null;
  institution_title: string;
  document_title: string;
  source_url: string;
  kind: 'university' | 'college';
  content_sha256: string;
  status: 'pending_review' | 'auto_verified' | 'approved' | 'rejected';
  parser_mode: string;
  pages_count: number;
  chars_per_page: number;
  confidence: number;
  jev_assessment: {
    model?: string;
    is_admission_rules?: number;
    prompt_injection_risk?: number;
    document_category?: string;
    category_confidence?: number;
    extraction_clarity?: number;
  };
  extracted_facts: HitlFact[];
  extracted_programs: {
    code: string;
    title: string;
    page?: number;
    ugs_title?: string;
    profession?: string;
    level_label?: string;
  }[];
  review_reason: string;
  reviewed_by: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  created_at: string | null;
}

export interface HitlCounts {
  pending_review: number;
  auto_verified: number;
  approved: number;
  rejected: number;
  total: number;
}

export interface HitlReviewsResponse {
  items: HitlReviewItem[];
  counts: HitlCounts;
  system_one: SystemOneStatus;
}

export interface SourceMonitor {
  state: 'queued' | 'no_site' | 'unavailable' | 'page_only' | 'partial' | 'conditions' | 'reference_only';
  attempted_at: string | null;
  observed_at: string | null;
  change_at: string | null;
}

export interface CitySource {
  id: string;
  title: string;
  url: string;
  regions: string[];
  monitor: SourceMonitor;
}

export interface ConditionFact {
  kind: 'deadline' | 'cost' | 'places' | 'exams' | 'requirements' | 'status';
  text: string;
  year: number | null;
  url: string;
}

export interface ConditionPage {
  title: string;
  url: string;
  year: number | null;
  checked_at: string | null;
}

export interface SourceConditions extends CitySource {
  facts: ConditionFact[];
  programs: { code: string; title: string; year: number | null; url: string; attributes?: { label: string; value: string }[] }[];
  pages: ConditionPage[];
  documents: ConditionPage[];
  references?: { url: string; checked_at: string }[];
  issues?: { url: string; reason: string }[];
  changes: {
    title: string;
    url: string;
    kind: 'html' | 'document';
    detected_at: string;
    facts: ConditionFact[];
    removed_facts?: ConditionFact[];
  }[];
}

export interface CityCoverage {
  region: string;
  education_count: number;
  sites_count: number;
  checked_count: number;
  observed_count: number;
  unavailable_count: number;
  reference_count?: number;
  portals: CitySource[];
  career: CitySource[];
}
