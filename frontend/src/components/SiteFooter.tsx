import type { Screen } from '../app/navigation';

interface Props {
  demoEnabled: boolean;
  citiesTotal: number;
  loading: boolean;
  onNavigate: (screen: Screen) => void;
  onSelectRole: (role: 'school' | 'spo' | 'parent') => void;
  onStartQuiz: () => void;
  onOpenCatalog: () => void;
  onOpenDirectory: (city?: string, kind?: 'university' | 'college' | 'internship') => void;
}

export function SiteFooter({
  demoEnabled, citiesTotal, loading,
  onNavigate, onSelectRole, onStartQuiz, onOpenCatalog, onOpenDirectory,
}: Props) {
  const citiesCount = (citiesTotal || 1492).toLocaleString('ru-RU');

  return (
    <footer className="tb-footer no-print">
      {/* Верхняя светлая часть — лаконичная карта разделов в стиле tbank.ru */}
      <div className="tb-footer-top">
        <div className="tb-footer-inner">
          <div className="tb-footer-grid">
            <div className="tb-footer-col">
              <span className="tb-footer-group">Подбор маршрута</span>
              <button type="button" onClick={() => onNavigate('home')}>Главная</button>
              <button type="button" onClick={() => onNavigate('start')}>Начать подбор</button>
              <button type="button" disabled={loading} onClick={onStartQuiz}>Тест по интересам</button>
              <button type="button" onClick={onOpenCatalog}>Отрасли и профессии</button>
            </div>

            <div className="tb-footer-col">
              <span className="tb-footer-group">Для кого</span>
              <button type="button" disabled={loading} onClick={() => onSelectRole('school')}>Для школьников 7–11 классов</button>
              <button type="button" disabled={loading} onClick={() => onSelectRole('spo')}>Для студентов колледжей</button>
              <button type="button" disabled={loading} onClick={() => onSelectRole('parent')}>Для родителей</button>
              {demoEnabled && (
                <button type="button" onClick={() => onNavigate('examples')}>Примеры маршрутов</button>
              )}
            </div>

            <div className="tb-footer-col">
              <span className="tb-footer-group">Каталог</span>
              <button type="button" onClick={() => onOpenDirectory('', 'university')}>Вузы России</button>
              <button type="button" onClick={() => onOpenDirectory('', 'college')}>Колледжи России</button>
              <button type="button" onClick={() => onOpenDirectory('', 'internship')}>Стажировки России</button>
              <button type="button" onClick={() => onNavigate('directory')}>Все {citiesCount} городов</button>
            </div>

            <div className="tb-footer-col">
              <span className="tb-footer-group">Помощь и профиль</span>
              <button type="button" onClick={() => onNavigate('profile')}>Профиль и портфолио</button>
              <button type="button" onClick={() => onNavigate('planGuide')}>Как устроен план</button>
              <button type="button" onClick={() => onNavigate('help')}>Частые вопросы</button>
            </div>
          </div>
        </div>
      </div>

      {/* Нижняя тёмная часть — бренд, география и короткие справочные примечания без дубля кнопок */}
      <div className="tb-footer-bottom">
        <div className="tb-footer-inner">
          <div className="tb-footer-bar">
            <div className="tb-footer-brand">
              <strong>Т-Навигация</strong>
              <span>Планирование учёбы, поступления и первых стажировок по всей России</span>
            </div>
            <div className="tb-footer-stats">
              <div>
                <span className="tb-footer-stat-num">{citiesCount}</span>
                <span className="tb-footer-stat-label">Городов России</span>
              </div>
              <div>
                <span className="tb-footer-stat-num">89</span>
                <span className="tb-footer-stat-label">Регионов РФ</span>
              </div>
            </div>
          </div>

          <div className="tb-footer-legal">
            <p>
              На ресурсе применяются рекомендательные технологии: подбор работает по заданным вами параметрам, носит справочный характер и не является профориентационным заключением.
            </p>
            <p>
              Данные об учебных заведениях и стажировках взяты из открытых реестров Минобрнауки, Минпросвещения и портала «Работа России». Актуальные правила приёма уточняет приёмная комиссия. Отдельные оценки для расчёта среднего балла не покидают ваш браузер.
            </p>
          </div>
        </div>
      </div>
    </footer>
  );
}
