import { useEffect, useState } from 'react';
import { ExternalLink } from './ExternalLink';
import { api } from '../api';
import { AdmissionConditions } from './AdmissionConditions';
import { CityPicker } from './CityPicker';
import { fmtDate, TYPE_LABEL } from '../format';
import type { DirectoryEntry, DirectoryKind, DirectoryResult } from '../types';

interface Props {
  onBuildPlanForItem?: (item: DirectoryEntry) => Promise<void>;
  onOpenHitl?: () => void;
}

const TABS: [DirectoryKind, string][] = [
  ['university', 'Вузы'],
  ['college', 'Колледжи'],
  ['internship', 'Стажировки'],
];

const VALID_KINDS = new Set<DirectoryKind>(['university', 'college', 'internship']);

function readInitialKind(): DirectoryKind {
  const param = new URLSearchParams(window.location.search).get('kind') as DirectoryKind | null;
  return param && VALID_KINDS.has(param) ? param : 'university';
}

function pluralCount(n: number, kind: DirectoryKind): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  const forms: Record<string, [string, string, string]> = {
    university: ['вуз', 'вуза', 'вузов'],
    college: ['колледж', 'колледжа', 'колледжей'],
    internship: ['стажировка', 'стажировки', 'стажировок'],
    program: ['программа', 'программы', 'программ'],
  };
  const [one, few, many] = forms[kind] ?? forms.university;
  const word = mod100 >= 11 && mod100 <= 14 ? many : mod10 === 1 ? one : mod10 >= 2 && mod10 <= 4 ? few : many;
  return `${n.toLocaleString('ru-RU')} ${word}`;
}

export function NationalCatalog({ onBuildPlanForItem, onOpenHitl }: Props) {
  const [kind, setKind] = useState<DirectoryKind>(() => readInitialKind());
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [city, setCity] = useState(() => new URLSearchParams(window.location.search).get('city') ?? '');
  const [region, setRegion] = useState(() => new URLSearchParams(window.location.search).get('region') ?? '');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<DirectoryResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [buildingId, setBuildingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  const syncUrlParams = (next: { kind?: DirectoryKind; city?: string; region?: string }) => {
    const url = new URL(window.location.href);
    const nextKind = next.kind ?? kind;
    const nextCity = next.city ?? city;
    const nextRegion = next.region ?? region;
    if (nextKind && nextKind !== 'university') url.searchParams.set('kind', nextKind);
    else url.searchParams.delete('kind');
    if (nextCity) url.searchParams.set('city', nextCity);
    else url.searchParams.delete('city');
    if (nextRegion) url.searchParams.set('region', nextRegion);
    else url.searchParams.delete('region');
    window.history.replaceState(window.history.state, '', url);
  };

  useEffect(() => {
    const controller = new AbortController();
    const searchCity = city.trim();
    const timer = window.setTimeout(() => {
      api.searchDirectory(kind, query, region, page, controller.signal, searchCity).then((response) => {
        if (controller.signal.aborted) return;
        setResult(response);
        setError('');
      }).catch((err) => {
        if (!controller.signal.aborted) setError((err as Error).message);
      }).finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    }, query ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [kind, query, region, city, page, retry]);

  const beginSearch = () => {
    setBusy(true);
    setResult(null);
    setError('');
  };

  const changeCity = (nextCity: string, matchedRegion?: string) => {
    beginSearch();
    setCity(nextCity);
    const nextRegion = nextCity ? (matchedRegion ?? '') : '';
    setRegion(nextRegion);
    setPage(1);
    syncUrlParams({ city: nextCity, region: nextRegion });
  };

  const handleBuildPlan = async (item: DirectoryEntry) => {
    if (!onBuildPlanForItem || buildingId) return;
    setBuildingId(item.id);
    setError('');
    try {
      await onBuildPlanForItem(item);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBuildingId(null);
    }
  };

  const pages = result ? Math.max(1, Math.ceil(result.total / result.page_size)) : 1;
  const education = kind === 'university' || kind === 'college';
  const empty = !busy && result?.total === 0;
  const changePage = (next: number) => {
    beginSearch();
    setPage(next);
    document.getElementById('directory-results')?.focus({ preventScroll: true });
    document.getElementById('directory-results')?.scrollIntoView({ block: 'start' });
  };

  return (
    <section className="directory focused-page">
      <h1>Каталог</h1>
      <p className="desc">
        Вузы, колледжи и стажировки по всей России — выберите любой город, найдите нужную организацию и сразу соберите по ней план.
      </p>
      <div className="tabs" role="group" aria-label="Разделы каталога">
        {TABS.map(([key, title]) => (
          <button
            key={key}
            type="button"
            aria-pressed={kind === key}
            className={kind === key ? 'active' : ''}
            onClick={() => {
              if (kind === key) return;
              beginSearch();
              setKind(key);
              setQuery('');
              setPage(1);
              syncUrlParams({ kind: key });
            }}
          >
            {title}
          </button>
        ))}
      </div>

      <div className="stack" style={{ gap: 12 }}>
        <CityPicker
          label="Город"
          value={city}
          onChange={changeCity}
          placeholder="Вся Россия — введите город или область (например, Казань, Краснодар, Орёл)…"
          allowAll
          showQuickChips
          showStats={false}
        />

        <label>
          {education ? 'Умный поиск вуза, колледжа, профессии или смысла запроса' : 'Умный поиск компании, роли или направления'}
          <input
            type="search"
            value={query}
            maxLength={160}
            placeholder={education ? 'Например, МГТУ, «делать игры и нейросети», «лечить животных» или 09.02.07' : 'Например, Т-Банк, «анализ данных и Python», тестировщик'}
            onChange={(event) => { beginSearch(); setQuery(event.target.value); setPage(1); }}
          />
        </label>
      </div>

      <div className="directory-meta" role="status" id="directory-results" tabIndex={-1}>
        {busy ? 'Ищем…' : result && !error ? (
          <>
            {pluralCount(result.total, kind)}
            {city && <> · г. {city}</>}
            {!city && region && <> · {region}</>}
            {query.trim() && result.search_mode === 'hybrid_bm25_vector' && (
              <>
                {' · '}
                <span>Умный поиск (BM25 + семантика)</span>
              </>
            )}
            {result.jev_intent?.industry && (
              <>
                {' · '}
                <span>Направление (Jev): {result.jev_intent.industry}</span>
              </>
            )}
            {result.search_concepts && result.search_concepts.length > 0 && (
              <>
                {' · '}
                <span>{result.search_concepts.slice(0, 2).join(', ')}</span>
              </>
            )}
          </>
        ) : null}
      </div>

      {!busy && result?.code_info && (
        <div className="summary-strip" role="region" aria-label="Расшифровка кода специальности">
          <div className="stack" style={{ gap: 2 }}>
            <strong>Код {result.code_info.code} · {result.code_info.ugs_title}</strong>
            <span className="meta">
              {result.code_info.level_label} · {result.code_info.profession} · {result.code_info.industry}
            </span>
          </div>
          {result.code_info.level !== kind && (result.code_info.level === 'college' || result.code_info.level === 'university') && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                const nextKind = result.code_info!.level;
                beginSearch();
                setKind(nextKind);
                setPage(1);
                syncUrlParams({ kind: nextKind });
              }}
            >
              Показать {result.code_info.level === 'college' ? 'колледжи' : 'вузы'} →
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="stack">
          <p role="alert">{error}</p>
          <button type="button" className="ghost" onClick={() => { beginSearch(); setRetry(retry + 1); }}>Повторить</button>
        </div>
      )}
      {kind === 'internship' && result?.sync_state === 'unavailable' && empty && (
        <p className="note">Стажировки временно не загрузились — попробуйте обновить чуть позже.</p>
      )}
      {empty && !error && (kind !== 'internship' || result.sync_state !== 'unavailable') && (
        <p className="note">По вашему запросу ничего не нашлось. Попробуйте другое слово или выберите «Вся Россия».</p>
      )}
      {!error && (
        <ul className="directory-list" aria-busy={busy}>
          {result?.items.map((item) => {
            const displayTitle = item.short_title || item.title;
            const officialLink = item.website || item.source_url;
            const isBuilding = buildingId === item.id;
            return (
              <li key={item.id}>
                <div className="stack" style={{ gap: 6 }}>
                  <div className="line" style={{ alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <div className="stack" style={{ gap: 2, flex: 1, minWidth: 200 }}>
                      <strong>{displayTitle}</strong>
                      <span className="meta">
                        {[...new Set([item.institution, item.city, item.region, item.type && TYPE_LABEL[item.type], item.salary].filter(Boolean))].join(' · ')}
                      </span>
                      {query.trim() && item.search_meta && item.search_meta.matched_concepts.length > 0 && (
                        <span className="meta">
                          Совпадение: {item.search_meta.match_kind === 'semantic' ? 'по смыслу' : 'BM25 + смысл'} · {item.search_meta.matched_concepts.slice(0, 2).join(', ')}
                        </span>
                      )}
                    </div>
                    {onBuildPlanForItem && (
                      <button
                        type="button"
                        className="small"
                        disabled={Boolean(buildingId)}
                        aria-label={`В план — ${displayTitle}`}
                        onClick={() => handleBuildPlan(item)}
                      >
                        {isBuilding ? 'Собираем…' : 'В план →'}
                      </button>
                    )}
                  </div>
                  <details className="bare directory-entry-details">
                    <summary>Подробнее<span className="visually-hidden"> о {displayTitle}</span></summary>
                    <div className="stack" style={{ gap: 8 }}>
                      {item.short_title && item.title !== item.short_title && (
                        <span className="meta">{item.title}</span>
                      )}
                      {education && officialLink && (
                        <p className="meta">
                          Актуальные правила приёма, сроки и специальности уточняйте на{' '}
                          <ExternalLink href={officialLink}>официальном сайте ↗</ExternalLink>.
                        </p>
                      )}
                      {education && item.monitor && item.monitor.state === 'conditions' && (
                        <AdmissionConditions sourceId={item.id} kind={kind} />
                      )}
                      {item.valid_until && <span className="meta">Приём заявок до {fmtDate(item.valid_until)}</span>}
                      {item.eligibility && <span className="meta">{item.eligibility}</span>}
                      {item.program_scope && <span className="meta">Набор открыт по программе — город уточняйте в заявке</span>}
                      <div className="directory-links">
                        {officialLink && (
                          <ExternalLink href={officialLink} aria-label={`Официальный сайт — ${displayTitle}`}>
                            {education ? 'Официальный сайт ↗' : 'Открыть вакансию ↗'}
                          </ExternalLink>
                        )}
                      </div>
                    </div>
                  </details>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {pages > 1 && !error && (
        <nav className="pagination" aria-label="Страницы каталога">
          <button type="button" className="ghost" disabled={busy || page === 1} onClick={() => changePage(page - 1)}>Назад</button>
          <span className="meta">Страница {page} из {pages}</span>
          <button type="button" className="ghost" disabled={busy || page === pages} onClick={() => changePage(page + 1)}>Дальше</button>
        </nav>
      )}
      {onOpenHitl && (
        <div className="line" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="ghost" onClick={onOpenHitl}>
            Проверка PDF-правил приёма (HITL) →
          </button>
        </div>
      )}
      {result && (
        <p className="note directory-attribution">
          {education ? 'Данные реестра: ' : 'Источник: '}
          {result.source_url ? <ExternalLink href={result.source_url}>{result.source} ↗</ExternalLink> : result.source}
        </p>
      )}
    </section>
  );
}
