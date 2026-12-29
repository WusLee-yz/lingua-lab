import { t } from './i18n';
import { BUILTIN_LANGUAGE_PROFILES } from './languages';
import type { LanguageProfile, UiLocale, VocabEntry } from './types';

const kanji = /[\u4e00-\u9faf\u3400-\u4dbf\u3005]/;
const kana = /^[ぁ-ゖゝゞァ-ヺーヽヾ]+$/;

export function hasKanji(text: string): boolean {
  return kanji.test(text);
}

export function isKana(text: string): boolean {
  return kana.test(text.normalize('NFKC'));
}

export interface RubyRun {
  text: string;
  ruby?: string;
}

function hiragana(text: string): string {
  return text.normalize('NFKC').replace(/[ァ-ヶヽヾ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/** Align kana anchors first, without guessing how to divide a compound's reading. */
function alignReading(surface: string, reading: string): RubyRun[] | null {
  const groups = surface.split(/([\u4e00-\u9faf\u3400-\u4dbf\u3005]+)/);
  const prefix = groups.shift()!;
  const suffix = groups.pop()!;
  if ((prefix && !isKana(prefix)) || (suffix && !isKana(suffix))) return null;
  const start = hiragana(prefix);
  const end = hiragana(suffix);
  if (!reading.startsWith(start) || !reading.endsWith(end)) return null;

  let rest = reading.slice(start.length, reading.length - end.length);
  const runs: RubyRun[] = [];
  if (prefix) runs.push({ text: prefix });
  for (let i = 0; i < groups.length; i += 2) {
    const text = groups[i];
    if (!rest) return null;
    if (i === groups.length - 1) {
      runs.push({ text, ruby: rest });
      break;
    }
    const separator = groups[i + 1];
    if (!isKana(separator)) return null;
    const anchor = hiragana(separator);
    const index = rest.indexOf(anchor);
    if (index <= 0 || index !== rest.lastIndexOf(anchor)) return null;
    runs.push({ text, ruby: rest.slice(0, index) }, { text: separator });
    rest = rest.slice(index + anchor.length);
  }
  if (suffix) runs.push({ text: suffix });
  return runs;
}

export function buildRubyRuns(surface: string, reading?: string | null, lemma?: string | null): RubyRun[] {
  const plain = [{ text: surface }];
  if (!reading || !hasKanji(surface)) return plain;
  const sound = hiragana(reading.trim());
  if (!isKana(sound)) return plain;
  if (!lemma || lemma === surface) return alignReading(surface, sound) ?? plain;

  // The supplied reading belongs to the dictionary form. Only reuse its stable
  // stem, never the ending or an irregular verb whose reading may change.
  if (!hasKanji(lemma) || lemma.endsWith('来る') || lemma.endsWith('行く')) return plain;
  const runs = alignReading(lemma, sound);
  if (!runs) return plain;
  let stem = lemma;
  const last = runs.at(-1)!;
  if (!last.ruby) {
    runs.pop();
    stem = lemma.slice(0, -last.text.length);
  }
  if (!surface.startsWith(stem)) return plain;
  const ending = surface.slice(stem.length);
  if (ending && !isKana(ending)) return plain;
  if (ending) runs.push({ text: ending });
  return runs;
}

export function getReadingAidMeta(
  profile: LanguageProfile, uiLocale: UiLocale,
): { display: 'ruby'; label: string } | null {
  if (profile.readingAid?.display === 'ruby') {
    const { label } = profile.readingAid;
    return { display: 'ruby', label: label[uiLocale] || label.en || label.zh };
  }
  return baseLanguage(profile.code) === 'ja'
    ? { display: 'ruby', label: t('common.furigana', uiLocale) }
    : null;
}

/** Read lazily for SSR and keep changes in memory if storage is unavailable. */
function storedPreference<T>(key: string, fallback: T, parse: (value: string) => T) {
  const subscribers = new Set<(value: T) => void>();
  let current: T | undefined;

  function get(): T {
    if (current !== undefined) return current;
    try {
      const saved = globalThis.localStorage?.getItem(key);
      return saved == null ? fallback : parse(saved);
    } catch {
      return fallback;
    }
  }

  function set(value: T): void {
    const previous = get();
    current = value;
    try {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
    } catch {
      // Private browsing may block storage.
    }
    if (previous !== value) for (const fn of subscribers) fn(value);
  }

  function subscribe(fn: (value: T) => void): () => void {
    subscribers.add(fn);
    fn(get());
    return () => { subscribers.delete(fn); };
  }

  return { get, set, subscribe };
}

function parseToggle(saved: string): boolean {
  return saved !== 'false' && saved !== '0';
}

export const FURIGANA_STORAGE_KEY = 'lingualab:furigana';
export const {
  get: getFuriganaEnabled, set: setFuriganaEnabled, subscribe: subscribeFurigana,
} = storedPreference(FURIGANA_STORAGE_KEY, true, parseToggle);
export const furiganaStore = { subscribe: subscribeFurigana };
export const readingAidStore = furiganaStore;

export const ARTICLE_MASK_STORAGE_KEY = 'lingualab:mask-article';
export const {
  get: getArticleMaskEnabled, set: setArticleMaskEnabled, subscribe: subscribeArticleMask,
} = storedPreference(ARTICLE_MASK_STORAGE_KEY, true, parseToggle);
export const articleMaskStore = { subscribe: subscribeArticleMask };

function baseLanguage(code: string): string {
  return code.trim().toLowerCase().split('-')[0];
}

export interface GenderMatch {
  code: string;
  label: string;
  article: string;
  bareTerm: string;
}

/** Reserve null for invalid patterns so dictionary lookups can fall back to built-ins. */
function matchLeadingArticle(term: string, pattern: string): string | null {
  try {
    const match = new RegExp(pattern, 'i').exec(term);
    return match?.index === 0 ? match[0] : '';
  } catch {
    // Profiles can contain expressions unsupported by the browser.
    return null;
  }
}

export function detectArticleGender(lemma: string, profile: LanguageProfile, uiLocale: UiLocale): GenderMatch | null {
  const base = baseLanguage(profile.code);
  const rules = profile.articleGender?.articles
    ?? BUILTIN_LANGUAGE_PROFILES.find(p => p.code === base)?.articleGender?.articles;
  const term = lemma.trim();
  for (const rule of rules ?? []) {
    const article = matchLeadingArticle(term, rule.pattern);
    if (!article) continue;
    const bareTerm = term.slice(article.length).trim();
    if (!bareTerm) return null;
    return {
      code: rule.code,
      label: rule.label[uiLocale] || rule.label.en || rule.code,
      article: article.trim(),
      bareTerm,
    };
  }
  return null;
}

export function maskLeadingArticle(
  lemma: string, profile: LanguageProfile,
): { masked: string; bareTerm: string; hasArticle: boolean } {
  const match = detectArticleGender(lemma, profile, 'en');
  if (!match) return { masked: lemma, bareTerm: lemma, hasArticle: false };
  return { masked: `___ ${match.bareTerm}`, bareTerm: match.bareTerm, hasArticle: true };
}

export function stripLeadingArticle(term: string, targetLang: string): string {
  const text = term.trim();
  switch (baseLanguage(targetLang)) {
    case 'de': return text.replace(/^(der|die|das)\s+/i, '');
    case 'fr': return text.replace(/^((le|la|les)\s+|l['’]\s*)/i, '');
    case 'es': return text.replace(/^(el|la|los|las)\s+/i, '');
    case 'en': return text.replace(/^(the|a|an)\s+/i, '');
    default: return text;
  }
}

export function getDictionaryLinks(
  term: string, targetLang: string, profile?: LanguageProfile,
): Array<{ id: string; label: string; href: string }> {
  const text = term.trim();
  const article = profile?.stripArticlePattern ? matchLeadingArticle(text, profile.stripArticlePattern) : null;
  const cleaned = article === null ? stripLeadingArticle(text, targetLang) : text.slice(article.length).trim();
  if (!cleaned) return [];
  const q = encodeURIComponent(cleaned);
  if (profile?.dictionaries?.length) {
    return profile.dictionaries
      .filter(({ urlTemplate }) => /^https:\/\/\S+$/.test(urlTemplate) && urlTemplate.includes('{q}'))
      .map(({ id, label, urlTemplate }) => ({ id, label, href: urlTemplate.replaceAll('{q}', q) }));
  }
  switch (baseLanguage(targetLang)) {
    case 'ja': return [
      { id: 'jisho', label: 'Jisho', href: `https://jisho.org/search/${q}` },
      { id: 'weblio', label: 'Weblio', href: `https://www.weblio.jp/content/${q}` },
      { id: 'forvo', label: 'Forvo', href: `https://forvo.com/search/${q}/ja/` },
    ];
    case 'de': return [
      { id: 'dwds', label: 'DWDS', href: `https://www.dwds.de/wb/${q}` },
      { id: 'duden', label: 'Duden', href: `https://www.duden.de/suchen/dudenonline/${q}` },
      { id: 'wiktionary', label: 'Wiktionary', href: `https://de.wiktionary.org/wiki/${q}` },
    ];
    case 'en': return [
      { id: 'cambridge', label: 'Cambridge', href: `https://dictionary.cambridge.org/dictionary/english/${q}` },
      { id: 'merriam-webster', label: 'Merriam-Webster', href: `https://www.merriam-webster.com/dictionary/${q}` },
    ];
    case 'fr': return [
      { id: 'larousse', label: 'Larousse', href: `https://www.larousse.fr/dictionnaires/francais/${q}` },
      { id: 'wordreference', label: 'WordReference', href: `https://www.wordreference.com/fren/${q}` },
    ];
    case 'es': return [
      { id: 'rae', label: 'RAE', href: `https://dle.rae.es/${q}` },
      { id: 'wordreference', label: 'WordReference', href: `https://www.wordreference.com/esen/${q}` },
    ];
    default: return [
      { id: 'wiktionary', label: 'Wiktionary', href: `https://en.wiktionary.org/wiki/${q}` },
      { id: 'forvo', label: 'Forvo', href: `https://forvo.com/search/${q}/` },
    ];
  }
}

/** Seven plain-text Anki fields per note, including the first attested example. */
export function buildVocabTsv(entries: readonly VocabEntry[]): string {
  const rows = entries.map(entry => {
    const source = entry.sources?.[0];
    const fields = [
      entry.lemma, entry.reading, entry.pos, entry.meaning ?? entry.meaningZh,
      source?.sentence ?? source?.sentenceDe, source?.translation ?? source?.translationZh,
      `lingualab::${entry.targetLang || 'de'} ${entry.pos}`,
    ];
    return fields.map(field => (field ?? '').replace(/[ \t\r\n]+/g, ' ').trim()).join('\t');
  });
  return '\uFEFF' + rows.join('\n');
}
