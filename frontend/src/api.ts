import type {
  CatalogMeta, QuizResult, ProfileData, EvaluationResult, PlanData, PlanHistoryItem, RussianCityItem,
  AchievementItem, SyntheticStatus, AgentRunResult, BenchmarkResult, UserInfo, DirectoryKind, DirectoryResult,
  SourceConditions, CityCoverage, AchievementClassifyResult, HitlReviewsResponse, HitlReviewItem, HitlCounts,
} from './types';

export const SESSION_EXPIRED = 'tn-session-expired';

type RequestOptions = RequestInit & { timeoutMs?: number };

export async function request<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const { timeoutMs = 30_000, signal, ...init } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  const headers = new Headers(init.headers);
  headers.set('X-TN-Browser', '1');
  if (init.body && !(init.body instanceof Blob) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  try {
    const response = await fetch(url, {
      ...init, headers, credentials: 'same-origin',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      if (response.status === 401 && !url.startsWith('/api/auth/') && !signal?.aborted) {
        window.dispatchEvent(new Event(SESSION_EXPIRED));
      }
      throw new Error(typeof error.detail === 'string' ? error.detail : response.status === 422
        ? 'Проверьте заполнение полей.' : 'Сервис временно недоступен. Попробуйте ещё раз.');
    }
    return await response.json() as T;
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) {
      throw new Error('Сервис долго не отвечает. Попробуйте ещё раз.', { cause: error });
    }
    if (error instanceof TypeError || (error instanceof Error && /failed to fetch|load failed|networkerror/i.test(error.message))) {
      throw new Error('Не удалось связаться с сервером. Проверьте подключение к интернету и попробуйте ещё раз.', { cause: error });
    }
    throw error;
  }
}

export interface QuizEvaluatePayload {
  answers?: number[];
  selected_interests?: string[];
  selected_options?: string[];
  role: string;
  use_llm?: boolean;
}

let cachedCitiesPromise: Promise<{ cities: RussianCityItem[]; total: number; regions_count: number }> | null = null;

export const api = {
  getSession: (signal?: AbortSignal) => request<{ user: UserInfo | null; profiles: ProfileData[]; is_example: boolean }>('/api/session', { signal }),

  listCities: () => {
    if (!cachedCitiesPromise) {
      cachedCitiesPromise = request<{ cities: RussianCityItem[]; total: number; regions_count: number }>('/api/catalog/cities')
        .catch((err) => {
          cachedCitiesPromise = null;
          throw err;
        });
    }
    return cachedCitiesPromise;
  },

  searchDirectory: (kind: DirectoryKind, q: string, region: string, page: number, signal: AbortSignal, city = '') =>
    request<DirectoryResult>(`/api/catalog/search?${new URLSearchParams({ kind, q, region, city, page: String(page) })}`, { signal }),

  getCityCoverage: (region: string, signal: AbortSignal) =>
    request<{ cities: CityCoverage[] }>(`/api/catalog/coverage?${new URLSearchParams({ region })}`, { signal }),

  getAdmissionConditions: (id: string, signal: AbortSignal) =>
    request<SourceConditions>(`/api/catalog/source/${encodeURIComponent(id)}`, { signal }),

  getMeta: () => request<CatalogMeta>('/api/catalog/meta'),

  evaluateQuiz: (payload: QuizEvaluatePayload) =>
    request<QuizResult>('/api/quiz/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loadPreset: (key: 'spo_combo' | 'school_it' | 'parent_view') =>
    request<{
      user: UserInfo;
      profiles: ProfileData[];
      active_profile: ProfileData;
      evaluation: EvaluationResult;
      plan: PlanData;
      achievements: AchievementItem[];
    }>(`/api/presets/${key}`, { method: 'POST' }),

  register: (email: string, password: string, display_name: string, role: string, guest_profile_id?: number) =>
    request<{ user: UserInfo; profile: ProfileData; profiles: ProfileData[] }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, display_name, role, guest_profile_id }),
    }),

  login: (email: string, password: string) =>
    request<{ user: UserInfo; profiles: ProfileData[] }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  updateAccount: (payload: { display_name?: string; role?: 'school' | 'spo' | 'parent' }) =>
    request<{ user: UserInfo; profiles?: ProfileData[] }>('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  logout: (exampleOnly = false) => request<{ status: string }>(
    `/api/auth/logout?example_only=${exampleOnly}`, { method: 'POST' },
  ),

  upsertProfile: (profile: ProfileData) =>
    request<{
      profile: ProfileData;
      profiles?: ProfileData[];
      evaluation: EvaluationResult;
      plan?: PlanData | null;
      plan_history?: PlanHistoryItem[];
      achievements?: AchievementItem[];
    }>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify(profile),
    }),

  shareProfile: (id: number) => request<{ code: string }>(`/api/profiles/${id}/share`, { method: 'POST' }),

  importProfile: (code: string) => request<{ profile: ProfileData }>('/api/profile-import', {
    method: 'POST',
    body: JSON.stringify({ code }),
  }),

  getProfileBundle: (profileId: number, signal?: AbortSignal) =>
    request<{
      profile: ProfileData;
      evaluation: EvaluationResult;
      plan: PlanData | null;
      plan_history?: PlanHistoryItem[];
      achievements: AchievementItem[];
    }>(`/api/profiles/${profileId}`, { signal }),

  archivePlan: (profileId: number) =>
    request<{
      profile: ProfileData;
      evaluation: EvaluationResult;
      plan: PlanData | null;
      plan_history: PlanHistoryItem[];
      achievements: AchievementItem[];
    }>(`/api/profiles/${profileId}/archive-plan`, { method: 'POST' }),

  restorePlan: (planId: number) =>
    request<{
      profile: ProfileData;
      evaluation: EvaluationResult;
      plan: PlanData;
      plan_history: PlanHistoryItem[];
      achievements: AchievementItem[];
    }>(`/api/plans/${planId}/restore`, { method: 'POST' }),

  evaluatePrograms: (profile: ProfileData) =>
    request<EvaluationResult>('/api/programs/evaluate', {
      method: 'POST',
      body: JSON.stringify(profile),
    }),

  buildPlan: (payload: { profile_id?: number; profile?: ProfileData; program_ids: number[]; directory_ids?: string[]; trigger_reason?: string }) =>
    request<{ profile: ProfileData; plan: PlanData; plan_history?: PlanHistoryItem[] }>('/api/plans/build', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePlanHours: (planId: number, hours_per_week: number) =>
    request<{ profile: ProfileData; plan: PlanData; evaluation: EvaluationResult }>(`/api/plans/${planId}/hours`, {
      method: 'PATCH',
      body: JSON.stringify({ hours_per_week }),
    }),

  toggleStep: (planId: number, stepId: number, status: 'todo' | 'done') =>
    request<{ plan: PlanData }>(`/api/plans/${planId}/steps/${stepId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  addAchievement: (
    profileId: number,
    payload: { title: string; kind: string; proof_url_or_code: string; covered_topic_slugs: string[] }
  ) =>
    request<{ achievement: AchievementItem; plan: PlanData | null; evaluation: EvaluationResult }>(
      `/api/profiles/${profileId}/achievements`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  demoVerifyAchievement: (achId: number) =>
    request<{ achievement: AchievementItem; plan: PlanData | null }>(
      `/api/achievements/${achId}/demo-verify`,
      { method: 'POST' }
    ),

  getSyntheticStatus: () => request<SyntheticStatus>('/api/demo/synthetic-vuz'),

  switchSyntheticVuz: (version: string, key: string) =>
    request<{ status: string; current_version: string }>('/api/demo/synthetic-vuz', {
      method: 'POST',
      headers: { 'X-Demo-Key': key },
      body: JSON.stringify({ version }),
    }),

  runAgent: (key: string, use_llm = false) =>
    request<AgentRunResult>('/api/agent/check', {
      method: 'POST',
      headers: { 'X-Demo-Key': key },
      body: JSON.stringify({ use_llm }),
    }),

  runBenchmark: (key: string) => request<BenchmarkResult>('/api/metrics/benchmark', {
    method: 'POST', headers: { 'X-Demo-Key': key }, timeoutMs: 30_000,
  }),

  classifyAchievement: (payload: { title: string; kind: string; industry?: string }, signal?: AbortSignal) =>
    request<AchievementClassifyResult>('/api/ai/classify-achievement', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal,
      timeoutMs: 12_000,
    }),

  listHitlReviews: (status?: string, signal?: AbortSignal) =>
    request<HitlReviewsResponse>(
      status ? `/api/hitl/reviews?${new URLSearchParams({ status })}` : '/api/hitl/reviews',
      { signal },
    ),

  ingestHitlPdf: (
    file: File,
    params: { institution_title: string; document_title: string; kind: 'university' | 'college'; source_url?: string },
  ) =>
    request<{ review: HitlReviewItem; counts: HitlCounts }>(
      `/api/hitl/ingest-pdf?${new URLSearchParams({
        institution_title: params.institution_title,
        document_title: params.document_title,
        kind: params.kind,
        source_url: params.source_url || '',
      })}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf' },
        body: file,
        timeoutMs: 30_000,
      },
    ),

  analyzeHitlDocument: (payload: {
    institution_title: string;
    document_title: string;
    kind: 'university' | 'college';
    source_url?: string;
    text?: string;
  }) =>
    request<{ review: HitlReviewItem; counts: HitlCounts }>('/api/hitl/analyze', {
      method: 'POST',
      body: JSON.stringify(payload),
      timeoutMs: 30_000,
    }),

  decideHitlReview: (reviewId: number, payload: { decision: 'approved' | 'rejected' | 'pending_review'; note?: string }) =>
    request<{ review: HitlReviewItem; counts: HitlCounts }>(`/api/hitl/reviews/${reviewId}/decision`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
