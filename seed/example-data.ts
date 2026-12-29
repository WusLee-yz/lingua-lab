// ============================================================================
// Deutsch Video Lab — Complete Example Seed Dataset (1 Reading + 1 Listening)
// Clearly marked with isExample: true for online testing & easy 1-command wipe.
// ============================================================================

import type {
  ContentIndex,
  GrammarRulesStore,
  GrammarUserState,
  ListeningLesson,
  ProgressState,
  ReadingLesson,
  VocabState,
} from '../src/lib/types';

const EXAMPLE_TIMESTAMP = '2026-12-16T08:00:00.000Z';
const LISTENING_SEGMENT_2_TEXT =
  'Ohne verlässliche Rahmenbedingungen lässt sich kein stabiles Wirtschaftswachstum erreichen.';
const LISTENING_SEGMENT_2_TRANSLATION = '没有可靠稳定的制度框架条件，就无法实现稳健的经济增长。';
const LISTENING_SEGMENT_2_ATTEMPT =
  'Ohne verlässliche Rahmenbedingungen lässt kein stabiles Wirtschaftswachstum erreichen';
const LISTENING_SEGMENT_2_ATTEMPT_AT = '2026-12-15T19:40:00.000Z';

export const EXAMPLE_READING_LESSON: ReadingLesson = {
  schemaVersion: 1,
  id: 'R-001',
  type: 'reading',
  kind: 'short',
  date: '2026-12-16',
  publishedAt: '2026-12-16T07:15:00Z',
  sourceName: 'ULRICH SIEGMUND',
  sourcePlatform: 'X',
  sourceLabel: 'X 原创推文 · 示例样本',
  sourceUrl: 'https://x.com',
  topic: 'Wirtschaft',
  wordCount: 48,
  textDe:
    'Die wirtschaftliche Lage in Deutschland lässt sich nicht länger schönreden. Statt neue Subventionen zu verteilen, brauchen Mittelstand und Bürger verlässliche Energiepreise sowie spürbaren Bürokratieabbau. Wer Leistungsträger ständig überfordert, gefährdet das Wirtschaftswachstum und das Vertrauen in unsere Handlungsfähigkeit. Gerade jetzt besteht dringender Reformbedarf, damit Arbeitsplätze im Land erhalten bleiben.',
  translationZh:
    '德国当前的经济形势已无法再被粉饰太平。与其不断发放新的财政补贴，中小企业和民众真正需要的是可靠可预期的能源价格，以及切实可感的去官僚化改革。如果一味让社会中坚和劳动者不堪重负，最终危及的将是经济增长以及公众对国家行动力量的信任。正是在当下，我们迫切需要推进结构性改革，从而保住本土的就业岗位。',
  vocab: [
    {
      id: 'schoenreden',
      lemma: 'schönreden',
      surfaceForms: ['schönreden'],
      pos: 'Verb (trennbar)',
      morphology: 'redet schön, redete schön, hat schöngeredet',
      meaningZh: '粉饰太平、把糟糕的事往好里说',
      collocations: [
        { de: 'eine Krise schönreden', zh: '粉饰危机' },
        { de: 'die Lage lässt sich nicht schönreden', zh: '局势无法再被粉饰' },
      ],
    },
    {
      id: 'buerokratieabbau',
      lemma: 'der Bürokratieabbau',
      surfaceForms: ['Bürokratieabbau'],
      pos: 'Nomen (m.)',
      morphology: 'nur Sg.',
      meaningZh: '精简官僚程序、去官僚化',
      collocations: [
        { de: 'spürbarer Bürokratieabbau', zh: '切实可感的去官僚化' },
        { de: 'Bürokratieabbau vorantreiben', zh: '推进去官僚化进程' },
      ],
    },
    {
      id: 'ueberfordern',
      lemma: 'überfordern',
      surfaceForms: ['überfordert'],
      pos: 'Verb (untrennbar)',
      morphology: 'überfordert, überforderte, hat überfordert',
      meaningZh: '使……不堪重负、对……要求过高',
      collocations: [
        { de: 'Leistungsträger überfordern', zh: '让社会中坚不堪重负' },
        { de: 'sich mit einer Aufgabe überfordern', zh: '因某项任务而力不从心' },
      ],
    },
    {
      id: 'wirtschaftswachstum',
      lemma: 'das Wirtschaftswachstum',
      surfaceForms: ['Wirtschaftswachstum'],
      pos: 'Nomen (n.)',
      morphology: 'nur Sg.',
      meaningZh: '经济增长',
      collocations: [
        { de: 'das Wirtschaftswachstum gefährden', zh: '危及经济增长' },
        { de: 'nachhaltiges Wirtschaftswachstum', zh: '可持续经济增长' },
      ],
    },
    {
      id: 'reformbedarf',
      lemma: 'der Reformbedarf',
      surfaceForms: ['Reformbedarf'],
      pos: 'Nomen (m.)',
      morphology: 'Pl. selten',
      meaningZh: '改革需求、亟待改革之处',
      collocations: [
        { de: 'dringender Reformbedarf besteht', zh: '存在迫切的改革需求' },
        { de: 'struktureller Reformbedarf', zh: '结构性改革需求' },
      ],
    },
  ],
  grammarNotes: [
    {
      ruleId: 'G-01',
      title: 'lassen + sich + Infinitiv',
      explanationZh:
        '此处 „lässt sich nicht länger schönreden“ 表示被动可能性的否定（= kann nicht länger schöngeredet werden），是德语政经评论中极高频的被动替代结构。',
      highlightSpan: 'lässt sich nicht länger schönreden',
      clozeTarget: 'lässt sich nicht länger schönreden',
      clozeHintZh: '无法再被粉饰（lassen + sich + Inf.）',
    },
    {
      ruleId: 'G-02',
      title: 'statt ... zu + Infinitiv',
      explanationZh:
        '„Statt neue Subventionen zu verteilen“ 引导替代关系不定式短语，与主句共享主语（Mittelstand und Bürger 在语义上承接政策主体），结构紧凑、极具书面论证力度。',
      highlightSpan: 'Statt neue Subventionen zu verteilen',
      clozeTarget: 'Statt neue Subventionen zu verteilen',
      clozeHintZh: '与其发放新的补贴（statt ... zu + Inf.）',
    },
  ],
  isExample: true,
};

export const EXAMPLE_LISTENING_LESSON: ListeningLesson = {
  schemaVersion: 1,
  id: 'EP-01',
  type: 'listening',
  date: '2026-12-16',
  sourceName: 'DW · EXAMPLE SAMPLE',
  sourcePlatform: 'YouTube',
  youtubeId: 'oOk01r2eoc0',
  youtubeUrl: 'https://www.youtube.com/watch?v=oOk01r2eoc0',
  title: '[示例] Energiepreise, Mittelstand und politischer Reformbedarf',
  topic: 'Energie',
  durationSec: 120,
  segments: [
    {
      index: 1,
      id: 'EP-01#01',
      startSec: 10,
      endSec: 22,
      textDe: 'Viele Bürger fragen sich, wie bezahlbare Energie in Zukunft gesichert werden soll.',
      translationZh: '许多民众都在问，未来究竟该如何保障可负担的能源供应。',
      skeletonWords: ['Viele Bürger', 'fragen sich', 'bezahlbare Energie', 'gesichert werden'],
      vocab: [
        {
          id: 'bezahlbar',
          lemma: 'bezahlbar',
          surfaceForms: ['bezahlbare'],
          pos: 'Adjektiv',
          meaningZh: '负担得起的、价格合理的',
          collocations: [{ de: 'bezahlbare Energie', zh: '可负担的能源' }],
        },
      ],
    },
    {
      index: 2,
      id: 'EP-01#02',
      startSec: 23,
      endSec: 36,
      textDe: LISTENING_SEGMENT_2_TEXT,
      translationZh: LISTENING_SEGMENT_2_TRANSLATION,
      skeletonWords: ['Ohne Rahmenbedingungen', 'lässt sich', 'stabiles Wirtschaftswachstum', 'erreichen'],
      vocab: [
        {
          id: 'rahmenbedingungen',
          lemma: 'die Rahmenbedingungen (Pl.)',
          surfaceForms: ['Rahmenbedingungen'],
          pos: 'Nomen (Pl.)',
          meaningZh: '框架条件、基本环境',
          collocations: [{ de: 'verlässliche Rahmenbedingungen schaffen', zh: '创造可靠的框架条件' }],
        },
        {
          id: 'wirtschaftswachstum',
          lemma: 'das Wirtschaftswachstum',
          surfaceForms: ['Wirtschaftswachstum'],
          pos: 'Nomen (n.)',
          morphology: 'nur Sg.',
          meaningZh: '经济增长',
        },
      ],
      grammarNotes: [
        {
          ruleId: 'G-01',
          title: 'lassen + sich + Infinitiv',
          explanationZh: '否定词 kein 与 „lässt sich ... erreichen“ 搭配，表达“无法达到/实现（被动含义）”。',
          highlightSpan: 'lässt sich kein stabiles Wirtschaftswachstum erreichen',
          clozeTarget: 'lässt sich kein stabiles Wirtschaftswachstum erreichen',
          clozeHintZh: '无法实现稳健的经济增长',
        },
      ],
    },
    {
      index: 3,
      id: 'EP-01#03',
      startSec: 37,
      endSec: 50,
      textDe: 'Statt immer neue Vorschriften einzuführen, sollte der Staat Genehmigungsverfahren deutlich beschleunigen.',
      translationZh: '与其不断出台新的规定，国家更应当显著加快审批流程。',
      skeletonWords: ['Statt Vorschriften', 'einzuführen', 'Genehmigungsverfahren', 'beschleunigen'],
      vocab: [
        {
          id: 'genehmigungsverfahren',
          lemma: 'das Genehmigungsverfahren',
          surfaceForms: ['Genehmigungsverfahren'],
          pos: 'Nomen (n.)',
          morphology: 'Pl. die Genehmigungsverfahren',
          meaningZh: '审批程序、许可流程',
          collocations: [{ de: 'Genehmigungsverfahren beschleunigen', zh: '加快审批程序' }],
        },
      ],
      grammarNotes: [
        {
          ruleId: 'G-02',
          title: 'statt ... zu + Infinitiv',
          explanationZh: '可分动词 einführen 带 zu 时位于前缀与词干之间：einzuführen。',
          highlightSpan: 'Statt immer neue Vorschriften einzuführen',
          clozeTarget: 'Statt immer neue Vorschriften einzuführen',
          clozeHintZh: '与其不断出台新规（注意可分动词 einzuführen）',
        },
      ],
    },
    {
      index: 4,
      id: 'EP-01#04',
      startSec: 51,
      endSec: 65,
      textDe: 'Gerade mittelständische Betriebe leiden unter steigenden Kosten und Fachkräftemangel.',
      translationZh: '尤其是中小企业，正深受成本攀升与专业技术人才短缺的双重困扰。',
      skeletonWords: ['mittelständische Betriebe', 'leiden unter', 'steigenden Kosten', 'Fachkräftemangel'],
      vocab: [
        {
          id: 'fachkraeftemangel',
          lemma: 'der Fachkräftemangel',
          surfaceForms: ['Fachkräftemangel'],
          pos: 'Nomen (m.)',
          morphology: 'nur Sg.',
          meaningZh: '专业技术人才短缺',
          collocations: [{ de: 'unter Fachkräftemangel leiden', zh: '受专业人才短缺之苦' }],
        },
      ],
    },
    {
      index: 5,
      id: 'EP-01#05',
      startSec: 66,
      endSec: 80,
      textDe: 'Deshalb lässt sich der Reformbedarf in Verwaltung und Energiepolitik nicht mehr aufschieben.',
      translationZh: '因此，行政管理与能源政策领域的改革需求已不能再被推迟。',
      skeletonWords: ['Deshalb', 'lässt sich', 'Reformbedarf', 'nicht mehr aufschieben'],
      vocab: [
        {
          id: 'reformbedarf',
          lemma: 'der Reformbedarf',
          surfaceForms: ['Reformbedarf'],
          pos: 'Nomen (m.)',
          morphology: 'Pl. selten',
          meaningZh: '改革需求、亟待改革之处',
        },
      ],
      grammarNotes: [
        {
          ruleId: 'G-01',
          title: 'lassen + sich + Infinitiv',
          explanationZh: '与 „nicht mehr aufschieben“ 搭配，等价于 „kann nicht mehr aufgeschoben werden“。',
          highlightSpan: 'lässt sich der Reformbedarf in Verwaltung und Energiepolitik nicht mehr aufschieben',
          clozeTarget: 'lässt sich',
          clozeHintZh: '被动替代助动词（lassen + sich）',
        },
      ],
    },
  ],
  isExample: true,
};

export const EXAMPLE_CONTENT_INDEX: ContentIndex = {
  schemaVersion: 1,
  updatedAt: EXAMPLE_TIMESTAMP,
  currentIssue: {
    number: 1,
    date: '2026-12-16',
    readingId: 'R-001',
    listeningId: 'EP-01',
  },
  lessons: [
    {
      id: 'R-001',
      type: 'reading',
      date: '2026-12-16',
      title: '[示例] Die wirtschaftliche Lage in Deutschland lässt sich nicht länger schönreden.',
      leadText:
        'Die wirtschaftliche Lage in Deutschland lässt sich nicht länger schönreden. Statt neue Subventionen zu verteilen, brauchen Mittelstand und Bürger verlässliche Energiepreise sowie spürbaren Bürokratieabbau.',
      topic: 'Wirtschaft',
      sourceName: 'ULRICH SIEGMUND',
      sourcePlatform: 'X',
      wordCount: EXAMPLE_READING_LESSON.wordCount,
      searchText: EXAMPLE_READING_LESSON.textDe,
      keywordCount: EXAMPLE_READING_LESSON.vocab.length,
      isExample: true,
    },
    {
      id: 'EP-01',
      type: 'listening',
      date: '2026-12-16',
      title: '[示例] Energiepreise, Mittelstand und politischer Reformbedarf',
      leadText: EXAMPLE_LISTENING_LESSON.segments[0].textDe,
      searchText: EXAMPLE_LISTENING_LESSON.segments.map(segment => segment.textDe).join(' '),
      topic: 'Energie',
      sourceName: 'DW · EXAMPLE SAMPLE',
      sourcePlatform: 'YouTube',
      segmentCount: EXAMPLE_LISTENING_LESSON.segments.length,
      durationSec: EXAMPLE_LISTENING_LESSON.durationSec,
      isExample: true,
    },
  ],
};

export const EXAMPLE_GRAMMAR_RULES: GrammarRulesStore = {
  schemaVersion: 1,
  updatedAt: EXAMPLE_TIMESTAMP,
  rules: [
    {
      id: 'G-01',
      title: 'lassen + sich + Infinitiv',
      category: 'passive_alt',
      summaryZh: '被动替代结构，表示“某事能够/无法被做”（= können + Passiv）',
      formula: 'Subjekt (Sache) + lässt/lassen + sich + (nicht) + Infinitiv',
      pointsZh: [
        '语义等价于 „kann/können + Partizip II + werden“，语气比标准被动更客观凝练，常见于德语新闻、社论与 TestDaF 论证写作。',
        '主语通常为事物或抽象概念（如 Lage、Wirtschaftswachstum、Reformbedarf）；sich 固定为反身代词，不随主语单复数改变形态。',
        '否定形式常用 „lässt sich nicht (mehr / länger) + Infinitiv“ 或搭配 „kein + Nomen“。',
      ],
      pitfallsZh: [
        '切忌把原动词改成第二分词（错误：*lässt sich erreicht；正确：lässt sich erreichen）。',
        '不要漏掉反身代词 sich：不带 sich 时表示“让别人做某事”，语态含义完全不同。',
      ],
      occurrences: [
        {
          id: 'occ-R-001-G-01',
          lessonId: 'R-001',
          lessonType: 'reading',
          sentenceDe: 'Die wirtschaftliche Lage in Deutschland lässt sich nicht länger schönreden.',
          translationZh: '德国当前的经济形势已无法再被粉饰太平。',
          highlightSpan: 'lässt sich nicht länger schönreden',
          clozeTarget: 'lässt sich nicht länger schönreden',
          clozeHintZh: '无法再被粉饰（lassen + sich + Inf.）',
        },
        {
          id: 'occ-EP-01-2-G-01',
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 2,
          sentenceDe: LISTENING_SEGMENT_2_TEXT,
          translationZh: LISTENING_SEGMENT_2_TRANSLATION,
          highlightSpan: 'lässt sich kein stabiles Wirtschaftswachstum erreichen',
          clozeTarget: 'lässt sich kein stabiles Wirtschaftswachstum erreichen',
          clozeHintZh: '无法实现稳健的经济增长',
        },
        {
          id: 'occ-EP-01-5-G-01',
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 5,
          sentenceDe: 'Deshalb lässt sich der Reformbedarf in Verwaltung und Energiepolitik nicht mehr aufschieben.',
          translationZh: '因此，行政管理与能源政策领域的改革需求已不能再被推迟。',
          highlightSpan: 'lässt sich der Reformbedarf in Verwaltung und Energiepolitik nicht mehr aufschieben',
          clozeTarget: 'lässt sich',
          clozeHintZh: '被动替代助动词（lassen + sich）',
        },
      ],
      isExample: true,
    },
    {
      id: 'G-02',
      title: 'statt ... zu + Infinitiv',
      category: 'syntax_clauses',
      summaryZh: '替代关系不定式结构，“与其做 A，不如做 B”',
      formula: '(an)statt + Mittelfeld + zu + Infinitiv, + Verb (Pos. 2) + Subjekt ...',
      pointsZh: [
        '当替代动作与主句主语一致时，使用 „(an)statt ... zu + Infinitiv“；若主语不同则必须改用从句 „(an)statt dass ...“。',
        '不定式短语置于句首占位第一位时，逗号后紧跟主句变位动词（动词第二位规则）。',
        '遇到可分动词时，zu 嵌入可分前缀与词干之间（如 ein·zu·führen、auf·zu·schieben）。',
      ],
      pitfallsZh: [
        '可分动词漏写 zu 的位置（错误：*zu einführen；正确：einzuführen）。',
        '忘记在不定式短语后加逗号，或主句语序未倒装。',
      ],
      occurrences: [
        {
          id: 'occ-R-001-G-02',
          lessonId: 'R-001',
          lessonType: 'reading',
          sentenceDe:
            'Statt neue Subventionen zu verteilen, brauchen Mittelstand und Bürger verlässliche Energiepreise sowie spürbaren Bürokratieabbau.',
          translationZh: '与其不断发放新的财政补贴，中小企业和民众真正需要的是可靠可预期的能源价格，以及切实可感的去官僚化改革。',
          highlightSpan: 'Statt neue Subventionen zu verteilen',
          clozeTarget: 'Statt neue Subventionen zu verteilen',
          clozeHintZh: '与其发放新的补贴',
        },
        {
          id: 'occ-EP-01-3-G-02',
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 3,
          sentenceDe:
            'Statt immer neue Vorschriften einzuführen, sollte der Staat Genehmigungsverfahren deutlich beschleunigen.',
          translationZh: '与其不断出台新的规定，国家更应当显著加快审批流程。',
          highlightSpan: 'Statt immer neue Vorschriften einzuführen',
          clozeTarget: 'Statt immer neue Vorschriften einzuführen',
          clozeHintZh: '与其不断出台新规（注意可分动词 einzuführen）',
        },
      ],
      isExample: true,
    },
  ],
};

export const EXAMPLE_PROGRESS_STATE: ProgressState = {
  schemaVersion: 1,
  updatedAt: EXAMPLE_TIMESTAMP,
  lessons: {
    'EP-01': {
      lessonId: 'EP-01',
      type: 'listening',
      completed: false,
      lastSegmentIndex: 2,
      completedSegments: [1],
      bookmarkedSegments: [2],
      dictationResults: {
        1: {
          lastInput: EXAMPLE_LISTENING_LESSON.segments[0].textDe,
          passed: true,
          errorCount: 0,
          updatedAt: EXAMPLE_TIMESTAMP,
        },
        2: {
          lastInput: LISTENING_SEGMENT_2_ATTEMPT,
          passed: false,
          errorCount: 1,
          updatedAt: LISTENING_SEGMENT_2_ATTEMPT_AT,
        },
      },
      updatedAt: EXAMPLE_TIMESTAMP,
    },
  },
  studyLog: {
    '2026-12-12': { date: '2026-12-12', r: true, l: true, v: true },
    '2026-12-13': { date: '2026-12-13', r: true, l: false, v: true },
    '2026-12-14': { date: '2026-12-14', r: true, l: true, v: true },
    '2026-12-15': { date: '2026-12-15', r: true, l: true, v: false },
  },
};

export const EXAMPLE_VOCAB_STATE: VocabState = {
  schemaVersion: 1,
  updatedAt: EXAMPLE_TIMESTAMP,
  items: {
    reformbedarf: {
      id: 'reformbedarf',
      lemma: 'der Reformbedarf',
      pos: 'Nomen (m.)',
      morphology: 'Pl. selten',
      meaningZh: '改革需求、亟待改革之处',
      collocations: [
        { de: 'dringender Reformbedarf besteht', zh: '存在迫切的改革需求' },
        { de: 'den Reformbedarf nicht aufschieben', zh: '不推迟改革需求' },
      ],
      note: '常与 bestehen (es besteht Reformbedarf) 搭配，TestDaF 写作高频词。',
      sources: [
        {
          lessonId: 'R-001',
          lessonType: 'reading',
          sentenceDe: 'Gerade jetzt besteht dringender Reformbedarf, damit Arbeitsplätze im Land erhalten bleiben.',
          translationZh: '正是在当下，我们迫切需要推进结构性改革，从而保住本土的就业岗位。',
          matchedTerm: 'Reformbedarf',
        },
        {
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 5,
          sentenceDe: 'Deshalb lässt sich der Reformbedarf in Verwaltung und Energiepolitik nicht mehr aufschieben.',
          translationZh: '因此，行政管理与能源政策领域的改革需求已不能再被推迟。',
          matchedTerm: 'Reformbedarf',
        },
      ],
      fsrs: {
        state: 'review',
        stability: 3.2,
        difficulty: 5.1,
        elapsedDays: 3,
        scheduledDays: 3,
        reps: 2,
        lapses: 0,
        due: '2026-12-15T08:00:00.000Z',
        lastReview: '2026-12-12T08:00:00.000Z',
      },
      createdAt: '2026-12-10T08:00:00.000Z',
      updatedAt: EXAMPLE_TIMESTAMP,
      isExample: true,
    },
    buerokratieabbau: {
      id: 'buerokratieabbau',
      lemma: 'der Bürokratieabbau',
      pos: 'Nomen (m.)',
      morphology: 'nur Sg.',
      meaningZh: '精简官僚程序、去官僚化',
      collocations: [
        { de: 'spürbarer Bürokratieabbau', zh: '切实可感的去官僚化' },
        { de: 'Bürokratieabbau vorantreiben', zh: '推进去官僚化' },
      ],
      sources: [
        {
          lessonId: 'R-001',
          lessonType: 'reading',
          sentenceDe:
            'Statt neue Subventionen zu verteilen, brauchen Mittelstand und Bürger verlässliche Energiepreise sowie spürbaren Bürokratieabbau.',
          translationZh: '与其不断发放新的财政补贴，中小企业和民众真正需要的是可靠可预期的能源价格，以及切实可感的去官僚化改革。',
          matchedTerm: 'Bürokratieabbau',
        },
      ],
      fsrs: {
        state: 'new',
        stability: 0,
        difficulty: 0,
        elapsedDays: 0,
        scheduledDays: 0,
        reps: 0,
        lapses: 0,
        due: '2026-12-15T12:00:00.000Z',
      },
      createdAt: '2026-12-15T12:00:00.000Z',
      updatedAt: EXAMPLE_TIMESTAMP,
      isExample: true,
    },
    schoenreden: {
      id: 'schoenreden',
      lemma: 'schönreden',
      pos: 'Verb (trennbar)',
      morphology: 'redet schön, redete schön, hat schöngeredet',
      meaningZh: '粉饰太平、把糟糕的事往好里说',
      collocations: [{ de: 'die wirtschaftliche Lage schönreden', zh: '粉饰经济形势' }],
      sources: [
        {
          lessonId: 'R-001',
          lessonType: 'reading',
          sentenceDe: 'Die wirtschaftliche Lage in Deutschland lässt sich nicht länger schönreden.',
          translationZh: '德国当前的经济形势已无法再被粉饰太平。',
          matchedTerm: 'schönreden',
        },
      ],
      fsrs: {
        state: 'learning',
        stability: 1.4,
        difficulty: 5.8,
        elapsedDays: 1,
        scheduledDays: 1,
        reps: 1,
        lapses: 0,
        due: '2026-12-15T16:00:00.000Z', // Due today
        lastReview: '2026-12-14T16:00:00.000Z',
      },
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: EXAMPLE_TIMESTAMP,
      isExample: true,
    },
    rahmenbedingungen: {
      id: 'rahmenbedingungen',
      lemma: 'die Rahmenbedingungen (Pl.)',
      pos: 'Nomen (Pl.)',
      meaningZh: '框架条件、基本环境',
      collocations: [{ de: 'verlässliche Rahmenbedingungen', zh: '可靠的框架条件' }],
      sources: [
        {
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 2,
          sentenceDe: LISTENING_SEGMENT_2_TEXT,
          translationZh: LISTENING_SEGMENT_2_TRANSLATION,
          matchedTerm: 'Rahmenbedingungen',
        },
      ],
      fsrs: {
        state: 'review',
        stability: 6.5,
        difficulty: 4.3,
        elapsedDays: 2,
        scheduledDays: 6,
        reps: 3,
        lapses: 0,
        due: '2026-12-20T08:00:00.000Z', // Learning / upcoming
        lastReview: '2026-12-14T08:00:00.000Z',
      },
      createdAt: '2026-12-08T08:00:00.000Z',
      updatedAt: EXAMPLE_TIMESTAMP,
      isExample: true,
    },
    wirtschaftswachstum: {
      id: 'wirtschaftswachstum',
      lemma: 'das Wirtschaftswachstum',
      pos: 'Nomen (n.)',
      morphology: 'nur Sg.',
      meaningZh: '经济增长',
      collocations: [{ de: 'das Wirtschaftswachstum gefährden', zh: '危及经济增长' }],
      sources: [
        {
          lessonId: 'EP-01',
          lessonType: 'listening',
          segmentIndex: 2,
          sentenceDe: LISTENING_SEGMENT_2_TEXT,
          translationZh: LISTENING_SEGMENT_2_TRANSLATION,
          matchedTerm: 'Wirtschaftswachstum',
        },
      ],
      fsrs: {
        state: 'review',
        stability: 22.0,
        difficulty: 3.6,
        elapsedDays: 5,
        scheduledDays: 22,
        reps: 5,
        lapses: 0,
        due: '2027-01-05T08:00:00.000Z', // Mastered (>=14d)
        lastReview: '2026-12-14T08:00:00.000Z',
      },
      createdAt: '2026-11-20T08:00:00.000Z',
      updatedAt: EXAMPLE_TIMESTAMP,
      isExample: true,
    },
  },
};

export const EXAMPLE_GRAMMAR_STATE: GrammarUserState = {
  schemaVersion: 1,
  updatedAt: EXAMPLE_TIMESTAMP,
  mastery: {
    'G-01': 'watch',
    'G-02': 'unmastered',
  },
  dictationErrors: [
    {
      id: 'err-EP-01-2-G-01',
      ruleId: 'G-01',
      lessonId: 'EP-01',
      segmentIndex: 2,
      sentenceDe: LISTENING_SEGMENT_2_TEXT,
      userAttempt: LISTENING_SEGMENT_2_ATTEMPT,
      recordedAt: LISTENING_SEGMENT_2_ATTEMPT_AT,
    },
  ],
};

export const EXAMPLE_KV_ENTRIES: Record<string, unknown> = {
  'content/index': EXAMPLE_CONTENT_INDEX,
  'content/lesson/R-001': EXAMPLE_READING_LESSON,
  'content/lesson/EP-01': EXAMPLE_LISTENING_LESSON,
  'content/grammar-rules': EXAMPLE_GRAMMAR_RULES,
  'state/progress': EXAMPLE_PROGRESS_STATE,
  'state/vocab': EXAMPLE_VOCAB_STATE,
  'state/grammar': EXAMPLE_GRAMMAR_STATE,
};
