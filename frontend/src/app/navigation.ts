import { useCallback, useEffect, useState } from 'react';

const paths = {
  home: '/',
  start: '/start',
  examples: '/examples',
  help: '/help',
  school: '/school',
  student: '/student',
  quiz: '/quiz',
  quizResult: '/quiz/result',
  catalog: '/directions',
  industry: '/industry',
  form: '/form',
  formLocation: '/form/location',
  formPace: '/form/pace',
  planGuide: '/dashboard/guide',
  dashboard: '/dashboard',
  planSteps: '/dashboard/steps',
  planOptions: '/dashboard/options',
  planDates: '/dashboard/dates',
  planSettings: '/dashboard/settings',
  planAchievements: '/dashboard/achievements',
  parent: '/parent',
  parentCosts: '/parent/costs',
  parentDates: '/parent/dates',
  profile: '/profile',
  demo: '/demo-console',
  auth: '/auth',
  directory: '/catalog',
  hitl: '/hitl',
};

export type Screen = keyof typeof paths;
export const planScreens = ['dashboard', 'planSteps', 'planOptions', 'planDates', 'planSettings', 'planAchievements'] as const;
export const parentScreens = ['parent', 'parentCosts', 'parentDates'] as const;
export type PlanScreen = typeof planScreens[number];
export type ParentScreen = typeof parentScreens[number];

export function isPlanScreen(screen: Screen): screen is PlanScreen {
  return planScreens.some((value) => value === screen);
}

export function isParentScreen(screen: Screen): screen is ParentScreen {
  return parentScreens.some((value) => value === screen);
}

const routes = new Map(Object.entries(paths).map(([screen, path]) => [path, screen as Screen]));

export function readScreen(pathname: string): Screen {
  return routes.get(pathname.replace(/\/+$/, '') || '/') ?? 'home';
}

export function useNavigation() {
  const [screen, setScreen] = useState(() => readScreen(window.location.pathname));

  useEffect(() => {
    const onPop = () => setScreen(readScreen(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: Screen, replace = false) => {
    if (window.location.pathname !== paths[next]) {
      if (replace) window.history.replaceState(window.history.state, '', paths[next]);
      else window.history.pushState({ previousScreen: readScreen(window.location.pathname) }, '', paths[next]);
    }
    setScreen(next);
    window.scrollTo({ top: 0 });
  }, []);

  const backTo = useCallback((next: Screen) => {
    if (window.history.state?.previousScreen === next) {
      window.history.back();
      window.scrollTo({ top: 0 });
    } else {
      navigate(next, true);
    }
  }, [navigate]);

  return { screen, navigate, backTo };
}
