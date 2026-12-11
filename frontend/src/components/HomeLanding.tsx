import type { Screen } from '../app/navigation';

interface Props {
  demoEnabled: boolean;
  citiesTotal: number;
  loading: boolean;
  faq: readonly (readonly [string, string])[];
  onStart: () => void;
  onExamples: () => void;
  onSelectRole: (role: 'school' | 'spo' | 'parent') => void;
  onNavigate: (screen: Screen) => void;
}

const HOW_IT_WORKS = [
  {
    num: 1,
    title: 'Укажите цель и город',
    text: 'Выберите любой город России и направление — или пройдите короткий тест до 3 интересов.',
  },
  {
    num: 2,
    title: 'Отметьте навыки и портфолио',
    text: 'Добавьте проекты, олимпиады и сертификаты — мы учтём их сразу до подбора программ.',
  },
  {
    num: 3,
    title: 'Сравните варианты вашего города',
    text: 'Покажем подходящие колледжи, вузы и стажировки с бюджетом, сроками и ссылками на сайты.',
  },
  {
    num: 4,
    title: 'Идите по единому плану',
    text: 'Общие темы объединяются без повторов, а выполненные шаги сохраняются при любых правках.',
  },
];

export function HomeLanding({
  demoEnabled, citiesTotal, loading, faq,
  onStart, onExamples, onSelectRole, onNavigate,
}: Props) {
  const citiesLabel = (citiesTotal || 1492).toLocaleString('ru-RU');

  return (
    <div className="landing">
      {/* 1. Hero в стиле Т-Образования */}
      <section className="hero">
        <div className="hero-copy">
          <h1>Куда пойти учиться?</h1>
          <p>
            Подберите колледж, вуз, олимпиаду или стажировку в любом городе России и получите понятный пошаговый план подготовки.
          </p>
          <div className="row">
            <button type="button" className="btn auto" onClick={onStart}>Подобрать маршрут</button>
            {demoEnabled && (
              <button type="button" className="ghost" onClick={onExamples}>Смотреть примеры</button>
            )}
          </div>
        </div>
        <img className="hero-art" src="/assets/hero-transparent.webp?v=2" alt="" fetchPriority="high" />
      </section>

      {/* 2. Выбор роли — крупные пастельные карточки в стиле tbank.ru с парящей белой кнопкой */}
      <section className="tb-section" aria-labelledby="roles-heading">
        <div className="tb-section-head">
          <h2 id="roles-heading">Для кого Т-Навигация</h2>
          <p className="desc">Выберите свою роль — вопросы и подсказки подстроятся под ваши задачи.</p>
        </div>
        <div className="tb-roles-grid">
          <article className="tb-bento tone-blue">
            <div className="tb-bento-copy">
              <h3>Школьникам 7–11 классов</h3>
              <p>Поможем определиться с интересами, выбрать колледж или способ поступления в вуз и собрать план без перегрузки.</p>
            </div>
            <div className="tb-bento-stage">
              <img className="tb-bento-art" src="/assets/school.webp?v=2" alt="" loading="lazy" decoding="async" />
              <button type="button" className="btn-white" disabled={loading} onClick={() => onSelectRole('school')}>
                Начать как школьник
              </button>
            </div>
          </article>

          <article className="tb-bento tone-lavender">
            <div className="tb-bento-copy">
              <h3>Студентам колледжей</h3>
              <p>Проверим, можно ли поступить в вуз без ЕГЭ по вашей специальности, подберём стажировки и соберём один план.</p>
            </div>
            <div className="tb-bento-stage">
              <img className="tb-bento-art" src="/assets/student.webp?v=2" alt="" loading="lazy" decoding="async" />
              <button type="button" className="btn-white" disabled={loading} onClick={() => onSelectRole('spo')}>
                Начать как студент
              </button>
            </div>
          </article>

          <article className="tb-bento tone-mint">
            <div className="tb-bento-copy">
              <h3>Родителям</h3>
              <p>Подключите подборку ребёнка по коду или заполните параметры сами: сравните расходы на учёбу, сроки и нагрузку.</p>
            </div>
            <div className="tb-bento-stage">
              <img className="tb-bento-art" src="/assets/parent.webp?v=2" alt="" loading="lazy" decoding="async" />
              <button type="button" className="btn-white" disabled={loading} onClick={() => onSelectRole('parent')}>
                Открыть как родитель
              </button>
            </div>
          </article>
        </div>
      </section>

      {/* 3. Короткие факты в стиле «С нами — ...» Т-Образования */}
      <section className="tb-stats-strip" aria-label="Т-Навигация в цифрах">
        <div>
          <span className="tb-stat-val">5 796</span>
          <span className="tb-stat-desc">вузов и колледжей России</span>
        </div>
        <div>
          <span className="tb-stat-val">{citiesLabel}</span>
          <span className="tb-stat-desc">города в 89 регионах страны</span>
        </div>
        <div>
          <span className="tb-stat-val">16</span>
          <span className="tb-stat-desc">отраслей с планами подготовки</span>
        </div>
        <div>
          <span className="tb-stat-val">0 ₽</span>
          <span className="tb-stat-desc">бесплатный подбор и личный план</span>
        </div>
      </section>

      {/* 4. Как это работает — 4 коротких шага */}
      <section className="tb-section" aria-labelledby="how-heading">
        <div className="tb-section-head">
          <h2 id="how-heading">Как это работает</h2>
        </div>
        <div className="tb-steps-grid">
          {HOW_IT_WORKS.map((step) => (
            <article key={step.num} className="tb-step-card">
              <span className="guide-num" aria-hidden="true">{step.num}</span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </article>
          ))}
        </div>
      </section>

      {/* 5. Два ключевых раздела */}
      <section className="tb-section" aria-labelledby="services-heading">
        <div className="tb-section-head">
          <h2 id="services-heading">Сервисы и возможности</h2>
        </div>
        <div className="tb-feature-row">
          <article className="tb-feature-card">
            <div className="tb-feature-body">
              <h3>Вузы, колледжи и стажировки России</h3>
              <p>Ищите учебные заведения и стажировки по любому городу страны и сразу добавляйте выбранный вариант в свой план подготовки.</p>
            </div>
            <div className="tb-feature-foot">
              <button type="button" className="btn-white" onClick={() => onNavigate('directory')}>
                Открыть каталог
              </button>
            </div>
          </article>

          <article className="tb-feature-card">
            <div className="tb-feature-body">
              <h3>Личный кабинет и портфолио</h3>
              <p>Храните навыки, проекты, дипломы олимпиад, сертификаты и историю прошлых планов в одном месте — к любому маршруту можно вернуться.</p>
            </div>
            <div className="tb-feature-foot">
              <button type="button" className="btn-white" onClick={() => onNavigate('profile')}>
                Перейти в кабинет
              </button>
            </div>
          </article>
        </div>
      </section>

      {/* 6. Частые вопросы */}
      <section className="tb-section tb-faq-section faq" aria-labelledby="home-faq-heading">
        <div className="tb-section-head">
          <h2 id="home-faq-heading">Частые вопросы</h2>
        </div>
        <div className="tb-faq-list">
          {faq.map(([question, answer]) => (
            <details key={question}>
              <summary>
                <span>{question}</span>
                <span className="plus" aria-hidden="true">+</span>
              </summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
