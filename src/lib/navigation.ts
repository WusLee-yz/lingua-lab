// ============================================================================
// Dynamic Cross-Page Breadcrumb & In-Place Return State Preservation (§3.1)
// Supports returning seamlessly to Today, Archive, Vocabulary · <term>,
// or Grammar · <rule> with filters, scroll position, and selected item intact.
// ============================================================================

import { getTargetLanguageChrome } from './languages';
import { getTargetLang } from './schema-compat';
import type { LanguagePair, MoeAuthState } from './types';

// A linked item can temporarily override a conflicting filter on this page.
// Opening a link should never persist a different language or narrow "All".
export function listLanguage(preferred: string | null, available: string[], linked?: LanguagePair): string | null {
  if (!preferred || !available.includes(preferred)) return null;
  return linked ? getTargetLang(linked) : preferred;
}

export type ReturnOrigin = 'today' | 'archive' | 'vocabulary' | 'grammar';

export interface BreadcrumbTarget {
  origin: ReturnOrigin;
  label: string; // e.g. "← Today", "← Archive", "← Vocabulary · der Reformbedarf"
  href: string;
}

export interface PreservedListViewState {
  path: string;
  selectedId?: string;
  scrollY?: number;
  filters?: Record<string, string>;
  savedAt: number;
}

export function viewIdentityKey(auth: MoeAuthState): string {
  if (!auth.canWrite) return 'guest';
  // A fallback username can itself be "guest" or a numeric user ID.
  if (auth.userId == null && auth.username != null) return `name:${auth.username}`;
  return String(auth.userId ?? 'auth');
}

// The store temporarily hides a signed-in account on tab resume. Hide local
// filters too, restoring them only when the same account is confirmed.
export function createListViewGuard<T extends object>(view: {
  capture: () => T;
  restore: (saved: T) => void;
  clear: () => void;
  onAccountChange?: () => void;
}) {
  let owner: string | undefined;
  let suspended: T | undefined;
  return {
    update(identityKey: string, checked: boolean) {
      if (!checked) {
        if (owner !== undefined && !suspended) {
          suspended = view.capture();
          view.clear();
        }
        return;
      }
      if (owner !== undefined && owner !== identityKey) {
        view.clear();
        view.onAccountChange?.();
      } else if (suspended) {
        view.restore(suspended);
      }
      suspended = undefined;
      owner = identityKey;
    },
    isCurrent: (identityKey: string) => !suspended && owner === identityKey,
  };
}

function viewStateKey(origin: Exclude<ReturnOrigin, 'today'>, scope: string) {
  const owner = scope === 'guest' ? 'guest' : `u:${scope}`;
  return `dvl:view-state:${owner}:${origin}`;
}

export function saveListViewState(
  origin: Exclude<ReturnOrigin, 'today'>,
  state: Omit<PreservedListViewState, 'savedAt'>,
  scope = 'guest',
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PreservedListViewState = { ...state, savedAt: Date.now() };
    window.sessionStorage.setItem(viewStateKey(origin, scope), JSON.stringify(payload));
  } catch {
    // Ignore sessionStorage quota issues
  }
}

export function loadListViewState(
  origin: Exclude<ReturnOrigin, 'today'>,
  scope = 'guest',
): PreservedListViewState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(viewStateKey(origin, scope));
    if (!raw) return null;
    return JSON.parse(raw) as PreservedListViewState;
  } catch {
    return null;
  }
}

export function buildLessonUrl(params: {
  type: 'reading' | 'listening';
  id: string;
  seg?: number;
  from?: ReturnOrigin;
  fromLabel?: string;
  fromId?: string;
}): string {
  const base = params.type === 'reading' ? '/reading' : '/listening';
  const qs = new URLSearchParams();
  const segment = params.seg;
  qs.set('id', params.id);
  if (params.type === 'listening' && segment !== undefined && Number.isSafeInteger(segment) && segment > 0) {
    qs.set('seg', String(segment));
  }
  if (params.from && params.from !== 'today') {
    qs.set('from', params.from);
  }
  if (params.fromLabel) {
    qs.set('fromLabel', params.fromLabel);
  }
  if (params.fromId) {
    qs.set('fromId', params.fromId);
  }
  return `${base}?${qs.toString()}`;
}

export function resolveBreadcrumbFromSearch(
  search: string,
  navLabels: Record<ReturnOrigin, string> = getTargetLanguageChrome('de').nav,
): BreadcrumbTarget {
  const qs = new URLSearchParams(search);
  const from = (qs.get('from') as ReturnOrigin | null) ?? 'today';
  const fromLabel = qs.get('fromLabel') ?? '';
  const fromId = qs.get('fromId') ?? '';

  if (from === 'archive') {
    return { origin: 'archive', label: `← ${navLabels.archive}`, href: '/archive?restore=1' };
  }
  if (from === 'vocabulary') {
    const suffix = fromLabel ? ` · ${fromLabel}` : '';
    const idParam = fromId ? `&select=${encodeURIComponent(fromId)}` : '';
    return {
      origin: 'vocabulary',
      label: `← ${navLabels.vocabulary}${suffix}`,
      href: `/vocabulary?restore=1${idParam}`,
    };
  }
  if (from === 'grammar') {
    const suffix = fromLabel ? ` · ${fromLabel}` : '';
    const idParam = fromId ? `&select=${encodeURIComponent(fromId)}` : '';
    return {
      origin: 'grammar',
      label: `← ${navLabels.grammar}${suffix}`,
      href: `/grammar?restore=1${idParam}`,
    };
  }
  return { origin: 'today', label: `← ${navLabels.today}`, href: '/' };
}
