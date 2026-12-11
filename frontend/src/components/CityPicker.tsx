import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { RussianCityItem } from '../types';

interface Props {
  label: string;
  value: string;
  onChange: (city: string, region?: string) => void;
  fallbackCities?: string[];
  placeholder?: string;
  allowAll?: boolean;
  allLabel?: string;
  showQuickChips?: boolean;
  showStats?: boolean;
}

const POPULAR_CITIES = [
  'Москва',
  'Санкт-Петербург',
  'Казань',
  'Екатеринбург',
  'Новосибирск',
  'Краснодар',
];

const ALIASES: Record<string, string> = {
  мск: 'москва',
  спб: 'санкт-петербург',
  питер: 'санкт-петербург',
  екб: 'екатеринбург',
  нск: 'новосибирск',
  нн: 'нижний новгород',
  крд: 'краснодар',
  ростов: 'ростов-на-дону',
  челны: 'набережные челны',
  влд: 'владивосток',
};

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replaceAll('ё', 'е').replace(/[‑–]/g, '-');
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} ${many}`;
  if (mod10 === 1) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}

export function CityPicker({
  label, value, onChange, fallbackCities = [],
  placeholder = 'Начните вводить любой город России…',
  allowAll = false,
  allLabel = 'Вся Россия (все города)',
  showStats = true,
}: Props) {
  const inputId = useId();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [cities, setCities] = useState<RussianCityItem[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [isTyping, setIsTyping] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setQuery(value);
  }, [value]);

  useEffect(() => {
    let mounted = true;
    api.listCities().then((res) => {
      if (!mounted) return;
      setCities(res.cities ?? []);
      setTotalCount(res.total ?? (res.cities?.length ?? 0));
    }).catch(() => {
      if (!mounted || !fallbackCities.length) return;
      setCities(fallbackCities.map((name) => ({
        name, region: '', universities: 0, colleges: 0, internships: 0, total: 0,
      })));
    });
    return () => { mounted = false; };
  }, [fallbackCities]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setIsTyping(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const effectiveList = useMemo<RussianCityItem[]>(() => {
    if (cities.length > 0) return cities;
    return fallbackCities.map((name) => ({
      name, region: '', universities: 0, colleges: 0, internships: 0, total: 0,
    }));
  }, [cities, fallbackCities]);

  const selectedCityObj = useMemo(() => {
    const key = normalizeText(value);
    if (!key) return null;
    const alias = ALIASES[key] ?? key;
    return effectiveList.find((item) => normalizeText(item.name) === alias) ?? null;
  }, [effectiveList, value]);

  const filtered = useMemo(() => {
    const raw = isTyping ? query : '';
    const q = normalizeText(raw);
    if (!q) {
      const popularSet = new Set(POPULAR_CITIES.map((c) => normalizeText(c)));
      const popularItems = POPULAR_CITIES
        .map((name) => effectiveList.find((item) => normalizeText(item.name) === normalizeText(name)))
        .filter((item): item is RussianCityItem => Boolean(item));
      const rest = effectiveList.filter((item) => !popularSet.has(normalizeText(item.name)));
      return [...popularItems, ...rest].slice(0, 40);
    }
    const alias = ALIASES[q] ?? '';
    const matches = effectiveList.filter((item) => {
      const name = normalizeText(item.name);
      const reg = normalizeText(item.region);
      return name.includes(q) || reg.includes(q) || (alias && name === alias);
    });
    matches.sort((a, b) => {
      const an = normalizeText(a.name);
      const bn = normalizeText(b.name);
      const aRank = an === q || (alias && an === alias) ? 0 : an.startsWith(q) ? 1 : 2;
      const bRank = bn === q || (alias && bn === alias) ? 0 : bn.startsWith(q) ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
      if (b.total !== a.total) return b.total - a.total;
      return a.name.localeCompare(b.name, 'ru');
    });
    return matches.slice(0, 40);
  }, [effectiveList, isTyping, query]);

  const showPopularDivider = !normalizeText(isTyping ? query : '');
  const popularCount = showPopularDivider
    ? POPULAR_CITIES.filter((name) => effectiveList.some((item) => normalizeText(item.name) === normalizeText(name))).length
    : 0;

  const pickCity = (cityName: string, region = '') => {
    setQuery(cityName);
    setIsTyping(false);
    setOpen(false);
    onChange(cityName, region);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      setIsTyping(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      setActiveIndex((idx) => Math.min(idx + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((idx) => Math.max(0, idx - 1));
    } else if (event.key === 'Enter' && open && filtered[activeIndex]) {
      event.preventDefault();
      const target = filtered[activeIndex];
      pickCity(target.name, target.region);
    }
  };

  const formatCounts = (item: RussianCityItem) => {
    const parts: string[] = [];
    if (item.universities > 0) parts.push(plural(item.universities, 'вуз', 'вуза', 'вузов'));
    if (item.colleges > 0) parts.push(plural(item.colleges, 'колледж', 'колледжа', 'колледжей'));
    if (item.internships > 0) parts.push(plural(item.internships, 'стажировка', 'стажировки', 'стажировок'));
    return parts.join(' · ');
  };

  return (
    <div className="city-picker" ref={rootRef}>
      <label htmlFor={inputId}>{label}</label>
      <div className="city-input-wrap">
        <input
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          placeholder={placeholder}
          value={query}
          onFocus={() => {
            setOpen(true);
            setActiveIndex(0);
          }}
          onChange={(event) => {
            const next = event.target.value;
            setQuery(next);
            setIsTyping(true);
            setOpen(true);
            setActiveIndex(0);
            onChange(next);
          }}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button
            type="button"
            className="city-clear"
            aria-label="Очистить город"
            onClick={() => {
              setQuery('');
              setIsTyping(true);
              setOpen(true);
              onChange('', '');
            }}
          >
            ×
          </button>
        )}
        <button
          type="button"
          className="city-toggle"
          aria-label={open ? 'Свернуть список городов' : 'Открыть список городов'}
          tabIndex={-1}
          onClick={() => {
            setOpen((prev) => !prev);
            setIsTyping(false);
            setActiveIndex(0);
          }}
        >
          {open ? '▴' : '▾'}
        </button>

        {open && (
          <div id={listId} className="city-dropdown" role="listbox" aria-label="Города России">
            {allowAll && (
              <button
                type="button"
                role="option"
                aria-selected={value === ''}
                className={`city-option ${value === '' ? 'selected' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickCity('', '')}
              >
                <span className="city-option-main">
                  <strong>{allLabel}</strong>
                  <span className="meta">
                    {totalCount > 0 ? `${totalCount.toLocaleString('ru-RU')} городов во всех регионах РФ` : 'Все субъекты РФ'}
                  </span>
                </span>
              </button>
            )}
            {filtered.map((item, idx) => {
              const selected = normalizeText(value) === normalizeText(item.name);
              const counts = formatCounts(item);
              return (
                <div key={`${item.name}-${item.region}`}>
                  {showPopularDivider && popularCount > 0 && idx === 0 && (
                    <div className="city-group-label" role="presentation">Популярные города</div>
                  )}
                  {showPopularDivider && popularCount > 0 && idx === popularCount && (
                    <div className="city-group-label" role="presentation">Все города России</div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`city-option ${idx === activeIndex ? 'focused' : ''} ${selected ? 'selected' : ''}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => pickCity(item.name, item.region)}
                  >
                    <span className="city-option-main">
                      <strong>{item.name}</strong>
                      {item.region && item.region !== item.name && <span className="meta">{item.region}</span>}
                    </span>
                    {counts && <span className="city-option-counts">{counts}</span>}
                  </button>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="city-empty">
                Город не найден в реестре — вы можете оставить введённое название или уточнить написание.
              </div>
            )}
          </div>
        )}
      </div>

      {showStats && selectedCityObj && (selectedCityObj.total > 0 || selectedCityObj.internships > 0) && (
        <p className="meta" style={{ marginTop: 6 }}>
          {selectedCityObj.region && selectedCityObj.region !== selectedCityObj.name ? `${selectedCityObj.region} · ` : ''}
          В этом городе: {formatCounts(selectedCityObj)}
        </p>
      )}
    </div>
  );
}
