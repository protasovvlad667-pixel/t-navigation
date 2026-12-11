import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { inferTopicsFromTitle } from '../app/achievementTopics';
import type { AchievementItem, TopicMeta } from '../types';

export interface DraftAchievement {
  id: string;
  title: string;
  kind: 'github' | 'olympiad' | 'certificate';
  proof_url_or_code: string;
  covered_topic_slugs: string[];
}

interface Props {
  drafts: DraftAchievement[];
  existing?: AchievementItem[];
  topics: TopicMeta[];
  industryName?: string;
  isParent?: boolean;
  onAddDraft: (item: DraftAchievement) => void;
  onRemoveDraft: (id: string) => void;
}

const KIND_LABELS: Record<DraftAchievement['kind'], string> = {
  github: 'Проект на GitHub',
  olympiad: 'Диплом олимпиады',
  certificate: 'Сертификат курса',
};

function isTechIndustry(industryName?: string): boolean {
  const lower = (industryName ?? '').toLowerCase();
  return !lower || lower.includes('информацион') || lower.includes('инженер') || lower.includes('ит');
}

export function PortfolioDraftEditor({
  drafts, existing = [], topics = [], industryName, isParent = false, onAddDraft, onRemoveDraft,
}: Props) {
  const defaultKind: DraftAchievement['kind'] = isTechIndustry(industryName) ? 'github' : 'olympiad';
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<DraftAchievement['kind']>(defaultKind);
  const [proof, setProof] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [manualTopic, setManualTopic] = useState<string | null>(null);
  const [editingTopic, setEditingTopic] = useState(false);
  const [jevTopics, setJevTopics] = useState<string[] | null>(null);
  const [jevConfidence, setJevConfidence] = useState<number | null>(null);
  const [localError, setLocalError] = useState('');

  const sortedTopics = useMemo(() => {
    if (!industryName) return topics;
    const rank = (t: TopicMeta) => (
      t.category === industryName ? 0 : ['Общее', 'Карьера', 'Организация'].includes(t.category) ? 1 : 2
    );
    return [...topics].sort((a, b) => rank(a) - rank(b));
  }, [topics, industryName]);

  const topicTitleBySlug = useMemo(
    () => new Map(topics.map((t) => [t.slug, t.title])),
    [topics],
  );

  const inferred = useMemo(
    () => inferTopicsFromTitle(customTitle, kind, sortedTopics, industryName),
    [customTitle, kind, sortedTopics, industryName],
  );

  // Если словарь не распознал редкое название олимпиады/курса — уточняем тему через System One (Jev)
  useEffect(() => {
    const trimmed = customTitle.trim();
    if (kind === 'github' || manualTopic || inferred.exactMatch || trimmed.length < 5) {
      setJevTopics(null);
      setJevConfidence(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.classifyAchievement({ title: trimmed, kind, industry: industryName }, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (res.source !== 'deterministic' && res.topics.length > 0) {
            setJevTopics(res.topics);
            setJevConfidence(res.jev?.primary_confidence ?? null);
          } else {
            setJevTopics(null);
            setJevConfidence(null);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setJevTopics(null);
            setJevConfidence(null);
          }
        });
    }, 450);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [customTitle, kind, manualTopic, inferred.exactMatch, industryName]);

  const activeSlugs = manualTopic ? [manualTopic] : (jevTopics ?? inferred.slugs);

  useEffect(() => {
    setKind(isTechIndustry(industryName) ? 'github' : 'olympiad');
  }, [industryName]);

  const handleAdd = () => {
    const trimmedProof = proof.trim();
    const trimmedTitle = customTitle.trim();

    if (kind === 'github') {
      if (!trimmedProof) {
        setLocalError('Укажите ссылку на публичный репозиторий на GitHub.');
        return;
      }
    } else if (!trimmedTitle) {
      setLocalError(
        kind === 'olympiad'
          ? 'Напишите название олимпиады и предмет — так мы автоматически подберём тему для плана.'
          : 'Напишите название курса или сертификата — так мы автоматически подберём тему для плана.',
      );
      return;
    }

    setLocalError('');
    const repoName = trimmedProof.replace(/\/+$/, '').split('/').pop();
    const title = kind === 'github'
      ? (trimmedTitle || `Проект ${repoName || 'на GitHub'}`)
      : trimmedTitle;

    onAddDraft({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      kind,
      proof_url_or_code: trimmedProof,
      covered_topic_slugs: kind === 'github' ? [] : activeSlugs,
    });
    setProof('');
    setCustomTitle('');
    setManualTopic(null);
    setEditingTopic(false);
  };

  const totalCount = drafts.length + existing.length;

  return (
    <div className="skill-picker">
      <div className="line" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <strong style={{ fontSize: 15, display: 'block' }}>
            {isParent ? 'Достижения и портфолио ребёнка (необязательно)' : 'Достижения и портфолио (необязательно)'}
          </strong>
          <p className="meta" style={{ marginTop: 2 }}>
            Дипломы олимпиад, сертификаты и проекты сразу зачтут освоенные темы и сократят план.
          </p>
        </div>
        <button
          type="button"
          className="ghost"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? 'Свернуть' : '+ Добавить достижение'}
        </button>
      </div>

      {existing.length > 0 && (
        <div className="skill-selected" role="group" aria-label="Сохранённые достижения">
          {existing.map((ach) => (
            <span key={ach.id} className="tag y">
              {ach.title}
            </span>
          ))}
        </div>
      )}

      {drafts.length > 0 && (
        <div className="skill-selected" role="group" aria-label="Достижения к добавлению">
          {drafts.map((item) => (
            <button
              key={item.id}
              type="button"
              className="skill-chip"
              aria-label={`Убрать достижение ${item.title}`}
              onClick={() => onRemoveDraft(item.id)}
            >
              <span>{KIND_LABELS[item.kind]}: {item.title}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      )}

      {open && (
        <div className="stack" style={{ gap: 10 }}>
          <label>
            Тип достижения
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as DraftAchievement['kind']);
                setManualTopic(null);
                setEditingTopic(false);
                setLocalError('');
              }}
            >
              <option value="olympiad">Диплом олимпиады</option>
              <option value="certificate">Сертификат курса</option>
              <option value="github">Проект на GitHub</option>
            </select>
          </label>

          {kind !== 'github' && (
            <label>
              {kind === 'olympiad' ? 'Название олимпиады и предмет' : 'Название курса или сертификата'}
              <input
                type="text"
                maxLength={160}
                value={customTitle}
                onChange={(e) => {
                  setCustomTitle(e.target.value);
                  setLocalError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAdd();
                  }
                }}
                placeholder={
                  kind === 'olympiad'
                    ? 'Например, Призёр олимпиады по информатике или Физтех по физике'
                    : 'Например, Курс Python в Т-Образовании или дизайн в Figma'
                }
              />
            </label>
          )}

          {kind !== 'github' && sortedTopics.length > 0 && (customTitle.trim().length > 0 || editingTopic) && (
            !editingTopic ? (
              <div className="summary-strip">
                <div>
                  <span className="meta">
                    {manualTopic
                      ? 'Выбранная тема для плана'
                      : jevTopics
                        ? `Определено System One (Jev${jevConfidence ? `, уверенность ${Math.round(jevConfidence * 100)}%` : ''})`
                        : inferred.exactMatch
                          ? (activeSlugs.length === 1 ? 'Зачтётся в плане по теме' : 'Зачтётся в плане по темам')
                          : 'Подобрали по вашей отрасли — можно изменить'}
                  </span>
                  <strong>
                    {activeSlugs.map((slug) => topicTitleBySlug.get(slug) || slug).join(' · ') || 'Не определена'}
                  </strong>
                </div>
                <button type="button" className="link" onClick={() => setEditingTopic(true)}>
                  Изменить
                </button>
              </div>
            ) : (
              <div className="stack" style={{ gap: 6 }}>
                <label>
                  Какую тему зачесть в плане
                  <select
                    value={manualTopic ?? activeSlugs[0] ?? sortedTopics[0]?.slug ?? ''}
                    onChange={(e) => setManualTopic(e.target.value)}
                  >
                    {sortedTopics.map((t) => <option key={t.slug} value={t.slug}>{t.title}</option>)}
                  </select>
                </label>
                <div className="row" style={{ gap: 12 }}>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setManualTopic(null);
                      setEditingTopic(false);
                    }}
                  >
                    Определять автоматически
                  </button>
                  <button type="button" className="link" onClick={() => setEditingTopic(false)}>
                    Готово
                  </button>
                </div>
              </div>
            )
          )}

          <label>
            {kind === 'github'
              ? 'Ссылка на публичный репозиторий'
              : kind === 'olympiad'
                ? 'Номер диплома или ссылка (необязательно)'
                : 'Номер сертификата или ссылка (необязательно)'}
            <input
              type="text"
              maxLength={400}
              value={proof}
              onChange={(e) => { setProof(e.target.value); setLocalError(''); }}
              placeholder={
                kind === 'github'
                  ? 'https://github.com/user/project'
                  : kind === 'olympiad'
                    ? 'Например, номер с бланка или ссылка на список призёров'
                    : 'Например, ссылка на сертификат или его номер'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAdd();
                }
              }}
            />
            <span className="meta">
              {kind === 'github'
                ? 'Проверим открытый репозиторий и автоматически зачтём темы по его языкам.'
                : kind === 'olympiad'
                  ? 'Если на дипломе нет номера, оставьте поле пустым — он всё равно учтётся в плане.'
                  : 'Если номера или ссылки нет, оставьте поле пустым — сертификат всё равно учтётся в плане.'}
            </span>
          </label>

          {localError && <p className="note bad" role="alert">{localError}</p>}

          <div className="row">
            <button type="button" className="ghost" disabled={totalCount >= 10} onClick={handleAdd}>
              + Добавить в портфолио
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
