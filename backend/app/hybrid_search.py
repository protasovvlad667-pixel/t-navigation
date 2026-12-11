"""
Гибридный поиск (Okapi BM25 + плотные семантические векторные эмбеддинги + RRF fusion)
для каталога вузов, колледжей, программ и стажировок.

Архитектура:
1. Лексический контур: Okapi BM25 (k1=1.5, b=0.75) с русско-английским стеммингом
   и инвертированным индексом для мгновенного поиска по 5 796+ организациям.
2. Векторный контур: плотный L2-нормированный вектор размерности d=96:
   - 32 семантические концептные оси (16 отраслей + ключевые профессиональные кластеры),
   - 64 плотные проекции символьных 3–4-грамм (устойчивость к опечаткам, падежам и аббревиатурам).
   Сходство измеряется косинусной мерой cos(q, d).
3. Слияние рангов: Reciprocal Rank Fusion (RRF, k=60) + опциональное усиление
   интентом от System One (Jev) для сложных свободных запросов.
"""
from __future__ import annotations

import hashlib
import math
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

_TOKEN_RE = re.compile(r"\b\d{2}\.\d{2}(?:\.\d{2})?\b|[a-zа-яё0-9+#]{2,}", re.I)
_STOPWORDS = frozenset({
    "для", "или", "как", "где", "что", "это", "все", "его", "она", "они", "при", "под", "над",
    "без", "про", "после", "через", "хочу", "нужно", "могу", "быть", "стать", "учиться",
    "поступить", "найти", "работать", "государственное", "бюджетное", "автономное",
    "федеральное", "образовательное", "учреждение", "профессиональное", "высшего",
    "среднего", "образования", "имени", "им", "фгбоу", "гбпоу", "гапоу", "фгаоу", "ано", "огбпоу",
    "во", "спо", "рф", "россии", "г", "ул", "обл", "область", "край", "республика",
})

# Популярные сокращения вузов и сфер для точного совпадения в BM25 и векторах
_QUERY_ALIASES: Dict[str, str] = {
    "бауманка": "мгту баумана технический инженерный",
    "физтех": "мфти физико технический",
    "вышка": "вшэ высшая школа экономики",
    "вшэ": "высшая школа экономики",
    "мгу": "московский государственный университет ломоносова",
    "спбгу": "санкт петербургский государственный университет",
    "итмо": "итмо информационные технологии механика оптика",
    "мифи": "нияу мифи ядерный физический",
    "мисис": "мисис технологический материаловедение",
    "мэи": "мэи энергетический",
    "ранхигс": "ранхигс государственная служба управление экономика",
    "плехановка": "рэу плеханова экономический",
    "финашка": "финансовый университет правительство финансы экономика",
    "питер": "санкт петербург",
    "спб": "санкт петербург",
    "екб": "екатеринбург",
    "нск": "новосибирск",
    "мск": "москва",
    "айти": "информационные технологии программирование разработка",
    "ит": "информационные технологии программирование разработка",
    "кибербез": "информационная безопасность кибербезопасность защита информации",
    "геймдев": "разработка игр графика дизайн программирование",
    "нейросети": "искусственный интеллект машинное обучение данные программирование",
    "мед": "медицина здравоохранение врачебное лечебное",
    "вет": "ветеринария животные зоотехния",
    "юрфак": "юриспруденция право юридический",
    "пед": "педагогика образование учитель",
    "арх": "архитектура строительство градостроительство",
}

# 32 семантические концептные оси: (ключ, понятное_название, отрасль_или_None, триггерные_корни)
SEMANTIC_CONCEPTS: Tuple[Tuple[str, str, Optional[str], Tuple[str, ...]], ...] = (
    ("it_dev", "ИТ и разработка", "Информационные технологии и разработка", (
        "информацион", "программир", "разработ", "вычислительн", "цифров", "python", "питон",
        "java", "javascript", "frontend", "backend", "фронтенд", "бэкенд", "веб", "сайт",
        "приложен", "софт", "код", "компьютер", "итмо", "иннополис", "политех", "связ", "телеком",
    )),
    ("ai_data", "ИИ, данные и алгоритмы", "Информационные технологии и разработка", (
        "нейросет", "интеллект", "машинн", "алгоритм", "данн", "аналитик", "data", "ml", "ai",
        "статистик", "кибернетик", "прикладн математик", "больш данн",
    )),
    ("cybersec", "Кибербезопасность", "Информационные технологии и разработка", (
        "кибербезопас", "безопасн", "защит информац", "криптограф", "сет", "инфобез", "ctf",
    )),
    ("gamedev_3d", "Игры и 3D-графика", "Дизайн и цифровые медиа", (
        "игр", "геймдев", "unity", "unreal", "blender", "3d", "анимац", "мультимедиа", "график",
    )),
    ("engineering", "Инженерия и робототехника", "Инженерия, робототехника и производство", (
        "инженер", "техническ", "технологическ", "робототехн", "мехатроник", "машиностроен",
        "приборостроен", "электроник", "радиотехн", "автоматизац", "станкостроен", "промышленн",
        "механик", "политехническ", "индустриальн", "производств", "металлург", "дрон", "бпла",
    )),
    ("aero_space", "Авиация и космос", "Инженерия, робототехника и производство", (
        "авиацион", "космическ", "ракет", "аэрокосм", "летательн", "самолет", "маи", "самарск",
    )),
    ("energy_oil", "Энергетика и нефтегаз", "Инженерия, робототехника и производство", (
        "энергетик", "электроэнерг", "атомн", "ядерн", "нефтегаз", "нефт", "газ", "горн", "геолог", "мэи", "мифи",
    )),
    ("design_ux", "Дизайн и цифровые медиа", "Дизайн и цифровые медиа", (
        "дизайн", "интерфейс", "figma", "фигм", "ux", "ui", "типографик", "иллюстрац",
        "визуальн", "художественн", "полиграф", "моушн", "брендинг", "верстк",
    )),
    ("finance_econ", "Экономика и финансы", "Экономика, финансы и бизнес-аналитика", (
        "экономик", "экономическ", "финанс", "финтех", "банк", "бухгалт", "аудит", "налог",
        "инвестиц", "торгов", "коммерц", "рынок", "бирж", "статистик", "рэу", "вшэ",
    )),
    ("management_mkt", "Управление и маркетинг", "Управление проектами и маркетинг", (
        "менеджмент", "управлен", "маркетинг", "реклам", "бизнес", "предпринимат", "продакт",
        "проект", "стартап", "персонал", "hr", "smm", "продвижен", "государственн служб",
    )),
    ("pedagogy", "Педагогика и образование", "Педагогика и образование", (
        "педагогик", "педагогическ", "учител", "преподаван", "образован", "школ", "дошкольн",
        "воспитател", "логопед", "дефектолог", "наставник", "тьютор", "герцен", "мпгу",
    )),
    ("medicine", "Медицина и здравоохранение", "Медицина и здравоохранение", (
        "медицин", "медицинск", "врач", "лечебн", "здравоохранен", "сестринск", "стоматолог",
        "педиатр", "фармац", "клиническ", "больниц", "здоров", "сеченов", "пирогов", "мед",
    )),
    ("psychology", "Психология и соцподдержка", "Психология и социальная поддержка", (
        "психолог", "психологическ", "социальн", "помощ люд", "вожат", "волонтер", "конфликтолог", "мгппу",
    )),
    ("law", "Юриспруденция и право", "Юриспруденция и право", (
        "юриспруд", "юридическ", "юрист", "прав", "закон", "суд", "адвокат", "прокурор",
        "правосуд", "мгюа", "кутафин", "нотари", "таможенн прав",
    )),
    ("architecture", "Архитектура и строительство", "Архитектура и строительство", (
        "архитектур", "строительств", "строительн", "градостроит", "здан", "проектирован",
        "черчен", "интерьер", "bim", "autocad", "мгсу", "мархи", "жкх", "геодез", "кадастр",
    )),
    ("transport", "Транспорт и логистика", "Транспорт и логистика", (
        "транспорт", "логистик", "железнодорожн", "путей сообщен", "автомобильн", "автодорожн",
        "морск", "речн", "судовожден", "водн", "перевозк", "тамож", "мади", "миит", "рут",
    )),
    ("science_bio", "Наука, биотех и экология", "Наука, биотехнологии и экология", (
        "наук", "биолог", "хими", "химическ", "биотехнолог", "генетик", "эколог", "природ",
        "лаборатор", "исследован", "физик", "математик", "астроном", "географ", "естественн",
    )),
    ("media_lang", "Журналистика и языки", "Журналистика, коммуникации и иностранные языки", (
        "журналист", "медиа", "лингвист", "перевод", "иностранн язык", "английск", "китайск",
        "филолог", "издательск", "коммуникац", "телевиден", "pr", "связ с общественн", "мглу",
    )),
    ("arts_culture", "Искусство и культура", "Искусство, культура и креативные индустрии", (
        "искусств", "культур", "музык", "консерватор", "театр", "кино", "кинематограф", "живопис",
        "хореограф", "вокал", "актер", "режиссер", "художн", "вгик", "гитис", "мгик", "творческ",
    )),
    ("hospitality", "Туризм и кулинария", "Туризм, гостеприимство и кулинария", (
        "туризм", "гостеприимств", "отел", "гостинич", "ресторан", "кулинар", "повар", "кондитер",
        "пищев", "сервис", "гастроном", "общественн питан", "ргутис",
    )),
    ("veterinary", "Ветеринария и животные", "Ветеринария и работа с животными", (
        "ветеринар", "животн", "зоотехн", "кинолог", "лечить животн", "питомц", "сельскохоз", "аграрн", "тимирязев", "мгавм",
    )),
    ("agro_food", "Агро и пищепром", "Наука, биотехнологии и экология", (
        "аграрн", "сельскохоз", "агроном", "лесн", "рыбн", "пищев", "биоресурс",
    )),
    ("sport", "Спорт и физкультура", "Педагогика и образование", (
        "спорт", "физическ культур", "тренер", "фитнес", "олимпийск резерв", "лесгафт",
    )),
    ("math_phys", "Математика и физика", "Инженерия, робототехника и производство", (
        "математик", "физик", "алгебр", "механик", "оптик", "лазер", "квант", "фундаментальн",
    )),
    ("diplomacy", "Международные отношения", "Юриспруденция и право", (
        "международн", "дипломат", "политолог", "востоковед", "регионовед", "мгимо",
    )),
    ("online_fmt", "Онлайн-формат", None, (
        "онлайн", "удален", "дистанц", "гибрид", "все регион", "из любого город",
    )),
    ("intern_track", "Стажировка и практика", None, (
        "стажировк", "стажер", "практик", "начинающ", "junior", "джуниор", "ваканс", "оплачиваем",
    )),
    ("college_track", "Колледж / СПО", None, (
        "колледж", "техникум", "училищ", "спо", "после 9", "средн профессиональн",
    )),
    ("vuz_track", "Вуз / бакалавриат", None, (
        "университет", "институт", "академ", "вуз", "бакалавр", "специалитет", "егэ",
    )),
    ("moscow_geo", "Москва", None, ("москв", "мск", "московск")),
    ("spb_geo", "Санкт-Петербург", None, ("петербург", "питер", "спб", "ленинград")),
    ("tbank_eco", "Т-Банк / Т-Образование", None, ("т-банк", "тбанк", "т-образован", "сириус", "тинькофф")),
)

_CONCEPT_DIM = len(SEMANTIC_CONCEPTS)  # 32
_SUBWORD_DIM = 64
VECTOR_DIM = _CONCEPT_DIM + _SUBWORD_DIM  # 96

_RU_SUFFIXES = (
    "иями", "ями", "ами", "ость", "ение", "ание", "иях", "иям", "ого", "его",
    "ому", "ему", "ыми", "ими", "ая", "яя", "ое", "ее", "ые", "ие",
    "ов", "ев", "ей", "ой", "ый", "ий", "ам", "ям", "ах", "ях", "ом", "ем",
    "ую", "юю", "ать", "ять", "ить", "еть", "ся", "сь",
    "а", "я", "у", "ю", "е", "и", "ы", "о",
)


def normalize_text(text: str) -> str:
    return (text or "").casefold().replace("ё", "е")


def stem_token(token: str) -> str:
    """Лёгкий детерминированный стемминг русских и английских токенов."""
    if len(token) <= 4 or any(ch.isdigit() for ch in token):
        return token
    for suffix in _RU_SUFFIXES:
        if token.endswith(suffix) and len(token) - len(suffix) >= 4:
            return token[: -len(suffix)]
    if token.endswith("ing") and len(token) > 6:
        return token[:-3]
    if token.endswith("s") and len(token) > 4 and not token.endswith("ss"):
        return token[:-1]
    return token


def tokenize(text: str, *, expand_aliases: bool = False) -> List[str]:
    norm = normalize_text(text)
    raw_tokens = _TOKEN_RE.findall(norm)
    tokens: List[str] = []
    for tok in raw_tokens:
        if tok in _STOPWORDS:
            continue
        stemmed = stem_token(tok)
        tokens.append(stemmed)
        if stemmed != tok and len(tok) >= 4:
            tokens.append(tok)
        if expand_aliases and tok in _QUERY_ALIASES:
            for alias_tok in _TOKEN_RE.findall(_QUERY_ALIASES[tok]):
                if alias_tok not in _STOPWORDS:
                    tokens.append(stem_token(alias_tok))
    return tokens


def _subword_projection(token: str) -> Tuple[int, float]:
    """Детерминированная signed random projection символьной n-граммы в [0..63]."""
    digest = hashlib.blake2b(token.encode("utf-8"), digest_size=4).digest()
    bucket = int.from_bytes(digest[:2], "little") % _SUBWORD_DIM
    sign = 1.0 if (digest[2] & 1) == 0 else -1.0
    return bucket, sign


def embed_text(
    text: str,
    *,
    expand_aliases: bool = False,
    boost_industry: Optional[str] = None,
) -> Tuple[List[float], List[str]]:
    """
    Строит плотный L2-нормированный вектор (96 измерений):
    - [0..31]: семантические концепты (высокий вес 1.8 на совпавшие отраслевые оси)
    - [32..95]: signed random-projection char 3–4-грамм (устойчивость к опечаткам и падежам)
    Возвращает (вектор, список_названий_активированных_концептов).
    """
    norm = normalize_text(text)
    if expand_aliases:
        extra = [_QUERY_ALIASES[t] for t in _TOKEN_RE.findall(norm) if t in _QUERY_ALIASES]
        if extra:
            norm = f"{norm} {' '.join(extra)}"

    concept_vec = [0.0] * _CONCEPT_DIM
    subword_vec = [0.0] * _SUBWORD_DIM
    matched_concepts: List[str] = []

    # 1) Семантические концептные оси (нормируются отдельно от буквенных n-грамм,
    # чтобы длинное официальное название вуза не размывало семантическое направление)
    activated_industries: set[str] = set()
    for idx, (_key, label, industry, stems) in enumerate(SEMANTIC_CONCEPTS):
        hits = sum(1 for s in stems if s in norm)
        if hits:
            # Отраслевые концепты имеют полный вес; мета-оси (вуз/город/формат) — пониженный,
            # чтобы не размывать тематическое косинусное сходство.
            base = 1.0 if industry is not None else 0.35
            weight = base + min(0.8 * base, 0.3 * base * (hits - 1))
            concept_vec[idx] += weight
            if industry:
                activated_industries.add(industry)
            if len(matched_concepts) < 3 and industry is not None:
                matched_concepts.append(label)
        if boost_industry and industry == boost_industry:
            concept_vec[idx] += 1.6
            activated_industries.add(boost_industry)
            if label not in matched_concepts and len(matched_concepts) < 3:
                matched_concepts.append(label)

    # Мягкая связность внутри одной канонической отрасли (например, «нейросети» <-> «ИТ и разработка»)
    if activated_industries:
        for idx, (_key, _label, industry, _stems) in enumerate(SEMANTIC_CONCEPTS):
            if industry in activated_industries and concept_vec[idx] == 0.0:
                concept_vec[idx] += 0.45

    # 2) Плотное хеширование символьных 3–4-грамм для нечёткого/морфологического сходства
    words = [w for w in _TOKEN_RE.findall(norm) if w not in _STOPWORDS]
    for word in words[:40]:
        padded = f"<{word}>"
        for n in (3, 4):
            if len(padded) < n:
                continue
            for i in range(len(padded) - n + 1):
                gram = padded[i : i + n]
                bucket, sign = _subword_projection(gram)
                subword_vec[bucket] += sign

    c_norm = math.sqrt(sum(x * x for x in concept_vec))
    s_norm = math.sqrt(sum(x * x for x in subword_vec))
    if c_norm > 0.0:
        concept_vec = [x / c_norm for x in concept_vec]
    if s_norm > 0.0:
        subword_vec = [x / s_norm for x in subword_vec]

    # Сборка единого L2-нормированного вектора (96 измерений): 82% семантика + 18% морфология/опечатки
    if c_norm > 0.0 and s_norm > 0.0:
        w_c = math.sqrt(0.82)
        w_s = math.sqrt(0.18)
        vec = [x * w_c for x in concept_vec] + [x * w_s for x in subword_vec]
    else:
        vec = concept_vec + subword_vec
    return vec, matched_concepts


def cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


@dataclass(frozen=True)
class _IndexedDoc:
    idx: int
    doc_id: str
    length: int
    norm_text: str
    vector: Tuple[float, ...]
    concepts: Tuple[str, ...]


class HybridSearchIndex:
    """
    Быстрый in-memory индекс гибридного поиска (Okapi BM25 + Dense Cosine + RRF).
    Строится один раз на снапшот каталога (5 796 записей за ~120 мс) и отвечает за <15 мс.
    """

    def __init__(self, docs: Sequence[Tuple[str, str]], *, k1: float = 1.5, b: float = 0.75) -> None:
        self.k1 = k1
        self.b = b
        self.docs: List[_IndexedDoc] = []
        self.postings: Dict[str, List[Tuple[int, int]]] = {}
        self.idf: Dict[str, float] = {}

        total_len = 0
        for idx, (doc_id, raw_text) in enumerate(docs):
            norm_text = normalize_text(raw_text)
            tokens = tokenize(raw_text, expand_aliases=False)
            tf: Dict[str, int] = {}
            for tok in tokens:
                tf[tok] = tf.get(tok, 0) + 1
            for tok, freq in tf.items():
                self.postings.setdefault(tok, []).append((idx, freq))
            vec, concepts = embed_text(raw_text, expand_aliases=False)
            self.docs.append(
                _IndexedDoc(
                    idx=idx,
                    doc_id=doc_id,
                    length=max(1, len(tokens)),
                    norm_text=norm_text,
                    vector=tuple(vec),
                    concepts=tuple(concepts),
                )
            )
            total_len += max(1, len(tokens))

        self.n_docs = len(self.docs)
        self.avgdl = (total_len / self.n_docs) if self.n_docs else 1.0
        for tok, plist in self.postings.items():
            df = len(plist)
            self.idf[tok] = math.log(1.0 + (self.n_docs - df + 0.5) / (df + 0.5))

    def search(
        self,
        query: str,
        *,
        allowed_indices: Optional[set[int]] = None,
        boost_industry: Optional[str] = None,
        top_k: int = 200,
    ) -> Dict[str, Any]:
        """
        Выполняет гибридный поиск:
        - Okapi BM25 по инвертированному индексу
        - Dense Cosine Similarity по L2-нормированным 96-мерным векторам
        - Reciprocal Rank Fusion (RRF, k=60)
        """
        q_norm = normalize_text(query).strip()
        if not q_norm:
            return {"hits": [], "query_concepts": [], "mode": "browse"}

        q_tokens = tokenize(query, expand_aliases=True)
        raw_words = [w for w in _TOKEN_RE.findall(q_norm) if len(w) >= 2]
        q_vec, q_concepts = embed_text(query, expand_aliases=True, boost_industry=boost_industry)

        # 1) Okapi BM25
        bm25_scores: Dict[int, float] = {}
        seen_q_tokens = list(dict.fromkeys(q_tokens))
        for tok in seen_q_tokens:
            plist = self.postings.get(tok)
            if not plist:
                # Префиксный матчинг для неполных/несклонённых слов (например, "програм")
                if len(tok) >= 4:
                    prefix_hits = [p for term, p in self.postings.items() if term.startswith(tok)]
                    for sub in prefix_hits[:40]:
                        idf = math.log(1.0 + (self.n_docs + 0.5) / (len(sub) + 0.5)) * 0.7
                        for doc_idx, freq in sub:
                            if allowed_indices is not None and doc_idx not in allowed_indices:
                                continue
                            dl = self.docs[doc_idx].length
                            denom = freq + self.k1 * (1.0 - self.b + self.b * dl / self.avgdl)
                            bm25_scores[doc_idx] = bm25_scores.get(doc_idx, 0.0) + idf * (freq * (self.k1 + 1.0) / denom)
                continue
            idf = self.idf[tok]
            for doc_idx, freq in plist:
                if allowed_indices is not None and doc_idx not in allowed_indices:
                    continue
                dl = self.docs[doc_idx].length
                denom = freq + self.k1 * (1.0 - self.b + self.b * dl / self.avgdl)
                bm25_scores[doc_idx] = bm25_scores.get(doc_idx, 0.0) + idf * (freq * (self.k1 + 1.0) / denom)

        # 2) Векторное косинусное сходство (Dense Semantic Embeddings)
        vec_scores: Dict[int, float] = {}
        # Динамический порог косинусного сходства: для концептных запросов отбираем уверенные смысловые совпадения
        vec_threshold = 0.24 if (q_concepts or boost_industry) else 0.30
        iter_indices = allowed_indices if allowed_indices is not None else range(self.n_docs)
        for doc_idx in iter_indices:
            doc = self.docs[doc_idx]
            sim = cosine_similarity(q_vec, doc.vector)
            if sim >= vec_threshold or doc_idx in bm25_scores:
                if sim > 0.0:
                    vec_scores[doc_idx] = sim

        # 3) Reciprocal Rank Fusion (RRF, k=60) + бонус за точное подстроковое вхождение
        bm25_ranked = sorted(bm25_scores.items(), key=lambda kv: -kv[1])
        vec_ranked = sorted(vec_scores.items(), key=lambda kv: -kv[1])

        bm25_rank = {doc_idx: rank for rank, (doc_idx, _) in enumerate(bm25_ranked, start=1)}
        vec_rank = {doc_idx: rank for rank, (doc_idx, _) in enumerate(vec_ranked, start=1)}

        candidates = set(bm25_rank.keys()) | set(vec_rank.keys())
        rrf_k = 60.0
        w_bm25 = 0.56
        w_vec = 0.44

        fused: List[Dict[str, Any]] = []
        for doc_idx in candidates:
            doc = self.docs[doc_idx]
            b_score = bm25_scores.get(doc_idx, 0.0)
            v_score = vec_scores.get(doc_idx, 0.0)
            rrf = 0.0
            if doc_idx in bm25_rank:
                rrf += w_bm25 / (rrf_k + bm25_rank[doc_idx])
            if doc_idx in vec_rank:
                rrf += w_vec / (rrf_k + vec_rank[doc_idx])

            # Точное совпадение фразы или всех слов запроса поднимает документ наверх
            exact_phrase = q_norm in doc.norm_text
            all_words_hit = bool(raw_words) and all(w in doc.norm_text for w in raw_words)
            if exact_phrase:
                rrf += 0.025
            elif all_words_hit:
                rrf += 0.015

            shared_concepts = [c for c in doc.concepts if c in q_concepts]
            match_kind = (
                "exact+semantic" if (b_score > 0 and v_score >= 0.28)
                else "lexical" if b_score > 0
                else "semantic"
            )
            fused.append({
                "idx": doc_idx,
                "id": doc.doc_id,
                "hybrid_score": round(rrf, 5),
                "bm25_score": round(b_score, 3),
                "vector_score": round(v_score, 3),
                "match_kind": match_kind,
                "matched_concepts": shared_concepts or list(doc.concepts[:2]),
            })

        fused.sort(key=lambda h: (-h["hybrid_score"], -h["bm25_score"], -h["vector_score"], h["idx"]))
        return {
            "hits": fused[:top_k],
            "query_concepts": q_concepts,
            "mode": "hybrid_bm25_vector",
        }


def rank_dynamic_items(
    items: Sequence[dict],
    query: str,
    text_fn,
    *,
    boost_industry: Optional[str] = None,
) -> Dict[str, Any]:
    """Строит гибридный индекс на лету для динамических выборок (стажировки, кураторские программы)."""
    docs = [(str(item.get("id", i)), text_fn(item)) for i, item in enumerate(items)]
    index = HybridSearchIndex(docs)
    return index.search(query, boost_industry=boost_industry, top_k=len(items))
