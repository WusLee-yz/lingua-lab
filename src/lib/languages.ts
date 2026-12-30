import de from '../../profiles/de.json';
import en from '../../profiles/en.json';
import ja from '../../profiles/ja.json';
import fr from '../../profiles/fr.json';
import es from '../../profiles/es.json';
import { languageLabel, resolveUiLocaleFromLang, followNativeLocale, subscribeUiLocale, t, uiHtmlLang } from './i18n';
import type { BackendMode, LanguageProfile, LessonType, SiteConfig, UiLocale } from './types';

// Expose the existing locale subscription to Svelte's auto-subscribing store syntax.
export const uiLocaleStore = { subscribe: subscribeUiLocale };

/** Follow the native language only when the learner has no interface override. */
export function syncUiLocaleToNativeLang(nativeLang: string) {
  const language = resolveUiLocaleFromLang(nativeLang);
  if (language) followNativeLocale(language);
}

// JSON imports widen string literals such as "ltr" to string.
export const BUILTIN_LANGUAGE_PROFILES = [de, en, ja, fr, es] as LanguageProfile[];

export function mergeLanguageProfiles(
  builtin: readonly LanguageProfile[],
  custom: readonly LanguageProfile[] = [],
): LanguageProfile[] {
  const profiles = new Map<string, LanguageProfile>();
  for (const profile of [...builtin, ...custom]) {
    profiles.set(profile.code.toLowerCase(), profile);
  }
  return [...profiles.values()];
}

export function usesWordSegmenter(lang: string): boolean {
  return /^(ja|zh|th)(-|$)/i.test(lang);
}

export function getLanguageProfile(code: string, extraProfiles: readonly LanguageProfile[] = []): LanguageProfile {
  const normalized = code.trim().toLowerCase() || 'de';
  const [base] = normalized.split('-');
  const find = (key: string) => extraProfiles.find(profile => profile.code.toLowerCase() === key)
    ?? BUILTIN_LANGUAGE_PROFILES.find(profile => profile.code === key);
  const known = find(normalized) ?? find(base);
  if (known) return known;

  const rtl = ['ar', 'fa', 'he', 'ur', 'ps', 'yi'].includes(base);
  return {
    code: normalized,
    name: normalized.toUpperCase(),
    nativeName: normalized.toUpperCase(),
    direction: rtl ? 'rtl' : 'ltr',
    wordSegmentation: usesWordSegmenter(base) ? 'segmenter' : 'whitespace',
    caseSensitiveDictation: false,
    specialChars: { lower: [], upper: [] },
    fontFamily: rtl ? 'serif-rtl' : ['zh', 'ko'].includes(base) ? 'serif-cjk' : 'serif-latin',
    defaultLevel: 'B1-B2',
    levels: ['A1', 'A2', 'B1', 'B1-B2', 'B2', 'C1', 'C2'],
    captionLangs: normalized === base ? [base] : [normalized, base],
    whisperLang: base,
    stripArticlePattern: '',
    grammarCategories: [{ id: 'general', label: { zh: '综合语法', en: 'General Grammar' } }],
    promptHints: '',
  };
}

/** Keep script and region when several editions share the same base language. */
export function languageTag(code: string): string {
  return code.trim().replaceAll('_', '-').toUpperCase();
}

export function languageFilterName(code: string, locale: UiLocale, profiles?: readonly LanguageProfile[]): string {
  const tag = languageTag(code);
  const profile = getLanguageProfile(tag, profiles);
  const name = languageLabel({ ...profile, code: tag }, locale);
  return name === tag ? tag : tag + ' · ' + name;
}

export function getGrammarCategoryMap(
  langCode: string, uiLocale: UiLocale, extraProfiles?: readonly LanguageProfile[],
): Record<string, string> {
  const { grammarCategories } = getLanguageProfile(langCode, extraProfiles);
  return {
    all: t('common.all', uiLocale),
    ...Object.fromEntries(grammarCategories.map(({ id, label }) => [id, label[uiLocale] || label.en || label.zh || id])),
  };
}

export function getGrammarCategoryLabel(
  categoryId: string, langCode: string, uiLocale: UiLocale, extraProfiles?: readonly LanguageProfile[],
): string {
  const labels = getGrammarCategoryMap(langCode, uiLocale, extraProfiles);
  return Object.hasOwn(labels, categoryId) ? labels[categoryId] : categoryId;
}

/** Publication text follows the target language independently of the learner's UI locale. */
export interface TargetLanguageChrome {
  defaultTitle: string;
  defaultSubtitle: string;
  nav: Record<'today' | 'vocabulary' | 'vocabShort' | 'grammar' | 'archive' | 'studio', string>;
  formatIssue: (number?: number | null) => string;
  sync: {
    setup: string;
    signIn: string;
    readOnly: string;
    sync: string;
    syncing: string;
    syncPending: (count: number) => string;
    syncError: string;
  };
  sections: Record<
    LessonType | 'studyLog' | 'vocabulary' | 'grammar' | 'recent' | 'edition' | 'all' | 'setupKicker', string
  >;
  modes: Record<'LISTEN' | 'DICTATE' | 'SHADOW' | 'RETELL', string>;
  dispatchType: Record<LessonType, string>;
  dispatchShort: Record<LessonType, string>;
  vocabTrack: string;
  register: string;
}

function issueNumber(n?: number | null): string {
  return n ? String(n).padStart(3, '0') : '—';
}

const deutschLab: TargetLanguageChrome = {
  defaultTitle: 'Deutsch Lab',
  defaultSubtitle: 'Sprachjournal',
  nav: { today: 'Today', vocabulary: 'Vocabulary', vocabShort: 'Vocab', grammar: 'Grammar', archive: 'Archive', studio: 'Studio' },
  formatIssue: n => `Issue ${issueNumber(n)}`,
  sync: {
    setup: 'SETUP', signIn: 'SIGN IN', readOnly: 'READ-ONLY', sync: 'Sync', syncing: 'Syncing',
    syncPending: n => `Sync (${n})`, syncError: 'Sync !',
  },
  sections: {
    reading: 'READING', listening: 'LISTENING', studyLog: 'STUDY LOG · 14 DAYS', vocabulary: 'VOCABULARY',
    grammar: 'GRAMMAR', recent: 'RECENT DISPATCHES', edition: 'EDITION', all: 'ALL', setupKicker: 'INSTANCE SETUP · INITIALIZATION',
  },
  modes: { LISTEN: 'LISTEN', DICTATE: 'DICTATE', SHADOW: 'SHADOW', RETELL: 'RETELL' },
  dispatchType: { reading: 'Reading', listening: 'Listening' },
  dispatchShort: { reading: 'R', listening: 'L' },
  vocabTrack: 'V',
  register: 'Register',
};

interface TargetLanguagePublication {
  defaultTitle: string;
  subtitle: string;
  formatIssue: TargetLanguageChrome['formatIssue'];
}

const publications: Record<string, TargetLanguagePublication> = {
  ja: { defaultTitle: '日本語ラボ', subtitle: '日本語精読・精聴ジャーナル', formatIssue: n => `第${issueNumber(n)}号` },
  de: { defaultTitle: 'Deutsch Lab', subtitle: 'SPRACHJOURNAL', formatIssue: n => `Ausgabe ${issueNumber(n)}` },
  en: { defaultTitle: 'English Lab', subtitle: 'LANGUAGE JOURNAL', formatIssue: deutschLab.formatIssue },
  fr: { defaultTitle: 'Français Lab', subtitle: 'JOURNAL DE LANGUE', formatIssue: n => `N° ${issueNumber(n)}` },
  es: { defaultTitle: 'Español Lab', subtitle: 'DIARIO DE IDIOMAS', formatIssue: n => `N.º ${issueNumber(n)}` },
};

export function getTargetLanguagePublication(
  langCode: string, profiles?: readonly LanguageProfile[],
): TargetLanguagePublication {
  return publicationForProfile(getLanguageProfile(langCode, profiles));
}

function publicationForProfile(profile: LanguageProfile): TargetLanguagePublication {
  const code = profile.code.toLowerCase();
  if (Object.hasOwn(publications, code)) return publications[code];
  return {
    defaultTitle: `${profile.nativeName} Lab`,
    subtitle: `${profile.nativeName} Journal`,
    formatIssue: deutschLab.formatIssue,
  };
}

export function isDefaultSiteTitle(title: string, profiles: readonly LanguageProfile[] = []): boolean {
  const value = title.trim();
  return !value || value === 'Lingua Lab'
    || Object.values(publications).some(publication => publication.defaultTitle === value)
    || profiles.some(profile => publicationForProfile(profile).defaultTitle === value);
}

type UiChrome = Omit<TargetLanguageChrome, 'defaultTitle' | 'defaultSubtitle' | 'formatIssue'>;

const chineseUi: UiChrome = {
  nav: { today: '今日', vocabulary: '词库', vocabShort: '词库', grammar: '语法', archive: '归档', studio: '管理' },
  sync: {
    setup: '初始设置', signIn: '登录', readOnly: '只读', sync: '已同步', syncing: '同步中',
    syncPending: n => `待同步 (${n})`, syncError: '同步失败',
  },
  sections: {
    reading: '精读', listening: '精听', studyLog: '学习记录 · 14天', vocabulary: '词库复习',
    grammar: '语法聚焦', recent: '最近课程', edition: '语言版本', all: '全部', setupKicker: '初始设置',
  },
  modes: { LISTEN: '精听', DICTATE: '听写', SHADOW: '跟读', RETELL: '复述' },
  dispatchType: { reading: '精读', listening: '精听' },
  dispatchShort: { reading: '读', listening: '听' },
  vocabTrack: '词',
  register: '注册',
};

const englishUi: UiChrome = {
  ...deutschLab,
  sections: { ...deutschLab.sections, setupKicker: 'INSTANCE SETUP' },
};

const japaneseUi: UiChrome = {
  nav: { today: '今日', vocabulary: '単語帳', vocabShort: '単語', grammar: '文法', archive: 'アーカイブ', studio: '管理' },
  sync: {
    setup: '初期設定', signIn: 'ログイン', readOnly: '閲覧のみ', sync: '同期済み', syncing: '同期中',
    syncPending: n => `未同期 (${n})`, syncError: '同期失敗',
  },
  sections: {
    reading: '精読', listening: '精聴', studyLog: '学習記録 · 14日', vocabulary: '単語復習',
    grammar: '文法ポイント', recent: '最近の教材', edition: '言語版', all: 'すべて', setupKicker: '初期設定',
  },
  modes: { LISTEN: '精聴', DICTATE: '書取', SHADOW: 'シャドー', RETELL: '要約' },
  dispatchType: { reading: '精読', listening: '精聴' },
  dispatchShort: { reading: '読', listening: '聴' },
  vocabTrack: '単',
  register: '新規登録',
};

const frenchUi: UiChrome = {
  nav: { today: 'Aujourd’hui', vocabulary: 'Lexique', vocabShort: 'Lexique', grammar: 'Grammaire', archive: 'Archives', studio: 'Studio' },
  sync: {
    setup: 'Configurer', signIn: 'Connexion', readOnly: 'Lecture seule', sync: 'Synchronisé', syncing: 'En cours',
    syncPending: n => `En attente (${n})`, syncError: 'Échec de la synchro',
  },
  sections: {
    reading: 'Lecture', listening: 'Écoute', studyLog: 'Journal · 14 jours', vocabulary: 'Révision du lexique',
    grammar: 'Point de grammaire', recent: 'Cours récents', edition: 'Édition', all: 'Tout', setupKicker: 'Configuration initiale',
  },
  modes: { LISTEN: 'Écoute', DICTATE: 'Dictée', SHADOW: 'Répétition', RETELL: 'Résumé' },
  dispatchType: { reading: 'Lecture', listening: 'Écoute' },
  dispatchShort: { reading: 'L', listening: 'É' },
  vocabTrack: 'V',
  register: 'S’inscrire',
};

const spanishUi: UiChrome = {
  nav: { today: 'Hoy', vocabulary: 'Vocabulario', vocabShort: 'Vocab.', grammar: 'Gramática', archive: 'Archivo', studio: 'Estudio' },
  sync: {
    setup: 'Configurar', signIn: 'Iniciar sesión', readOnly: 'Solo lectura', sync: 'Sincronizado', syncing: 'Sincronizando',
    syncPending: n => `Pendiente (${n})`, syncError: 'Error de sincronización',
  },
  sections: {
    reading: 'Lectura', listening: 'Escucha', studyLog: 'Registro · 14 días', vocabulary: 'Repaso de vocabulario',
    grammar: 'Punto gramatical', recent: 'Lecciones recientes', edition: 'Edición', all: 'Todo', setupKicker: 'Configuración inicial',
  },
  modes: { LISTEN: 'Escucha', DICTATE: 'Dictado', SHADOW: 'Repetición', RETELL: 'Resumen' },
  dispatchType: { reading: 'Lectura', listening: 'Escucha' },
  dispatchShort: { reading: 'L', listening: 'E' },
  vocabTrack: 'V',
  register: 'Registrarse',
};

const germanUi: UiChrome = {
  nav: { today: 'Heute', vocabulary: 'Wortschatz', vocabShort: 'Wörter', grammar: 'Grammatik', archive: 'Archiv', studio: 'Studio' },
  sync: {
    setup: 'Einrichten', signIn: 'Anmelden', readOnly: 'Nur lesen', sync: 'Synchronisiert', syncing: 'Synchronisiere',
    syncPending: n => `Ausstehend (${n})`, syncError: 'Sync fehlgeschlagen',
  },
  sections: {
    reading: 'Lesen', listening: 'Hören', studyLog: 'Lerntagebuch · 14 Tage', vocabulary: 'Vokabelwiederholung',
    grammar: 'Grammatik im Fokus', recent: 'Letzte Lektionen', edition: 'Sprachausgabe', all: 'Alle', setupKicker: 'Ersteinrichtung',
  },
  modes: { LISTEN: 'Hören', DICTATE: 'Diktat', SHADOW: 'Nachsprechen', RETELL: 'Nacherzählen' },
  dispatchType: { reading: 'Lesen', listening: 'Hören' },
  dispatchShort: { reading: 'L', listening: 'H' },
  vocabTrack: 'W',
  register: 'Registrieren',
};

const uiChrome: Record<UiLocale, UiChrome> = {
  zh: chineseUi, en: englishUi, ja: japaneseUi, fr: frenchUi, es: spanishUi, de: germanUi,
};

export function getTargetLanguageChrome(
  langCode: string, mode?: BackendMode, uiLocale: UiLocale = 'zh', profiles?: readonly LanguageProfile[],
): TargetLanguageChrome {
  if (mode !== 'selfhost') return deutschLab;
  const { defaultTitle, subtitle, formatIssue } = getTargetLanguagePublication(langCode, profiles);
  return {
    ...uiChrome[uiLocale],
    defaultTitle, defaultSubtitle: subtitle, formatIssue,
  };
}

/** Default branding follows the edition. A custom name belongs to the whole site. */
export function getPublication(siteConfig?: SiteConfig, activeLang?: string | null, uiLocale: UiLocale = 'zh') {
  const isSelfHost = siteConfig?.mode === 'selfhost';
  const displayLang = isSelfHost ? activeLang ?? siteConfig.defaultTargetLang ?? 'de' : 'de';
  const chrome = getTargetLanguageChrome(displayLang, siteConfig?.mode, uiLocale, siteConfig?.profiles);
  const isZhUi = isSelfHost && uiLocale === 'zh';
  const isCjkUi = isSelfHost && (uiLocale === 'zh' || uiLocale === 'ja');
  const chromeLang = isSelfHost ? uiHtmlLang(uiLocale) : 'en';
  const title = siteConfig?.siteTitle?.trim() ?? '';
  const siteTitle = isSelfHost && !isDefaultSiteTitle(title, siteConfig.profiles) ? title : chrome.defaultTitle;
  const siteSubtitle = chrome.defaultSubtitle;
  const displayProfile = getLanguageProfile(displayLang, siteConfig?.profiles);
  const isCjk = isSelfHost && displayProfile.fontFamily === 'serif-cjk';
  const isRtl = isSelfHost && displayProfile.fontFamily === 'serif-rtl';
  const hasCjkTitle = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(siteTitle);
  const hasRtlTitle = /[\u0590-\u08ff]/.test(siteTitle);
  const cjkMasthead = hasCjkTitle || isCjk;
  const rtlMasthead = hasRtlTitle || isRtl;
  const uprightMasthead = cjkMasthead || rtlMasthead;
  const displayDir: 'ltr' | 'rtl' = rtlMasthead ? 'rtl' : 'ltr';
  const lastSpace = uprightMasthead ? -1 : siteTitle.lastIndexOf(' ');
  const titleParts = lastSpace > 0
    ? { prefix: siteTitle.slice(0, lastSpace), italic: siteTitle.slice(lastSpace + 1) }
    : { prefix: siteTitle, italic: '' };

  function pageTitle(section?: string) {
    if (!isSelfHost) return `${section || chrome.nav.today} · ${siteTitle}`;
    return section ? `${siteTitle} · ${section}` : siteTitle;
  }

  return {
    displayLang, displayDir, chromeLang, chrome, isSelfHost, isZhUi, isCjkUi, isCjk, isRtl,
    siteTitle, siteSubtitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead, pageTitle,
  };
}
