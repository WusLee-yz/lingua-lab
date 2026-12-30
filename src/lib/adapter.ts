// ============================================================================
// Auto-Detecting Backend Adapter (Self-Hosted API vs MoEngine SDK)
// Share concurrent probes. Only cache a definitive discovery response.
// ============================================================================

import { BUILTIN_LANGUAGE_PROFILES } from './languages';
import { createBrowserMoeAdapter, type MoeAdapter, type MoeErrorLike, type MoeKvScopeClient } from './moe-client';
import { SelfHostAdapter } from './selfhost-client';
import type { BackendMode, MoeAuthState, SiteConfig } from './types';

export interface LabBackendAdapter extends MoeAdapter {
  mode?: BackendMode;
  getSiteConfig?: () => Promise<SiteConfig | null>;
  logout?: () => Promise<unknown>;
  selfhost?: SelfHostAdapter;
}

export interface AutoAdapterOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  moeAdapter?: MoeAdapter;
}

export function createDefaultSiteConfig(mode: BackendMode = 'moengine'): SiteConfig {
  return {
    mode,
    siteTitle: 'Deutsch Lab',
    siteSubtitle: 'SPRACHJOURNAL',
    defaultTargetLang: 'de',
    defaultNativeLang: 'zh-CN',
    defaultLevel: 'B1-B2',
    publicRead: mode === 'moengine',
    needsSetup: false,
    allowRegistration: false,
    hasLlmConfigured: false,
    hasAsrConfigured: false,
    profiles: [...BUILTIN_LANGUAGE_PROFILES],
  };
}

type ResolvedBackend =
  | { mode: 'selfhost'; adapter: SelfHostAdapter; selfhost: SelfHostAdapter }
  | { mode: 'moengine'; adapter: MoeAdapter; selfhost: undefined };

export function createAutoAdapter(opts: AutoAdapterOptions = {}): LabBackendAdapter {
  let resolved: ResolvedBackend | null = null;
  let pendingResolve: Promise<ResolvedBackend> | null = null;
  let initialConfig: SiteConfig | null = null;
  let initialConfigConsumed = false;

  const resolveBackend = (): Promise<ResolvedBackend> => {
    if (resolved) return Promise.resolve(resolved);
    if (!pendingResolve) {
      pendingResolve = (async (): Promise<ResolvedBackend> => {
        const candidate = new SelfHostAdapter({
          baseUrl: opts.baseUrl,
          fetchImpl: opts.fetchImpl,
        });
        let definitive = true;
        try {
          const config = await candidate.fetchSiteConfig();
          if (config && typeof config === 'object' && config.mode === 'selfhost') {
            initialConfig = config;
            resolved = { mode: 'selfhost', adapter: candidate, selfhost: candidate };
            return resolved;
          }
        } catch (error) {
          definitive = (error as MoeErrorLike)?.status === 404;
        }
        const fallback: ResolvedBackend = {
          mode: 'moengine',
          adapter: opts.moeAdapter ?? createBrowserMoeAdapter(),
          selfhost: undefined,
        };
        if (definitive) resolved = fallback;
        return fallback;
      })().finally(() => { pendingResolve = null; });
    }
    return pendingResolve;
  };

  const proxyKv = (scope: 'appKv' | 'userKv'): MoeKvScopeClient => ({
    async getEntry<T = unknown>(key: string, onPrivateRead?: () => void) {
      const backend = await resolveBackend();
      if (backend.selfhost) return backend.selfhost[scope].getEntry<T>(key, onPrivateRead);
      return backend.adapter[scope].getEntry<T>(key);
    },
    async set<T = unknown>(
      key: string,
      value: T,
      setOpts?: { ifVersion?: string; onlyIfAbsent?: boolean },
    ) {
      return (await resolveBackend()).adapter[scope].set<T>(key, value, setOpts);
    },
    async delete(key: string, deleteOpts?: { ifVersion?: string }) {
      return (await resolveBackend()).adapter[scope].delete(key, deleteOpts);
    },
  });

  return {
    get mode(): BackendMode | undefined {
      return resolved?.mode;
    },
    get selfhost(): SelfHostAdapter | undefined {
      return resolved?.selfhost;
    },
    appKv: proxyKv('appKv'),
    userKv: proxyKv('userKv'),
    async getSiteConfig(): Promise<SiteConfig | null> {
      const backend = await resolveBackend();
      if (backend.mode === 'selfhost') {
        if (initialConfig && !initialConfigConsumed) {
          initialConfigConsumed = true;
          return initialConfig;
        }
        return backend.selfhost.fetchSiteConfig();
      }
      return createDefaultSiteConfig('moengine');
    },
    async getAuthState(): Promise<MoeAuthState> {
      const backend = await resolveBackend();
      const auth = await backend.adapter.getAuthState();
      return auth.backendMode ? auth : { ...auth, backendMode: backend.mode };
    },
    async logout(): Promise<void> {
      const backend = await resolveBackend();
      if (backend.selfhost) {
        await backend.selfhost.logout();
      }
    },
  };
}
