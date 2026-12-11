import { useCallback, useRef, useState } from 'react';
import { api } from '../api';
import type { AchievementItem, EvaluationResult, PlanData, PlanHistoryItem, ProfileData } from '../types';

export interface Bundle {
  profile: ProfileData;
  evaluation: EvaluationResult | null;
  plan: PlanData | null;
  planHistory: PlanHistoryItem[];
  achievements: AchievementItem[];
}

export function useProfileBundle(initialProfile: ProfileData) {
  const [bundle, setBundle] = useState<Bundle>({
    profile: initialProfile, evaluation: null, plan: null, planHistory: [], achievements: [],
  });
  const active = useRef<number | undefined>(undefined);
  const displayed = useRef<number | undefined>(undefined);
  const pending = useRef<AbortController | null>(null);
  const revision = useRef(0);

  const invalidate = useCallback((id?: number) => {
    active.current = id;
    revision.current++;
    pending.current?.abort();
    pending.current = null;
  }, []);

  const select = useCallback((next: Bundle) => {
    invalidate(next.profile.id);
    displayed.current = next.profile.id;
    setBundle(next);
  }, [invalidate]);

  const load = useCallback(async (id: number, signal?: AbortSignal) => {
    invalidate(id);
    const controller = new AbortController();
    pending.current = controller;
    const generation = revision.current;
    try {
      const result = await api.getProfileBundle(id, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
      if (revision.current !== generation || signal?.aborted) return false;
      localStorage.setItem('tn_profile', String(id));
      displayed.current = id;
      setBundle({
        profile: result.profile,
        evaluation: result.evaluation,
        plan: result.plan,
        planHistory: result.plan_history ?? [],
        achievements: result.achievements,
      });
      return true;
    } catch (error) {
      if (controller.signal.aborted || signal?.aborted) return false;
      throw error;
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        active.current = displayed.current;
      }
    }
  }, [invalidate]);

  const poll = useCallback(async (id: number, signal: AbortSignal) => {
    if (active.current !== id || pending.current) return;
    const generation = revision.current;
    const next = await api.getProfileBundle(id, signal);
    if (signal.aborted || revision.current !== generation) return;
    setBundle((current) => current.profile.id === id
      && (!current.plan || (next.plan?.updated_at ?? '') >= (current.plan.updated_at ?? ''))
      ? {
        profile: next.profile,
        evaluation: next.evaluation,
        plan: next.plan,
        planHistory: next.plan_history ?? current.planHistory,
        achievements: next.achievements,
      }
      : current);
  }, []);

  const beginMutation = useCallback((id?: number) => {
    if (id !== undefined && active.current !== undefined && active.current !== id) return () => {};
    invalidate(id);
    const generation = revision.current;
    return (changes: Partial<Bundle>) => {
      if (revision.current !== generation || (id !== undefined && active.current !== id)) return;
      invalidate(id);
      setBundle((current) => (id === undefined || current.profile.id === id) ? { ...current, ...changes } : current);
    };
  }, [invalidate]);

  const setProfile = (profile: ProfileData | ((current: ProfileData) => ProfileData)) => {
    setBundle((current) => ({ ...current, profile: typeof profile === 'function' ? profile(current.profile) : profile }));
  };

  return { ...bundle, setProfile, load, select, poll, beginMutation };
}
