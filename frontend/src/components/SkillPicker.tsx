import { useMemo, useState } from 'react';
import type { SkillCatalogItem } from '../types';

interface Props {
  skills: string[];
  onChange: (next: string[]) => void;
  catalog: SkillCatalogItem[];
  industryId?: number;
  title?: string;
  hint?: string;
  collapsedLimit?: number;
}

export function SkillPicker({
  skills = [], onChange, catalog = [], industryId,
  title = 'Навыки и сильные стороны',
  hint = 'Выберите подходящие навыки или найдите нужный через поиск.',
  collapsedLimit = 10,
}: Props) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>(industryId !== undefined ? '__industry__' : '__all__');
  const [showCategories, setShowCategories] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const categories = useMemo(() => {
    const unique: string[] = [];
    for (const item of catalog) {
      if (!unique.includes(item.category)) unique.push(item.category);
    }
    return unique;
  }, [catalog]);

  const normalizedQuery = query.trim().toLowerCase().replaceAll('ё', 'е');

  const filtered = useMemo(() => {
    if (normalizedQuery) {
      return catalog.filter((item) =>
        `${item.name} ${item.category}`.toLowerCase().replaceAll('ё', 'е').includes(normalizedQuery),
      );
    }
    if (category === '__industry__' && industryId !== undefined) {
      const matched = catalog.filter((item) => item.industries.includes(industryId));
      if (matched.length > 0) return matched;
    }
    if (category !== '__all__' && category !== '__industry__') {
      return catalog.filter((item) => item.category === category);
    }
    return catalog;
  }, [catalog, category, industryId, normalizedQuery]);

  const toggleSkill = (name: string) => {
    if (skills.includes(name)) {
      onChange(skills.filter((item) => item !== name));
    } else if (skills.length < 30) {
      onChange([...skills, name]);
    }
  };

  const trimmedQuery = query.trim();
  const canAddCustom = trimmedQuery.length >= 2
    && trimmedQuery.length <= 60
    && !skills.some((s) => s.toLowerCase() === trimmedQuery.toLowerCase())
    && !catalog.some((s) => s.name.toLowerCase() === trimmedQuery.toLowerCase());

  const addCustomSkill = () => {
    if (!canAddCustom || skills.length >= 30) return;
    onChange([...skills, trimmedQuery]);
    setQuery('');
  };

  const availableFiltered = useMemo(
    () => filtered.filter((item) => !skills.includes(item.name)),
    [filtered, skills],
  );
  const alreadySelectedMatch = normalizedQuery.length > 0
    && availableFiltered.length === 0
    && filtered.length > 0;

  const visibleList = normalizedQuery || expanded
    ? availableFiltered
    : availableFiltered.slice(0, collapsedLimit);

  return (
    <div className="skill-picker">
      <div>
        <strong style={{ fontSize: 15, display: 'block' }}>{title}</strong>
        <p className="meta" style={{ marginTop: 2 }}>{hint}</p>
      </div>

      <div className="skill-search-row">
        <input
          type="search"
          aria-label="Поиск навыков"
          placeholder="Найти или добавить навык (например: Python, Figma, Химия)…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && canAddCustom) {
              event.preventDefault();
              addCustomSkill();
            }
          }}
        />
        {canAddCustom && (
          <button type="button" className="ghost" onClick={addCustomSkill}>
            + Добавить
          </button>
        )}
      </div>

      {skills.length > 0 && (
        <div className="skill-selected" role="group" aria-label="Выбранные навыки">
          {skills.map((skill) => (
            <button
              key={skill}
              type="button"
              className="skill-chip"
              aria-label={`Убрать навык ${skill}`}
              onClick={() => toggleSkill(skill)}
            >
              <span>{skill}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

      {!normalizedQuery && showCategories && (
        <div className="skill-categories" role="group" aria-label="Категории навыков">
          {industryId !== undefined && (
            <button
              type="button"
              className={`skill-cat-btn ${category === '__industry__' ? 'on' : ''}`}
              aria-pressed={category === '__industry__'}
              onClick={() => { setCategory('__industry__'); setExpanded(false); }}
            >
              Для направления
            </button>
          )}
          <button
            type="button"
            className={`skill-cat-btn ${category === '__all__' ? 'on' : ''}`}
            aria-pressed={category === '__all__'}
            onClick={() => { setCategory('__all__'); setExpanded(false); }}
          >
            Все ({catalog.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`skill-cat-btn ${category === cat ? 'on' : ''}`}
              aria-pressed={category === cat}
              onClick={() => { setCategory(cat); setExpanded(false); }}
            >
              {cat}
            </button>
          ))}
        </div>
      )}

      <div className="skill-list" role="group" aria-label="Доступные навыки">
        {visibleList.map((item) => (
          <button
            key={item.name}
            type="button"
            className="skill-option"
            onClick={() => toggleSkill(item.name)}
          >
            + {item.name}
          </button>
        ))}
        {alreadySelectedMatch && (
          <p className="meta">Этот навык уже добавлен выше.</p>
        )}
        {visibleList.length === 0 && !alreadySelectedMatch && !canAddCustom && (
          <p className="meta">Совпадений нет — введите от 2 символов, чтобы добавить свой навык.</p>
        )}
      </div>

      {!normalizedQuery && (
        <div className="row" style={{ gap: 8 }}>
          {availableFiltered.length > collapsedLimit && (
            <button
              type="button"
              className="link"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? 'Свернуть' : `Показать ещё ${availableFiltered.length - collapsedLimit}`}
            </button>
          )}
          <button
            type="button"
            className="link"
            onClick={() => setShowCategories((prev) => !prev)}
          >
            {showCategories ? 'Скрыть категории' : 'Все категории навыков'}
          </button>
        </div>
      )}
    </div>
  );
}
