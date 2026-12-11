import { useState } from 'react';

interface Props {
  hasPlan: boolean;
  hasEvaluation: boolean;
  onContinue: () => void;
  onBack: () => void;
}

export const PLAN_GUIDE_SEEN_KEY = 'tn_plan_guide_seen';

const STEPS = [
  {
    num: 1,
    title: 'Отметьте от 1 до 3 целей',
    body: 'Выберите колледжи, вузы, олимпиады или стажировки — в каждой карточке есть ссылка на официальный сайт.',
  },
  {
    num: 2,
    title: 'Получите единый план без повторов',
    body: 'Общие темы для разных целей объединяются автоматически, экономя время на подготовку.',
  },
  {
    num: 3,
    title: 'Меняйте темп в любой момент',
    body: 'Двигайтесь шаг за шагом и добавляйте достижения в портфолио — выполненные шаги всегда сохраняются.',
  },
];

export function PlanGuide({ hasPlan, hasEvaluation, onContinue, onBack }: Props) {
  const [dontShowAgain, setDontShowAgain] = useState(
    () => localStorage.getItem(PLAN_GUIDE_SEEN_KEY) === '1',
  );

  const handleContinue = () => {
    if (dontShowAgain) localStorage.setItem(PLAN_GUIDE_SEEN_KEY, '1');
    else localStorage.removeItem(PLAN_GUIDE_SEEN_KEY);
    onContinue();
  };

  return (
    <section className="focused-page stack">
      <button type="button" className="back" onClick={onBack}>← Назад</button>
      <div>
        <h1>Как устроен ваш план подготовки</h1>
        <p className="desc">Три главных правила — займёт 10 секунд.</p>
      </div>

      <div className="guide-steps">
        {STEPS.map((step) => (
          <article key={step.num} className="guide-step">
            <span className="guide-num" aria-hidden="true">{step.num}</span>
            <div className="guide-step-body">
              <h2>{step.title}</h2>
              <p>{step.body}</p>
            </div>
          </article>
        ))}
      </div>

      <label className="guide-checkbox">
        <input
          type="checkbox"
          checked={dontShowAgain}
          onChange={(event) => setDontShowAgain(event.target.checked)}
        />
        <span>Больше не показывать эту памятку автоматически</span>
      </label>

      <button type="button" className="btn" onClick={handleContinue}>
        {hasPlan
          ? 'Понятно, перейти к плану →'
          : hasEvaluation
            ? 'Понятно, перейти к выбору программ →'
            : 'Понятно, подобрать маршрут →'}
      </button>
    </section>
  );
}
