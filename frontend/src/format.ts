// Небольшие форматтеры, общие для всех экранов
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

export const fmtDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso.slice(0, 10) + 'T00:00:00');
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

export const fmtShort = (iso?: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return d && m && y ? `${d}.${m}.${y}` : iso;
};

export const fmtRub = (v: number) => (v === 0 ? 'Бесплатно' : `${v.toLocaleString('ru-RU')} ₽`);

export const TYPE_LABEL: Record<string, string> = {
  college: 'Колледж',
  vuz_vi: 'Вуз (внутренние экзамены после колледжа)',
  vuz_ege: 'Вуз (ЕГЭ или олимпиады)',
  internship: 'Стажировка',
  course: 'Курс',
  olympiad: 'Олимпиада',
};

/** Разбирает текст алерта агента в список изменений «Было → Стало» */
export const parseChanges = (message?: string | null): string[] => {
  if (!message || !message.includes('Обнаружены изменения')) return [];
  const body = message.replace(/^.*?Обнаружены изменения:\s*/, '').replace(/\.\s*Все выполненные.*$/, '');
  return body
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1));
};

/** Шанс на бюджет → цвет светофора */
export const chanceLevel = (text: string): 'ok' | 'warn' | 'bad' => {
  const t = text.toLowerCase();
  if (t.includes('низк')) return 'bad';
  if (t.includes('высок')) return 'ok';
  return 'warn';
};

export function sourceLabel(source: { last_checked_at?: string | null; source_state?: string }) {
  if (source.source_state === 'review') return 'Страница обновилась · нужна сверка';
  if (source.source_state === 'unavailable') return 'Источник временно недоступен';
  if (source.last_checked_at) {
    return `${source.source_state === 'source_only' ? 'Срок проверен' : 'Проверено'} ${fmtShort(source.last_checked_at)}`;
  }
  return 'Условия нужно сверить';
}
