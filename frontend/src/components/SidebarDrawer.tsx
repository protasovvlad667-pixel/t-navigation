import { useEffect, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  CalendarDays,
  ChevronRight,
  Compass,
  GraduationCap,
  HelpCircle,
  Home,
  Layers,
  ListChecks,
  LogOut,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { PlanData, ProfileData, UserInfo } from '../types';
import type { Screen } from '../app/navigation';

interface Props {
  open: boolean;
  onClose: () => void;
  screen: Screen;
  user: UserInfo | null;
  profile: ProfileData;
  plan: PlanData | null;
  hasProfile: boolean;
  isParent: boolean;
  isExample: boolean;
  demoEnabled: boolean;
  canSavePlan: boolean;
  loading: boolean;
  onNavigate: (screen: Screen) => void;
  onOpenPlan: () => void;
  onStartQuiz: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

const ROLE_LABEL: Record<string, string> = {
  school: 'Школьник',
  spo: 'Студент колледжа',
  parent: 'Родитель',
};

export function SidebarDrawer({
  open, onClose, screen, user, profile, plan, hasProfile, isParent, isExample,
  demoEnabled, canSavePlan, loading, onNavigate, onOpenPlan, onStartQuiz, onOpenAuth, onLogout,
}: Props) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Keep mounted only while opening, open, or finishing the 240ms close transition
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => setVisible(true));
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        window.cancelAnimationFrame(raf2);
      };
    }
    setVisible(false);
    const unmountTimer = window.setTimeout(() => setRendered(false), 260);
    return () => window.clearTimeout(unmountTimer);
  }, [open]);

  useEffect(() => {
    if (!rendered) return;
    // Compensate scrollbar width so underlying page never shifts horizontally
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    const prevOverflow = document.body.style.overflow;
    const prevPaddingRight = document.body.style.paddingRight;
    document.body.style.overflow = 'hidden';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPaddingRight;
    };
  }, [rendered]);

  useEffect(() => {
    if (!open) return;
    const focusTimer = window.setTimeout(() => {
      closeBtn.current?.focus({ preventScroll: true });
    }, 60);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!rendered) return null;

  const go = (target: Screen) => {
    onClose();
    onNavigate(target);
  };

  const displayName = user?.display_name || (hasProfile ? profile.label : 'Гость');
  const avatarChar = (displayName.trim()[0] || 'Т').toUpperCase();
  const roleKey = user?.role || profile.role;
  const roleLabel = isExample ? 'Готовый пример' : ROLE_LABEL[roleKey] || 'Пользователь';

  return (
    <div
      className={`drawer-backdrop${visible ? ' open' : ''}`}
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Меню навигации"
      >
        <div className="drawer-head">
          <button type="button" className="logo" tabIndex={open ? 0 : -1} onClick={() => go('home')}>
            <img src="/assets/logo.jpg?v=2" alt="" />
            <span>Т-Навигация</span>
          </button>
          <button
            ref={closeBtn}
            type="button"
            className="drawer-close"
            aria-label="Закрыть меню"
            tabIndex={open ? 0 : -1}
            onClick={onClose}
          >
            <X size={18} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>

        <div className="drawer-body">
          <button
            type="button"
            className={`drawer-user${screen === 'profile' ? ' active' : ''}`}
            aria-label="Личный кабинет"
            tabIndex={open ? 0 : -1}
            onClick={() => go('profile')}
          >
            <span className="drawer-avatar" aria-hidden="true">{avatarChar}</span>
            <span className="drawer-user-info">
              <span className="drawer-user-name">{displayName}</span>
              <span className="drawer-user-sub">{roleLabel} · Личный кабинет</span>
            </span>
            <ChevronRight className="drawer-user-chevron" size={17} strokeWidth={1.8} aria-hidden="true" />
          </button>

          <nav className="drawer-section" aria-label="Основные разделы">
            <span className="drawer-section-title">Навигация</span>
            <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'home' ? 'page' : undefined} onClick={() => go('home')}>
              <span className="drawer-item-main">
                <Home className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Главная</span>
              </span>
            </button>
            <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'start' ? 'page' : undefined} onClick={() => go('start')}>
              <span className="drawer-item-main">
                <Compass className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Подобрать маршрут</span>
              </span>
            </button>
            <button
              type="button"
              className="drawer-item"
              tabIndex={open ? 0 : -1}
              aria-current={screen === 'quiz' || screen === 'quizResult' ? 'page' : undefined}
              onClick={() => {
                onClose();
                onStartQuiz();
              }}
            >
              <span className="drawer-item-main">
                <Sparkles className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Тест по интересам</span>
              </span>
            </button>
            <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'directory' ? 'page' : undefined} onClick={() => go('directory')}>
              <span className="drawer-item-main">
                <GraduationCap className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Каталог</span>
              </span>
            </button>
          </nav>

          {hasProfile && (
            <nav className="drawer-section" aria-label="Персональный маршрут">
              <span className="drawer-section-title">{isParent ? 'Кабинет родителя' : 'Мой маршрут'}</span>
              {isParent ? (
                <>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'parent' ? 'page' : undefined} onClick={() => go('parent')}>
                    <span className="drawer-item-main">
                      <Users className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Сводка по детям</span>
                    </span>
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'parentCosts' ? 'page' : undefined} onClick={() => go('parentCosts')}>
                    <span className="drawer-item-main">
                      <Wallet className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Расходы и шансы</span>
                    </span>
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'parentDates' ? 'page' : undefined} onClick={() => go('parentDates')}>
                    <span className="drawer-item-main">
                      <CalendarDays className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Сроки и документы</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="drawer-item"
                    tabIndex={open ? 0 : -1}
                    aria-current={screen === 'dashboard' ? 'page' : undefined}
                    onClick={() => {
                      onClose();
                      onOpenPlan();
                    }}
                  >
                    <span className="drawer-item-main">
                      <ListChecks className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>План ребёнка</span>
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="drawer-item"
                    tabIndex={open ? 0 : -1}
                    aria-current={screen === 'dashboard' ? 'page' : undefined}
                    onClick={() => {
                      onClose();
                      onOpenPlan();
                    }}
                  >
                    <span className="drawer-item-main">
                      <ListChecks className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Мой план</span>
                    </span>
                    {plan && <span className="drawer-badge">{plan.done_count}/{plan.total_steps}</span>}
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'planOptions' ? 'page' : undefined} onClick={() => go('planOptions')}>
                    <span className="drawer-item-main">
                      <SlidersHorizontal className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Подбор программ</span>
                    </span>
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'planDates' ? 'page' : undefined} onClick={() => go('planDates')}>
                    <span className="drawer-item-main">
                      <CalendarDays className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Сроки и документы</span>
                    </span>
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'planAchievements' ? 'page' : undefined} onClick={() => go('planAchievements')}>
                    <span className="drawer-item-main">
                      <Award className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Портфолио</span>
                    </span>
                  </button>
                  <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'planSettings' ? 'page' : undefined} onClick={() => go('planSettings')}>
                    <span className="drawer-item-main">
                      <Settings2 className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span>Настройки плана</span>
                    </span>
                  </button>
                </>
              )}
            </nav>
          )}

          <nav className="drawer-section" aria-label="Справка">
            <span className="drawer-section-title">Помощь</span>
            <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'planGuide' ? 'page' : undefined} onClick={() => go('planGuide')}>
              <span className="drawer-item-main">
                <BookOpen className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Как устроен план</span>
              </span>
            </button>
            <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'help' ? 'page' : undefined} onClick={() => go('help')}>
              <span className="drawer-item-main">
                <HelpCircle className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                <span>Частые вопросы</span>
              </span>
            </button>
            {demoEnabled && (
              <button type="button" className="drawer-item" tabIndex={open ? 0 : -1} aria-current={screen === 'examples' ? 'page' : undefined} onClick={() => go('examples')}>
                <span className="drawer-item-main">
                  <Layers className="drawer-item-icon" size={18} strokeWidth={1.75} aria-hidden="true" />
                  <span>Примеры маршрутов</span>
                </span>
              </button>
            )}
          </nav>
        </div>

        <div className="drawer-foot">
          {user ? (
            <button
              type="button"
              className="drawer-logout"
              disabled={loading}
              tabIndex={open ? 0 : -1}
              onClick={() => {
                onClose();
                onLogout();
              }}
            >
              <LogOut size={16} strokeWidth={1.8} aria-hidden="true" />
              <span>{isExample ? 'Закрыть пример' : 'Выйти из аккаунта'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              tabIndex={open ? 0 : -1}
              onClick={() => {
                onClose();
                onOpenAuth();
              }}
            >
              {canSavePlan ? 'Сохранить план в аккаунт' : 'Войти или зарегистрироваться'}
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
