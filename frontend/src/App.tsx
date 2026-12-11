import { useEffect, useRef, useState } from 'react';
import { Menu, User } from 'lucide-react';
import { api, SESSION_EXPIRED } from './api';
import { isParentScreen, isPlanScreen, useNavigation, type Screen } from './app/navigation';
import { useProfileBundle } from './app/profileBundle';
import { QuizQuestions, QuizResults } from './components/QuizFlow';
import { AuthScreen } from './components/AuthScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DashboardPlan } from './components/DashboardPlan';
import { ParentDashboard } from './components/ParentDashboard';
import { NationalCatalog } from './components/NationalCatalog';
import { HitlReviewConsole } from './components/HitlReviewConsole';
import { DemoConsole } from './components/DemoConsole';
import { SidebarDrawer } from './components/SidebarDrawer';
import { SkillPicker } from './components/SkillPicker';
import { CityPicker } from './components/CityPicker';
import { PortfolioDraftEditor, type DraftAchievement } from './components/PortfolioDraftEditor';
import { PlanGuide, PLAN_GUIDE_SEEN_KEY } from './components/PlanGuide';
import { ProfileScreen } from './components/ProfileScreen';
import { HomeLanding } from './components/HomeLanding';
import { SiteFooter } from './components/SiteFooter';
import type { CatalogMeta, DirectoryEntry, QuizResult, ProfileData, UserInfo } from './types';

type PresetKey = 'spo_combo' | 'school_it' | 'parent_view';

const PRESETS: { key: PresetKey; title: string; description: string }[] = [
  { key: 'school_it', title: 'План школьника', description: 'Колледж и курсы по программированию после 9 класса' },
  { key: 'spo_combo', title: 'План студента колледжа', description: 'Подготовка к поступлению в вуз и к стажировке' },
  { key: 'parent_view', title: 'Кабинет родителя', description: 'Расходы, сроки и нагрузка по планам двух детей' },
];

const thisYear = new Date().getFullYear();
const firstCampaign = thisYear + (new Date().getMonth() >= 8 ? 1 : 0);
const BUDGET_CHIPS: [number, string][] = [[0, 'Только бесплатно'], [220000, 'До 220 тыс. ₽'], [450000, 'До 450 тыс. ₽']];
const FORM_STEPS = ['form', 'formLocation', 'formPace'] as const;

const DEFAULT_PROFILE: ProfileData = {
  label: 'Мой маршрут',
  role: 'school',
  grade: 9,
  fgos_code: null,
  industry: 'Информационные технологии и разработка',
  target_profession: null,
  goal_mode: 'college',
  vuz_admission_track: null,
  city: 'Москва',
  relocation_pref: 'home',
  needs_dorm: false,
  format_pref: 'Любой',
  gpa: null,
  ege_subjects: [],
  mock_ege_score: null,
  paid_internship_only: false,
  has_resume: false,
  budget_rub: 0,
  hours_per_week: 5,
  target_year: firstCampaign,
  interests: [],
  skills: [],
  quiz_answers: [],
};

const FAQ = [
  ['Нужна ли регистрация?', 'Нет — план доступен сразу. Аккаунт можно создать в любой момент, чтобы открывать маршрут, навыки и портфолио на других устройствах.'],
  ['Какие города России есть в сервисе?', 'В базе собраны 5 796 вузов и колледжей в 1 492 городах всех 89 регионов России, а также актуальные стажировки с «Работы России».'],
  ['Учитываются ли достижения и портфолио?', 'Да. Вы можете добавить проекты, дипломы олимпиад и сертификаты ещё до выбора программ — они сразу учтутся в подборе и сократят нагрузку.'],
  ['Что будет с прогрессом, если план изменится?', 'Все выполненные шаги сохранятся. Если вы измените часы подготовки или цели, график перестроится автоматически, а уже сделанное останется отмеченным.'],
  ['Безопасно ли указывать оценки и данные?', 'Отдельные школьные оценки не покидают ваш браузер — в расчёт идёт только итоговый средний балл аттестата. Подбор работает по понятным правилам без «чёрного ящика».'],
] as const;

const GOAL_SHORT_LABEL: Record<string, string> = {
  college: 'Поступление в колледж',
  vuz: 'Поступление в вуз',
  internship: 'Поиск стажировки',
  combo: 'Вуз и стажировка',
};

function defaultTargetYear(grade: number | null, goalMode: string): number {
  if (grade === null) return firstCampaign;
  if (grade === 11) return firstCampaign;
  if (grade === 10) return goalMode === 'vuz' ? firstCampaign + 1 : firstCampaign;
  if (grade === 9) return goalMode === 'vuz' ? firstCampaign + 2 : firstCampaign;
  if (grade === 8) return goalMode === 'vuz' ? firstCampaign + 3 : firstCampaign + 1;
  return goalMode === 'vuz' ? firstCampaign + 4 : firstCampaign + 2;
}

export default function App() {
  const { screen, navigate: goTo, backTo } = useNavigation();
  const previousScreen = useRef(screen);
  const [meta, setMeta] = useState<CatalogMeta | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [profiles, setProfiles] = useState<ProfileData[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const { profile, evaluation, plan, planHistory, achievements, setProfile, load: loadBundle,
    select: selectBundle, poll: pollBundle, beginMutation: beginBundleUpdate } = useProfileBundle(DEFAULT_PROFILE);

  const [quizStep, setQuizStep] = useState(0);
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [selectedQuizOptions, setSelectedQuizOptions] = useState<string[]>(['', '', '']);
  const [quizResult, setQuizResult] = useState<QuizResult | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [directionCount, setDirectionCount] = useState(8);
  const [industryId, setIndustryId] = useState(0);
  const [catalogBack, setCatalogBack] = useState<Screen>('home');

  const [quizBack, setQuizBack] = useState<Screen>('home');
  const [formBack, setFormBack] = useState<Screen>('school');
  const [parentFlow, setParentFlow] = useState(false);
  const [isExample, setIsExample] = useState(false);
  const [openingPreset, setOpeningPreset] = useState<PresetKey | null>(null);
  const [error, setError] = useState('');
  const errorNotice = useRef<HTMLParagraphElement>(null);
  const [metaError, setMetaError] = useState(false);
  const [restoring, setRestoring] = useState(true);

  // Локальный калькулятор аттестата: оценки не покидают браузер
  const [grades, setGrades] = useState('');
  const [customBudget, setCustomBudget] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<ProfileData | null>(null);
  const [draftAchievements, setDraftAchievements] = useState<DraftAchievement[]>([]);
  const [importCode, setImportCode] = useState('');
  const [parentEntryMode, setParentEntryMode] = useState<'form' | 'code'>('form');
  const [editingIndustry, setEditingIndustry] = useState(true);
  const [editingSpoGoal, setEditingSpoGoal] = useState(true);
  const [changingGoalProfileId, setChangingGoalProfileId] = useState<number | null>(null);

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authBack, setAuthBack] = useState<Screen>('home');
  const [authEmail, setAuthEmail] = useState('');
  const [authPass, setAuthPass] = useState('');
  const [authName, setAuthName] = useState('');
  const [authRole, setAuthRole] = useState<'school' | 'spo' | 'parent'>('school');
  const [authError, setAuthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const isPlanArea = isPlanScreen(screen);
  const isParentArea = isParentScreen(screen);
  const isPersonalArea = isPlanArea || isParentArea;
  const formStep = FORM_STEPS.findIndex((step) => step === screen);
  const formProfile = profileDraft ?? profile;

  const loadMeta = () => {
    setMetaError(false);
    api.getMeta().then(setMeta).catch(() => setMetaError(true));
  };

  const navigate = (next: Screen, back = false) => {
    setError('');
    setDrawerOpen(false);
    if (back) backTo(next);
    else goTo(next);
  };

  useEffect(() => {
    loadMeta();
    localStorage.removeItem('tn_token');
    sessionStorage.removeItem('tn_previous');
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const expire = () => {
      controller.abort();
      localStorage.removeItem('tn_profile');
      setUser(null);
      setIsExample(false);
      setProfiles([]);
      setParentFlow(false);
      selectBundle({ profile: DEFAULT_PROFILE, evaluation: null, plan: null, planHistory: [], achievements: [] });
      setRestoring(false);
      setAuthMode('login');
      setAuthError('Сессия истекла. Войдите снова.');
      goTo('auth', true);
    };
    window.addEventListener(SESSION_EXPIRED, expire);
    api.getSession(controller.signal).then(async (session) => {
      if (controller.signal.aborted) return;
      setUser(session.user);
      setIsExample(session.is_example);
      setProfiles(session.profiles);
      const id = Number(localStorage.getItem('tn_profile'));
      if (!session.user && session.profiles.length === 0 && id) {
        expire();
        return;
      }
      const active = session.profiles.find((p) => p.id === id) ?? session.profiles[0];
      setParentFlow(active ? active.role === 'parent' : session.user?.role === 'parent');
      if (active?.id) await loadBundle(active.id, controller.signal);
    }).catch((err) => {
      if (!controller.signal.aborted) setError((err as Error).message);
    }).finally(() => {
      if (!controller.signal.aborted) setRestoring(false);
    });
    return () => {
      controller.abort();
      window.removeEventListener(SESSION_EXPIRED, expire);
    };
  }, [goTo, loadBundle, selectBundle]);

  useEffect(() => {
    if (isPersonalArea && !restoring && !user && profiles.length === 0 && !error) {
      goTo('auth', true);
    }
  }, [isPersonalArea, restoring, user, profiles.length, goTo, error]);

  useEffect(() => {
    if (screen === 'quizResult' && !quizResult) goTo('quiz', true);
  }, [screen, quizResult, goTo]);

  useEffect(() => {
    if (error) errorNotice.current?.focus();
  }, [error]);

  useEffect(() => {
    if (previousScreen.current === screen) return;
    previousScreen.current = screen;
    const main = document.getElementById('content');
    const heading = main?.querySelector<HTMLElement>('h1, h2');
    if (heading) heading.tabIndex = -1;
    (heading ?? main)?.focus({ preventScroll: true });
  }, [screen]);

  useEffect(() => {
    const id = profile.id;
    if (!id || !isPersonalArea) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      try { await pollBundle(id, controller.signal); }
      catch { /* The next refresh can recover without hiding the current plan. */ }
      finally { pending = false; }
    };
    document.addEventListener('visibilitychange', refresh);
    const interval = window.setInterval(refresh, 45000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [profile.id, isPersonalArea, pollBundle]);

  const run = async (action: () => Promise<void>) => {
    setLoading(true);
    setError('');
    try { await action(); }
    catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  };

  const isParent = parentFlow || user?.role === 'parent';
  const hasProfile = profiles.length > 0;

  // ---------- Действия ----------
  const loadPreset = async (key: PresetKey) => {
    setOpeningPreset(key);
    await run(async () => {
      const res = await api.loadPreset(key);
      if (!isExample) {
        const previous = localStorage.getItem('tn_profile');
        if (previous) sessionStorage.setItem('tn_previous_profile', previous);
      }
      setUser(res.user);
      setIsExample(true);
      setParentFlow(key === 'parent_view');
      setProfiles(res.profiles);
      localStorage.setItem('tn_profile', String(res.active_profile.id));
      selectBundle({ ...res, profile: res.active_profile, planHistory: [] });
      navigate(key === 'parent_view' ? 'parent' : 'dashboard');
    });
    setOpeningPreset(null);
  };

  const closeExample = async () => {
    await api.logout(true);
    const previous = sessionStorage.getItem('tn_previous_profile');
    sessionStorage.removeItem('tn_previous_profile');
    localStorage.removeItem('tn_profile');
    const session = await api.getSession();
    setUser(session.user);
    setIsExample(false);
    setProfiles(session.profiles);
    const active = session.profiles.find((item) => item.id === Number(previous)) ?? session.profiles[0];
    const id = active?.id;
    if (id) localStorage.setItem('tn_profile', String(id));
    return session;
  };

  const prepareRole = async (role: 'school' | 'spo' | 'parent') => {
    if (isExample) await closeExample();
    // Для неавторизованного гостя смена роли сбрасывает прежние профили другой роли, чтобы не смешивать сессии
    if (!user && profiles.some((p) => p.role !== role)) {
      localStorage.removeItem('tn_profile');
      setProfiles([]);
    }
    setParentFlow(role === 'parent');
    setParentEntryMode('form');
    setEditingIndustry(true);
    setEditingSpoGoal(true);
    setGrades('');
    setCustomBudget(null);
    setProfileDraft(null);
    setDraftAchievements([]);
    setSearchQuery('');
    const reusedId = role !== 'parent' ? changingGoalProfileId : null;
    selectBundle({
      profile: {
        ...DEFAULT_PROFILE,
        ...(reusedId ? { id: reusedId } : {}),
        role,
        grade: role === 'spo' ? null : 9,
        goal_mode: role === 'spo' ? 'combo' : 'college',
        vuz_admission_track: role === 'spo' ? 'vi_spo' : null,
        label: role === 'parent' ? '' : 'Мой маршрут',
      },
      plan: null, evaluation: null, planHistory: reusedId ? planHistory : [], achievements: reusedId ? achievements : [],
    });
    setFormBack('start');
  };

  const selectRole = (role: 'school' | 'spo' | 'parent') => run(async () => {
    await prepareRole(role);
    navigate(role === 'spo' ? 'student' : role === 'parent' ? 'form' : 'school');
  });

  const startQuiz = () => run(async () => {
    if (screen === 'home') await prepareRole('school');
    if (screen !== 'quizResult') setQuizBack(screen);
    setSelectedInterests([]);
    setSelectedQuizOptions(['', '', '']);
    setQuizStep(0);
    navigate('quiz');
  });

  const toggleQuizInterest = (interestId: string) => {
    setSelectedInterests((prev) => {
      let next: string[];
      if (prev.includes(interestId)) {
        next = prev.filter((id) => id !== interestId);
      } else if (prev.length < 3) {
        next = [...prev, interestId];
      } else {
        return prev;
      }
      // Сбрасываем выбранные ответы, если они больше не относятся к выбранным интересам
      if (meta?.quiz_interests) {
        const validOptionIds = new Set<string>();
        for (const item of meta.quiz_interests) {
          if (next.includes(item.id)) {
            for (const opt of [...item.options.task, ...item.options.role, ...item.options.result]) {
              validOptionIds.add(opt.id);
            }
          }
        }
        setSelectedQuizOptions((opts) => opts.map((optId) => (validOptionIds.has(optId) ? optId : '')));
      }
      return next;
    });
  };

  const selectQuizOption = (stageIndex: number, optionId: string) => {
    setSelectedQuizOptions((prev) => prev.map((val, idx) => (idx === stageIndex ? optionId : val)));
  };

  const openCatalog = (from: Screen) => {
    setCatalogBack(from);
    setDirectionCount(8);
    navigate('catalog');
  };

  const openDirectory = (targetCity?: string, targetKind?: 'university' | 'college' | 'internship') => {
    const params = new URLSearchParams();
    if (targetCity) params.set('city', targetCity);
    if (targetKind && targetKind !== 'university') params.set('kind', targetKind);
    const qs = params.toString();
    const nextUrl = qs ? `/catalog?${qs}` : '/catalog';
    window.history.pushState({ previousScreen: screen }, '', nextUrl);
    navigate('directory', true);
  };

  const finishQuiz = () => run(async () => {
    const res = await api.evaluateQuiz({
      selected_interests: selectedInterests,
      selected_options: selectedQuizOptions.filter(Boolean),
      role: profile.role,
      use_llm: false,
    });
    setQuizResult(res);
    setProfile((p) => ({ ...p, interests: res.detected_interests }));
    navigate('quizResult');
  });

  const chooseIndustry = (name: string, job?: string) => {
    setProfile((p) => ({
      ...p,
      industry: name,
      target_profession: job ?? (p.industry === name ? p.target_profession : null),
    }));
  };

  const openExistingPlan = async () => {
    const id = Number(localStorage.getItem('tn_profile')) || profiles[0]?.id;
    if (!id) { navigate('home'); return; }
    await run(async () => {
      if (!await loadBundle(id)) return;
      const target = profiles.find((p) => p.id === id);
      navigate(target?.role === 'parent' || user?.role === 'parent' ? 'parent' : 'dashboard');
    });
  };

  const openForm = (from: Screen, draft: ProfileData | null = null) => {
    setCustomBudget(null);
    setProfileDraft(draft);
    setFormBack(from);
    setParentEntryMode('form');
    setEditingIndustry(!['industry', 'quizResult'].includes(from));
    setEditingSpoGoal(from !== 'student');
    navigate('form');
  };

  const openAuthScreen = () => {
    setAuthBack(screen);
    setAuthMode(canSavePlan ? 'register' : 'login');
    setAuthRole(isParent ? 'parent' : profile.role === 'spo' ? 'spo' : 'school');
    setAuthError(null);
    navigate('auth');
  };

  const submitForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (formStep < FORM_STEPS.length - 1) {
      navigate(FORM_STEPS[formStep + 1]);
      return;
    }
    void run(async () => {
      const effectiveSpo = formProfile.role === 'spo' || (isParent && formProfile.grade === null);
      const payload: ProfileData = {
        ...formProfile,
        label: formProfile.label.trim() || (isParent ? 'Ребёнок' : 'Мой маршрут'),
        fgos_code: effectiveSpo && formProfile.goal_mode !== 'internship' ? formProfile.fgos_code : null,
        budget_rub: formProfile.goal_mode === 'internship' ? 0 : formProfile.budget_rub,
        vuz_admission_track: formProfile.goal_mode === 'vuz' || formProfile.goal_mode === 'combo'
          ? (formProfile.vuz_admission_track ?? (effectiveSpo ? 'vi_spo' : 'ege'))
          : null,
      };
      const res = await api.upsertProfile(payload);
      const savedProfileId = res.profile.id!;
      if (draftAchievements.length > 0) {
        for (const item of draftAchievements) {
          try {
            await api.addAchievement(savedProfileId, {
              title: item.title,
              kind: item.kind,
              proof_url_or_code: item.proof_url_or_code,
              covered_topic_slugs: item.covered_topic_slugs,
            });
          } catch {
            // Если отдельное достижение не прошло проверку, не блокируем подбор вариантов
          }
        }
        setDraftAchievements([]);
        if (!await loadBundle(savedProfileId)) return;
      } else {
        localStorage.setItem('tn_profile', String(savedProfileId));
        selectBundle({
          profile: res.profile,
          evaluation: res.evaluation,
          plan: res.plan ?? null,
          planHistory: res.plan_history ?? [],
          achievements: res.achievements ?? [],
        });
      }
      setProfileDraft(null);
      setChangingGoalProfileId(null);
      setProfiles(res.profiles ?? ((prev) => [...prev.filter((p) => p.id !== savedProfileId), res.profile]));
      if (isParent) {
        navigate('parent');
      } else if (!(res.plan ?? plan) && localStorage.getItem(PLAN_GUIDE_SEEN_KEY) !== '1') {
        navigate('planGuide');
      } else {
        navigate('planOptions');
      }
    });
  };

  const importChild = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const res = await api.importProfile(importCode.trim());
      if (!await loadBundle(res.profile.id!)) return;
      setProfiles((prev) => [...prev, res.profile]);
      setImportCode('');
      navigate('parent');
    });
  };

  const refreshActive = async () => {
    if (profile.id) await loadBundle(profile.id);
  };

  const updateBudget = async (budget_rub: number) => {
    const apply = beginBundleUpdate(profile.id);
    const res = await api.upsertProfile({ ...profile, budget_rub });
    apply({ profile: res.profile, evaluation: res.evaluation });
  };

  const switchToRelocate = async () => {
    const apply = beginBundleUpdate(profile.id);
    const res = await api.upsertProfile({
      ...profile,
      relocation_pref: 'relocate',
      format_pref: profile.format_pref === 'Онлайн' ? 'Любой' : profile.format_pref,
    });
    apply({ profile: res.profile, evaluation: res.evaluation });
  };

  const switchAccountRole = async (nextRole: 'school' | 'spo' | 'parent') => {
    if (user && !isExample) {
      const res = await api.updateAccount({ role: nextRole });
      setUser(res.user);
      setParentFlow(nextRole === 'parent');
      if (res.profiles) {
        setProfiles(res.profiles);
        const target = res.profiles[0];
        if (target?.id) await loadBundle(target.id);
      }
      return;
    }
    await selectRole(nextRole);
  };

  const saveProfileSkills = async (skills: string[]) => {
    if (!profile.id) {
      setProfile((prev) => ({ ...prev, skills }));
      return;
    }
    const apply = beginBundleUpdate(profile.id);
    const res = await api.upsertProfile({ ...profile, skills });
    apply({ profile: res.profile, evaluation: res.evaluation });
    setProfiles((prev) => prev.map((p) => (p.id === res.profile.id ? res.profile : p)));
  };

  const softenPace = async (hours: number) => {
    if (!plan) return;
    const apply = beginBundleUpdate(profile.id);
    apply(await api.updatePlanHours(plan.id, hours));
  };

  // Кнопка «В план →» прямо из карточки Каталога (для тех, кто уже знает конкретный вуз, колледж или компанию)
  const buildPlanFromCatalogItem = async (item: DirectoryEntry) => {
    if (isExample) await closeExample();
    const isExisting = Boolean(profile.id && !isExample);
    const inferredGoal = item.kind === 'college' ? 'college' : item.kind === 'internship' ? 'internship' : 'vuz';
    const inferredRole = item.kind === 'internship' ? 'spo' : 'school';
    const inferredCity = item.city || item.region || profile.city || 'Москва';
    const res = await api.buildPlan(
      isExisting
        ? { profile_id: profile.id, program_ids: [], directory_ids: [item.id] }
        : {
          profile: {
            ...DEFAULT_PROFILE,
            role: inferredRole,
            grade: item.kind === 'college' ? 9 : item.kind === 'university' ? 11 : null,
            goal_mode: inferredGoal,
            vuz_admission_track: inferredGoal === 'vuz' ? 'ege' : null,
            city: inferredCity,
          },
          program_ids: [],
          directory_ids: [item.id],
        },
    );
    const savedId = res.profile.id!;
    await loadBundle(savedId);
    setProfiles((prev) => [...prev.filter((p) => p.id !== savedId), res.profile]);
    navigate('dashboard');
  };

  // «Я передумал / сменить цель» — переносит текущий план в историю и открывает выбор новой цели
  const changeGoal = async () => {
    if (profile.id && !isExample) {
      const archived = await api.archivePlan(profile.id);
      setChangingGoalProfileId(profile.id);
      selectBundle({
        profile: archived.profile,
        evaluation: archived.evaluation,
        plan: null,
        planHistory: archived.plan_history,
        achievements: archived.achievements,
      });
    }
    navigate('start');
  };

  const restoreArchivedPlan = async (planId: number) => {
    const res = await api.restorePlan(planId);
    selectBundle({
      profile: res.profile,
      evaluation: res.evaluation,
      plan: res.plan,
      planHistory: res.plan_history,
      achievements: res.achievements,
    });
    navigate('dashboard');
  };

  const submitAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setAuthError(null);
    try {
      if (authMode === 'register') {
        const guestId = !isExample && profile.id && profile.role === authRole ? profile.id : undefined;
        const res = await api.register(authEmail, authPass, authName || 'Пользователь', authRole, guestId);
        setUser(res.user);
        setIsExample(false);
        sessionStorage.removeItem('tn_previous_profile');
        setParentFlow(res.user.role === 'parent');
        setProfiles(res.profiles);
        await loadBundle(res.profile.id!);
        navigate(res.user.role === 'parent' ? 'parent' : 'dashboard');
      } else {
        const res = await api.login(authEmail, authPass);
        setUser(res.user);
        setIsExample(false);
        sessionStorage.removeItem('tn_previous_profile');
        setParentFlow(res.user.role === 'parent');
        setProfiles(res.profiles);
        if (res.profiles[0]?.id) await loadBundle(res.profiles[0].id);
        navigate(res.user.role === 'parent' ? 'parent' : 'dashboard');
      }
      setAuthPass('');
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const logout = () => run(async () => {
    if (isExample) {
      const session = await closeExample();
      setParentFlow(session.user?.role === 'parent' || session.profiles.some((p) => p.role === 'parent'));
    } else {
      await api.logout();
      localStorage.removeItem('tn_profile');
      setUser(null);
      setProfiles([]);
      setParentFlow(false);
    }
    setChangingGoalProfileId(null);
    selectBundle({ profile: DEFAULT_PROFILE, evaluation: null, plan: null, planHistory: [], achievements: [] });
    navigate('home');
  });

  const industries = meta?.industries ?? [];
  const industry = industries.find((i) => i.id === industryId) ?? industries[0];
  const formIndustryObj = industries.find((i) => i.name === formProfile.industry);
  const calcGrades = grades.split(/[^0-9]+/).map(Number).filter((n) => n >= 2 && n <= 5);
  const calcGpa = calcGrades.length ? calcGrades.reduce((a, b) => a + b, 0) / calcGrades.length : null;
  const isSpo = formProfile.role === 'spo';
  const childInCollege = isParent && formProfile.grade === null;
  const isCollegeStudentFlow = isSpo || childInCollege;
  const isInternshipOnly = formProfile.goal_mode === 'internship';
  const showVuzTracks = formProfile.goal_mode === 'vuz' || formProfile.goal_mode === 'combo';
  const roleTracks = (meta?.vuz_admission_tracks ?? []).filter((track) => {
    if (isCollegeStudentFlow) return track.roles.includes('spo');
    return track.id !== 'vi_spo' && track.roles.includes(isParent ? 'parent' : 'school');
  });
  const hasCustomBudget = customBudget !== null || !BUDGET_CHIPS.some(([value]) => value === formProfile.budget_rub);
  const canSavePlan = !user && Boolean(plan) && !isExample;

  const formHeadings = isParent
    ? ['О ребёнке и цели обучения', childInCollege ? 'Город и удобный формат' : 'Город и успеваемость ребёнка', isInternshipOnly ? 'Нагрузка, навыки и портфолио' : 'Бюджет, нагрузка и портфолио']
    : isSpo
      ? ['Отрасль и специальность', 'Город и удобный формат', isInternshipOnly ? 'Время, навыки и портфолио' : 'Бюджет, время и портфолио']
      : ['Класс и цель поступления', 'Город и успеваемость', 'Бюджет, время и портфолио'];

  // ---------- Разметка ----------
  return (
    <div id="top" className="app-frame">
      <a className="skip-link" href="#content">Перейти к содержимому</a>

      <SidebarDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        screen={screen}
        user={user}
        profile={profile}
        plan={plan}
        hasProfile={hasProfile}
        isParent={isParent}
        isExample={isExample}
        demoEnabled={Boolean(meta?.demo_enabled)}
        canSavePlan={canSavePlan}
        loading={loading}
        onNavigate={navigate}
        onOpenPlan={openExistingPlan}
        onStartQuiz={startQuiz}
        onOpenAuth={openAuthScreen}
        onLogout={logout}
      />

      <header className="tb-header">
        <div className="tb-header-inner">
          <div className="header-start">
            <button
              type="button"
              className="menu-toggle"
              aria-label="Открыть меню"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              <Menu size={20} strokeWidth={1.8} aria-hidden="true" />
            </button>
            <button type="button" className="logo" onClick={() => navigate('home')}>
              <img src="/assets/logo.jpg?v=2" alt="" />
              <span>Т-Навигация</span>
            </button>
          </div>

          <nav className="main-nav" aria-label="Основная навигация">
            <button type="button" onClick={() => navigate('start')} aria-current={screen === 'start' ? 'page' : undefined}>
              Подбор
            </button>
            <button type="button" onClick={() => navigate('directory')} aria-current={screen === 'directory' ? 'page' : undefined}>
              Каталог
            </button>
            {hasProfile && (
              <button type="button" onClick={openExistingPlan} aria-current={(isParent ? isParentArea : isPlanArea) ? 'page' : undefined}>
                {isParent ? 'Кабинет родителя' : 'Мой план'}
              </button>
            )}
          </nav>

          <div className="header-actions">
            <button
              type="button"
              className="tb-account-btn"
              aria-current={screen === 'profile' ? 'page' : undefined}
              onClick={() => navigate('profile')}
            >
              <User size={18} strokeWidth={1.8} aria-hidden="true" />
              <span>Личный кабинет</span>
            </button>
            {screen !== 'auth' && (
              user ? (
                <button type="button" className="small" disabled={loading} onClick={logout}>
                  {isExample ? 'Закрыть пример' : 'Выйти'}
                </button>
              ) : (
                <button type="button" className="small" onClick={openAuthScreen}>
                  {canSavePlan ? 'Сохранить план' : 'Войти'}
                </button>
              )
            )}
          </div>
        </div>
      </header>

      <main id="content" className="shell" tabIndex={-1}>
        {isExample && (
          <div className="example-banner no-print" role="status">
            <span>Вы смотрите готовый пример маршрута (данные вымышленные).</span>
            <button type="button" className="link" disabled={loading} onClick={logout}>Выйти из примера</button>
          </div>
        )}
        {error && <p className="alert bad global-alert" role="alert" ref={errorNotice} tabIndex={-1}>{error}</p>}
        {restoring && isPersonalArea && <p role="status">Загружаем ваш маршрут…</p>}
        {!meta && (formStep >= 0 || ['quiz', 'catalog', 'industry', 'examples'].includes(screen)) && (
          <div className="stack narrow">
            <button type="button" className="back" onClick={() => navigate('home', true)}>← На главную</button>
            {metaError ? (
              <>
                <p role="alert">Справочник отраслей временно недоступен.</p>
                <button type="button" className="ghost" onClick={loadMeta}>Повторить</button>
              </>
            ) : <p role="status">Загружаем отрасли…</p>}
          </div>
        )}

        {screen === 'home' && (
          <HomeLanding
            demoEnabled={Boolean(meta?.demo_enabled)}
            citiesTotal={meta?.cities_total ?? 1492}
            loading={loading}
            faq={FAQ}
            onStart={() => navigate('start')}
            onExamples={() => navigate('examples')}
            onSelectRole={selectRole}
            onNavigate={navigate}
          />
        )}

        {screen === 'start' && (
          <section className="focused-page">
            <button type="button" className="back" onClick={() => navigate('home', true)}>← На главную</button>
            <h1>Выберите вашу роль</h1>
            <p className="desc">Подстроим вопросы, подбор программ и план подготовки под ваши цели.</p>
            <div className="options">
              {([
                ['school', 'Школьник', '7–11 класс: выбор колледжа, вуза, олимпиад и плана подготовки', 'school'],
                ['spo', 'Студент колледжа', 'Поступление в вуз без ЕГЭ, поиск стажировки или совмещение', 'student'],
                ['parent', 'Родитель', 'Сравнение расходов, контроль сроков подачи и нагрузки ребёнка', 'parent'],
              ] as const).map(([role, title, subtitle, art]) => (
                <button key={role} type="button" className="journey-choice" disabled={loading} onClick={() => selectRole(role)}>
                  <img src={`/assets/${art}.webp?v=2`} alt="" />
                  <span>
                    <span>{title}</span>
                    <span className="meta">{subtitle}</span>
                  </span>
                  <span className="arrow" aria-hidden="true">→</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {screen === 'examples' && meta && (
          <section className="focused-page" aria-labelledby="presets-heading">
            <button type="button" className="back" onClick={() => navigate('home', true)}>← На главную</button>
            <h1 id="presets-heading">Примеры в один клик</h1>
            {meta.demo_enabled ? (
              <>
                <div className="options">
                  {PRESETS.map((preset) => (
                    <button key={preset.key} type="button" className="preset" disabled={loading} onClick={() => loadPreset(preset.key)}>
                      <strong>{preset.title}</strong>
                      <span className="meta">{openingPreset === preset.key ? 'Открываем маршрут…' : preset.description}</span>
                      <span className="arrow" aria-hidden="true">→</span>
                    </button>
                  ))}
                </div>
                <span className="visually-hidden" role="status">{openingPreset ? 'Открываем маршрут…' : ''}</span>
              </>
            ) : <p>Сейчас готовые примеры недоступны.</p>}
          </section>
        )}

        {screen === 'help' && (
          <section className="focused-page faq">
            <button type="button" className="back" onClick={() => navigate('home')}>← На главную</button>
            <h1>Частые вопросы</h1>
            {FAQ.map(([q, a]) => (
              <details key={q}>
                <summary><span>{q}</span><span className="plus" aria-hidden="true">+</span></summary>
                <p>{a}</p>
              </details>
            ))}
          </section>
        )}

        {screen === 'directory' && (
          <ErrorBoundary>
            <NationalCatalog onBuildPlanForItem={buildPlanFromCatalogItem} onOpenHitl={() => navigate('hitl')} />
          </ErrorBoundary>
        )}

        {screen === 'hitl' && (
          <ErrorBoundary>
            <HitlReviewConsole
              user={user && !isExample ? user : null}
              onBack={() => navigate('directory', true)}
              onOpenAuth={openAuthScreen}
            />
          </ErrorBoundary>
        )}

        {screen === 'school' && (
          <section className="focused-page">
            <div className="narrow">
              <button type="button" className="back" onClick={() => navigate('start', true)}>← К выбору роли</button>
              <h1>Вы уже знаете, кем хотите стать?</h1>
              <div className="options">
                <button type="button" className="role" onClick={() => openCatalog('school')}>
                  <span>
                    <strong>Уже знаю цель</strong>
                    <span className="meta">Выбрать подходящую отрасль и профессию из списка</span>
                  </span>
                  <span className="arrow" aria-hidden="true">→</span>
                </button>
                <button type="button" className="role" onClick={startQuiz}>
                  <span>
                    <strong>Пока не знаю / нет цели</strong>
                    <span className="meta">Выбрать до 3 интересов и ответить на 3 связных вопроса</span>
                  </span>
                  <span className="arrow" aria-hidden="true">→</span>
                </button>
              </div>
            </div>
          </section>
        )}

        {screen === 'student' && (
          <section className="focused-page">
            <div className="narrow">
              <button type="button" className="back" onClick={() => navigate('start', true)}>← К выбору роли</button>
              <h1>Что вы планируете после колледжа?</h1>
              <div className="options">
                {([
                  ['vuz', 'Поступить в вуз', 'Подберём способ поступления: внутренние экзамены, ЕГЭ, олимпиады или целевое'],
                  ['internship', 'Найти стажировку', 'Подберём стажировки и практические шаги для портфолио'],
                  ['combo', 'Вуз и стажировка', 'Объединим общие темы подготовки в одном плане'],
                ] as const).map(([mode, title, description]) => (
                  <button
                    key={mode}
                    type="button"
                    className="role"
                    onClick={() => {
                      setProfile((p) => ({
                        ...p,
                        goal_mode: mode,
                        vuz_admission_track: mode === 'internship' ? null : (p.vuz_admission_track ?? 'vi_spo'),
                      }));
                      openForm('student');
                    }}
                  >
                    <span>
                      <strong>{title}</strong>
                      <span className="meta">{description}</span>
                    </span>
                    <span className="arrow" aria-hidden="true">→</span>
                  </button>
                ))}
              </div>
              <div className="row quiet-actions">
                <button type="button" className="link" onClick={startQuiz}>
                  Не определились с отраслью? Тест интересов →
                </button>
                <button type="button" className="link" onClick={() => openDirectory('', 'internship')}>
                  Уже знаете компанию? Найти в каталоге →
                </button>
              </div>
            </div>
          </section>
        )}

        {screen === 'quiz' && meta && (
          <QuizQuestions
            quizStep={quizStep}
            interests={meta.quiz_interests ?? []}
            selectedInterests={selectedInterests}
            selectedOptions={selectedQuizOptions}
            loading={loading}
            setQuizStep={setQuizStep}
            onToggleInterest={toggleQuizInterest}
            onSelectOption={selectQuizOption}
            onBack={() => navigate(quizBack, true)}
            onFinish={finishQuiz}
          />
        )}

        {screen === 'quizResult' && quizResult && (
          <QuizResults
            quizResult={quizResult}
            onRestart={startQuiz}
            onCatalog={() => openCatalog('quizResult')}
            onChoose={(rec) => {
              setIndustryId(rec.industry_id);
              chooseIndustry(rec.name, rec.jobs[0]);
              openForm('quizResult');
            }}
          />
        )}

        {/* ============ ОТРАСЛИ И ПРОФЕССИИ ============ */}
        {screen === 'catalog' && meta && (
          <section className="focused-page">
            <button type="button" className="back" onClick={() => navigate(catalogBack, true)}>← Назад</button>
            <h1>Отрасли и направления</h1>
            <p className="desc">Выберите отрасль, в которой вы хотите развиваться, или воспользуйтесь поиском по профессиям.</p>
            <input
              type="search"
              className="search"
              aria-label="Поиск отрасли или профессии"
              placeholder="Найдите отрасль или профессию"
              value={searchQuery}
              onChange={(e) => { setSearchQuery(e.target.value); setDirectionCount(8); }}
            />
            <div className="options">
              {(() => {
                const q = searchQuery.trim().toLowerCase().replaceAll('ё', 'е');
                const list = meta.industries.filter((ind) =>
                  [ind.name, ind.description ?? '', ind.category ?? '', ...ind.jobs]
                    .join(' ')
                    .toLowerCase()
                    .replaceAll('ё', 'е')
                    .includes(q),
                );
                if (!list.length) return <p className="note">Ничего не нашлось. Попробуйте другое слово.</p>;
                return (
                  <>
                    {list.slice(0, directionCount).map((ind) => (
                      <button key={ind.id} type="button" className="cat" onClick={() => { setIndustryId(ind.id); navigate('industry'); }}>
                        <img src={`/assets/${ind.icon}.webp?v=2`} alt="" loading="lazy" decoding="async" />
                        <span className="cat-body">
                          <span className="cat-title">{ind.name}</span>
                          {ind.description && <span className="cat-desc">{ind.description}</span>}
                        </span>
                        <span className="arrow" aria-hidden="true">›</span>
                      </button>
                    ))}
                    {list.length > directionCount && (
                      <button type="button" className="link" onClick={() => setDirectionCount((count) => count + 8)}>
                        Показать ещё отрасли ({list.length - directionCount})
                      </button>
                    )}
                  </>
                );
              })()}
            </div>
          </section>
        )}

        {/* ============ ВЫБОР ПРОФЕССИИ В ОТРАСЛИ ============ */}
        {screen === 'industry' && industry && (
          <section className="focused-page">
            <button type="button" className="back" onClick={() => navigate('catalog', true)}>← Все отрасли</button>
            <h1>{industry.name}</h1>
            <p className="desc">
              {industry.description ? `${industry.description} ` : ''}
              Выберите профессию или перейдите к подбору по всей отрасли.
            </p>
            <div className="options">
              {industry.jobs.map((job) => (
                <button
                  key={job}
                  type="button"
                  aria-pressed={profile.target_profession === job}
                  className={`opt ${profile.target_profession === job ? 'active' : ''}`}
                  onClick={() => chooseIndustry(industry.name, job)}
                >
                  <span className="dot" />
                  <span>{job}</span>
                </button>
              ))}
            </div>
            <div className="stack quiet-actions">
              <button type="button" className="btn" onClick={() => { chooseIndustry(industry.name); openForm('industry'); }}>
                Указать параметры поступления →
              </button>
              <details>
                <summary><span>Попробовать мини-задание</span><span className="plus" aria-hidden="true">+</span></summary>
                <p>{industry.task}</p>
              </details>
            </div>
          </section>
        )}

        {/* ============ АНКЕТА (3 ШАГА) ============ */}
        {formStep >= 0 && meta && (
          <section className="focused-page">
            <button type="button" className="back" onClick={() => navigate(formStep === 0 ? formBack : FORM_STEPS[formStep - 1], true)}>
              ← Назад
            </button>
            <p className="step-caption">Шаг {formStep + 1} из {FORM_STEPS.length}</p>
            <h1>{formHeadings[formStep]}</h1>

            {formStep === 0 && isParent && !isExample && !formProfile.id && (
              <div className="tabs" role="group" aria-label="Способ заполнения для родителя" style={{ marginBottom: 18 }}>
                <button
                  type="button"
                  className={parentEntryMode === 'form' ? 'active' : ''}
                  aria-pressed={parentEntryMode === 'form'}
                  onClick={() => setParentEntryMode('form')}
                >
                  Заполнить за ребёнка
                </button>
                <button
                  type="button"
                  className={parentEntryMode === 'code' ? 'active' : ''}
                  aria-pressed={parentEntryMode === 'code'}
                  onClick={() => setParentEntryMode('code')}
                >
                  Ввести код от ребёнка
                </button>
              </div>
            )}

            {formStep === 0 && isParent && !isExample && !formProfile.id && parentEntryMode === 'code' ? (
              <form className="panel stack" onSubmit={importChild}>
                <p className="meta">
                  Ребёнок может создать одноразовый код в настройках своего плана — мы подключим его цели, сроки и бюджет без передачи личных оценок.
                </p>
                <label>
                  Одноразовый код подборки
                  <input
                    type="text"
                    required
                    minLength={12}
                    maxLength={80}
                    autoComplete="off"
                    placeholder="Вставьте код, полученный от ребёнка"
                    value={importCode}
                    onChange={(e) => setImportCode(e.target.value)}
                  />
                </label>
                <button className="btn" type="submit" disabled={loading}>Открыть подборку</button>
              </form>
            ) : (
            <form className="profile-form stack" onSubmit={submitForm}>
              {formStep === 0 && (
                <div className="stack" key="goal">
                  {isParent && (
                    <>
                      <label>
                        Имя ребёнка (необязательно)
                        <input
                          type="text"
                          maxLength={40}
                          placeholder="Например, Артём"
                          value={formProfile.label}
                          onChange={(e) => setProfileDraft({ ...formProfile, label: e.target.value })}
                        />
                      </label>
                      <fieldset>
                        <legend>Где сейчас учится ребёнок?</legend>
                        <div className="row form-chips" role="group" aria-label="Где учится ребёнок">
                          <button
                            type="button"
                            className={`ghost ${!childInCollege ? 'on' : ''}`}
                            aria-pressed={!childInCollege}
                            onClick={() => {
                              const nextGrade = formProfile.grade ?? 9;
                              const nextGoal = formProfile.goal_mode === 'vuz' && nextGrade >= 9 ? 'vuz' : 'college';
                              setProfileDraft({
                                ...formProfile,
                                grade: nextGrade,
                                fgos_code: null,
                                goal_mode: nextGoal,
                                target_year: defaultTargetYear(nextGrade, nextGoal),
                                vuz_admission_track: nextGoal === 'vuz' ? 'ege' : null,
                              });
                            }}
                          >
                            Школа (7–11 класс)
                          </button>
                          <button
                            type="button"
                            className={`ghost ${childInCollege ? 'on' : ''}`}
                            aria-pressed={childInCollege}
                            onClick={() => setProfileDraft({
                              ...formProfile,
                              grade: null,
                              gpa: null,
                              goal_mode: formProfile.goal_mode === 'college' ? 'vuz' : formProfile.goal_mode,
                              target_year: firstCampaign,
                              vuz_admission_track: formProfile.goal_mode === 'internship' ? null : 'vi_spo',
                            })}
                          >
                            Колледж
                          </button>
                        </div>
                      </fieldset>
                    </>
                  )}

                  {/* Отрасль — если только что выбрали на предыдущем экране, показываем компактно с кнопкой Изменить */}
                  {!editingIndustry ? (
                    <div className="summary-strip">
                      <div>
                        <span className="meta">Выбранная отрасль</span>
                        <strong>{formProfile.industry}{formProfile.target_profession ? ` · ${formProfile.target_profession}` : ''}</strong>
                      </div>
                      <button type="button" className="link" onClick={() => setEditingIndustry(true)}>Изменить</button>
                    </div>
                  ) : (
                    <label>
                      {isParent ? 'Отрасль, которая интересна ребёнку' : 'Отрасль, которая вам интересна'}
                      <select
                        value={formProfile.industry}
                        onChange={(e) => setProfileDraft({ ...formProfile, industry: e.target.value, target_profession: null })}
                      >
                        {meta.industries.map(({ name }) => <option key={name}>{name}</option>)}
                      </select>
                    </label>
                  )}

                  {isCollegeStudentFlow ? (
                    <>
                      {/* Цель после колледжа — для студента, пришедшего с /student, не дублируем выпадающий список */}
                      {isSpo && !editingSpoGoal ? (
                        <div className="summary-strip">
                          <div>
                            <span className="meta">Цель после колледжа</span>
                            <strong>{GOAL_SHORT_LABEL[formProfile.goal_mode] || formProfile.goal_mode}</strong>
                          </div>
                          <button type="button" className="link" onClick={() => setEditingSpoGoal(true)}>Изменить</button>
                        </div>
                      ) : (
                        <label>
                          {isParent ? 'Что ребёнок планирует после колледжа?' : 'Что вы планируете после колледжа?'}
                          <select
                            value={formProfile.goal_mode}
                            onChange={(e) => {
                              const nextMode = e.target.value as 'vuz' | 'internship' | 'combo';
                              setProfileDraft({
                                ...formProfile,
                                goal_mode: nextMode,
                                vuz_admission_track: nextMode === 'internship' ? null : (formProfile.vuz_admission_track ?? 'vi_spo'),
                              });
                            }}
                          >
                            <option value="vuz">Поступить в вуз</option>
                            <option value="internship">Найти стажировку</option>
                            <option value="combo">Поступить в вуз и найти стажировку</option>
                          </select>
                        </label>
                      )}

                      {!isInternshipOnly && (
                        <label>
                          {isParent ? 'Специальность ребёнка в колледже (если знаете)' : 'Специальность в колледже (если знаете)'}
                          <select
                            value={formProfile.fgos_code ?? ''}
                            onChange={(e) => setProfileDraft({ ...formProfile, fgos_code: e.target.value || null })}
                          >
                            <option value="">Не знаю или другая специальность</option>
                            {meta.fgos_specialties.map((f) => (
                              <option key={f.code} value={f.code}>{f.code} — {f.name}</option>
                            ))}
                          </select>
                          <span className="meta">Проверим, можно ли поступать в вуз по внутренним экзаменам без ЕГЭ.</span>
                        </label>
                      )}
                    </>
                  ) : (
                    <>
                      <label>
                        {isParent ? 'Класс, в котором учится ребёнок' : 'Класс, в котором вы учитесь'}
                        <select
                          value={formProfile.grade || 9}
                          onChange={(e) => {
                            const nextGrade = Number(e.target.value);
                            const nextGoal = nextGrade >= 10 && formProfile.goal_mode === 'college' ? 'vuz' : formProfile.goal_mode;
                            setProfileDraft({
                              ...formProfile,
                              grade: nextGrade,
                              goal_mode: nextGoal,
                              target_year: defaultTargetYear(nextGrade, nextGoal),
                              vuz_admission_track: nextGoal === 'vuz' ? (formProfile.vuz_admission_track ?? 'ege') : null,
                            });
                          }}
                        >
                          {[7, 8, 9, 10, 11].map((g) => <option key={g} value={g}>{g} класс</option>)}
                        </select>
                      </label>

                      <label>
                        {isParent ? 'Куда планирует поступать ребёнок?' : 'Куда вы планируете поступать?'}
                        <select
                          value={formProfile.goal_mode}
                          onChange={(e) => {
                            const nextMode = e.target.value as 'college' | 'vuz';
                            const g = formProfile.grade ?? 9;
                            setProfileDraft({
                              ...formProfile,
                              goal_mode: nextMode,
                              target_year: defaultTargetYear(g, nextMode),
                              vuz_admission_track: nextMode === 'vuz' ? (formProfile.vuz_admission_track ?? 'ege') : null,
                            });
                          }}
                        >
                          <option value="college">{(formProfile.grade ?? 9) <= 9 ? 'В колледж после 9 класса' : 'В колледж'}</option>
                          <option value="vuz">{(formProfile.grade ?? 9) <= 9 ? 'В 10–11 класс и далее в вуз' : 'В вуз'}</option>
                        </select>
                      </label>
                    </>
                  )}

                  {showVuzTracks && roleTracks.length > 0 && (
                    <fieldset>
                      <legend>{isParent ? 'Как ребёнок планирует поступать в вуз?' : 'Как вы планируете поступать в вуз?'}</legend>
                      <div className="vuz-track-grid" role="group" aria-label="Способы поступления в вуз">
                        {roleTracks.map((track) => {
                          const selected = (formProfile.vuz_admission_track ?? (isCollegeStudentFlow ? 'vi_spo' : 'ege')) === track.id;
                          return (
                            <button
                              key={track.id}
                              type="button"
                              aria-pressed={selected}
                              className={`vuz-track-card ${selected ? 'active' : ''}`}
                              onClick={() => setProfileDraft({ ...formProfile, vuz_admission_track: track.id })}
                            >
                              <span className="dot" style={{ marginTop: 2 }} />
                              <span className="vuz-track-body">
                                <span className="vuz-track-title">{track.title}</span>
                                <span className="meta">{track.description}</span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>
                  )}
                </div>
              )}

              {formStep === 1 && (() => {
                const relocation = formProfile.relocation_pref ?? 'home';
                const isVuzSchool = !isCollegeStudentFlow && formProfile.goal_mode === 'vuz';
                const hasInternshipGoal = formProfile.goal_mode === 'internship' || formProfile.goal_mode === 'combo';
                const recommendedEge = meta.industry_ege_subjects?.[formProfile.industry] ?? [];
                const egeList = meta.ege_subjects ?? [];
                const orderedEge = [
                  ...recommendedEge,
                  ...egeList.filter((s) => !recommendedEge.includes(s)),
                ];
                const chosenEge = formProfile.ege_subjects ?? [];
                const toggleEge = (subj: string) => {
                  const next = chosenEge.includes(subj)
                    ? chosenEge.filter((s) => s !== subj)
                    : chosenEge.length < 6 ? [...chosenEge, subj] : chosenEge;
                  setProfileDraft({ ...formProfile, ege_subjects: next });
                };

                return (
                <div className="stack" key="location">
                  {relocation !== 'online' && (
                    <CityPicker
                      label={
                        isParent
                          ? 'Город, в котором планирует учиться ребёнок'
                          : isSpo
                            ? isInternshipOnly ? 'Город, в котором вы ищете стажировку' : 'Город, в котором вы планируете учиться или стажироваться'
                            : 'Город, в котором вы планируете учиться'
                      }
                      value={formProfile.city}
                      fallbackCities={meta.cities ?? []}
                      onChange={(nextCity) => setProfileDraft({ ...formProfile, city: nextCity })}
                      placeholder="Введите любой город России (например, Казань, Краснодар, Орёл)…"
                    />
                  )}

                  <fieldset>
                    <legend>{isParent ? 'Готовность ребёнка к переезду' : 'Готовность к переезду'}</legend>
                    <div className="row form-chips" role="group" aria-label="Готовность к переезду">
                      {([
                        ['home', 'Только этот город'],
                        ['relocate', 'Готов к переезду (любой город)'],
                        ['online', 'Только онлайн / удалённо'],
                      ] as const).map(([val, title]) => (
                        <button
                          key={val}
                          type="button"
                          className={`ghost ${relocation === val ? 'on' : ''}`}
                          aria-pressed={relocation === val}
                          onClick={() => setProfileDraft({
                            ...formProfile,
                            relocation_pref: val,
                            needs_dorm: val === 'relocate' ? Boolean(formProfile.needs_dorm) : false,
                            format_pref: val === 'online' ? 'Онлайн' : formProfile.format_pref === 'Онлайн' ? 'Любой' : formProfile.format_pref,
                          })}
                        >
                          {title}
                        </button>
                      ))}
                    </div>
                    {relocation === 'relocate' && !isInternshipOnly && (
                      <label className="guide-checkbox" style={{ marginTop: 10 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(formProfile.needs_dorm)}
                          onChange={(e) => setProfileDraft({ ...formProfile, needs_dorm: e.target.checked })}
                        />
                        <span>{isParent ? 'Ребёнку нужно общежитие' : 'Нужно общежитие при переезде'}</span>
                      </label>
                    )}
                  </fieldset>

                  {isCollegeStudentFlow ? (
                    <label>
                      {isParent ? 'Удобный формат для ребёнка' : 'Удобный формат обучения или стажировки'}
                      <select value={formProfile.format_pref} onChange={(e) => setProfileDraft({ ...formProfile, format_pref: e.target.value })}>
                        {['Любой', 'Очно', 'Гибрид', 'Онлайн'].map((f) => <option key={f}>{f}</option>)}
                      </select>
                    </label>
                  ) : isVuzSchool ? (
                    <>
                      {orderedEge.length > 0 && (
                        <fieldset>
                          <legend>{isParent ? 'Какие предметы ЕГЭ планирует сдавать ребёнок?' : 'Какие предметы ЕГЭ вы планируете сдавать?'}</legend>
                          <span className="meta" style={{ display: 'block', marginTop: 2 }}>
                            {recommendedEge.length > 0
                              ? `Для отрасли обычно нужны: ${recommendedEge.join(', ')}. Можно пропустить.`
                              : 'Выберите нужные предметы (необязательно).'}
                          </span>
                          <div className="skill-list" role="group" aria-label="Предметы ЕГЭ" style={{ marginTop: 10 }}>
                            {orderedEge.map((subj) => {
                              const on = chosenEge.includes(subj);
                              return (
                                <button
                                  key={subj}
                                  type="button"
                                  className={`skill-option ${on ? 'on' : ''}`}
                                  aria-pressed={on}
                                  onClick={() => toggleEge(subj)}
                                >
                                  {on ? '✓ ' : '+ '}{subj}
                                </button>
                              );
                            })}
                          </div>
                        </fieldset>
                      )}

                      <div className="stack" style={{ gap: 8 }}>
                        <label>
                          {isParent ? 'Примерный балл пробников ЕГЭ ребёнка (за 3 предмета)' : 'Примерный балл по пробникам ЕГЭ (сумма за 3 предмета)'}
                          <input
                            type="number"
                            min={0}
                            max={310}
                            step={1}
                            value={formProfile.mock_ege_score ?? ''}
                            placeholder="Например, 235 — или нажмите «Пока не знаю»"
                            onChange={(e) => setProfileDraft({
                              ...formProfile,
                              mock_ege_score: e.target.value === '' ? null : Number(e.target.value),
                            })}
                          />
                        </label>
                        <div className="row" style={{ gap: 8 }}>
                          <button
                            type="button"
                            className={`ghost ${formProfile.mock_ege_score == null ? 'on' : ''}`}
                            aria-pressed={formProfile.mock_ege_score == null}
                            onClick={() => setProfileDraft({ ...formProfile, mock_ege_score: null })}
                          >
                            Пока не знаю
                          </button>
                          <span className="meta">Поможет оценить запас баллов до проходного ориентира.</span>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <label>
                        {isParent ? 'Средний балл аттестата ребёнка' : 'Средний балл аттестата'}
                        <input
                          type="number"
                          step="0.01"
                          min="3"
                          max="5"
                          value={formProfile.gpa ?? ''}
                          placeholder="Можно пропустить (например, 4.50)"
                          onChange={(e) => setProfileDraft({ ...formProfile, gpa: e.target.value ? Number(e.target.value) : null })}
                        />
                        <span className="meta">От 3.00 до 5.00 — помогает оценить шансы на бюджетные места в колледже.</span>
                      </label>

                      <details className="bare">
                        <summary>{isParent ? 'Посчитать средний балл по оценкам ребёнка' : 'Посчитать средний балл аттестата по оценкам'}</summary>
                        <div className="row" style={{ marginTop: 10 }}>
                          <input
                            type="text"
                            aria-label="Оценки через пробел"
                            placeholder="5 4 5 5 4 …"
                            value={grades}
                            onChange={(e) => setGrades(e.target.value)}
                            style={{ flex: 1, marginTop: 0 }}
                          />
                          <button
                            type="button"
                            className="ghost"
                            disabled={calcGpa === null || calcGpa < 3}
                            onClick={() => calcGpa && calcGpa >= 3 && setProfileDraft({ ...formProfile, gpa: Number(calcGpa.toFixed(2)) })}
                          >
                            {calcGpa ? `Подставить ${calcGpa.toFixed(2)}` : 'Подставить'}
                          </button>
                        </div>
                        {calcGpa !== null && calcGpa < 3 && (
                          <p className="note warn" style={{ paddingTop: 6 }}>
                            Средний балл ниже 3.00 — для получения аттестата нужны итоговые оценки не ниже «3».
                          </p>
                        )}
                        <p className="note" style={{ paddingTop: 8 }}>Оценки обрабатываются только в вашем браузере и никуда не отправляются.</p>
                      </details>
                    </>
                  )}

                  {hasInternshipGoal && (
                    <>
                      <fieldset>
                        <legend>Оплата стажировки</legend>
                        <div className="row form-chips" role="group" aria-label="Оплата стажировки">
                          <button
                            type="button"
                            className={`ghost ${!formProfile.paid_internship_only ? 'on' : ''}`}
                            aria-pressed={!formProfile.paid_internship_only}
                            onClick={() => setProfileDraft({ ...formProfile, paid_internship_only: false })}
                          >
                            Любая
                          </button>
                          <button
                            type="button"
                            className={`ghost ${formProfile.paid_internship_only ? 'on' : ''}`}
                            aria-pressed={Boolean(formProfile.paid_internship_only)}
                            onClick={() => setProfileDraft({ ...formProfile, paid_internship_only: true })}
                          >
                            Только оплачиваемая
                          </button>
                        </div>
                      </fieldset>

                      <div className="stack" style={{ gap: 4 }}>
                        <label className="guide-checkbox">
                          <input
                            type="checkbox"
                            checked={Boolean(formProfile.has_resume)}
                            onChange={(e) => setProfileDraft({ ...formProfile, has_resume: e.target.checked })}
                          />
                          <span>{isParent ? 'У ребёнка уже есть готовое резюме' : 'Уже есть готовое резюме'}</span>
                        </label>
                        <span className="meta">
                          {formProfile.has_resume
                            ? 'Зачтём шаг составления резюме автоматически.'
                            : 'Если резюме ещё нет — добавим его подготовку в ваш план.'}
                        </span>
                      </div>
                    </>
                  )}

                  {!isInternshipOnly && (
                    <label>
                      {isParent ? 'Планируемый год поступления ребёнка' : 'Планируемый год поступления'}
                      <select value={formProfile.target_year} onChange={(e) => setProfileDraft({ ...formProfile, target_year: Number(e.target.value) })}>
                        {Array.from({ length: 5 }, (_, i) => firstCampaign + i).map((y) => <option key={y} value={y}>Лето {y}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                );
              })()}

              {formStep === 2 && (
                <div className="stack" key="pace">
                  {!isInternshipOnly && (
                    <fieldset>
                      <legend>{isParent ? 'Бюджет семьи на обучение в год' : 'Бюджет на обучение в год'}</legend>
                      <div className="row form-chips" role="group" aria-label="Варианты бюджета">
                        {BUDGET_CHIPS.map(([value, caption]) => (
                          <button
                            type="button"
                            key={value}
                            className={`ghost ${!hasCustomBudget && formProfile.budget_rub === value ? 'on' : ''}`}
                            aria-pressed={!hasCustomBudget && formProfile.budget_rub === value}
                            onClick={() => { setCustomBudget(null); setProfileDraft({ ...formProfile, budget_rub: value }); }}
                          >
                            {caption}
                          </button>
                        ))}
                        <button
                          type="button"
                          className={`ghost ${hasCustomBudget ? 'on' : ''}`}
                          aria-pressed={hasCustomBudget}
                          onClick={() => setCustomBudget(customBudget ?? (hasCustomBudget ? String(formProfile.budget_rub) : ''))}
                        >
                          Своя сумма
                        </button>
                      </div>
                      {hasCustomBudget && (
                        <label className="custom-budget">
                          Сумма, ₽
                          <input
                            type="number"
                            min={0}
                            max={100000000}
                            step={1}
                            required
                            inputMode="numeric"
                            value={customBudget ?? formProfile.budget_rub}
                            onChange={(e) => {
                              setCustomBudget(e.target.value);
                              setProfileDraft({ ...formProfile, budget_rub: Number(e.target.value) });
                            }}
                          />
                        </label>
                      )}
                    </fieldset>
                  )}

                  <label>
                    {isParent
                      ? `Комфортная нагрузка для ребёнка: ${formProfile.hours_per_week} ч в неделю`
                      : `Время на подготовку к обучению и поступлению: ${formProfile.hours_per_week} ч в неделю`}
                    <input
                      type="range"
                      min={1}
                      max={25}
                      value={formProfile.hours_per_week}
                      onChange={(e) => setProfileDraft({ ...formProfile, hours_per_week: Number(e.target.value) })}
                    />
                  </label>

                  <SkillPicker
                    skills={formProfile.skills ?? []}
                    onChange={(nextSkills) => setProfileDraft({ ...formProfile, skills: nextSkills })}
                    catalog={meta.skills_catalog ?? []}
                    industryId={formIndustryObj?.id}
                    title={isParent ? 'Навыки ребёнка (необязательно)' : 'Ваши навыки (необязательно)'}
                    hint="Выберите подходящие навыки или найдите нужный через поиск."
                  />

                  <PortfolioDraftEditor
                    drafts={draftAchievements}
                    existing={formProfile.id ? achievements : []}
                    topics={meta.topics ?? []}
                    industryName={formProfile.industry}
                    isParent={isParent}
                    onAddDraft={(item) => setDraftAchievements((prev) => [...prev, item])}
                    onRemoveDraft={(id) => setDraftAchievements((prev) => prev.filter((item) => item.id !== id))}
                  />
                </div>
              )}

              <button className="btn" disabled={loading} type="submit">
                {formStep < FORM_STEPS.length - 1 ? 'Дальше →' : loading ? 'Подбираем варианты…' : 'Показать варианты →'}
              </button>
            </form>
            )}
          </section>
        )}

        {/* ============ ИНСТРУКЦИЯ ПЕРЕД ПЛАНОМ ============ */}
        {screen === 'planGuide' && (
          <PlanGuide
            hasPlan={Boolean(plan)}
            hasEvaluation={Boolean(evaluation)}
            onBack={() => navigate(plan ? 'dashboard' : hasProfile ? 'formPace' : 'home', true)}
            onContinue={() => navigate(plan ? 'dashboard' : evaluation ? 'planOptions' : 'start')}
          />
        )}

        {/* ============ ПЛАН ============ */}
        {isPlanArea && evaluation && (
          <ErrorBoundary key={profile.id}>
            <DashboardPlan
              screen={screen}
              onNavigate={navigate}
              profile={profile}
              evaluation={evaluation}
              plan={plan}
              achievements={achievements}
              topics={meta?.topics || []}
              beginUpdate={() => beginBundleUpdate(profile.id)}
              onEditProfile={() => openForm(screen)}
              onOpenCatalog={openDirectory}
              onOpenGuide={() => navigate('planGuide')}
              onChangeGoal={changeGoal}
              onSwitchToRelocate={switchToRelocate}
              isExample={isExample}
              isParent={isParent}
              onBack={isParent ? () => navigate('parent', true) : undefined}
            />
          </ErrorBoundary>
        )}
        {isPlanArea && !evaluation && !restoring && (
          <section className="focused-page">
            <h1>Плана пока нет</h1>
            <button type="button" className="btn auto" onClick={() => navigate('start')}>Подобрать маршрут →</button>
          </section>
        )}

        {/* ============ РОДИТЕЛЬ ============ */}
        {isParentArea && evaluation && (
          <ErrorBoundary key={profile.id}>
            <ParentDashboard
              screen={screen}
              onNavigate={navigate}
              profiles={profiles.filter((p) => isExample || p.role === 'parent')}
              onEditChild={() => openForm('parent')}
              onAddChild={isExample ? undefined : () => { setGrades(''); openForm('parent', { ...DEFAULT_PROFILE, role: 'parent', label: '' }); }}
              activeProfile={profile}
              evaluation={evaluation}
              plan={plan}
              onSelectChild={(id) => run(async () => { await loadBundle(id); })}
              onOpenPlan={() => navigate(plan ? 'dashboard' : 'planOptions')}
              onUpdateBudget={updateBudget}
              onSoftenPace={softenPace}
            />
          </ErrorBoundary>
        )}

        {isParentArea && !evaluation && !restoring && (
          <div className="stack narrow">
            <h1>Кабинет родителя</h1>
            <button type="button" className="btn auto" onClick={() => selectRole('parent')}>Добавить профиль</button>
          </div>
        )}

        {/* ============ ЛИЧНЫЙ КАБИНЕТ / ПРОФИЛЬ ============ */}
        {screen === 'profile' && (
          <ProfileScreen
            user={user}
            profile={profile}
            profiles={profiles}
            plan={plan}
            planHistory={planHistory}
            achievements={achievements}
            meta={meta}
            hasProfile={hasProfile}
            isExample={isExample}
            onUpdateUser={(nextUser, nextProfiles) => {
              setUser(nextUser);
              if (nextProfiles) setProfiles(nextProfiles);
            }}
            onSwitchRole={switchAccountRole}
            onSaveSkills={saveProfileSkills}
            onSelectProfile={(id) => run(async () => { await loadBundle(id); })}
            onEditProfile={() => openForm('profile')}
            onChangeGoal={changeGoal}
            onRestorePlan={restoreArchivedPlan}
            onNavigate={navigate}
            onStartQuiz={startQuiz}
            onOpenAuth={openAuthScreen}
            onLogout={logout}
          />
        )}

        {/* ============ СТЕНД ЗАЩИТЫ ============ */}
        {screen === 'demo' && meta && !meta.demo_enabled && <h1>Стенд отключён</h1>}
        {screen === 'demo' && meta?.demo_enabled && (
          <DemoConsole onAgentUpdated={refreshActive} onOpenSpoPlan={() => loadPreset('spo_combo')} />
        )}

        {screen === 'auth' && (
          <AuthScreen
            {...{ authMode, authEmail, authName, authPass, authRole, authError, loading, setAuthMode, setAuthEmail, setAuthName, setAuthPass, setAuthRole }}
            onSubmit={submitAuth}
            onBack={() => navigate(authBack, true)}
          />
        )}
      </main>

      <SiteFooter
        demoEnabled={Boolean(meta?.demo_enabled)}
        citiesTotal={meta?.cities_total ?? 1492}
        loading={loading}
        onNavigate={navigate}
        onSelectRole={selectRole}
        onStartQuiz={startQuiz}
        onOpenCatalog={() => openCatalog(screen)}
        onOpenDirectory={openDirectory}
      />
    </div>
  );
}
