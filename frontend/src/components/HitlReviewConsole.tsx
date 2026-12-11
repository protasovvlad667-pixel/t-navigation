import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { ExternalLink } from './ExternalLink';
import type { HitlCounts, HitlReviewItem, SystemOneStatus, UserInfo } from '../types';

interface Props {
  user: UserInfo | null;
  onBack: () => void;
  onOpenAuth: () => void;
}

const STATUS_LABEL: Record<HitlReviewItem['status'], string> = {
  pending_review: 'На проверке (HITL)',
  auto_verified: 'Автоподтверждено',
  approved: 'Одобрено куратором',
  rejected: 'Отклонено',
};

const FACT_KIND_LABEL: Record<string, string> = {
  deadline: 'Сроки',
  cost: 'Стоимость',
  places: 'Бюджетные места',
  exams: 'Экзамены и льготы',
  requirements: 'Требования',
  status: 'Статус набора',
};

const CATEGORY_LABEL: Record<string, string> = {
  admission_rules: 'Правила приёма',
  tuition_fees: 'Стоимость обучения',
  exam_requirements: 'Вступительные испытания',
  budget_places: 'Контрольные цифры (КЦП)',
  deadlines: 'Календарь приёма',
  other: 'Прочее',
};

export function HitlReviewConsole({ user, onBack, onOpenAuth }: Props) {
  const [filter, setFilter] = useState<string>('');
  const [items, setItems] = useState<HitlReviewItem[]>([]);
  const [counts, setCounts] = useState<HitlCounts>({ pending_review: 0, auto_verified: 0, approved: 0, rejected: 0, total: 0 });
  const [systemOne, setSystemOne] = useState<SystemOneStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Форма загрузки/разбора PDF-документа
  const [showUpload, setShowUpload] = useState(false);
  const [institutionTitle, setInstitutionTitle] = useState('');
  const [documentTitle, setDocumentTitle] = useState('Правила приёма 2027 (PDF)');
  const [docKind, setDocKind] = useState<'university' | 'college'>('university');
  const [sourceUrl, setSourceUrl] = useState('');
  const [docText, setDocText] = useState('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [decisionNotes, setDecisionNotes] = useState<Record<number, string>>({});

  const load = useCallback(async (statusFilter: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.listHitlReviews(statusFilter || undefined);
      setItems(res.items);
      setCounts(res.counts);
      setSystemOne(res.system_one);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  const handleAnalyze = async () => {
    if (!institutionTitle.trim()) {
      setError('Укажите название вуза или колледжа.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      let res: { review: HitlReviewItem; counts: HitlCounts };
      if (pdfFile) {
        res = await api.ingestHitlPdf(pdfFile, {
          institution_title: institutionTitle.trim(),
          document_title: documentTitle.trim() || pdfFile.name,
          kind: docKind,
          source_url: sourceUrl.trim(),
        });
      } else {
        res = await api.analyzeHitlDocument({
          institution_title: institutionTitle.trim(),
          document_title: documentTitle.trim() || 'Правила приёма (PDF)',
          kind: docKind,
          source_url: sourceUrl.trim(),
          text: docText.trim(),
        });
      }
      setCounts(res.counts);
      setItems((prev) => [res.review, ...prev.filter((r) => r.id !== res.review.id)]);
      setNotice(`Документ разобран: статус «${STATUS_LABEL[res.review.status]}» (уверенность ${Math.round(res.review.confidence * 100)}%).`);
      setPdfFile(null);
      setDocText('');
      setShowUpload(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (reviewId: number, decision: 'approved' | 'rejected') => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.decideHitlReview(reviewId, {
        decision,
        note: decisionNotes[reviewId] || '',
      });
      setCounts(res.counts);
      setItems((prev) => prev.map((it) => (it.id === reviewId ? res.review : it)));
      setNotice(decision === 'approved' ? 'Факты подтверждены куратором.' : 'Документ отклонён и не попадёт в базу.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canModerate = Boolean(user);

  return (
    <section className="focused-page stack" style={{ gap: 20 }}>
      <button type="button" className="back" onClick={onBack}>← В каталог</button>

      <div>
        <h1>Проверка сложных PDF-правил (HITL)</h1>
        <p className="desc">
          Пайплайн Human-in-the-Loop разбирает PDF-документы приёмных комиссий постранично с цитатами, проверяет через System One (Jev)
          на релевантность и prompt injection и отправляет спорные или сканированные документы на подтверждение куратору.
        </p>
      </div>

      <div className="surface-card stack" style={{ gap: 10 }}>
        <div className="line" style={{ flexWrap: 'wrap', gap: 10 }}>
          <span className={`tag ${systemOne?.available ? 'g' : ''}`}>
            System One (Jev): {systemOne?.available ? `активна (${systemOne.model})` : 'детерминированный режим'}
          </span>
          <span className="tag">Контур 1 · 0% ПДн (только публичные документы)</span>
          <span className="meta">
            Всего: {counts.total} · На проверке: {counts.pending_review} · Авто: {counts.auto_verified} · Одобрено: {counts.approved}
          </span>
        </div>
        <div className="line" style={{ flexWrap: 'wrap', gap: 10 }}>
          {canModerate ? (
            <button type="button" className="btn auto" onClick={() => setShowUpload((v) => !v)}>
              {showUpload ? 'Скрыть форму' : '+ Разобрать PDF правил приёма'}
            </button>
          ) : (
            <button type="button" className="ghost" onClick={onOpenAuth}>
              Войти в аккаунт для загрузки и модерации PDF →
            </button>
          )}
        </div>
      </div>

      {showUpload && canModerate && (
        <div className="surface-card stack" style={{ gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 18 }}>Загрузить PDF или текст правил приёма</h2>
          <label>
            Учебное заведение
            <input
              type="text"
              maxLength={240}
              value={institutionTitle}
              onChange={(e) => setInstitutionTitle(e.target.value)}
              placeholder="Например, МФТИ или Колледж связи №54"
            />
          </label>
          <div className="row2">
            <label>
              Название документа
              <input
                type="text"
                maxLength={260}
                value={documentTitle}
                onChange={(e) => setDocumentTitle(e.target.value)}
              />
            </label>
            <label>
              Тип организации
              <select value={docKind} onChange={(e) => setDocKind(e.target.value as 'university' | 'college')}>
                <option value="university">Вуз</option>
                <option value="college">Колледж (СПО)</option>
              </select>
            </label>
          </div>
          <label>
            PDF-файл правил приёма (до 5 МБ)
            <input
              type="file"
              accept="application/pdf,.pdf"
              onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <label>
            Или публичная HTTPS-ссылка на PDF (проверяется через SSRF-границу PublicHTTP)
            <input
              type="url"
              maxLength={500}
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://example.edu.ru/priem-2027.pdf"
            />
          </label>
          <label>
            Или вставьте фрагмент текста правил приёма для мгновенной проверки
            <textarea
              rows={4}
              value={docText}
              onChange={(e) => setDocText(e.target.value)}
              placeholder="Стр. 3: Приём документов на бакалавриат завершается 25 июля 2027 года. Стоимость обучения — 240 000 ₽ в год..."
            />
          </label>
          <div className="line">
            <button type="button" className="btn auto" disabled={busy} onClick={() => void handleAnalyze()}>
              {busy ? 'Анализируем PDF…' : 'Запустить разбор и триаж Jev →'}
            </button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="note">{error}</p>}
      {notice && <p role="status" className="note">{notice}</p>}

      <div className="tabs" role="group" aria-label="Фильтр очереди модерации">
        {[
          ['', `Все (${counts.total})`],
          ['pending_review', `На проверке (${counts.pending_review})`],
          ['auto_verified', `Авто (${counts.auto_verified})`],
          ['approved', `Одобрено (${counts.approved})`],
          ['rejected', `Отклонено (${counts.rejected})`],
        ].map(([key, label]) => (
          <button
            key={key || 'all'}
            type="button"
            aria-pressed={filter === key}
            className={filter === key ? 'active' : ''}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="meta">Загружаем очередь проверки…</p>
      ) : items.length === 0 ? (
        <p className="note">В этой вкладке пока нет документов.</p>
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          {items.map((item) => {
            const jev = item.jev_assessment || {};
            const badgeClass =
              item.status === 'approved' || item.status === 'auto_verified'
                ? 'g'
                : item.status === 'pending_review'
                  ? 'y'
                  : '';
            return (
              <article key={item.id} className="surface-card stack" style={{ gap: 10 }}>
                <div className="line" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
                  <div className="stack" style={{ gap: 4, flex: 1, minWidth: 220 }}>
                    <strong>{item.institution_title}</strong>
                    <span className="meta">{item.document_title}</span>
                  </div>
                  <span className={`tag ${badgeClass}`}>{STATUS_LABEL[item.status]}</span>
                </div>

                <div className="line" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <span className="meta">
                    Уверенность: <strong>{Math.round(item.confidence * 100)}%</strong>
                  </span>
                  {item.pages_count > 0 && (
                    <span className="meta">· {item.pages_count} стр. ({item.chars_per_page} симв./стр.)</span>
                  )}
                  {jev.is_admission_rules !== undefined && (
                    <span className="meta">· Jev правила: {Math.round(jev.is_admission_rules * 100)}%</span>
                  )}
                  {jev.prompt_injection_risk !== undefined && (
                    <span className="meta">· Риск инъекции: {Math.round(jev.prompt_injection_risk * 100)}%</span>
                  )}
                  {jev.document_category && (
                    <span className="meta">· {CATEGORY_LABEL[jev.document_category] || jev.document_category}</span>
                  )}
                </div>

                <p className="meta" style={{ margin: 0 }}>{item.review_reason}</p>

                {item.extracted_facts.length > 0 && (
                  <div className="stack" style={{ gap: 6 }}>
                    <span className="meta" style={{ fontWeight: 600 }}>Извлечённые факты с цитатами:</span>
                    {item.extracted_facts.slice(0, 5).map((fact, idx) => (
                      <div key={idx} className="summary-strip" style={{ padding: '10px 12px' }}>
                        <div className="stack" style={{ gap: 2 }}>
                          <span className="meta">
                            {FACT_KIND_LABEL[fact.kind] || fact.kind}
                            {fact.page ? ` · стр. ${fact.page}` : ''}
                            {fact.year ? ` · ${fact.year} г.` : ''}
                          </span>
                          <span style={{ fontSize: 14 }}>«{fact.quote || fact.text}»</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {item.extracted_programs.length > 0 && (
                  <p className="meta" style={{ margin: 0 }}>
                    Коды специальностей:{' '}
                    {item.extracted_programs.slice(0, 6).map((p) => (
                      `${p.code} (${p.title}${p.profession ? ` · ${p.profession}` : ''})`
                    )).join(', ')}
                  </p>
                )}

                {item.source_url && (
                  <div>
                    <ExternalLink href={item.source_url}>Открыть первоисточник ↗</ExternalLink>
                  </div>
                )}

                {item.reviewed_by && (
                  <p className="meta" style={{ margin: 0 }}>
                    Проверено: {item.reviewed_by}{item.review_note ? ` — «${item.review_note}»` : ''}
                  </p>
                )}

                {canModerate && item.status === 'pending_review' && (
                  <div className="stack" style={{ gap: 8, paddingTop: 4 }}>
                    <input
                      type="text"
                      maxLength={300}
                      value={decisionNotes[item.id] ?? ''}
                      onChange={(e) => setDecisionNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      placeholder="Комментарий куратора (необязательно)"
                    />
                    <div className="line" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn auto"
                        disabled={busy}
                        onClick={() => void handleDecision(item.id, 'approved')}
                      >
                        Подтвердить факты
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={busy}
                        onClick={() => void handleDecision(item.id, 'rejected')}
                      >
                        Отклонить
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
