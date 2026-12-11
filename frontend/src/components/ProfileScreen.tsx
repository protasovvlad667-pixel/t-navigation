import { useEffect, useState } from 'react';
import { api } from '../api';
import { fmtDate, fmtRub } from '../format';
import type { Screen } from '../app/navigation';
import type {
  AchievementItem, CatalogMeta, PlanData, PlanHistoryItem, ProfileData, UserInfo,
} from '../types';
import { SkillPicker } from './SkillPicker';

interface Props {
  user: UserInfo | null;
  profile: ProfileData;
  profiles: ProfileData[];
  plan: PlanData | null;
  planHistory: PlanHistoryItem[];
  achievements: AchievementItem[];
  meta: CatalogMeta | null;
  hasProfile: boolean;
  isExample: boolean;
  onUpdateUser: (user: UserInfo, nextProfiles?: ProfileData[]) => void;
  onSwitchRole: (role: 'school' | 'spo' | 'parent') => Promise<void>;
  onSaveSkills: (skills: string[]) => Promise<void>;
  onSelectProfile: (profileId: number) => Promise<void>;
  onEditProfile: () => void;
  onChangeGoal?: () => Promise<void>;
  onRestorePlan?: (planId: number) => Promise<void>;
  onNavigate: (screen: Screen) => void;
  onStartQuiz: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

const ROLE_LABELS: Record<string, string> = {
  school: 'Школьник',
  spo: 'Студент колледжа',
  parent: 'Родитель',
};

const GOAL_LABELS: Record<string, string> = {
  college: 'Поступление в колледж',
  vuz: 'Поступление в вуз',
  internship: 'Поиск стажировки',
  combo: 'Вуз и стажировка',
};

const ACH_STATUS: Record<string, [string, string]> = {
  verified: ['Подтверждено', 'ok'],
  pending: ['Ожидает проверки', 'warn'],
  rejected: ['Не прошло проверку', 'bad'],
};

export function ProfileScreen({
  user, profile, profiles, plan, planHistory, achievements, meta, hasProfile, isExample,
  onUpdateUser, onSwitchRole, onSaveSkills, onSelectProfile, onEditProfile, onChangeGoal, onRestorePlan, onNavigate, onStartQuiz, onOpenAuth, onLogout,
}: Props) {
  const [historyBusyId, setHistoryBusyId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(user?.display_name ?? '');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameMessage, setNameMessage] = useState('');
  const [editingRole, setEditingRole] = useState(false);
  const [roleSaving, setRoleSaving] = useState(false);
  const [editingSkills, setEditingSkills] = useState(false);
  const [skillsDraft, setSkillsDraft] = useState<string[]>(profile.skills ?? []);
  const [skillsSaving, setSkillsSaving] = useState(false);
  const [skillsSaved, setSkillsSaved] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setNameDraft(user?.display_name ?? ''); }, [user?.display_name]);
  useEffect(() => { setSkillsDraft(profile.skills ?? []); setSkillsSaved(false); }, [profile.id, profile.skills]);

  const isParentProfile = user?.role === 'parent' || profile.role === 'parent';
  const displayName = user?.display_name || (hasProfile ? profile.label : 'Гость');
  const avatarChar = (displayName.trim()[0] || 'Т').toUpperCase();
  const roleLabel = ROLE_LABELS[user?.role || profile.role] || 'Пользователь';
  const trackLabel = (meta?.vuz_admission_tracks ?? []).find((t) => t.id === profile.vuz_admission_track)?.short_title
    ?? (meta?.vuz_admission_tracks ?? []).find((t) => t.id === profile.vuz_admission_track)?.title;
  const industryObj = (meta?.industries ?? []).find((ind) => ind.name === profile.industry);
  const topicTitleBySlug = new Map((meta?.topics ?? []).map((t) => [t.slug, t.title]));

  const profileSkills = profile.skills ?? [];
  const skillsDirty = skillsDraft.length !== profileSkills.length
    || skillsDraft.some((item, index) => item !== profileSkills[index]);

  const saveAccountName = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!nameDraft.trim()) return;
    setNameSaving(true);
    setError('');
    setNameMessage('');
    try {
      const res = await api.updateAccount({ display_name: nameDraft.trim() });
      onUpdateUser(res.user, res.profiles);
      setEditingName(false);
      setNameMessage('Имя обновлено.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setNameSaving(false);
    }
  };

  const handleSwitchRole = async (nextRole: 'school' | 'spo' | 'parent') => {
    setRoleSaving(true);
    setError('');
    setNameMessage('');
    try {
      await onSwitchRole(nextRole);
      setEditingRole(false);
      setNameMessage(`Роль изменена на «${ROLE_LABELS[nextRole]}».`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRoleSaving(false);
    }
  };

  const handleSaveSkills = async () => {
    setSkillsSaving(true);
    setError('');
    setSkillsSaved(false);
    try {
      await onSaveSkills(skillsDraft);
      setSkillsSaved(true);
      setEditingSkills(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSkillsSaving(false);
    }
  };

  return (
    <section className="profile-page stack">
      <div>
        <h1 style={{ marginBottom: 4 }}>Личный кабинет</h1>
        <p className="meta">Аккаунт, параметры маршрута, навыки и портфолио.</p>
      </div>

      {error && <p className="alert bad" role="alert">{error}</p>}

      <div className="profile-grid">
        {/* Левая колонка: Аккаунт + Параметры маршрута (вместе с интересами) */}
        <div className="stack">
          <article className="profile-card">
            <div className="profile-hero-bar">
              <div className="profile-avatar" aria-hidden="true">{avatarChar}</div>
              <div style={{ minWidth: 0 }}>
                <h2 className="small-heading">{displayName}</h2>
                <p className="meta">{roleLabel}{isExample ? ' · Пример' : ''}</p>
                {user && !isExample && <p className="meta">{user.email}</p>}
              </div>
            </div>

            {user && !isExample && (
              editingName ? (
                <form className="stack" style={{ gap: 10 }} onSubmit={saveAccountName}>
                  <label>
                    Как к вам обращаться
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={40}
                      value={nameDraft}
                      onChange={(event) => setNameDraft(event.target.value)}
                    />
                  </label>
                  <div className="row">
                    <button type="submit" className="btn auto" disabled={nameSaving}>
                      {nameSaving ? 'Сохраняем…' : 'Сохранить'}
                    </button>
                    <button type="button" className="ghost" onClick={() => { setEditingName(false); setNameDraft(user.display_name); }}>
                      Отмена
                    </button>
                  </div>
                </form>
              ) : (
                <div className="row">
                  <button type="button" className="ghost" onClick={() => { setEditingName(true); setNameMessage(''); }}>
                    Изменить имя
                  </button>
                  <button type="button" className="ghost" onClick={() => { setEditingRole((prev) => !prev); setNameMessage(''); }}>
                    Сменить роль
                  </button>
                  <button type="button" className="ghost" onClick={onLogout}>Выйти</button>
                </div>
              )
            )}
            {!isExample && editingRole && (
              <div className="stack" style={{ gap: 8, paddingTop: 6, borderTop: '1px solid var(--l)' }}>
                <span className="meta">Выберите вашу роль — анкета и подбор подстроятся автоматически:</span>
                <div className="row form-chips" role="group" aria-label="Смена роли">
                  {(['school', 'spo', 'parent'] as const).map((r) => {
                    const active = (user?.role || profile.role) === r;
                    return (
                      <button
                        key={r}
                        type="button"
                        className={`ghost ${active ? 'on' : ''}`}
                        aria-pressed={active}
                        disabled={roleSaving}
                        onClick={() => handleSwitchRole(r)}
                      >
                        {ROLE_LABELS[r]}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {nameMessage && <p className="meta ok" role="status">{nameMessage}</p>}

            {!user && (
              <div className="stack" style={{ gap: 10 }}>
                <p className="note">Создайте аккаунт, чтобы открывать свой план, навыки и портфолио на разных устройствах.</p>
                <button type="button" className="btn auto" onClick={onOpenAuth}>
                  Войти или создать аккаунт
                </button>
              </div>
            )}

            {isExample && (
              <button type="button" className="ghost" onClick={onLogout}>Закрыть пример</button>
            )}

            {profiles.length > 1 && (
              <div className="stack" style={{ gap: 8, paddingTop: 6, borderTop: '1px solid var(--l)' }}>
                <span className="meta">Профили в аккаунте</span>
                <div className="row child-picker" role="group" aria-label="Выбор профиля">
                  {profiles.map((item) => (
                    <button
                      key={item.id ?? item.label}
                      type="button"
                      className={`ghost ${item.id === profile.id ? 'on' : ''}`}
                      aria-pressed={item.id === profile.id}
                      onClick={() => item.id && onSelectProfile(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </article>

          <article className="profile-card">
            <div className="line">
              <h2 className="small-heading">Параметры маршрута</h2>
              {hasProfile && <button type="button" className="link" onClick={onEditProfile}>Изменить</button>}
            </div>
            {hasProfile ? (
              <>
                <ul className="profile-summary-list">
                  {profile.grade && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Класс</span>
                      <span className="profile-summary-val">{profile.grade} класс</span>
                    </li>
                  )}
                  {profile.fgos_code && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Специальность в колледже</span>
                      <span className="profile-summary-val">{profile.fgos_code}</span>
                    </li>
                  )}
                  <li className="profile-summary-item">
                    <span className="profile-summary-label">Отрасль</span>
                    <span className="profile-summary-val">{profile.industry}</span>
                  </li>
                  <li className="profile-summary-item">
                    <span className="profile-summary-label">Цель</span>
                    <span className="profile-summary-val">{GOAL_LABELS[profile.goal_mode] || profile.goal_mode}</span>
                  </li>
                  {trackLabel && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Способ поступления</span>
                      <span className="profile-summary-val">{trackLabel}</span>
                    </li>
                  )}
                  <li className="profile-summary-item">
                    <span className="profile-summary-label">Город</span>
                    <span className="profile-summary-val">
                      {profile.relocation_pref === 'online'
                        ? 'Онлайн / город не важен'
                        : `${profile.city}${profile.relocation_pref === 'relocate' ? (profile.needs_dorm ? ' · готов к переезду (нужно общежитие)' : ' · готов к переезду') : ''}`}
                    </span>
                  </li>
                  {profile.gpa !== null && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Средний балл аттестата</span>
                      <span className="profile-summary-val">{profile.gpa.toFixed(2)}</span>
                    </li>
                  )}
                  {(profile.ege_subjects ?? []).length > 0 && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Предметы ЕГЭ</span>
                      <span className="profile-summary-val">{(profile.ege_subjects ?? []).join(', ')}</span>
                    </li>
                  )}
                  {profile.mock_ege_score != null && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Пробники ЕГЭ</span>
                      <span className="profile-summary-val">~{profile.mock_ege_score} баллов</span>
                    </li>
                  )}
                  {(profile.goal_mode === 'internship' || profile.goal_mode === 'combo') && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Стажировка</span>
                      <span className="profile-summary-val">
                        {[
                          profile.format_pref !== 'Любой' ? profile.format_pref : '',
                          profile.paid_internship_only ? 'только оплачиваемая' : '',
                          profile.has_resume ? 'резюме готово' : 'резюме добавлено в план',
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </li>
                  )}
                  {profile.goal_mode !== 'internship' && (
                    <li className="profile-summary-item">
                      <span className="profile-summary-label">Бюджет в год</span>
                      <span className="profile-summary-val">{fmtRub(profile.budget_rub)}</span>
                    </li>
                  )}
                  <li className="profile-summary-item">
                    <span className="profile-summary-label">Нагрузка</span>
                    <span className="profile-summary-val">{profile.hours_per_week} ч в неделю</span>
                  </li>
                </ul>

                <div className="stack" style={{ gap: 8, paddingTop: 6, borderTop: '1px solid var(--l)' }}>
                  <div className="line">
                    <span className="meta">Интересы</span>
                    <button type="button" className="link" onClick={onStartQuiz}>Пройти тест</button>
                  </div>
                  {(profile.interests ?? []).length > 0 ? (
                    <div className="row" style={{ gap: 6 }}>
                      {(profile.interests ?? []).map((interest) => (
                        <span key={interest} className="tag y">{interest}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="meta">Не указаны</span>
                  )}
                </div>
              </>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                <p className="note">Вы ещё не заполнили параметры маршрута.</p>
                <button type="button" className="btn auto" onClick={() => onNavigate('start')}>Подобрать маршрут →</button>
              </div>
            )}
          </article>
        </div>

        {/* Правая колонка: Текущий план + Навыки и портфолио */}
        <div className="stack">
          <article className="profile-card">
            <div className="line">
              <h2 className="small-heading">{isParentProfile ? 'Кабинет родителя' : 'Текущий план'}</h2>
              <button type="button" className="link" onClick={() => onNavigate('planGuide')}>Памятка</button>
            </div>
            {plan ? (
              <>
                <div className="plan-progress">
                  <p>Выполнено <b>{plan.done_count} из {plan.total_steps}</b> шагов</p>
                  <progress aria-label="Выполненные шаги" value={plan.done_count} max={plan.total_steps || 1} />
                </div>
                <p className="meta">
                  Целей: {plan.selected_programs.length} · Осталось ~{plan.remaining_hours} ч
                  {plan.saved_hours > 0 ? ` · Экономия ${plan.saved_hours} ч` : ''}
                </p>
                <div className="row">
                  <button
                    type="button"
                    className="btn auto"
                    onClick={() => onNavigate(isParentProfile ? 'parent' : 'dashboard')}
                  >
                    {isParentProfile ? 'Открыть кабинет →' : 'Открыть план →'}
                  </button>
                  <button type="button" className="ghost" onClick={() => onNavigate('planOptions')}>Изменить цели</button>
                  {onChangeGoal && !isExample && (
                    <button
                      type="button"
                      className="ghost"
                      disabled={historyBusyId !== null}
                      onClick={() => {
                        setHistoryBusyId(-1);
                        void onChangeGoal().finally(() => setHistoryBusyId(null));
                      }}
                    >
                      Сменить цель
                    </button>
                  )}
                </div>
              </>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                <p className="note">План ещё не собран — выберите от 1 до 3 программ для расчёта шагов.</p>
                <button
                  type="button"
                  className="btn auto"
                  onClick={() => onNavigate(hasProfile ? (isParentProfile ? 'parent' : 'planOptions') : 'start')}
                >
                  {hasProfile ? 'Выбрать программы →' : 'Подобрать маршрут →'}
                </button>
              </div>
            )}

            {planHistory.length > 0 && (
              <div className="stack" style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--l)' }}>
                <h3 className="small-heading">История прошлых планов ({planHistory.length})</h3>
                {planHistory.map((item) => (
                  <div key={item.id} className="panel" style={{ padding: 12, gap: 6 }}>
                    <div className="line" style={{ width: '100%', flexWrap: 'wrap', gap: 8 }}>
                      <div className="stack" style={{ gap: 2, flex: 1, minWidth: 180 }}>
                        <b>{item.programs.map((p) => p.institution).join(' · ') || 'Прежний маршрут'}</b>
                        <span className="meta">
                          Выполнено {item.done_count} из {item.total_steps}
                          {item.archived_at ? ` · сохранён ${fmtDate(item.archived_at)}` : ''}
                        </span>
                      </div>
                      {onRestorePlan && !isExample && (
                        <button
                          type="button"
                          className="ghost"
                          disabled={historyBusyId !== null}
                          onClick={() => {
                            setHistoryBusyId(item.id);
                            void onRestorePlan(item.id).finally(() => setHistoryBusyId(null));
                          }}
                        >
                          {historyBusyId === item.id ? 'Открываем…' : 'Вернуться к плану'}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </article>

          <article className="profile-card">
            <div className="line">
              <h2 className="small-heading">Навыки ({profileSkills.length})</h2>
              {meta && (
                <button type="button" className="link" onClick={() => setEditingSkills((prev) => !prev)}>
                  {editingSkills ? 'Свернуть' : 'Изменить'}
                </button>
              )}
            </div>

            {!editingSkills ? (
              profileSkills.length > 0 ? (
                <div className="row" style={{ gap: 6 }}>
                  {profileSkills.map((skill) => (
                    <span key={skill} className="tag">{skill}</span>
                  ))}
                </div>
              ) : (
                <p className="note">Навыки не добавлены — нажмите «Изменить», чтобы выбрать их или найти через поиск.</p>
              )
            ) : meta && (
              <div className="stack" style={{ gap: 12 }}>
                <SkillPicker
                  skills={skillsDraft}
                  onChange={(next) => { setSkillsDraft(next); setSkillsSaved(false); }}
                  catalog={meta.skills_catalog ?? []}
                  industryId={industryObj?.id}
                  title="Выберите навыки"
                />
                {hasProfile && (
                  <div className="row">
                    <button
                      type="button"
                      className="btn auto"
                      disabled={skillsSaving || !skillsDirty}
                      onClick={handleSaveSkills}
                    >
                      {skillsSaving ? 'Сохраняем…' : 'Сохранить навыки'}
                    </button>
                    {skillsSaved && <span className="meta ok" role="status">Сохранено.</span>}
                  </div>
                )}
              </div>
            )}

            <div className="stack" style={{ gap: 10, paddingTop: 12, borderTop: '1px solid var(--l)' }}>
              <div className="line">
                <h2 className="small-heading">Портфолио ({achievements.length})</h2>
                {hasProfile && (
                  <button type="button" className="link" onClick={() => onNavigate('planAchievements')}>
                    + Добавить
                  </button>
                )}
              </div>
              {achievements.length === 0 ? (
                <p className="note">Добавьте проекты, дипломы олимпиад или сертификаты — они зачтут освоенные темы в плане.</p>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  {achievements.map((item) => {
                    const creditedInPlan = item.verification_status === 'pending' && item.kind !== 'github';
                    const [statusText, cls] = creditedInPlan
                      ? ['Учтено в плане', 'ok']
                      : (ACH_STATUS[item.verification_status] ?? ACH_STATUS.pending);
                    const topicNames = (item.covered_topic_slugs || [])
                      .map((slug) => topicTitleBySlug.get(slug))
                      .filter(Boolean);
                    return (
                      <div key={item.id} className="panel" style={{ padding: 12, gap: 4 }}>
                        <div className="line" style={{ width: '100%' }}>
                          <b>{item.title}</b>
                          <span className={`meta ${cls}`}>
                            <span className={`light ${cls}`} />
                            {statusText}
                          </span>
                        </div>
                        {topicNames.length > 0 && (
                          <span className="meta">Зачтено в плане: {topicNames.join(' · ')}</span>
                        )}
                        {item.bonus_points > 0 && <span className="meta"><b>+{item.bonus_points} баллов</b> к поступлению</span>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
