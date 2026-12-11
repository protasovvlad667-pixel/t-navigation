import { useEffect, useState } from 'react';
import { ExternalLink } from './ExternalLink';
import { api } from '../api';
import { fmtDate } from '../format';
import type { CitySource, ConditionFact, SourceConditions, SourceMonitor } from '../types';

const FACTS: [ConditionFact['kind'], string][] = [
  ['status', 'Статус набора'],
  ['deadline', 'Сроки'],
  ['places', 'Бюджетные места'],
  ['cost', 'Стоимость и оплата'],
  ['exams', 'Испытания и отбор'],
  ['requirements', 'Документы и требования'],
];

export function monitorText(monitor: SourceMonitor) {
  switch (monitor.state) {
    case 'no_site': return 'Сайт не указан в справочнике';
    case 'queued': return 'В очереди на проверку';
    case 'unavailable': return monitor.observed_at ? 'Сайт не ответил · показаны сохранённые данные' : 'Сайт временно недоступен для проверки';
    case 'partial': return 'Часть страниц не ответила';
    case 'reference_only': return 'Официальная карточка найдена · сайт приёмной не ответил';
    case 'page_only': return 'Сайт проверен · условия пока не найдены';
    case 'conditions': return `Условия или документы сверены ${fmtDate(monitor.observed_at)}`;
  }
}

const ISSUE_LABELS: Record<string, string> = {
  timeout: 'Сайт не ответил вовремя',
  network: 'Не удалось открыть сайт',
  certificate: 'Не удалось проверить соединение с сайтом',
  restricted: 'Сайт ограничивает автоматическую проверку',
  robots_denied: 'Автоматическая проверка на сайте закрыта',
  robots_unreachable: 'Не удалось проверить доступ к сайту',
  address: 'Адрес не отвечает',
  not_found: 'Страница больше не доступна',
  http_error: 'Сайт вернул ошибку',
  format: 'Неподдерживаемый формат страницы',
  size: 'Слишком большой документ для автоматического разбора',
  reference_redirect: 'Страница перенаправляет на другой раздел',
};

function Conditions({ data, kind }: { data: SourceConditions; kind?: 'university' | 'college' }) {
  const minYear = new Date().getFullYear();
  const years = [...new Set(
    [...data.facts, ...data.programs, ...data.documents]
      .map((row) => row.year)
      .filter((value): value is number => value !== null && value >= minYear),
  )].sort((a, b) => b - a);
  const [year, setYear] = useState(years[0] ? String(years[0]) : '');
  const [programQuery, setProgramQuery] = useState('');
  const [showPrograms, setShowPrograms] = useState(false);
  const isCurrent = (y: number | null) => y === null || y >= minYear;
  const facts = data.facts.filter((row) => isCurrent(row.year) && (!year || row.year === Number(year)));
  const programs = data.programs.filter((row) =>
    isCurrent(row.year) &&
    (!year || row.year === Number(year)) &&
    `${row.code} ${row.title}`.toLowerCase().includes(programQuery.trim().toLowerCase()),
  );
  const documents = data.documents.filter((row) => isCurrent(row.year) && (!year || row.year === Number(year)));

  return (
    <div className="condition-content">
      <p className="meta">
        {monitorText(data.monitor)}
        {data.monitor.attempted_at && <> · последняя проверка {fmtDate(data.monitor.attempted_at)}</>}
      </p>
      {years.length > 0 && (
        <label className="condition-year">
          Актуальный год кампании
          <select value={year} onChange={(event) => { setYear(event.target.value); setShowPrograms(false); }}>
            <option value="">Все актуальные годы</option>
            {years.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      )}
      {facts.length === 0 && programs.length === 0 && documents.length === 0 && (
        <p className="note">
          Актуальные требования к поступлению {kind === 'college' ? 'в колледж' : kind === 'university' ? 'в вуз' : ''} можно уточнить{' '}
          <ExternalLink href={data.url}>по ссылке на официальном сайте ↗</ExternalLink>
        </p>
      )}
      {FACTS.map(([key, title]) => {
        const list = facts.filter((row) => row.kind === key);
        if (!list.length) return null;
        return (
          <details className="condition-section" key={key}>
            <summary>{title} <span className="meta">{list.length}</span></summary>
            <ul>{list.map((row) => (
              <li key={row.text + row.url + row.year}>
                <span>{row.text}</span>
                <ExternalLink className="meta" href={row.url}>
                  {row.year ? `Источник · ${row.year} ↗` : 'Источник · год не указан ↗'}
                </ExternalLink>
              </li>
            ))}</ul>
          </details>
        );
      })}
      {data.programs.some((row) => !year || row.year === Number(year)) && (
        <details className="condition-section">
          <summary>Направления из источника <span className="meta">{programs.length}</span></summary>
          {data.programs.length > 10 && <label className="condition-year">Поиск направления
            <input type="search" value={programQuery} placeholder="Код или название"
              onChange={(event) => { setShowPrograms(false); setProgramQuery(event.target.value); }} />
          </label>}
          {!programs.length && <p className="note">Направления с таким названием или кодом не найдены.</p>}
          <ul>{(showPrograms ? programs : programs.slice(0, 15)).map((row) => (
            <li key={row.code + row.title + row.year + JSON.stringify(row.attributes ?? [])}>
              <span><b>{row.code}</b> {row.title}</span>
              {row.attributes?.map((field) => <span className="meta" key={field.label + field.value}>{field.label} · {field.value}</span>)}
              <ExternalLink className="meta" href={row.url}>
                {row.year ? `Источник · ${row.year} ↗` : 'Источник · год не указан ↗'}
              </ExternalLink>
            </li>
          ))}</ul>
          {programs.length > 15 && !showPrograms && (
            <button className="link" onClick={() => setShowPrograms(true)}>Показать все направления</button>
          )}
        </details>
      )}
      {documents.length > 0 && (
        <details className="condition-section">
          <summary>Документы <span className="meta">{documents.length}</span></summary>
          <ul>{documents.map((doc) => (
            <li key={doc.url}>
              <ExternalLink href={doc.url}>{doc.title || 'Документ'} ↗</ExternalLink>
              <span className="meta">{[doc.year, doc.checked_at && `проверено ${fmtDate(doc.checked_at)}`].filter(Boolean).join(' · ') || 'Ссылка с сайта'}</span>
            </li>
          ))}</ul>
        </details>
      )}
      {data.changes.length > 0 && (
        <details className="condition-section">
          <summary>Последние изменения <span className="meta">{data.changes.length}</span></summary>
          <ul>{data.changes.map((change) => (
            <li key={change.url + change.detected_at}>
              <span>{fmtDate(change.detected_at)} · {change.kind === 'document' ? 'Изменился документ' : 'Обновилась страница'}</span>
              {change.removed_facts?.map((fact) => <span className="meta" key={fact.text}>Было · {fact.text}</span>)}
              {change.facts.map((fact) => <span className="meta" key={fact.text}>Стало · {fact.text}</span>)}
              <ExternalLink className="meta" href={change.url}>{change.title || 'Источник'} ↗</ExternalLink>
            </li>
          ))}</ul>
        </details>
      )}
      {data.references?.map((row) => (
        <ExternalLink key={row.url} href={row.url}>Официальная карточка в реестре ↗</ExternalLink>
      ))}
      {!!data.issues?.length && (data.monitor.state === 'unavailable' || data.monitor.state === 'reference_only' || data.monitor.state === 'partial') && (
        <details className="condition-section">
          <summary>Результаты проверки источников</summary>
          <ul>{data.issues.map((row) => (
            <li key={row.url}>
              <span>{ISSUE_LABELS[row.reason] || 'Не удалось проверить страницу'}</span>
              <ExternalLink className="meta" href={row.url}>Открыть источник ↗</ExternalLink>
            </li>
          ))}</ul>
        </details>
      )}
      <ExternalLink href={data.url}>Перейти на сайт ↗</ExternalLink>
    </div>
  );
}

export function AdmissionConditions({ sourceId, kind }: { sourceId: string; kind?: 'university' | 'college' }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<SourceConditions | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError(false);
    api.getAdmissionConditions(sourceId, controller.signal).then(setData).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [open, sourceId, retry]);

  return (
    <details className="condition-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Условия приёма и изменения</summary>
      {error && <p role="alert">Условия не загрузились. <button className="link" onClick={() => setRetry(retry + 1)}>Повторить</button></p>}
      {data ? <Conditions data={data} kind={kind} /> : open && !error && <p role="status">Загружаем актуальные условия…</p>}
    </details>
  );
}

export function CitySourceList({ items }: { items: CitySource[] }) {
  return (
    <ul className="monitored-sites">
      {items.map((entry) => (
        <li key={entry.id}>
          <div className="line">
            <ExternalLink href={entry.url}>{entry.title} ↗</ExternalLink>
            <span className="meta">{monitorText(entry.monitor)}</span>
          </div>
          <AdmissionConditions sourceId={entry.id} />
        </li>
      ))}
    </ul>
  );
}
