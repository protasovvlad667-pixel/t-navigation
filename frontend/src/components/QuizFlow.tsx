import { useEffect, useMemo, useRef } from 'react';
import type { QuizInterestItem, QuizInterestOption, QuizResult } from '../types';

interface AdaptiveOption extends QuizInterestOption {
  interestTitle: string;
}

interface QuestionsProps {
  quizStep: number;
  interests: QuizInterestItem[];
  selectedInterests: string[];
  selectedOptions: string[];
  loading: boolean;
  setQuizStep: (step: number) => void;
  onToggleInterest: (interestId: string) => void;
  onSelectOption: (stageIndex: number, optionId: string) => void;
  onBack: () => void;
  onFinish: () => void;
}

const STAGE_KEYS = ['task', 'role', 'result'] as const;

const STAGE_HEADINGS = [
  'Какая задача вам ближе всего?',
  'Какой формат задач и роль вам ближе?',
  'Какой результат порадует вас больше всего?',
] as const;

export function QuizQuestions({
  quizStep, interests = [], selectedInterests = [], selectedOptions = [], loading,
  setQuizStep, onToggleInterest, onSelectOption, onBack, onFinish,
}: QuestionsProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [quizStep]);

  const chosenInterestItems = useMemo(
    () => selectedInterests
      .map((id) => interests.find((item) => item.id === id))
      .filter((item): item is QuizInterestItem => Boolean(item)),
    [interests, selectedInterests],
  );

  const stageIndex = quizStep - 1;
  const stageKey = stageIndex >= 0 ? STAGE_KEYS[stageIndex] : null;

  const stageOptions = useMemo<AdaptiveOption[]>(() => {
    if (!stageKey) return [];
    const merged: AdaptiveOption[] = [];
    for (const interest of chosenInterestItems) {
      for (const opt of interest.options[stageKey]) {
        merged.push({ ...opt, interestTitle: interest.title });
      }
    }
    return merged;
  }, [chosenInterestItems, stageKey]);

  const totalSteps = 4; // Шаг 1: до 3 интересов + 3 связных вопроса
  const progressPct = Math.round(((quizStep + 1) / totalSteps) * 100);
  const currentOptionId = stageIndex >= 0 ? selectedOptions[stageIndex] || '' : '';

  if (interests.length === 0) {
    return (
      <section className="focused-page stack">
        <button type="button" className="back" onClick={onBack}>← Назад</button>
        <h1 ref={heading} tabIndex={-1}>Тест по интересам</h1>
        <p className="alert">
          Список интересов временно не загрузился. Обновите страницу и попробуйте снова.
        </p>
      </section>
    );
  }

  return (
    <section className="focused-page">
      <button
        type="button"
        className="back"
        onClick={() => (quizStep > 0 ? setQuizStep(quizStep - 1) : onBack())}
      >
        ← {quizStep > 0 ? 'Предыдущий шаг' : 'Назад'}
      </button>

      <div className="stack">
        <div className="track" aria-hidden="true">
          <div style={{ width: `${progressPct}%` }} />
        </div>

        {quizStep === 0 ? (
          <>
            <p className="step-caption">Шаг 1 из {totalSteps} · Выбор интересов</p>
            <h1 className="question-title" ref={heading} tabIndex={-1}>
              Какие сферы вам интересны?
            </h1>
            <p className="desc" style={{ marginBottom: 4 }}>
              Выберите от 1 до 3 интересов — следующие 3 вопроса подстроятся именно под них.
            </p>
            <span className={`interest-counter ${selectedInterests.length > 0 ? 'ready' : ''}`} aria-live="polite">
              Выбрано {selectedInterests.length} из 3
            </span>

            <div className="interest-grid" role="group" aria-label="Выберите до 3 интересов">
              {interests.map((item) => {
                const selected = selectedInterests.includes(item.id);
                const disabled = !selected && selectedInterests.length >= 3;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    className={`interest-card ${selected ? 'selected' : ''}`}
                    onClick={() => onToggleInterest(item.id)}
                  >
                    <span className="interest-card-head">
                      <span className="interest-card-title">{item.title}</span>
                      <span className="interest-check" aria-hidden="true">{selected ? '✓' : ''}</span>
                    </span>
                    <span className="interest-card-hint">{item.hint}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              className="btn"
              disabled={loading || selectedInterests.length === 0}
              onClick={() => setQuizStep(1)}
            >
              Перейти к вопросам →
            </button>
          </>
        ) : (
          <>
            <p className="step-caption">
              Шаг {quizStep + 1} из {totalSteps} · Вопрос {quizStep} из 3
            </p>
            <h1 className="question-title" ref={heading} tabIndex={-1}>
              {STAGE_HEADINGS[stageIndex]}
            </h1>
            <div className="row" style={{ gap: 6 }}>
              {chosenInterestItems.map((item) => (
                <span key={item.id} className="tag y">{item.title}</span>
              ))}
            </div>
            <div className="options">
              {stageOptions.map((opt) => {
                const active = currentOptionId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className={`opt ${active ? 'active' : ''}`}
                    onClick={() => onSelectOption(stageIndex, opt.id)}
                  >
                    <span className="dot" />
                    <span className="stack" style={{ gap: 2 }}>
                      <span>{opt.label}</span>
                      {chosenInterestItems.length > 1 && (
                        <span className="meta">{opt.interestTitle}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="btn"
              disabled={loading || !currentOptionId}
              onClick={() => (quizStep < 3 ? setQuizStep(quizStep + 1) : onFinish())}
            >
              {loading ? 'Подбираем направления…' : quizStep === 3 ? 'Показать результат →' : 'Дальше →'}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

interface ResultProps {
  quizResult: QuizResult;
  onRestart: () => void;
  onCatalog: () => void;
  onChoose: (result: QuizResult['recommendations'][number]) => void;
}

export function QuizResults({ quizResult, onRestart, onCatalog, onChoose }: ResultProps) {
  return (
    <section className="focused-page stack">
      <button type="button" className="back" onClick={onRestart}>← Пройти тест заново</button>
      <div>
        <h1>Выберите подходящее направление</h1>
        <p className="desc">Нажмите на отрасль, чтобы подобрать учебные заведения и план подготовки.</p>
      </div>

      {quizResult.detected_interests.length > 0 && (
        <div className="row" style={{ gap: 8 }}>
          {quizResult.detected_interests.map((item) => (
            <span key={item} className="tag y">{item}</span>
          ))}
        </div>
      )}

      <div className="options">
        {quizResult.recommendations.map((rec) => (
          <button key={rec.industry_id} type="button" className="cat" onClick={() => onChoose(rec)}>
            <img src={`/assets/${rec.icon}.webp?v=2`} alt="" loading="lazy" decoding="async" />
            <span className="cat-body">
              <span className="cat-title">{rec.name}</span>
              {rec.description && <span className="cat-desc">{rec.description}</span>}
              {rec.jobs.length > 0 && <span className="meta">Профессии: {rec.jobs.slice(0, 3).join(', ')}</span>}
            </span>
            <span className="arrow" aria-hidden="true">→</span>
          </button>
        ))}
      </div>

      <div className="stack quiet-actions">
        <button type="button" className="link" onClick={onCatalog}>Посмотреть все отрасли →</button>
        <details>
          <summary><span>Почему предложены эти направления</span><span className="plus" aria-hidden="true">+</span></summary>
          <p>{quizResult.explanation}</p>
          <p style={{ marginTop: 12 }}>
            <b>Как проверить, подходит ли вам направление на практике:</b> если вы ещё сомневаетесь, выполните короткое 15-минутное задание по одному из вариантов — так проще понять, интересен ли вам такой формат работы.
          </p>
          <ul>
            {quizResult.recommendations.map((rec) => (
              <li key={rec.industry_id}><b>{rec.name}</b> — {rec.micro_task}</li>
            ))}
          </ul>
        </details>
        <p className="note">
          Результат носит рекомендательный характер и не является профориентационным заключением — выбор всегда за вами.
        </p>
      </div>
    </section>
  );
}
