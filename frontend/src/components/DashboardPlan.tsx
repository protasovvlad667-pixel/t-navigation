import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bundle } from '../app/profileBundle';
import type { PlanScreen } from '../app/navigation';
import { ExternalLink } from './ExternalLink';
import { inferTopicsFromTitle } from '../app/achievementTopics';
import { api } from '../api';
import { fmtDate, fmtRub, fmtShort, parseChanges, TYPE_LABEL } from '../format';
import type {
  ProfileData, EvaluationResult, PlanData, AchievementItem, TopicMeta, OverloadOption, ProgramCard,
} from '../types';

interface Props {
  screen: PlanScreen;
  onNavigate: (screen: PlanScreen, back?: boolean) => void;
  profile: ProfileData;
  evaluation: EvaluationResult;
  plan: PlanData | null;
  achievements: AchievementItem[];
  topics: TopicMeta[];
  beginUpdate: () => (changes: Partial<Bundle>) => void;
  onEditProfile: () => void;
  onOpenCatalog: (city?: string, kind?: 'university' | 'college' | 'internship') => void;
  onOpenGuide: () => void;
  onChangeGoal?: () => Promise<void>;
  onSwitchToRelocate?: () => Promise<void>;
  isExample: boolean;
  isParent?: boolean;
  onBack?: () => void;
}

const TITLES: Record<PlanScreen, string> = {
  dashboard: 'Мой план',
  planSteps: 'Все шаги',
  planOptions: 'Ваши варианты',
  planDates: 'Сроки и документы',
  planSettings: 'Настройки плана',
  planAchievements: 'Достижения и портфолио',
};

const STATUS_TEXT: Record<string, [string, string]> = {
  verified: ['Подтверждено', 'ok'],
  pending: ['Ожидает проверки', 'warn'],
  rejected: ['Не прошло проверку', 'bad'],
};

function normCity(value?: string | null): string {
  return (value ?? '').trim().toLowerCase().replaceAll('ё', 'е').replace(/^г\.\s*/, '');
}

function isOnlineProgram(p: ProgramCard): boolean {
  const blob = `${p.city} ${p.format}`.toLowerCase();
  return blob.includes('онлайн') || blob.includes('удалённо') || blob.includes('удаленно') || blob.includes('все регионы');
}

function isLocalProgram(p: ProgramCard, targetCityNorm: string): boolean {
  if (!targetCityNorm) return true;
  const pCity = normCity(p.city);
  return pCity === targetCityNorm || pCity.startsWith(`${targetCityNorm} `) || pCity.startsWith(`${targetCityNorm}(`);
}

function isTechIndustry(industryName?: string): boolean {
  const lower = (industryName ?? '').toLowerCase();
  return !lower || lower.includes('информацион') || lower.includes('инженер') || lower.includes('ит');
}

export function DashboardPlan({
  screen, onNavigate, profile, evaluation, plan, achievements, topics,
  beginUpdate, onEditProfile, onBack, onOpenCatalog, onOpenGuide, onChangeGoal, onSwitchToRelocate, isExample, isParent = false,
}: Props) {
  const view = plan || screen === 'planAchievements' || screen === 'planDates' ? screen : 'planOptions';
  const [selection, setSelectedIds] = useState<number[]>(
    plan?.selected_program_ids ?? [],
  );
  const [selectedDirIds, setSelectedDirIds] = useState<string[]>([]);
  const [hoursDraft, setHoursDraft] = useState(profile.hours_per_week);
  const [savingHours, setSavingHours] = useState(false);
  const [togglingStepId, setTogglingStepId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shownDirCount, setShownDirCount] = useState(6);
  const [shareCode, setShareCode] = useState('');
  const nextAction = useRef<HTMLElement>(null);
  const [focusNext, setFocusNext] = useState(false);
  const [activeStepId, setActiveStepId] = useState<number | null>(null);
  const selectedIds = selection.filter((id) => evaluation.recommended.some((p) => p.id === id));

  const targetCityDisplay = evaluation.city_directory?.city || profile.city;
  const targetCityNorm = normCity(targetCityDisplay);

  const { localCurated, onlineCurated, otherCityCurated } = useMemo(() => {
    const local: ProgramCard[] = [];
    const online: ProgramCard[] = [];
    const other: ProgramCard[] = [];
    for (const p of evaluation.recommended) {
      if (isLocalProgram(p, targetCityNorm)) local.push(p);
      else if (isOnlineProgram(p)) online.push(p);
      else other.push(p);
    }
    return { localCurated: local, onlineCurated: online, otherCityCurated: other };
  }, [evaluation.recommended, targetCityNorm]);

  // Показываем только осмысленные причины отсева (бюджет, балл, часы, специальность), без шума «Другая цель»
  const meaningfulRejected = useMemo(
    () => evaluation.rejected.filter((p) => !p.rejection_reasons.every((r) => r === 'Другая цель подготовки')),
    [evaluation.rejected],
  );

  // Сортируем темы для добавления достижений с приоритетом выбранной отрасли
  const sortedTopics = useMemo(() => {
    const rank = (t: TopicMeta) => (
      t.category === profile.industry ? 0 : ['Общее', 'Карьера', 'Организация'].includes(t.category) ? 1 : 2
    );
    return [...topics].sort((a, b) => rank(a) - rank(b));
  }, [topics, profile.industry]);

  useEffect(() => { setHoursDraft(profile.hours_per_week); }, [profile.hours_per_week]);
  useEffect(() => {
    if (!focusNext) return;
    nextAction.current?.focus({ preventScroll: true });
    setFocusNext(false);
  }, [focusNext]);

  const [achKind, setAchKind] = useState<'github' | 'olympiad' | 'certificate'>(
    () => (isTechIndustry(profile.industry) ? 'github' : 'olympiad'),
  );
  const [achTitle, setAchTitle] = useState('');
  const [achProof, setAchProof] = useState('');
  const [achManualTopic, setAchManualTopic] = useState<string | null>(null);
  const [achEditingTopic, setAchEditingTopic] = useState(false);
  const [achError, setAchError] = useState<string | null>(null);

  const topicTitleBySlug = useMemo(
    () => new Map(topics.map((t) => [t.slug, t.title])),
    [topics],
  );
  const achInferred = useMemo(
    () => inferTopicsFromTitle(achTitle, achKind, sortedTopics, profile.industry),
    [achTitle, achKind, sortedTopics, profile.industry],
  );
  const achActiveSlugs = achManualTopic ? [achManualTopic] : achInferred.slugs;
  const [aggTab, setAggTab] = useState<'college' | 'university' | 'internship'>(() => (
    profile.goal_mode === 'vuz' || profile.goal_mode === 'combo' ? 'university'
      : profile.goal_mode === 'internship' ? 'internship'
        : 'college'
  ));

  useEffect(() => {
    setAchKind(isTechIndustry(profile.industry) ? 'github' : 'olympiad');
  }, [profile.industry]);

  useEffect(() => {
    setAggTab(
      profile.goal_mode === 'vuz' || profile.goal_mode === 'combo' ? 'university'
        : profile.goal_mode === 'internship' ? 'internship'
          : 'college',
    );
  }, [profile.goal_mode]);

  const totalSelectedCount = selectedIds.length + selectedDirIds.length;

  // ---------- Действия ----------
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  const toggleProgram = (id: number) =>
    setSelectedIds(
      selectedIds.includes(id)
        ? selectedIds.filter((x) => x !== id)
        : totalSelectedCount < 3 ? [...selectedIds, id] : selectedIds,
    );

  const toggleDirectoryItem = (dirId: string) =>
    setSelectedDirIds((prev) => (
      prev.includes(dirId)
        ? prev.filter((x) => x !== dirId)
        : totalSelectedCount < 3 ? [...prev, dirId] : prev
    ));

  const rebuild = (ids = selectedIds, dirIds = selectedDirIds) => run(async () => {
    if (!ids.length && !dirIds.length) return;
    const apply = beginUpdate();
    const res = await api.buildPlan({
      profile_id: profile.id,
      profile: profile.id ? undefined : profile,
      program_ids: ids,
      directory_ids: dirIds,
    });
    setSelectedDirIds([]);
    apply({ plan: res.plan, profile: res.profile, ...(res.plan_history ? { planHistory: res.plan_history } : {}) });
    onNavigate('dashboard');
  });

  const changeHours = (h: number) => {
    if (busy || !plan || h === profile.hours_per_week) return;
    setHoursDraft(h);
    setSavingHours(true);
    void run(async () => {
      try {
        const apply = beginUpdate();
        apply(await api.updatePlanHours(plan.id, h));
      } catch (err) {
        setHoursDraft(profile.hours_per_week);
        throw err;
      } finally {
        setSavingHours(false);
      }
    });
  };

  const toggleStep = (stepId: number, status: string) => plan && run(async () => {
    setTogglingStepId(stepId);
    try {
      const apply = beginUpdate();
      const res = await api.toggleStep(plan.id, stepId, status === 'done' ? 'todo' : 'done');
      apply(res);
      if (view === 'dashboard') {
        if (status !== 'done') setActiveStepId(null);
        setFocusNext(true);
      }
    } finally {
      setTogglingStepId(null);
    }
  });

  const overloadAction = async (opt: OverloadOption) => {
    if (opt.action === 'set_hours' && opt.target_hours) changeHours(opt.target_hours);
    else if (opt.action === 'switch_program' && opt.target_program_id) {
      setSelectedIds([opt.target_program_id]);
      setSelectedDirIds([]);
      await rebuild([opt.target_program_id], []);
    } else if (opt.action === 'focus_program' && opt.target_program_id) {
      setSelectedIds([opt.target_program_id]);
      setSelectedDirIds([]);
      await rebuild([opt.target_program_id], []);
    }
  };

  const addAchievement = (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile.id) { setAchError('Сначала заполните параметры профиля.'); return; }
    const trimmedProof = achProof.trim();
    const trimmedTitle = achTitle.trim();
    if (achKind === 'github' && !trimmedProof) {
      setAchError('Укажите ссылку на публичный репозиторий на GitHub.');
      return;
    }
    if (achKind !== 'github' && !trimmedTitle) {
      setAchError(
        achKind === 'olympiad'
          ? 'Напишите название олимпиады и предмет — так мы автоматически подберём тему для плана.'
          : 'Напишите название курса или сертификата — так мы автоматически подберём тему для плана.',
      );
      return;
    }
    setAchError(null);
    const repo = trimmedProof.replace(/\/+$/, '').split('/').pop();
    const title = achKind === 'github' ? `Проект ${repo || 'на GitHub'}` : trimmedTitle;
    run(async () => {
      try {
        const apply = beginUpdate();
        const res = await api.addAchievement(profile.id!, {
          title,
          kind: achKind,
          proof_url_or_code: trimmedProof,
          covered_topic_slugs: achKind === 'github' ? [] : achActiveSlugs,
        });
        apply({ achievements: [res.achievement, ...achievements], plan: res.plan, evaluation: res.evaluation });
        setAchTitle('');
        setAchProof('');
        setAchManualTopic(null);
        setAchEditingTopic(false);
      } catch (err) {
        setAchError((err as Error).message);
      }
    });
  };

  const demoVerify = (id: number) => run(async () => {
    const apply = beginUpdate();
    const res = await api.demoVerifyAchievement(id);
    apply({ achievements: achievements.map((a) => (a.id === id ? res.achievement : a)), plan: res.plan });
  });

  // ---------- Граф общих тем по выбранным целям ----------
  const shared = useMemo(() => {
    const map: Record<string, { hours: number; n: number }> = {};
    let separate = 0;
    for (const c of evaluation.recommended.filter((p) => selectedIds.includes(p.id))) {
      for (const t of c.topics) {
        separate += t.hours;
        if (map[t.slug]) { map[t.slug].n += 1; map[t.slug].hours = Math.max(map[t.slug].hours, t.hours); }
        else map[t.slug] = { hours: t.hours, n: 1 };
      }
    }
    const merged = Object.values(map).reduce((a, b) => a + b.hours, 0);
    return {
      slugs: new Set(Object.entries(map).filter(([, v]) => v.n > 1).map(([k]) => k)),
      saved: Math.max(0, separate - merged),
    };
  }, [evaluation.recommended, selectedIds]);

  const planIds = plan?.selected_program_ids ?? [];
  const selectionChanged = selectedDirIds.length > 0
    || selectedIds.length !== planIds.length
    || selectedIds.some((id) => !planIds.includes(id));

  const changes = parseChanges(plan?.alert_message);
  const nextStep = plan?.steps.find((step) => step.status === 'todo');
  const needsAttention = Boolean(plan && (plan.status !== 'ok' || changes.length > 0));
  const allStepsDone = Boolean(plan && plan.total_steps > 0 && plan.done_count >= plan.total_steps);
  const cityDir = evaluation.city_directory;
  const hasCityDir = Boolean(
    cityDir && (cityDir.colleges_count > 0 || cityDir.universities_count > 0 || cityDir.internships_count > 0),
  );
  const hasRemoteInterns = Boolean(
    cityDir && cityDir.internships.length > 0 && (profile.goal_mode === 'internship' || profile.goal_mode === 'combo'),
  );
  const hasAnyOptions = profile.relocation_pref === 'online'
    ? (onlineCurated.length > 0 || hasRemoteInterns)
    : (evaluation.recommended.length > 0 || hasCityDir);

  const childShortName = profile.label.split('·')[0].trim() || 'Ребёнок';
  const pageTitle = view === 'dashboard' && isParent
    ? `План: ${childShortName}`
    : TITLES[view];

  const planTargetsSummary = plan?.selected_programs.map((sp) => sp.institution).join(' · ') || '';

  const selectedComparisonItems = useMemo(() => {
    type CompareRow = {
      key: string;
      institution: string;
      title: string;
      kindLabel: string;
      city: string;
      format: string;
      costLabel: string;
      deadlineLabel: string;
      workloadLabel: string;
      chanceLabel: string;
      sourceUrl: string;
      onRemove: () => void;
    };
    const rows: CompareRow[] = [];
    for (const p of evaluation.recommended) {
      if (!selectedIds.includes(p.id)) continue;
      rows.push({
        key: `prog-${p.id}`,
        institution: p.institution,
        title: p.title,
        kindLabel: p.is_synthetic ? 'Учебный пример' : TYPE_LABEL[p.type] || p.type,
        city: p.city,
        format: p.format || 'Очно',
        costLabel: fmtRub(p.annual_cost_rub),
        deadlineLabel: `до ${fmtShort(p.deadline_date)}`,
        workloadLabel: p.required_hours > 0 ? `~${p.required_hours} ч` : 'По плану',
        chanceLabel: p.budget_chance || '—',
        sourceUrl: p.source_url,
        onRemove: () => toggleProgram(p.id),
      });
    }
    if (cityDir && selectedDirIds.length > 0) {
      for (const u of cityDir.universities) {
        if (!selectedDirIds.includes(u.id)) continue;
        rows.push({
          key: `dir-${u.id}`,
          institution: u.short_title || u.title,
          title: u.title,
          kindLabel: 'Вуз',
          city: u.city,
          format: 'Очно / по сайту вуза',
          costLabel: 'Уточняется на сайте',
          deadlineLabel: 'По календарю приёма',
          workloadLabel: 'По базовому треку',
          chanceLabel: 'По ЕГЭ / ВИ',
          sourceUrl: u.website || u.source_url,
          onRemove: () => toggleDirectoryItem(u.id),
        });
      }
      for (const c of cityDir.colleges) {
        if (!selectedDirIds.includes(c.id)) continue;
        rows.push({
          key: `dir-${c.id}`,
          institution: c.short_title || c.title,
          title: c.title,
          kindLabel: c.is_college_at_vuz ? 'Колледж при вузе' : 'Колледж',
          city: c.city,
          format: 'Очно',
          costLabel: 'Бюджет / договор',
          deadlineLabel: 'До 15 августа',
          workloadLabel: 'По базовому треку',
          chanceLabel: 'По аттестату',
          sourceUrl: c.website || c.source_url,
          onRemove: () => toggleDirectoryItem(c.id),
        });
      }
      for (const it of cityDir.internships) {
        if (!selectedDirIds.includes(it.id)) continue;
        rows.push({
          key: `dir-${it.id}`,
          institution: it.institution || 'Работодатель',
          title: it.title,
          kindLabel: 'Стажировка',
          city: it.region,
          format: it.format || 'Уточняется',
          costLabel: it.salary || 'Бесплатный отбор',
          deadlineLabel: 'Набор открыт',
          workloadLabel: 'По вакансии',
          chanceLabel: 'Отбор / портфолио',
          sourceUrl: it.source_url,
          onRemove: () => toggleDirectoryItem(it.id),
        });
      }
    }
    return rows;
  }, [evaluation.recommended, selectedIds, cityDir, selectedDirIds]);

  const renderCuratedCard = (p: ProgramCard) => {
    const on = selectedIds.includes(p.id);
    const placeKind = p.type === 'college' ? 'в колледж' : p.type === 'internship' ? 'на стажировку' : 'в вуз';
    const showFormatBadge = p.format
      && /удалённо|удаленно|онлайн|гибрид/i.test(p.format)
      && !/онлайн/i.test(p.city);
    return (
      <article key={p.id} className={`goal ${on ? 'active' : ''}`}>
        <div className="line">
          <span className="meta">
            {p.is_synthetic ? 'Учебный пример' : TYPE_LABEL[p.type] || p.type} · {p.city}
            {showFormatBadge ? ` · ${p.format}` : ''}
          </span>
          <label className="goal-select">
            <input
              type="checkbox"
              checked={on}
              disabled={busy || (!on && totalSelectedCount >= 3)}
              aria-label={`Выбрать ${p.institution} — ${p.title}`}
              onChange={() => toggleProgram(p.id)}
            />
            {on ? 'Выбрано' : 'Выбрать'}
          </label>
        </div>
        <div>
          <h3 className="small-heading">{p.institution}</h3>
          <span className="meta">{p.title}</span>
        </div>
        <span className="meta">{fmtRub(p.annual_cost_rub)} · подача до {fmtShort(p.deadline_date)}</span>
        <details className="bare">
          <summary>Подробнее о программе</summary>
          <p className="meta">На подготовку ~{p.required_hours} ч</p>
          <ul>{p.fit_reasons.slice(0, 3).map((r) => <li key={r}>{r}</li>)}</ul>
          {p.topics.length > 0 && <p className="meta">{p.topics.map((t, i) => (
            <span key={t.slug}>{i ? ', ' : ''}{on && shared.slugs.has(t.slug) ? <mark>{t.title}</mark> : t.title}</span>
          ))}</p>}
          {p.warnings[0] && <p className="meta warn">{p.warnings[0]}</p>}
          <p className="meta">
            Уточнить актуальные требования к поступлению {placeKind} можно на{' '}
            <ExternalLink href={p.source_url}>официальном сайте ↗</ExternalLink>.
          </p>
        </details>
      </article>
    );
  };

  return (
    <section className="focused-page">
      {view === 'dashboard' && onBack && <button type="button" className="back no-print" onClick={onBack}>← Кабинет родителя</button>}
      {view === 'planOptions' && !plan && <button type="button" className="back" onClick={onBack ?? onEditProfile}>← Назад</button>}
      {view === 'planAchievements' && !plan && (
        <button type="button" className="back no-print" onClick={() => onNavigate('planOptions', true)}>
          ← К выбору вариантов
        </button>
      )}
      {view !== 'dashboard' && plan && (
        <button type="button" className="back no-print" onClick={() => onNavigate(view === 'planOptions' ? 'planSettings' : 'dashboard', true)}>
          ← {view === 'planOptions' ? 'К настройкам' : 'К плану'}
        </button>
      )}
      <h1 tabIndex={-1}>{pageTitle}</h1>
      {view === 'dashboard' && plan && (planTargetsSummary || profile.hours_per_week > 0) && (
        <p className="desc" style={{ marginBottom: 18 }}>
          {[planTargetsSummary, `${profile.hours_per_week} ч в неделю`].filter(Boolean).join(' · ')}
        </p>
      )}
      {error && <p className="alert bad" role="alert">{error}</p>}

      {view === 'dashboard' && plan && (() => {
        const steps = plan.steps;
        const resolvedIdx = Math.max(
          0,
          activeStepId !== null
            ? steps.findIndex((s) => s.id === activeStepId)
            : nextStep
              ? steps.findIndex((s) => s.id === nextStep.id)
              : 0,
        );
        const currentStep = steps[resolvedIdx] ?? nextStep ?? null;
        return (
          <div className="stack">
            <div className="plan-progress">
              <p aria-live="polite">Выполнено <b>{plan.done_count} из {plan.total_steps}</b></p>
              <progress aria-label="Выполненные шаги" value={plan.done_count} max={plan.total_steps || 1} />
            </div>
            {needsAttention && (
              <div className={`alert ${plan.status === 'overload' ? 'bad' : ''}`}>
                <strong>{plan.alert_title || 'Проверьте сроки и нагрузку'}</strong>
                {plan.alert_message && <span>{plan.alert_message}</span>}
                {plan.overload_options.length > 0 && (
                  <div className="row" style={{ gap: 8 }}>
                    {plan.overload_options.map((o) => (
                      <button key={o.id} type="button" className="ghost" disabled={busy} onClick={() => overloadAction(o)}>{o.label}</button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {allStepsDone ? (
              <article className="panel plan-done-card" ref={nextAction} tabIndex={-1}>
                <span className="tag y" style={{ alignSelf: 'flex-start' }}>План выполнен на 100%</span>
                <h2>Все {plan.total_steps} шагов подготовки пройдены!</h2>
                <p>
                  Вы закрыли все ключевые темы маршрута ({plan.total_hours} ч). Вот что важно сделать дальше, чтобы довести подготовку до результата:
                </p>
                {plan.selected_programs.length > 0 && (
                  <div className="stack" style={{ gap: 8, width: '100%' }}>
                    <strong style={{ fontSize: 15 }}>1. Подайте документы или заявку до срока</strong>
                    {plan.selected_programs.map((sp) => (
                      <div key={sp.id} className="line" style={{ width: '100%', flexWrap: 'wrap', gap: 8 }}>
                        <span>
                          <b>{sp.institution}</b>{' '}
                          <span className="meta">· до {fmtDate(sp.deadline_date)}</span>
                        </span>
                        <ExternalLink href={sp.source_url}>Официальный сайт ↗</ExternalLink>
                      </div>
                    ))}
                  </div>
                )}
                <div className="row" style={{ gap: 10, paddingTop: 4 }}>
                  <button type="button" className="btn auto" onClick={() => onNavigate('planDates')}>
                    Сроки и документы →
                  </button>
                  <button type="button" className="ghost" onClick={() => onNavigate('planAchievements')}>
                    Добавить в портфолио
                  </button>
                  <button type="button" className="ghost" onClick={() => onNavigate('planOptions')}>
                    Добавить ещё цели
                  </button>
                </div>
              </article>
            ) : (
            <article className="panel next-step" ref={nextAction} tabIndex={-1}>
              {currentStep ? (
                <>
                  <div className="step-pager">
                    <span className="meta">
                      Шаг {resolvedIdx + 1} из {steps.length}
                      {currentStep.status === 'done'
                        ? ' · Готово'
                        : currentStep.status === 'deferred'
                          ? ' · Отложено'
                          : currentStep.due_date
                            ? ` · до ${fmtShort(currentStep.due_date)}`
                            : ''}
                      {' · '}{currentStep.hours} ч
                    </span>
                    {steps.length > 1 && (
                      <div className="step-pager-controls no-print" role="group" aria-label="Переключение шагов">
                        <button
                          type="button"
                          className="step-pager-btn"
                          aria-label="Предыдущий шаг"
                          disabled={resolvedIdx <= 0}
                          onClick={() => setActiveStepId(steps[resolvedIdx - 1].id)}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          className="step-pager-btn"
                          aria-label="Следующий шаг"
                          disabled={resolvedIdx >= steps.length - 1}
                          onClick={() => setActiveStepId(steps[resolvedIdx + 1].id)}
                        >
                          →
                        </button>
                      </div>
                    )}
                  </div>
                  <h2>{currentStep.action_title}</h2>
                  {currentStep.deliverable && <p>{currentStep.deliverable}</p>}
                  {(currentStep.is_shared || currentStep.added_by_rule_change || currentStep.covered_by_achievement) && (
                    <div className="row" style={{ gap: 8 }}>
                      {currentStep.is_shared && <span className="tag y">Общая тема</span>}
                      {currentStep.added_by_rule_change && <span className="tag y">Новое требование</span>}
                      {currentStep.covered_by_achievement && <span className="meta ok">Зачтено достижением «{currentStep.covered_by_achievement}»</span>}
                    </div>
                  )}
                  {currentStep.action_url && (
                    <ExternalLink href={currentStep.action_url}>
                      {currentStep.is_tbank_eco
                        ? 'Открыть курс Т-Образования'
                        : currentStep.topic_slug === 'gpa_audit'
                          ? 'Подача документов через Госуслуги'
                          : 'Открыть материал'} ↗
                    </ExternalLink>
                  )}
                  <div className="row" style={{ gap: 10 }}>
                    <button
                      type="button"
                      className={currentStep.status === 'done' ? 'ghost' : 'btn auto'}
                      disabled={togglingStepId === currentStep.id || Boolean(currentStep.covered_by_achievement)}
                      onClick={() => toggleStep(currentStep.id, currentStep.status)}
                    >
                      {togglingStepId === currentStep.id
                        ? 'Сохраняем…'
                        : currentStep.status === 'done'
                          ? 'Снять отметку'
                          : 'Отметить выполненным'}
                    </button>
                    {resolvedIdx < steps.length - 1 && (
                      <button
                        type="button"
                        className="ghost no-print"
                        onClick={() => setActiveStepId(steps[resolvedIdx + 1].id)}
                      >
                        Следующий шаг →
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p>Оставшиеся шаги отложены — проверьте темп подготовки в настройках плана.</p>
              )}
            </article>
            )}

            {steps.length > 0 && (
              <div className="stack" style={{ gap: 10 }}>
                <div className="line" style={{ flexWrap: 'wrap' }}>
                  <h2 className="small-heading">Весь маршрут по шагам</h2>
                  <div className="row" style={{ gap: 10 }}>
                    {plan.weeks_needed > 0 && <span className="meta">{plan.weeks_needed} нед. по плану</span>}
                    <button type="button" className="link no-print" onClick={() => window.print()}>Распечатать</button>
                  </div>
                </div>
                <div className="stack" style={{ gap: 10 }}>
                  {steps.map((st, idx) => {
                    const isCurrent = currentStep?.id === st.id;
                    return (
                      <div
                        key={st.id}
                        className={`task ${st.status === 'done' ? 'done' : ''} ${st.status === 'deferred' ? 'deferred' : ''} ${st.added_by_rule_change && st.status !== 'done' ? 'fresh' : ''} ${isCurrent ? 'current' : ''}`}
                      >
                        <button
                          type="button"
                          className="num"
                          disabled={busy || Boolean(st.covered_by_achievement)}
                          aria-pressed={st.status === 'done'}
                          aria-label={st.status === 'done' ? `Снять отметку с шага ${idx + 1}` : `Отметить шаг ${idx + 1} выполненным`}
                          aria-describedby={`dash-step-${st.id}`}
                          onClick={() => toggleStep(st.id, st.status)}
                        >
                          {st.status === 'done' ? '✓' : idx + 1}
                        </button>
                        <div style={{ flex: 1 }}>
                          <button
                            type="button"
                            className="step-title-btn"
                            id={`dash-step-${st.id}`}
                            onClick={() => {
                              setActiveStepId(st.id);
                              nextAction.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                            }}
                          >
                            {st.action_title}
                          </button>
                          {st.deliverable && <p>{st.deliverable}</p>}
                          <div className="meta">
                            {st.status === 'deferred' ? 'Отложено' : st.status === 'done' ? 'Готово' : `Неделя ${st.week_number}`} · {st.hours} ч
                            {st.status === 'todo' && st.due_date && <> · до {fmtShort(st.due_date)}</>}
                            {st.is_shared && <> · <span className="tag y">Общая тема</span></>}
                            {st.added_by_rule_change && <> · <span className="tag y">Новое требование</span></>}
                            {st.covered_by_achievement && <> · <span className="ok">Зачтено достижением</span></>}
                            {st.action_url && <> · <ExternalLink href={st.action_url}>{st.is_tbank_eco ? 'Курс Т-Образования' : 'Материал'} ↗</ExternalLink></>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="row quiet-actions no-print">
              <button type="button" className="link" onClick={() => onNavigate('planDates')}>Сроки и документы</button>
              <button type="button" className="link" onClick={() => onNavigate('planAchievements')}>Портфолио</button>
              <button type="button" className="link" onClick={() => onNavigate('planSettings')}>Настройки плана</button>
              <button type="button" className="link" onClick={onOpenGuide}>Памятка</button>
            </div>
          </div>
        );
      })()}

      {view === 'planSteps' && plan && (
        <div className="stack">
          <p className="note">Выполнено {plan.done_count} из {plan.total_steps}{plan.weeks_needed > 0 ? ` · ${plan.weeks_needed} нед. по плану` : ''}</p>
          {plan.steps.map((st) => (
            <div
              key={st.id}
              className={`task ${st.status === 'done' ? 'done' : ''} ${st.status === 'deferred' ? 'deferred' : ''} ${st.added_by_rule_change && st.status !== 'done' ? 'fresh' : ''}`}
            >
              <button
                type="button"
                className="num"
                disabled={busy || Boolean(st.covered_by_achievement)}
                aria-pressed={st.status === 'done'}
                aria-label={st.status === 'done' ? 'Снять отметку' : 'Отметить выполненным'}
                aria-describedby={`step-${st.id}`}
                onClick={() => toggleStep(st.id, st.status)}
              >
                {st.status === 'done' ? '✓' : ''}
              </button>
              <div style={{ flex: 1 }}>
                <h2 className="small-heading" id={`step-${st.id}`}>{st.action_title}</h2>
                <p>{st.deliverable}</p>
                <div className="meta">
                  {st.status === 'deferred' ? 'Отложено' : st.status === 'done' ? 'Готово' : `Неделя ${st.week_number}`} · {st.hours} ч
                  {st.status === 'todo' && st.due_date && <> · до {fmtShort(st.due_date)}</>}
                  {st.is_shared && <> · <span className="tag y">Общая тема</span></>}
                  {st.added_by_rule_change && <> · <span className="tag y">Новое требование</span></>}
                  {st.covered_by_achievement && <> · <span className="ok">Зачтено достижением</span></>}
                  {st.action_url && <> · <ExternalLink href={st.action_url}>{st.is_tbank_eco ? 'Курс Т-Образования' : 'Материал'} ↗</ExternalLink></>}
                </div>
              </div>
            </div>
          ))}
          <button type="button" className="link no-print" onClick={() => window.print()}>Распечатать план</button>
        </div>
      )}

      {/* ============ СРОКИ И ДОКУМЕНТЫ (ДЛЯ ШКОЛЬНИКА И СТУДЕНТА) ============ */}
      {view === 'planDates' && (() => {
        const deadlineItems = (plan?.selected_programs.length ? plan.selected_programs : evaluation.recommended.slice(0, 5))
          .slice()
          .sort((a, b) => a.deadline_date.localeCompare(b.deadline_date));
        const isCollege = profile.goal_mode === 'college';
        const isInternship = profile.goal_mode === 'internship';
        const isSpoRole = profile.role === 'spo';
        return (
          <div className="stack">
            <div className="panel stack" style={{ gap: 12 }}>
              <h2 className="small-heading">Ближайшие сроки подачи</h2>
              {deadlineItems.length > 0 ? deadlineItems.map((sp) => (
                <div key={sp.id} className="line" style={{ width: '100%', borderBottom: '1px solid #eceef2', paddingBottom: 10, alignItems: 'flex-start', gap: 12 }}>
                  <span>
                    <b>{sp.institution}</b>
                    <br />
                    <span className="meta">
                      {sp.type === 'olympiad' ? 'регистрация на олимпиаду' : sp.type === 'internship' ? 'отклик на стажировку' : 'подача документов'} · {sp.city}
                    </span>
                  </span>
                  <div className="stack" style={{ gap: 2, alignItems: 'flex-end', flexShrink: 0 }}>
                    <span style={{ whiteSpace: 'nowrap', fontWeight: 500 }}>до {fmtDate(sp.deadline_date)}</span>
                    <ExternalLink href={sp.source_url}>Официальный сайт ↗</ExternalLink>
                  </div>
                </div>
              )) : (
                <p className="note">Выберите от 1 до 3 программ, чтобы увидеть точные даты подачи документов.</p>
              )}
            </div>

            <div className="panel stack" style={{ gap: 10 }}>
              <h2 className="small-heading">Чек-лист документов</h2>
              {isInternship ? (
                <ul>
                  <li>Резюме на 1 страницу с описанием учебных и личных проектов</li>
                  <li>Ссылки на портфолио (GitHub, Figma или презентации работ)</li>
                  <li>Сертификаты курсов и дипломы хакатонов — если есть</li>
                  <li>Справка об обучении из колледжа (по запросу работодателя)</li>
                </ul>
              ) : isCollege ? (
                <ul>
                  <li>Паспорт и СНИЛС</li>
                  <li>Аттестат за 9 класс с приложением (конкурс идёт по среднему баллу)</li>
                  <li>Медицинская справка 086/у и фотографии 3×4 (по правилам колледжа)</li>
                  <li>Дипломы олимпиад и грамоты портфолио — если есть</li>
                </ul>
              ) : (
                <ul>
                  <li>Паспорт и СНИЛС</li>
                  <li>{isSpoRole ? 'Диплом колледжа с приложением' : 'Аттестат за 11 класс (или текущая выписка для олимпиад)'}</li>
                  <li>{isSpoRole ? 'Расписание внутренних экзаменов вуза (или результаты ЕГЭ)' : 'Результаты ЕГЭ и дипломы перечневых олимпиад — если есть'}</li>
                  <li>Документы об индивидуальных достижениях (ГТО, волонтёрство, медаль)</li>
                  <li>Медицинская справка — для медицинских, педагогических и транспортных направлений</li>
                </ul>
              )}
              <p className="note">Точный перечень документов и даты волн зачисления всегда подтверждает приёмная комиссия выбранного учебного заведения.</p>
            </div>
          </div>
        );
      })()}

      {plan && view === 'planSettings' && (needsAttention || Boolean(plan.alert_title)) && (
        <div className={`alert ${plan.status === 'overload' ? 'bad' : ''}`} style={{ marginBottom: 24 }}>
          <strong>{plan.alert_title || 'Не успеваем к дедлайну'}</strong>
          {changes.length > 0 ? (
            <>
              <ul>{changes.map((c) => <li key={c}>{c}</li>)}</ul>
              <span className="note">Все выполненные шаги сохранены.</span>
            </>
          ) : (
            plan.alert_message && <span>{plan.alert_message}</span>
          )}
          {plan.overload_options.length > 0 && (
            <div className="row" style={{ gap: 8 }}>
              {plan.overload_options.map((o) => (
                <button key={o.id} type="button" className="ghost" disabled={busy} onClick={() => overloadAction(o)}>{o.label}</button>
              ))}
            </div>
          )}
        </div>
      )}

      {view === 'planSettings' && plan && (
        <div className="stack">
          <div className="panel pace-panel no-print">
            <div className="line">
              <h2 className="small-heading">Время на подготовку</h2>
              <span className="pace-value">{hoursDraft} ч в неделю</span>
            </div>
            <input
              aria-label="Часов подготовки в неделю"
              aria-describedby="pace-help"
              aria-valuetext={`${hoursDraft} ч в неделю`}
              aria-disabled={busy}
              type="range" min={1} max={25} value={hoursDraft}
              onChange={(e) => { if (!busy) setHoursDraft(Number(e.currentTarget.value)); }}
              onPointerUp={(e) => changeHours(Number(e.currentTarget.value))}
              onPointerCancel={() => setHoursDraft(profile.hours_per_week)}
              onKeyUp={(e) => {
                if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
                  changeHours(Number(e.currentTarget.value));
                }
              }}
              onBlur={() => changeHours(hoursDraft)}
            />
            <p className="note" id="pace-help">
              {savingHours
                ? 'Пересчитываем график…'
                : plan.weeks_needed > 0
                  ? `При темпе ${profile.hours_per_week} ч/нед оставшиеся шаги займут ~${plan.weeks_needed} нед. (до ближайшего срока ~${plan.weeks_available} нед.). Выполненные шаги сохраняются.`
                  : 'График перестроится автоматически, а выполненные шаги сохранятся.'}
            </p>
          </div>
          <div className="row quiet-actions">
            <button type="button" className="link" onClick={() => onNavigate('planOptions')}>Изменить выбранные программы</button>
            <button type="button" className="link" onClick={onEditProfile}>Изменить параметры анкеты</button>
            {onChangeGoal && !isExample && (
              <button type="button" className="link" disabled={busy} onClick={() => run(onChangeGoal)}>
                Сменить цель
              </button>
            )}
          </div>
          {onChangeGoal && !isExample && (
            <p className="note">При смене цели текущий план и выполненные шаги сохранятся в истории в Личном кабинете.</p>
          )}
          <details>
            <summary><span>Цели плана ({plan.selected_programs.length})</span><span className="plus" aria-hidden="true">+</span></summary>
            <div className="stack">
              {plan.selected_programs.map((sp) => (
                <div key={sp.id} className="stack" style={{ gap: 2, width: '100%' }}>
                  <span className="meta">{TYPE_LABEL[sp.type] || sp.type} · {sp.city}</span>
                  <b>{sp.institution}</b>
                  <span className="meta">
                    до {fmtDate(sp.deadline_date)} · <ExternalLink href={sp.source_url}>Официальный сайт ↗</ExternalLink>
                  </span>
                </div>
              ))}
            </div>
          </details>
          {profile.role === 'school' && !isExample && profile.id && (
            <details className="bare">
              <summary>Поделиться подборкой с родителем</summary>
              <p className="note">Передадим отрасль, сроки и бюджет без школьных оценок. Код действует 24 часа.</p>
              <button type="button" className="ghost" disabled={busy || Boolean(shareCode)}
                onClick={() => run(async () => setShareCode((await api.shareProfile(profile.id!)).code))}>Создать код</button>
              {shareCode && <p className="share-code" role="status">{shareCode}</p>}
            </details>
          )}
        </div>
      )}

      {/* ============ ВЫБОР ВАРИАНТОВ (СНАЧАЛА ВЫБРАННЫЙ ГОРОД) ============ */}
      {view === 'planOptions' && (
        <div className="stack">
          {hasAnyOptions && (
            <p className="desc" style={{ marginBottom: 4 }}>
              {profile.relocation_pref === 'online'
                ? 'Отметьте от 1 до 3 онлайн-вариантов — мы соберём единый план подготовки.'
                : `Отметьте от 1 до 3 вариантов${targetCityDisplay ? ` в г. ${targetCityDisplay}` : ''} или онлайн — мы соберём единый план подготовки.`}
            </p>
          )}

          {/* Компактная строка статуса портфолио вместо повторного баннера */}
          <div className="summary-strip">
            <div>
              {achievements.length > 0 ? (
                <>
                  <strong>Портфолио учтено при подборе ({achievements.length})</strong>
                  <span className="meta">Добавленные достижения автоматически зачтут освоенные темы в плане.</span>
                </>
              ) : (
                <>
                  <strong>Есть проекты, олимпиады или сертификаты?</strong>
                  <span className="meta">Добавьте их до сборки плана — зачтём освоенные темы.</span>
                </>
              )}
            </div>
            <button type="button" className="ghost" onClick={() => onNavigate('planAchievements')}>
              {achievements.length > 0 ? 'Изменить' : '+ Портфолио'}
            </button>
          </div>

          {!hasAnyOptions && (
            <div className="panel warm">
              <h2 className="small-heading">
                {profile.relocation_pref === 'online'
                  ? 'В этой отрасли почти все программы проходят очно'
                  : 'Подходящих вариантов по заданным условиям не нашлось'}
              </h2>
              <p>
                {profile.relocation_pref === 'online'
                  ? `Для направления «${profile.industry}» обучение в колледжах, вузах и большинство стажировок требуют очного присутствия. Переключите формат на «Готов к переезду (любой город)», чтобы увидеть все подходящие варианты.`
                  : 'Попробуйте смягчить бюджет, формат или посмотрите полный каталог учебных заведений.'}
              </p>
              <div className="row">
                {profile.relocation_pref === 'online' && onSwitchToRelocate ? (
                  <button type="button" className="btn auto" disabled={busy} onClick={() => run(onSwitchToRelocate)}>
                    Показать очные варианты →
                  </button>
                ) : (
                  <button type="button" className="btn auto" onClick={onEditProfile}>Изменить параметры</button>
                )}
                <button type="button" className="ghost" onClick={() => onOpenCatalog(profile.relocation_pref === 'online' ? '' : targetCityDisplay)}>
                  Открыть каталог
                </button>
              </div>
            </div>
          )}

          {/* 0. Если выбран только онлайн — онлайн-программы и удалённые стажировки */}
          {profile.relocation_pref === 'online' && onlineCurated.length > 0 && (
            <div className="stack" style={{ gap: 10 }}>
              <h2 className="small-heading">Онлайн-программы, курсы и олимпиады</h2>
              <div className="options">
                {onlineCurated.map(renderCuratedCard)}
              </div>
            </div>
          )}
          {profile.relocation_pref === 'online' && hasRemoteInterns && cityDir && (
            <div className="stack" style={{ gap: 10 }}>
              <h2 className="small-heading">Удалённые и гибридные стажировки по России</h2>
              <div className="options">
                {cityDir.internships.slice(0, shownDirCount).map((item) => {
                  const on = selectedDirIds.includes(item.id);
                  return (
                    <article key={item.id} className={`goal ${on ? 'active' : ''}`}>
                      <div className="line">
                        <span className="meta">Стажировка · {item.region}{item.format ? ` · ${item.format}` : ''}</span>
                        <label className="goal-select">
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={busy || (!on && totalSelectedCount >= 3)}
                            aria-label={`Выбрать ${item.title}`}
                            onChange={() => toggleDirectoryItem(item.id)}
                          />
                          {on ? 'Выбрано' : 'Выбрать'}
                        </label>
                      </div>
                      <div>
                        <h3 className="small-heading">{item.title}</h3>
                        <span className="meta">{[item.institution, item.salary].filter(Boolean).join(' · ')}</span>
                      </div>
                      <ExternalLink href={item.source_url}>Открыть вакансию ↗</ExternalLink>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* 1. Подробные программы выбранного города */}
          {profile.relocation_pref !== 'online' && localCurated.length > 0 && (
            <div className="stack" style={{ gap: 10 }}>
              <h2 className="small-heading">Программы с подробными требованиями в г. {targetCityDisplay}</h2>
              <div className="options">
                {localCurated.map(renderCuratedCard)}
              </div>
            </div>
          )}

          {/* 2. Учебные заведения и стажировки выбранного города */}
          {profile.relocation_pref !== 'online' && hasCityDir && cityDir && (
            <section className="stack" style={{ gap: 12 }} aria-label={`Варианты в г. ${cityDir.city}`}>
              <div>
                <h2 className="small-heading">
                  {profile.goal_mode === 'college'
                    ? `Колледжи в г. ${cityDir.city}`
                    : profile.goal_mode === 'vuz'
                      ? `Вузы в г. ${cityDir.city}`
                      : profile.goal_mode === 'internship'
                        ? `Стажировки в г. ${cityDir.city}`
                        : `Вузы и стажировки в г. ${cityDir.city}`}
                </h2>
                <p className="meta" style={{ marginTop: 4 }}>
                  {cityDir.region && cityDir.region !== cityDir.city ? `${cityDir.region} · ` : ''}
                  Подобрано под отрасль «{profile.industry}».
                </p>
              </div>

              {profile.goal_mode === 'combo' && (
                <div className="tabs" style={{ marginBottom: 0 }} role="group" aria-label="Разделы по выбранному городу">
                  <button
                    type="button"
                    className={aggTab === 'university' ? 'active' : ''}
                    aria-pressed={aggTab === 'university'}
                    onClick={() => { setAggTab('university'); setShownDirCount(6); }}
                  >
                    Вузы ({cityDir.universities_count})
                  </button>
                  {cityDir.internships_count > 0 && (
                    <button
                      type="button"
                      className={aggTab === 'internship' ? 'active' : ''}
                      aria-pressed={aggTab === 'internship'}
                      onClick={() => { setAggTab('internship'); setShownDirCount(6); }}
                    >
                      Стажировки ({cityDir.internships_count})
                    </button>
                  )}
                </div>
              )}

              {(aggTab === 'college' || aggTab === 'university') && (() => {
                const list = aggTab === 'college' ? cityDir.colleges : cityDir.universities;
                const placeKind = aggTab === 'college' ? 'в колледж' : 'в вуз';
                const kindLabel = aggTab === 'college' ? 'Колледж' : 'Вуз';
                if (list.length === 0) {
                  return <p className="meta">В выбранном городе {aggTab === 'college' ? 'колледжи' : 'вузы'} не найдены. Посмотрите соседние города в каталоге.</p>;
                }
                const visible = list.slice(0, shownDirCount);
                return (
                  <div className="options">
                    {visible.map((item) => {
                      const on = selectedDirIds.includes(item.id);
                      const displayTitle = item.short_title || item.title;
                      const officialUrl = item.website || item.source_url;
                      const cardKindLabel = aggTab === 'college' && item.is_college_at_vuz ? 'Колледж при вузе' : kindLabel;
                      return (
                        <article key={item.id} className={`goal ${on ? 'active' : ''}`}>
                          <div className="line">
                            <span className="meta">
                              {cardKindLabel} · {item.city}
                              {item.matches_industry && <> · <span className="tag y">Профиль отрасли</span></>}
                            </span>
                            <label className="goal-select">
                              <input
                                type="checkbox"
                                checked={on}
                                disabled={busy || (!on && totalSelectedCount >= 3)}
                                aria-label={`Выбрать ${displayTitle}`}
                                onChange={() => toggleDirectoryItem(item.id)}
                              />
                              {on ? 'Выбрано' : 'Выбрать'}
                            </label>
                          </div>
                          <div>
                            <h3 className="small-heading">{displayTitle}</h3>
                            {aggTab === 'college' && item.is_college_at_vuz && (
                              <span className="meta">Отделение среднего профессионального образования при вузе</span>
                            )}
                          </div>
                          <details className="bare">
                            <summary>Официальный сайт и подробности</summary>
                            {item.title !== displayTitle && <p className="meta">{item.title}</p>}
                            <p className="meta">
                              Уточнить актуальные требования к поступлению {placeKind}, специальности и сроки подачи можно на{' '}
                              <ExternalLink href={officialUrl}>официальном сайте ↗</ExternalLink>.
                            </p>
                          </details>
                        </article>
                      );
                    })}
                    {list.length > shownDirCount && (
                      <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShownDirCount((c) => c + 6)}>
                        Показать ещё ({list.length - shownDirCount})
                      </button>
                    )}
                  </div>
                );
              })()}

              {aggTab === 'internship' && (
                <div className="options">
                  {cityDir.internships.length === 0 ? (
                    <p className="meta">В этом регионе сейчас нет подходящих стажировок по выбранной отрасли — посмотрите онлайн-варианты ниже.</p>
                  ) : cityDir.internships.slice(0, shownDirCount).map((item) => {
                    const on = selectedDirIds.includes(item.id);
                    return (
                      <article key={item.id} className={`goal ${on ? 'active' : ''}`}>
                        <div className="line">
                          <span className="meta">Стажировка · {item.region}</span>
                          <label className="goal-select">
                            <input
                              type="checkbox"
                              checked={on}
                              disabled={busy || (!on && totalSelectedCount >= 3)}
                              aria-label={`Выбрать ${item.title}`}
                              onChange={() => toggleDirectoryItem(item.id)}
                            />
                            {on ? 'Выбрано' : 'Выбрать'}
                          </label>
                        </div>
                        <div>
                          <h3 className="small-heading">{item.title}</h3>
                          <span className="meta">{[item.institution, item.salary].filter(Boolean).join(' · ')}</span>
                        </div>
                        <ExternalLink href={item.source_url}>Открыть вакансию ↗</ExternalLink>
                      </article>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                className="link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => onOpenCatalog(cityDir.city, aggTab)}
              >
                Все варианты по г. {cityDir.city} в каталоге →
              </button>
            </section>
          )}

          {/* 3. Онлайн-программы и олимпиады (для очного режима — ниже локальных) */}
          {profile.relocation_pref !== 'online' && onlineCurated.length > 0 && (
            <div className="stack" style={{ gap: 10 }}>
              <h2 className="small-heading">Онлайн-программы и олимпиады</h2>
              <div className="options">
                {onlineCurated.map(renderCuratedCard)}
              </div>
            </div>
          )}

          {/* 3.5 Если пользователь готов к переезду — программы в других городах показываем сразу, не сворачивая */}
          {profile.relocation_pref === 'relocate' && otherCityCurated.length > 0 && (
            <div className="stack" style={{ gap: 10 }}>
              <h2 className="small-heading">
                Варианты в других городах{profile.needs_dorm ? ' (учтено общежитие)' : ''}
              </h2>
              <div className="options">
                {otherCityCurated.map(renderCuratedCard)}
              </div>
            </div>
          )}

          {/* Компактная таблица сравнения 2–3 выбранных вариантов рядом */}
          {selectedComparisonItems.length >= 2 && (
            <section className="panel stack compare-panel" aria-label="Сравнение выбранных вариантов">
              <div className="line" style={{ flexWrap: 'wrap', gap: 8 }}>
                <h2 className="small-heading" style={{ margin: 0 }}>
                  Сравнение выбранных вариантов ({selectedComparisonItems.length})
                </h2>
                {shared.slugs.size > 0 && (
                  <span className="tag y">Общие темы экономят {shared.saved} ч</span>
                )}
              </div>
              <div className="scroll">
                <table className="table compare-table">
                  <thead>
                    <tr>
                      <th scope="col">Параметр</th>
                      {selectedComparisonItems.map((item) => (
                        <th scope="col" key={item.key}>
                          <div className="compare-col-head">
                            <strong>{item.institution}</strong>
                            <span className="meta">{item.title}</span>
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Тип и город</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}>{item.kindLabel} · {item.city}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Формат</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}>{item.format}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Стоимость / оплата</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}><strong>{item.costLabel}</strong></td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Срок подачи</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}>{item.deadlineLabel}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Подготовка и шансы</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}>{item.workloadLabel} · {item.chanceLabel}</td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Источник</th>
                      {selectedComparisonItems.map((item) => (
                        <td key={item.key}>
                          <div className="line" style={{ gap: 10, flexWrap: 'wrap' }}>
                            {item.sourceUrl && <ExternalLink href={item.sourceUrl}>Сайт ↗</ExternalLink>}
                            <button
                              type="button"
                              className="link"
                              disabled={busy}
                              onClick={item.onRemove}
                            >
                              Убрать
                            </button>
                          </div>
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {shared.slugs.size > 0 && selectedComparisonItems.length < 2 && (
            <p className="note">У выбранных целей есть общие темы — экономия {shared.saved} ч.</p>
          )}

          {/* Закреплённая панель сборки плана — всегда под рукой, как только выбрали хотя бы 1 вариант */}
          {hasAnyOptions && (
            <div className={`plan-sticky-bar no-print ${totalSelectedCount > 0 ? 'ready' : ''}`}>
              <span className="meta">
                {totalSelectedCount > 0
                  ? `Выбрано ${totalSelectedCount} из 3`
                  : 'Отметьте от 1 до 3 вариантов'}
              </span>
              <button
                type="button"
                className="btn auto"
                disabled={busy || totalSelectedCount === 0}
                onClick={() => (plan && !selectionChanged ? onNavigate('dashboard') : rebuild())}
              >
                {busy
                  ? 'Собираем…'
                  : plan && !selectionChanged
                    ? 'Открыть план →'
                    : totalSelectedCount
                      ? `Собрать план (${totalSelectedCount}) →`
                      : 'Собрать план →'}
              </button>
            </div>
          )}

          {/* 4. Варианты в других городах (с переездом) — свёрнуто, если выбран только свой город */}
          {profile.relocation_pref !== 'relocate' && profile.relocation_pref !== 'online' && otherCityCurated.length > 0 && (
            <details>
              <summary>
                <span>Варианты в других городах (с переездом) · {otherCityCurated.length}</span>
                <span className="plus" aria-hidden="true">+</span>
              </summary>
              <p className="note" style={{ marginBottom: 12 }}>
                Если вы рассматриваете переезд, эти программы также подходят по вашим параметрам.
              </p>
              <div className="options">
                {otherCityCurated.map(renderCuratedCard)}
              </div>
            </details>
          )}

          {meaningfulRejected.length > 0 && (
            <details>
              <summary><span>Почему не подошли ещё {meaningfulRejected.length}</span><span className="plus" aria-hidden="true">+</span></summary>
              <div className="stack" style={{ gap: 12 }}>
                {meaningfulRejected.map((p) => (
                  <div key={p.id}>
                    <b>{p.institution}</b> <span className="meta">— {p.title}</span>
                    <div className="meta bad">{p.rejection_reasons.join(' · ')}</div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* ============ ПОРТФОЛИО ============ */}
      {view === 'planAchievements' && (
        <div className="stack">
          <form className="panel" onSubmit={addAchievement}>
            <h2 className="small-heading">Добавить проект или достижение</h2>
            <label>
              Тип достижения
              <select
                value={achKind}
                onChange={(e) => {
                  setAchKind(e.target.value as typeof achKind);
                  setAchManualTopic(null);
                  setAchEditingTopic(false);
                  setAchError(null);
                }}
              >
                <option value="olympiad">Диплом олимпиады</option>
                <option value="certificate">Сертификат курса</option>
                <option value="github">Проект на GitHub</option>
              </select>
            </label>
            {achKind !== 'github' && (
              <label>
                {achKind === 'olympiad' ? 'Название олимпиады и предмет' : 'Название курса или сертификата'}
                <input
                  type="text"
                  required
                  maxLength={160}
                  value={achTitle}
                  onChange={(e) => { setAchTitle(e.target.value); setAchError(null); }}
                  placeholder={
                    achKind === 'olympiad'
                      ? 'Например, Призёр олимпиады по информатике или Физтех по физике'
                      : 'Например, Курс Python в Т-Образовании или дизайн в Figma'
                  }
                />
              </label>
            )}
            {achKind !== 'github' && sortedTopics.length > 0 && (achTitle.trim().length > 0 || achEditingTopic) && (
              !achEditingTopic ? (
                <div className="summary-strip" style={{ width: '100%' }}>
                  <div>
                    <span className="meta">
                      {achManualTopic
                        ? 'Выбранная тема для плана'
                        : achInferred.exactMatch
                          ? (achActiveSlugs.length === 1 ? 'Зачтётся в плане по теме' : 'Зачтётся в плане по темам')
                          : 'Подобрали по вашей отрасли — можно изменить'}
                    </span>
                    <strong>
                      {achActiveSlugs.map((slug) => topicTitleBySlug.get(slug) || slug).join(' · ') || 'Не определена'}
                    </strong>
                  </div>
                  <button type="button" className="link" onClick={() => setAchEditingTopic(true)}>
                    Изменить
                  </button>
                </div>
              ) : (
                <div className="stack" style={{ gap: 6, width: '100%' }}>
                  <label>
                    Какую тему зачесть в плане
                    <select
                      value={achManualTopic ?? achActiveSlugs[0] ?? sortedTopics[0]?.slug ?? ''}
                      onChange={(e) => setAchManualTopic(e.target.value)}
                    >
                      {sortedTopics.map((t) => <option key={t.slug} value={t.slug}>{t.title}</option>)}
                    </select>
                  </label>
                  <div className="row" style={{ gap: 12 }}>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setAchManualTopic(null);
                        setAchEditingTopic(false);
                      }}
                    >
                      Определять автоматически
                    </button>
                    <button type="button" className="link" onClick={() => setAchEditingTopic(false)}>
                      Готово
                    </button>
                  </div>
                </div>
              )
            )}
            <label>
              {achKind === 'github'
                ? 'Ссылка на публичный репозиторий'
                : achKind === 'olympiad'
                  ? 'Номер диплома или ссылка (необязательно)'
                  : 'Номер сертификата или ссылка (необязательно)'}
              <input
                type="text"
                required={achKind === 'github'}
                value={achProof}
                onChange={(e) => { setAchProof(e.target.value); setAchError(null); }}
                placeholder={
                  achKind === 'github'
                    ? 'https://github.com/user/project'
                    : achKind === 'olympiad'
                      ? 'Например, номер с бланка или ссылка на список призёров'
                      : 'Например, ссылка на сертификат или его номер'
                }
              />
              {achKind !== 'github' && (
                <span className="meta">
                  {achKind === 'olympiad'
                    ? 'Если на дипломе нет номера, оставьте поле пустым — он всё равно учтётся в плане.'
                    : 'Если номера или ссылки нет, оставьте поле пустым — сертификат всё равно учтётся в плане.'}
                </span>
              )}
            </label>
            {achError && <p className="note bad" role="alert">{achError}</p>}
            <button className="btn" disabled={busy} type="submit">{busy ? 'Сохраняем…' : 'Добавить в портфолио'}</button>
            <p className="note">{achKind === 'github'
              ? 'По языкам открытого репозитория определим, какие темы можно зачесть в плане автоматически.'
              : achKind === 'olympiad'
                ? 'Диплом сразу зачтёт освоенные темы в плане подготовки. Официальные льготы и дополнительные баллы при поступлении подтверждает приёмная комиссия вуза.'
                : 'Сертификат сразу зачтёт освоенные темы в плане подготовки.'}</p>
          </form>

          <div className="stack">
            {achievements.length === 0 && <p className="note">Пока нет добавленных достижений.</p>}
            {achievements.map((a) => {
              const creditedInPlan = a.verification_status === 'pending' && a.kind !== 'github';
              const [text, cls] = creditedInPlan
                ? ['Учтено в плане', 'ok']
                : (STATUS_TEXT[a.verification_status] ?? STATUS_TEXT.pending);
              const topicNames = (a.covered_topic_slugs || [])
                .map((slug) => topicTitleBySlug.get(slug))
                .filter(Boolean);
              return (
                <div key={a.id} className="panel" style={{ gap: 8 }}>
                  <div className="line" style={{ width: '100%' }}>
                    <b>{a.title}</b>
                    <span className={`meta ${cls}`}><span className={`light ${cls}`} />{text}</span>
                  </div>
                  {topicNames.length > 0 && (
                    <span className="meta">Зачтено в плане: {topicNames.join(' · ')}</span>
                  )}
                  <span className="meta">{a.verification_details}</span>
                  {a.bonus_points > 0 && <span className="meta"><b>+{a.bonus_points} баллов</b> к поступлению</span>}
                  {isExample && a.kind === 'olympiad' && a.verification_status === 'pending' && (
                    <button type="button" className="link" disabled={busy} onClick={() => demoVerify(a.id)}>Подтвердить из реестра (демо)</button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
