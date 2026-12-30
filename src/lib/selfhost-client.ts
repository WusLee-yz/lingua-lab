// ============================================================================
// Self-Hosted Backend HTTP Client (SelfHostAdapter)
// Implements MoeAdapter + Auth + Studio APIs against /api/* endpoints.
// ============================================================================

import type { MoeAdapter, MoeErrorLike, MoeKvEntry, MoeKvScopeClient, MoeKvSetResult } from './moe-client';
import type {
  InviteRecord,
  JobRecord,
  LanguageProfile,
  MoeAuthState,
  SiteConfig,
  SourceRecord,
  StudioSettings,
  StudioSettingsUpdate,
  StudioUserRecord,
  YouTubeInspectResult,
} from './types';

export interface SelfHostUser {
  id: number;
  username: string;
  role: 'owner' | 'member';
}

export interface SelfHostAuthMeResponse {
  user: SelfHostUser | null;
  role: 'owner' | 'member' | 'guest';
  needsSetup: boolean;
  setupRequiresToken?: boolean;
  publicRead: boolean;
}

export interface SetupPayload {
  setupToken: string;
  username: string;
  password: string;
  siteTitle?: string;
  defaultTargetLang?: string;
  defaultNativeLang?: string;
  seedExamples?: boolean;
}

export interface RegisterPayload {
  username: string;
  password: string;
  inviteCode?: string;
}

interface ImportLanguages {
  targetLang: string;
  nativeLang: string;
  level?: string;
}

export interface ImportYouTubePayload extends ImportLanguages {
  url: string;
  includeReading?: boolean;
  includeListening?: boolean;
  forceAsr?: boolean;
  manualSubtitle?: string;
}

export interface ImportWebPayload extends ImportLanguages {
  url: string;
  title?: string;
  sourceName?: string;
}

export interface ImportTextPayload extends ImportLanguages {
  text: string;
  title?: string;
  sourceName?: string;
  sourceUrl?: string;
  topic?: string;
  kind?: 'short' | 'article';
}

export interface ImportAudioPayload extends ImportLanguages {
  file: Blob | File;
  filename?: string;
  title: string;
  sourceName?: string;
  subtitle?: string;
}

export interface ImportPodcastPayload extends ImportLanguages {
  feedUrl: string;
  episodeUrl?: string;
  episodeGuid?: string;
}

export interface CreateSourcePayload {
  kind: SourceRecord['kind'];
  name: string;
  url: string;
  targetLang: string;
  nativeLang: string;
  level?: string | null;
  maxDurationSec?: number | null;
  checkIntervalHours?: number;
  enabled?: boolean;
}

export type UpdateSourcePayload = Partial<Omit<CreateSourcePayload, 'kind'>>;

export interface CreateInvitePayload {
  maxUses?: number | null;
  expiresInHours?: number | null;
  note?: string | null;
}

export interface SelfHostAdapterOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface SelfHostStudioClient {
  inspectYouTube(payload: { url: string; targetLang: string }): Promise<{ inspection: YouTubeInspectResult }>;
  importYouTube(payload: ImportYouTubePayload): Promise<{ job: JobRecord }>;
  importWeb(payload: ImportWebPayload): Promise<{ job: JobRecord }>;
  importText(payload: ImportTextPayload): Promise<{ job: JobRecord }>;
  importAudio(payload: FormData | ImportAudioPayload): Promise<{ job: JobRecord }>;
  importPodcast(payload: ImportPodcastPayload): Promise<{ job: JobRecord }>;
  listJobs(): Promise<{ jobs: JobRecord[] }>;
  getJob(id: string): Promise<{ job: JobRecord }>;
  retryJob(id: string): Promise<{ job: JobRecord }>;
  deleteLesson(lessonId: string): Promise<{ ok: true }>;
  seedExamples(payload?: { languages?: string[] }): Promise<{ ok: true; seeded: string[] }>;
  clearExamples(): Promise<{ ok: true }>;
  listSources(): Promise<{ sources: SourceRecord[] }>;
  createSource(payload: CreateSourcePayload): Promise<{ source: SourceRecord }>;
  updateSource(id: string, payload: UpdateSourcePayload): Promise<{ source: SourceRecord }>;
  deleteSource(id: string): Promise<{ ok: true }>;
  runSource(id: string): Promise<{ job: JobRecord }>;
  getSettings(): Promise<{ settings: StudioSettings }>;
  updateSettings(payload: StudioSettingsUpdate): Promise<{ settings: StudioSettings }>;
  uploadCookies(input: string | { content: string }): Promise<{ ok: true; hasCookies: boolean }>;
  deleteCookies(): Promise<{ ok: true; hasCookies: boolean }>;
  saveProfile(profile: LanguageProfile): Promise<{ profile: LanguageProfile }>;
  deleteProfile(code: string): Promise<{ ok: true }>;
  listInvites(): Promise<{ invites: InviteRecord[] }>;
  createInvite(payload?: CreateInvitePayload): Promise<{ invite: InviteRecord }>;
  deleteInvite(code: string): Promise<{ ok: true }>;
  listUsers(): Promise<{ users: StudioUserRecord[] }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Preserve `/` hierarchy segments while safely encoding each path segment. */
export function encodeKey(key: string): string {
  return key.replace(/^\/+/, '').split('/').map(segment => encodeURIComponent(segment)).join('/');
}

export function buildSelfHostLoginUrl(needsSetup = false): string {
  if (needsSetup) return '/login?mode=setup';
  if (typeof window === 'undefined') return '/login';
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  return `/login?return_to=${encodeURIComponent(returnTo || '/')}`;
}

function createUnavailableError(cause?: unknown): MoeErrorLike {
  const message = cause instanceof Error && cause.message
    ? cause.message
    : 'Self-hosted backend unavailable';
  const err = new Error(message) as MoeErrorLike;
  err.status = 0;
  err.code = 'selfhost_unavailable';
  return err;
}

async function readResponseBody(res: Response): Promise<unknown> {
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (typeof res.json === 'function') {
    try {
      return await res.json();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function buildAudioFormData(payload: FormData | ImportAudioPayload): FormData {
  if (payload instanceof FormData) return payload;
  const form = new FormData();
  if (payload.filename) {
    form.append('file', payload.file, payload.filename);
  } else {
    form.append('file', payload.file);
  }
  form.append('title', payload.title);
  form.append('targetLang', payload.targetLang);
  form.append('nativeLang', payload.nativeLang);
  if (payload.sourceName !== undefined) form.append('sourceName', payload.sourceName);
  if (payload.level !== undefined) form.append('level', payload.level);
  if (payload.subtitle !== undefined) form.append('subtitle', payload.subtitle);
  return form;
}

function errorDetail(body: unknown): string | undefined {
  if (!isRecord(body)) return;
  if (typeof body.detail === 'string' && body.detail) return body.detail;
  if (Array.isArray(body.detail)) {
    const messages = body.detail.filter(isRecord).map(({ loc, msg }) => {
      if (typeof msg !== 'string' || !msg) return '';
      const field = Array.isArray(loc)
        ? loc.filter(part => typeof part === 'string' || typeof part === 'number').join('.')
        : '';
      return field ? `${field}: ${msg}` : msg;
    }).filter(Boolean);
    if (messages.length) return messages.join('\n');
  }
  if (typeof body.error === 'string' && body.error) return body.error;
  if (typeof body.message === 'string') return body.message;
}

export class SelfHostAdapter implements MoeAdapter {
  readonly mode = 'selfhost' as const;
  readonly appKv: MoeKvScopeClient;
  readonly userKv: MoeKvScopeClient;
  readonly studio: SelfHostStudioClient;

  private readonly baseUrl: string;
  private readonly fetchImpl?: typeof fetch;
  private expectedUserId: number | null = null;
  private authRevision = 0;

  // Check the store's queue owner synchronously, before using the live client.
  userKvFor(userId: number | null): MoeKvScopeClient {
    if (userId == null || userId !== this.expectedUserId) {
      throw Object.assign(new Error('session_user_mismatch'), { status: 401 });
    }
    return this.userKv;
  }

  constructor(opts: SelfHostAdapterOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl;
    this.appKv = this.createKvScope('app');
    this.userKv = this.createKvScope('user');
    this.studio = this.createStudioClient();
  }

  get selfhost(): SelfHostAdapter {
    return this;
  }

  private async request<T>(
    path: string,
    init?: { method?: string; json?: unknown; body?: BodyInit; allow404?: boolean; onPrivateRead?: () => void },
  ): Promise<T> {
    const method = init?.method ?? 'GET';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) headers['X-LinguaLab-Request'] = '1';
    if (path.startsWith('/api/kv/user/')) {
      if (this.expectedUserId == null) throw Object.assign(new Error('Unauthorized'), { status: 401 });
      headers['X-Expected-User-Id'] = String(this.expectedUserId);
    }
    const fetchFn = this.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw createUnavailableError();
    }

    let body = init?.body;
    if (init?.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.json);
    }

    let res: Response;
    try {
      res = await fetchFn(`${this.baseUrl}${path}`, {
        method,
        credentials: 'same-origin',
        headers,
        ...(body !== undefined ? { body } : {}),
      });
    } catch (error) {
      throw createUnavailableError(error);
    }

    if (init?.onPrivateRead && res.headers?.get('X-LinguaLab-Public-Read') === '0') {
      init.onPrivateRead();
    }
    if (init?.allow404 && res.status === 404) {
      return null as T;
    }

    const parsed = await readResponseBody(res);
    if (!res.ok || (path === '/api/config' && res.status !== 200)) {
      const errorMessage = errorDetail(parsed) || `HTTP ${res.status}`;
      const err = new Error(errorMessage) as MoeErrorLike;
      err.status = res.status;
      if (isRecord(parsed) && typeof parsed.code === 'string') {
        err.code = parsed.code;
      }
      // Validation errors may contain the entire submitted body, including secrets.
      if (!isRecord(parsed) || !Array.isArray(parsed.detail)) err.body = parsed;
      throw err;
    }

    return parsed as T;
  }

  private createKvScope(scope: 'app' | 'user'): MoeKvScopeClient {
    return {
      getEntry: <T = unknown>(key: string, onPrivateRead?: () => void): Promise<MoeKvEntry<T> | null> =>
        this.request<MoeKvEntry<T> | null>(`/api/kv/${scope}/${encodeKey(key)}`, {
          method: 'GET',
          allow404: true,
          onPrivateRead: scope === 'app' ? onPrivateRead : undefined,
        }),
      set: <T = unknown>(
        key: string,
        value: T,
        opts?: { ifVersion?: string; onlyIfAbsent?: boolean },
      ): Promise<MoeKvSetResult> => {
        const payload: { value: T; ifVersion?: string; onlyIfAbsent?: boolean } = { value };
        if (opts?.ifVersion !== undefined) payload.ifVersion = opts.ifVersion;
        if (opts?.onlyIfAbsent !== undefined) payload.onlyIfAbsent = opts.onlyIfAbsent;
        return this.request<MoeKvSetResult>(`/api/kv/${scope}/${encodeKey(key)}`, {
          method: 'PUT',
          json: payload,
        });
      },
      delete: (key: string, opts?: { ifVersion?: string }): Promise<{ ok: true }> => {
        const query = opts?.ifVersion !== undefined
          ? `?ifVersion=${encodeURIComponent(opts.ifVersion)}`
          : '';
        return this.request<{ ok: true }>(`/api/kv/${scope}/${encodeKey(key)}${query}`, {
          method: 'DELETE',
        });
      },
    };
  }

  private createStudioClient(): SelfHostStudioClient {
    return {
      inspectYouTube: (payload) =>
        this.request<{ inspection: YouTubeInspectResult }>('/api/studio/import/youtube/inspect', { method: 'POST', json: payload }),
      importYouTube: (payload) =>
        this.request<{ job: JobRecord }>('/api/studio/import/youtube', { method: 'POST', json: payload }),
      importWeb: (payload) =>
        this.request<{ job: JobRecord }>('/api/studio/import/web', { method: 'POST', json: payload }),
      importText: (payload) =>
        this.request<{ job: JobRecord }>('/api/studio/import/text', { method: 'POST', json: payload }),
      importAudio: (payload) =>
        this.request<{ job: JobRecord }>('/api/studio/import/audio', {
          method: 'POST',
          body: buildAudioFormData(payload),
        }),
      importPodcast: (payload) =>
        this.request<{ job: JobRecord }>('/api/studio/import/podcast', { method: 'POST', json: payload }),
      listJobs: () =>
        this.request<{ jobs: JobRecord[] }>('/api/studio/jobs', { method: 'GET' }),
      getJob: (id) =>
        this.request<{ job: JobRecord }>(`/api/studio/jobs/${encodeURIComponent(id)}`, { method: 'GET' }),
      retryJob: (id) =>
        this.request<{ job: JobRecord }>(`/api/studio/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
      deleteLesson: (lessonId) =>
        this.request<{ ok: true }>(`/api/studio/lessons/${encodeURIComponent(lessonId)}`, { method: 'DELETE' }),
      seedExamples: (payload) =>
        this.request<{ ok: true; seeded: string[] }>('/api/studio/examples/seed', {
          method: 'POST',
          json: payload ?? {},
        }),
      clearExamples: () =>
        this.request<{ ok: true }>('/api/studio/examples/clear', { method: 'POST' }),
      listSources: () =>
        this.request<{ sources: SourceRecord[] }>('/api/studio/sources', { method: 'GET' }),
      createSource: (payload) =>
        this.request<{ source: SourceRecord }>('/api/studio/sources', { method: 'POST', json: payload }),
      updateSource: (id, payload) =>
        this.request<{ source: SourceRecord }>(`/api/studio/sources/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          json: payload,
        }),
      deleteSource: (id) =>
        this.request<{ ok: true }>(`/api/studio/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
      runSource: (id) =>
        this.request<{ job: JobRecord }>(`/api/studio/sources/${encodeURIComponent(id)}/run`, { method: 'POST' }),
      getSettings: () =>
        this.request<{ settings: StudioSettings }>('/api/studio/settings', { method: 'GET' }),
      updateSettings: (payload) =>
        this.request<{ settings: StudioSettings }>('/api/studio/settings', { method: 'PUT', json: payload }),
      uploadCookies: (input) =>
        this.request<{ ok: true; hasCookies: boolean }>('/api/studio/cookies', {
          method: 'POST',
          json: typeof input === 'string' ? { content: input } : input,
        }),
      deleteCookies: () =>
        this.request<{ ok: true; hasCookies: boolean }>('/api/studio/cookies', { method: 'DELETE' }),
      saveProfile: (profile) =>
        this.request<{ profile: LanguageProfile }>('/api/studio/profiles', { method: 'POST', json: profile }),
      deleteProfile: (code) =>
        this.request<{ ok: true }>(`/api/studio/profiles/${encodeURIComponent(code)}`, { method: 'DELETE' }),
      listInvites: () =>
        this.request<{ invites: InviteRecord[] }>('/api/studio/invites', { method: 'GET' }),
      createInvite: (payload) =>
        this.request<{ invite: InviteRecord }>('/api/studio/invites', { method: 'POST', json: payload ?? {} }),
      deleteInvite: (code) =>
        this.request<{ ok: true }>(`/api/studio/invites/${encodeURIComponent(code)}`, { method: 'DELETE' }),
      listUsers: () =>
        this.request<{ users: StudioUserRecord[] }>('/api/studio/users', { method: 'GET' }),
    };
  }

  fetchSiteConfig(): Promise<SiteConfig> {
    return this.request<SiteConfig>('/api/config', { method: 'GET' });
  }

  getSiteConfig(): Promise<SiteConfig> {
    return this.fetchSiteConfig();
  }

  fetchProfiles(): Promise<{ profiles: LanguageProfile[] }> {
    return this.request<{ profiles: LanguageProfile[] }>('/api/profiles', { method: 'GET' });
  }

  async getAuthState(): Promise<MoeAuthState> {
    const revision = ++this.authRevision;
    try {
      const res = await this.request<SelfHostAuthMeResponse>('/api/auth/me', { method: 'GET' });
      if (revision === this.authRevision) this.expectedUserId = res.user?.id ?? null;
      const needsSetup = Boolean(res.needsSetup);
      const publicRead = Boolean(res.publicRead);
      const canWrite = Boolean(res.user);
      return {
        backendMode: 'selfhost',
        needsSetup,
        setupRequiresToken: res.setupRequiresToken,
        publicRead,
        authStatus: canWrite ? 'authenticated' : 'guest',
        checked: true,
        role: res.role ?? res.user?.role ?? 'guest',
        canWrite,
        userId: res.user?.id ?? null,
        username: res.user?.username ?? null,
        loginUrl: buildSelfHostLoginUrl(needsSetup),
      };
    } catch {
      if (revision === this.authRevision) this.expectedUserId = null;
      return {
        backendMode: 'selfhost',
        authStatus: 'unknown',
        checked: true,
        unavailable: true,
        role: 'guest',
        canWrite: false,
        userId: null,
        username: null,
        loginUrl: buildSelfHostLoginUrl(false),
      };
    }
  }

  private async signIn(path: string, json: unknown): Promise<{ user: SelfHostUser }> {
    const result = await this.request<{ user: SelfHostUser }>(path, { method: 'POST', json });
    this.authRevision++;
    this.expectedUserId = result.user.id;
    return result;
  }

  setup(payload: SetupPayload): Promise<{ user: SelfHostUser; seededExamples?: string[]; seedWarning?: 'seed_examples_failed' }> {
    return this.signIn('/api/auth/setup', payload);
  }

  login(username: string, password: string): Promise<{ user: SelfHostUser }> {
    return this.signIn('/api/auth/login', { username, password });
  }

  register(payload: RegisterPayload): Promise<{ user: SelfHostUser }> {
    return this.signIn('/api/auth/register', payload);
  }

  async logout(): Promise<{ ok: true }> {
    this.authRevision++;
    this.expectedUserId = null;
    try {
      return await this.request<{ ok: true }>('/api/auth/logout', { method: 'POST' });
    } finally {
      // Invalidate any /me response started while the cookie was being cleared.
      this.authRevision++;
      this.expectedUserId = null;
    }
  }
}

export function createSelfHostAdapter(opts?: SelfHostAdapterOptions): SelfHostAdapter {
  return new SelfHostAdapter(opts);
}
