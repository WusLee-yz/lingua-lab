// ============================================================================
// MoEngine Browser SDK Adapter (/_moe/client.mjs)
// Zero custom backend: MoEngine native auth, shared app KV and private user KV.
// ============================================================================

import type { MoeAuthState, MoeRole } from './types';

export interface MoeKvEntry<T = unknown> {
  key: string;
  value: T;
  version: string | number;
  updated_at: string;
}

export interface MoeKvSetResult {
  key: string;
  version: string | number;
  updated_at: string;
}

export interface MoeErrorLike extends Error {
  status?: number;
  code?: string;
  body?: unknown;
}

export interface MoeKvScopeClient {
  getEntry<T = unknown>(key: string, onPrivateRead?: () => void): Promise<MoeKvEntry<T> | null>;
  set<T = unknown>(
    key: string,
    value: T,
    opts?: { ifVersion?: string; onlyIfAbsent?: boolean },
  ): Promise<MoeKvSetResult>;
  delete(key: string, opts?: { ifVersion?: string }): Promise<unknown>;
}

export interface MoeAdapter {
  getAuthState(): Promise<MoeAuthState>;
  appKv: MoeKvScopeClient;
  userKv: MoeKvScopeClient;
}

interface RawMoeModule {
  default?: { createClient: (opts?: Record<string, unknown>) => RawMoeClient };
  createClient?: (opts?: Record<string, unknown>) => RawMoeClient;
}

interface RawMoeUser {
  id: number;
  username: string;
}

interface RawMoeClient {
  me(): Promise<{ user: RawMoeUser | null; role: MoeRole }>;
  kv(scope: 'app' | 'user'): MoeKvScopeClient;
}

let cachedClientPromise: Promise<RawMoeClient | null> | null = null;

async function loadMoeClient(): Promise<RawMoeClient | null> {
  if (typeof window === 'undefined') return null;
  if (!cachedClientPromise) {
    cachedClientPromise = (async () => {
      try {
        const sdkPath = '/_moe/client.mjs';
        const mod = (await import(/* @vite-ignore */ sdkPath)) as RawMoeModule;
        const factory = mod.createClient ?? mod.default?.createClient;
        if (!factory) return null;
        return factory();
      } catch {
        // Running under plain `astro dev` without `moe dev` proxy
        return null;
      }
    })();
  }
  const client = await cachedClientPromise;
  if (!client) cachedClientPromise = null;
  return client;
}

export function buildLoginUrl(): string {
  if (typeof window === 'undefined') return '/_moe/auth/login';
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/_moe/auth/login?return_to=${encodeURIComponent(returnTo || '/')}`;
}

export function createBrowserMoeAdapter(): MoeAdapter {
  let session: { user: RawMoeUser; check: ReturnType<RawMoeClient['me']> | null } | null = null;
  const sameUser = (a: RawMoeUser, b: RawMoeUser) => a.id != null
    ? a.id === b.id
    : b.id == null && !!a.username && a.username === b.username;

  const getScope = async (scope: 'app' | 'user') => {
    const expected = session;
    const client = await loadMoeClient();
    if (!client) {
      const err = new Error('MoEngine KV 不可用（离线或本地预览）') as MoeErrorLike;
      err.status = 0;
      err.code = 'moe_unavailable';
      throw err;
    }
    // Another tab can change the browser session while edits are queued.
    // Share a single identity check across concurrent keys, never cache it.
    if (scope === 'user' && expected) {
      expected.check ??= client.me().finally(() => { expected.check = null; });
      const { user } = await expected.check;
      if (session !== expected || !user || !sameUser(expected.user, user)) {
        throw Object.assign(new Error('登录状态已变更'), { status: 401 });
      }
    }
    return client.kv(scope);
  };

  const scopeClient = (scope: 'app' | 'user'): MoeKvScopeClient => ({
    async getEntry<T = unknown>(key: string) {
      return (await getScope(scope)).getEntry<T>(key);
    },
    async set(key, value, opts) {
      return (await getScope(scope)).set(key, value, opts);
    },
    async delete(key, opts) {
      return (await getScope(scope)).delete(key, opts);
    },
  });

  return {
    appKv: scopeClient('app'),
    userKv: scopeClient('user'),

    async getAuthState(): Promise<MoeAuthState> {
      const loginUrl = buildLoginUrl();
      const unavailable: MoeAuthState = {
        authStatus: 'unknown',
        checked: true, unavailable: true, role: 'guest', canWrite: false, userId: null, username: null, loginUrl,
      };
      const client = await loadMoeClient();
      if (!client) {
        session = null;
        return unavailable;
      }
      try {
        const res = await client.me();
        if (!res.user) session = null;
        else if (!session || !sameUser(session.user, res.user)) {
          session = { user: { ...res.user }, check: null };
        }
        const canWrite = Boolean(res.user);
        return {
          authStatus: canWrite ? 'authenticated' : 'guest',
          checked: true,
          role: res.role ?? 'guest',
          canWrite,
          userId: res.user?.id ?? null,
          username: res.user?.username ?? null,
          loginUrl,
        };
      } catch {
        session = null;
        return unavailable;
      }
    },
  };
}
