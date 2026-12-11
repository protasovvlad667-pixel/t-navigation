import { useState } from 'react';
import type { ParentScreen } from '../app/navigation';
import { chanceLevel, fmtDate, fmtRub } from '../format';
import type { ProfileData, EvaluationResult, PlanData, ProgramCard } from '../types';

interface Props {
  screen: ParentScreen;
  onNavigate: (screen: ParentScreen, back?: boolean) => void;
  profiles: ProfileData[];
  activeProfile: ProfileData;
  evaluation: EvaluationResult;
  plan: PlanData | null;
  onSelectChild: (profileId: number) => Promise<void>;
  onOpenPlan: () => void;
  onEditChild: () => void;
  onAddChild?: () => void;
  onUpdateBudget: (budgetRub: number) => Promise<void>;
  onSoftenPace: (hours: number) => Promise<void>;
}

const STUDY_TYPES = ['college', 'vuz_vi', 'vuz_ege'];
const BUDGETS: [number, string][] = [[0, 'Только бесплатно'], [220000, 'До 220 тыс. ₽'], [450000, 'До 450 тыс. ₽']];

const childName = (p: ProfileData) => p.label.split('·')[0].trim() || p.label;

function normCity(value?: string | null): string {
  return (value ?? '').trim().toLowerCase().replaceAll('ё', 'е').replace(/^г\.\s*/, '');
}

export function ParentDashboard({
  screen, onNavigate, profiles, activeProfile, evaluation, plan, onSelectChild, onOpenPlan, onUpdateBudget, onSoftenPace, onEditChild, onAddChild,
}: Props) {
  const budget = activeProfile.budget_rub;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  // Учебные варианты: подходящие + отсеянные только из-за цены (чтобы сравнить с платным)
  const onlyPrice = (p: ProgramCard) => p.rejection_reasons.every((r) => /Платное|Стоимость/.test(r));
  const study = [...evaluation.recommended, ...evaluation.rejected.filter(onlyPrice)]
    .filter((p) => STUDY_TYPES.includes(p.type));

  const targetCityNorm = normCity(evaluation.city_directory?.city || activeProfile.city);
  const isLocal = (p: ProgramCard) =>
    normCity(p.city) === targetCityNorm || /онлайн|удалённо/i.test(p.city + p.format);
  const cheapest = (list: ProgramCard[]) => [...list].sort((a, b) => a.tco_year_rub - b.tco_year_rub)[0];

  const cityDir = evaluation.city_directory;
  const localDirFallback = activeProfile.goal_mode === 'vuz' || activeProfile.goal_mode === 'combo'
    ? cityDir?.universities[0]
    : cityDir?.colleges[0];
  const localCuratedPick = cheapest(study.filter((p) => p.annual_cost_rub === 0 && isLocal(p)));

  const strategies: {
    title: string;
    pick?: ProgramCard;
    dirFallback?: { institution: string; city: string; estLiving: number };
  }[] = [
    {
      title: 'Бюджет в своём городе',
      pick: localCuratedPick,
      dirFallback: !localCuratedPick && localDirFallback
        ? { institution: localDirFallback.short_title || localDirFallback.title, city: localDirFallback.city, estLiving: 65000 }
        : undefined,
    },
    { title: 'Бюджет в другом городе', pick: cheapest(study.filter((p) => p.annual_cost_rub === 0 && !isLocal(p))) },
    { title: 'Платное обучение', pick: cheapest(study.filter((p) => p.annual_cost_rub > 0)) },
  ];

  // Календарь сроков — сначала выбранные цели и программы в городе ребёнка
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set<number>();
  const localOrPlan = [
    ...(plan?.selected_programs ?? []),
    ...evaluation.recommended.filter(isLocal),
  ];
  const deadlineSource = localOrPlan.length > 0 ? localOrPlan : evaluation.recommended;
  const deadlines = deadlineSource
    .filter((p) => !seen.has(p.id) && seen.add(p.id) && p.deadline_date >= today)
    .sort((a, b) => a.deadline_date.localeCompare(b.deadline_date))
    .slice(0, 5);

  const fallbackDeadlineDate = activeProfile.goal_mode === 'vuz' || activeProfile.goal_mode === 'combo'
    ? `${activeProfile.target_year}-07-25`
    : `${activeProfile.target_year}-08-15`;

  const hours = activeProfile.hours_per_week;
  const load = hours > 8
    ? { cls: 'bad', text: 'Высокая нагрузка' }
    : plan?.status === 'overload'
      ? { cls: 'warn', text: 'Не успевает к сроку' }
      : { cls: 'ok', text: 'Нормальный темп' };

  return (
    <section className="focused-page">
      {screen !== 'parent' && <button type="button" className="back" onClick={() => onNavigate('parent', true)}>← К маршруту ребёнка</button>}
      <h1>{screen === 'parentCosts' ? 'Расходы и шансы' : screen === 'parentDates' ? 'Сроки и документы' : 'Кабинет родителя'}</h1>
      {error && <p className="alert bad" role="alert">{error}</p>}

      {screen === 'parent' && (
        <div className="stack">
          {profiles.length > 0 && (
            <div className="row child-picker" role="group" aria-label="Профили детей">
              {profiles.map((p) => (
                <button
                  type="button"
                  key={p.id ?? p.label}
                  className={`ghost ${p.id === activeProfile.id ? 'on' : ''}`}
                  aria-pressed={p.id === activeProfile.id}
                  disabled={busy}
                  onClick={() => p.id && run(() => onSelectChild(p.id!))}
                >
                  {childName(p)}
                </button>
              ))}
            </div>
          )}
          <div className="panel next-step">
            <h2>План: {childName(activeProfile)}</h2>
            <p className="meta">
              {activeProfile.city}
              {activeProfile.gpa != null && <> · Средний балл аттестата <b>{activeProfile.gpa.toFixed(2)}</b></>}
              {' · '}Нагрузка: {hours} ч в неделю
            </p>
            {plan && <p>Выполнено {plan.done_count} из {plan.total_steps} шагов</p>}
            {plan && load.cls !== 'ok' && <p className={load.cls}>{load.text}</p>}
            <div className="row">
              <button type="button" className="btn auto" onClick={onOpenPlan}>{plan ? 'Открыть план →' : 'Выбрать программы →'}</button>
              {hours > 8 && plan && (
                <button type="button" className="ghost" disabled={busy} onClick={() => run(() => onSoftenPace(6))}>Снизить до 6 ч/нед</button>
              )}
            </div>
          </div>
          <div className="row quiet-actions">
            <button type="button" className="link" onClick={() => onNavigate('parentCosts')}>Расходы и шансы</button>
            <button type="button" className="link" onClick={() => onNavigate('parentDates')}>Сроки и документы</button>
            <button type="button" className="link" onClick={onEditChild}>Изменить параметры ребёнка</button>
            {onAddChild && profiles.length < 2 && (
              <button type="button" className="link" onClick={onAddChild}>+ Добавить ребёнка</button>
            )}
          </div>
        </div>
      )}

      {/* Финансовое сравнение стратегий */}
      {screen === 'parentCosts' && (
        <div>
          <p className="desc">
            Отдельно показываем стоимость обучения и ориентировочные бытовые расходы (проезд, питание и проживание за 10 месяцев учебного года
            {activeProfile.needs_dorm ? ', с учётом общежития при переезде' : ''}).
          </p>
          <div className="row" style={{ gap: 8, marginBottom: 20 }}>
            <span className="meta">Бюджет семьи на обучение:</span>
            {BUDGETS.map(([v, label]) => (
              <button
                type="button"
                key={v}
                className={`ghost ${budget === v ? 'on' : ''}`}
                aria-pressed={budget === v}
                disabled={busy}
                onClick={() => run(() => onUpdateBudget(v))}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="options">
            {strategies.map(({ title, pick, dirFallback }, i) => (
              <div key={title} className={`panel ${i === 0 ? 'warm' : ''}`} style={{ gap: 10 }}>
                <span className="meta">{title}</span>
                {pick ? (
                  <>
                    <span className="big">
                      {pick.annual_cost_rub === 0
                        ? 'Обучение: 0 ₽'
                        : `${pick.annual_cost_rub.toLocaleString('ru-RU')} ₽/год`}
                    </span>
                    <span className="meta">
                      {pick.living_cost_10m_rub > 0
                        ? `${i === 0 ? 'Проезд и питание' : 'Проживание, проезд и питание'} (10 мес.): ~${pick.living_cost_10m_rub.toLocaleString('ru-RU')} ₽ · итого ~${pick.tco_year_rub.toLocaleString('ru-RU')} ₽`
                        : 'Без дополнительных расходов на переезд и дорогу'}
                    </span>
                    <b>{pick.institution}</b>
                    <span className="meta">{pick.city}</span>
                    <span className={`meta ${chanceLevel(pick.budget_chance)}`} style={{ marginTop: 'auto' }}>
                      <span className={`light ${chanceLevel(pick.budget_chance)}`} />
                      {pick.annual_cost_rub === 0 ? `Шанс по баллу: ${pick.budget_chance.toLowerCase()}` : budget >= pick.annual_cost_rub ? 'В рамках бюджета семьи' : 'Выше бюджета семьи'}
                    </span>
                  </>
                ) : dirFallback ? (
                  <>
                    <span className="big">Обучение: 0 ₽ (бюджет)</span>
                    <span className="meta">
                      Бытовые расходы (проезд и питание в своём городе, ~10 мес.): ~{dirFallback.estLiving.toLocaleString('ru-RU')} ₽
                    </span>
                    <b>{dirFallback.institution}</b>
                    <span className="meta">{dirFallback.city} · без расходов на переезд</span>
                  </>
                ) : (
                  <span className="meta">Подходящих вариантов нет</span>
                )}
              </div>
            ))}
          </div>

          {study.length > 0 && (
            <details style={{ marginTop: 18 }}>
              <summary><span>Все программы для сравнения ({study.length})</span><span className="plus">+</span></summary>
              <div className="scroll">
                <table className="table">
                  <thead>
                    <tr><th>Где учиться</th><th>Учёба</th><th>Жизнь, 10 мес.</th><th>Итого в год</th><th>Шанс по баллу</th></tr>
                  </thead>
                  <tbody>
                    {[...study].sort((a, b) => a.tco_year_rub - b.tco_year_rub).map((p) => (
                      <tr key={p.id}>
                        <td><b>{p.institution}</b><div className="meta">{p.city}</div></td>
                        <td>{fmtRub(p.annual_cost_rub)}</td>
                        <td>~{p.living_cost_10m_rub.toLocaleString('ru-RU')} ₽</td>
                        <td><b>~{p.tco_year_rub.toLocaleString('ru-RU')} ₽</b></td>
                        <td><span className={`light ${chanceLevel(p.budget_chance)}`} />{p.budget_chance}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <p className="note" style={{ marginTop: 14 }}>
            Расходы на проживание, питание и транспорт указаны ориентировочно и зависят от города и общежития.
          </p>
        </div>
      )}

      {screen === 'parentDates' && (
        <div className="stack">
          <div className="stack">
            <h2 style={{ marginBottom: 4 }}>Ближайшие сроки</h2>
            {deadlines.length > 0 ? deadlines.map((p) => (
              <div key={p.id} className="line" style={{ borderBottom: '1px solid #eceef2', paddingBottom: 12, alignItems: 'flex-start' }}>
                <span>
                  <b>{p.institution}</b>
                  <br />
                  <span className="meta">{p.type === 'olympiad' ? 'регистрация на олимпиаду' : 'подача документов'} · {p.city}</span>
                </span>
                <span style={{ whiteSpace: 'nowrap' }}>{fmtDate(p.deadline_date)}</span>
              </div>
            )) : localDirFallback ? (
              <div className="line" style={{ borderBottom: '1px solid #eceef2', paddingBottom: 12, alignItems: 'flex-start' }}>
                <span>
                  <b>{localDirFallback.short_title || localDirFallback.title}</b>
                  <br />
                  <span className="meta">ориентир подачи документов · {localDirFallback.city}</span>
                </span>
                <span style={{ whiteSpace: 'nowrap' }}>до {fmtDate(fallbackDeadlineDate)}</span>
              </div>
            ) : (
              <p className="note">Выберите учебные заведения в плане ребёнка, чтобы увидеть точные даты подачи.</p>
            )}
          </div>

          <div>
            <h2>Памятка для родителей</h2>
            <details>
              <summary><span>Какие нужны документы</span><span className="plus">+</span></summary>
              <ul>
                <li>Паспорт и СНИЛС</li>
                <li>Аттестат или диплом колледжа</li>
                <li>Медсправка и фотографии — если указаны в правилах приёма</li>
                <li>Дипломы олимпиад — если есть</li>
              </ul>
            </details>
            <details>
              <summary><span>Бюджетные места и льготы</span><span className="plus">+</span></summary>
              <p>Помимо общего конкурса есть целевые места от работодателей, особая и отдельная квоты. Победители перечневых олимпиад могут поступить без экзаменов или получить 100 баллов по предмету.</p>
            </details>
            <details>
              <summary><span>Отсрочка: колледж → вуз</span><span className="plus">+</span></summary>
              <p>Если право на отсрочку уже использовалось в колледже, уточните условия для вуза заранее в военкомате.</p>
            </details>
            <details>
              <summary><span>Поступление после колледжа без ЕГЭ</span><span className="plus">+</span></summary>
              <p>Внутренние экзамены вуза без ЕГЭ доступны, если специальность в колледже совпадает по профилю с направлением в вузе. Иначе нужен запасной путь через ЕГЭ.</p>
            </details>
            <p className="note" style={{ marginTop: 12 }}>Точные сроки и перечень документов подтверждает приёмная комиссия выбранного учебного заведения.</p>
          </div>
        </div>
      )}
    </section>
  );
}
