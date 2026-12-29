import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAutoAdapter, createDefaultSiteConfig } from '../src/lib/adapter';
import { BUILTIN_LANGUAGE_PROFILES } from '../src/lib/languages';
import type { MoeAdapter } from '../src/lib/moe-client';
import { encodeKey, SelfHostAdapter } from '../src/lib/selfhost-client';
import type {
  InviteRecord,
  JobRecord,
  SiteConfig,
  SourceRecord,
  StudioSettings,
  StudioUserRecord,
  YouTubeInspectResult,
} from '../src/lib/types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const SAMPLE_CONFIG: SiteConfig = {
  mode: 'selfhost',
  siteTitle: 'Lingua Lab',
  siteSubtitle: 'MULTILINGUAL JOURNAL',
  defaultTargetLang: 'ja',
  defaultNativeLang: 'en',
  defaultLevel: 'N3-N2',
  publicRead: true,
  needsSetup: false,
  allowRegistration: true,
  hasLlmConfigured: true,
  hasAsrConfigured: false,
  profiles: BUILTIN_LANGUAGE_PROFILES,
};

const SAMPLE_JOB: JobRecord = {
  id: 'job-1',
  kind: 'import_youtube',
  status: 'queued',
  progressMessage: 'Queued',
  targetLang: 'ja',
  nativeLang: 'en',
  lessonIds: [],
  error: null,
  createdAt: '2026-12-27T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
};

const SAMPLE_SOURCE: SourceRecord = {
  id: 'src-1',
  kind: 'youtube_channel',
  name: 'DW Deutsch',
  url: 'https://youtube.com/@dw',
  targetLang: 'de',
  nativeLang: 'zh-CN',
  level: 'B1-B2',
  maxDurationSec: 600,
  checkIntervalHours: 24,
  enabled: true,
  lastCheckedAt: null,
  lastError: null,
  createdAt: '2026-12-27T10:00:00.000Z',
};

const SAMPLE_SETTINGS: StudioSettings = {
  siteTitle: 'Lingua Lab',
  siteSubtitle: 'MULTILINGUAL JOURNAL',
  defaultTargetLang: 'ja',
  defaultNativeLang: 'en',
  defaultLevel: 'N3-N2',
  publicRead: true,
  allowRegistration: true,
  llmProvider: 'openai',
  llmBaseUrl: 'https://api.openai.com/v1',
  llmModel: '',
  llmApiKeyMasked: 'sk-***1234',
  hasLlmApiKey: true,
  asrProvider: 'none',
  asrBaseUrl: '',
  asrModel: '',
  asrApiKeyMasked: '',
  hasAsrApiKey: false,
  ytdlpProxy: '',
  hasCookies: false,
};

const SAMPLE_INVITE: InviteRecord = {
  code: 'INV-123',
  maxUses: 5,
  uses: 0,
  expiresAt: null,
  revoked: false,
  note: 'Friends',
  createdAt: '2026-12-27T10:00:00.000Z',
};

const SAMPLE_USER: StudioUserRecord = {
  id: 1,
  username: 'owner',
  role: 'owner',
  createdAt: '2026-12-27T10:00:00.000Z',
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('encodeKey', () => {
  it('preserves slash segments while safely encoding special path characters', () => {
    expect(encodeKey('content/index')).toBe('content/index');
    expect(encodeKey('/content/lesson/EP 01#a?b=1%2')).toBe('content/lesson/EP%2001%23a%3Fb%3D1%252');
  });
});

describe('SelfHostAdapter auth endpoints', () => {
  it('fetches config, profiles and authenticated auth state with return_to login URL', async () => {
    vi.stubGlobal('window', { location: { pathname: '/listening', search: '?id=JA-01', hash: '#s2' } });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(SAMPLE_CONFIG))
      .mockResolvedValueOnce(jsonResponse({ profiles: BUILTIN_LANGUAGE_PROFILES }))
      .mockResolvedValueOnce(jsonResponse({
        user: { id: 7, username: 'alice', role: 'owner' },
        role: 'owner',
        needsSetup: false,
        publicRead: true,
      }));

    const client = new SelfHostAdapter({ baseUrl: 'https://lab.example/', fetchImpl });
    expect(client.mode).toBe('selfhost');
    expect(client.selfhost).toBe(client);

    await expect(client.fetchSiteConfig()).resolves.toEqual(SAMPLE_CONFIG);
    await expect(client.fetchProfiles()).resolves.toEqual({ profiles: BUILTIN_LANGUAGE_PROFILES });
    await expect(client.getAuthState()).resolves.toEqual({
      backendMode: 'selfhost',
      needsSetup: false,
      publicRead: true,
      authStatus: 'authenticated',
      checked: true,
      role: 'owner',
      canWrite: true,
      userId: 7,
      username: 'alice',
      loginUrl: '/login?return_to=%2Flistening%3Fid%3DJA-01%23s2',
    });

    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.credentials])).toEqual([
      ['https://lab.example/api/config', 'same-origin'],
      ['https://lab.example/api/profiles', 'same-origin'],
      ['https://lab.example/api/auth/me', 'same-origin'],
    ]);
  });

  it('builds setup loginUrl when needsSetup is true and reports unavailable on auth failure', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({
        user: null,
        role: 'guest',
        needsSetup: true,
        publicRead: false,
      }))
      .mockRejectedValueOnce(new TypeError('network down'));

    const client = new SelfHostAdapter({ fetchImpl });
    await expect(client.getAuthState()).resolves.toMatchObject({
      backendMode: 'selfhost',
      needsSetup: true,
      publicRead: false,
      authStatus: 'guest',
      checked: true,
      role: 'guest',
      canWrite: false,
      userId: null,
      username: null,
      loginUrl: '/login?mode=setup',
    });

    await expect(client.getAuthState()).resolves.toMatchObject({
      backendMode: 'selfhost',
      authStatus: 'unknown',
      checked: true,
      unavailable: true,
      role: 'guest',
      canWrite: false,
      loginUrl: '/login',
    });
  });

  it('calls setup, login, register and logout with expected payloads', async () => {
    const user = { id: 1, username: 'owner', role: 'owner' as const };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ user }, 201))
      .mockResolvedValueOnce(jsonResponse({ user }, 200))
      .mockResolvedValueOnce(jsonResponse({ user: { id: 2, username: 'bob', role: 'member' } }, 201))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200));

    const client = new SelfHostAdapter({ fetchImpl });

    await expect(client.setup({
      username: 'owner',
      password: 'secret',
      setupToken: 'first-run-token',
      siteTitle: 'My Lab',
      defaultTargetLang: 'ja',
      defaultNativeLang: 'en',
    })).resolves.toEqual({ user });
    await expect(client.login('owner', 'secret')).resolves.toEqual({ user });
    await expect(client.register({ username: 'bob', password: 'pw', inviteCode: 'INV-123' }))
      .resolves.toEqual({ user: { id: 2, username: 'bob', role: 'member' } });
    await expect(client.logout()).resolves.toEqual({ ok: true });

    expect(fetchImpl.mock.calls[0]).toEqual([
      '/api/auth/setup',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({
          username: 'owner',
          password: 'secret',
          setupToken: 'first-run-token',
          siteTitle: 'My Lab',
          defaultTargetLang: 'ja',
          defaultNativeLang: 'en',
        }),
      }),
    ]);
    expect(fetchImpl.mock.calls[1][0]).toBe('/api/auth/login');
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({
      username: 'owner',
      password: 'secret',
    });
    expect(fetchImpl.mock.calls[2][0]).toBe('/api/auth/register');
    expect(fetchImpl.mock.calls[3]).toEqual([
      '/api/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    ]);
  });
});

describe('SelfHostAdapter KV scopes', () => {
  it('rejects every anonymous user KV operation locally and pins the authenticated user for each method', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
    const client = new SelfHostAdapter({ fetchImpl });
    const key = 'state/progress';
    const operations = [
      () => client.userKv.getEntry(key), () => client.userKv.set(key, {}), () => client.userKv.delete(key),
    ];
    for (const operation of operations) await expect(operation()).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).not.toHaveBeenCalled();

    fetchImpl.mockResolvedValueOnce(jsonResponse({ user: SAMPLE_USER }));
    await client.login('owner', 'password');
    for (const operation of operations) await operation();
    for (const [, init] of fetchImpl.mock.calls.slice(1)) {
      expect(new Headers(init?.headers).get('X-Expected-User-Id')).toBe('1');
    }
    await client.logout();
    await expect(client.userKv.getEntry(key)).rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledTimes(5);

    fetchImpl.mockResolvedValueOnce(jsonResponse({ user: SAMPLE_USER }));
    await client.setup({ setupToken: 'token', username: 'owner', password: 'password' });
    await client.userKv.getEntry(key);
    expect(new Headers(fetchImpl.mock.lastCall?.[1]?.headers).get('X-Expected-User-Id')).toBe('1');
    fetchImpl.mockResolvedValueOnce(jsonResponse({ user: { ...SAMPLE_USER, id: 2 } }));
    await client.register({ username: 'member', password: 'password' });
    await client.userKv.getEntry(key);
    expect(new Headers(fetchImpl.mock.lastCall?.[1]?.headers).get('X-Expected-User-Id')).toBe('2');
    fetchImpl.mockResolvedValueOnce(jsonResponse({ user: null }));
    await client.getAuthState();
    await expect(client.userKv.delete(key)).rejects.toMatchObject({ status: 401 });
  });

  it('decodes FastAPI details without echoing input values in errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ detail: 'invalid_setup_token', error: 'other' }, 403))
      .mockResolvedValueOnce(jsonResponse({
        detail: [{ loc: ['body', 'password'], msg: 'Too short', input: 'sensitive' }], message: 'other',
      }, 422));
    const client = new SelfHostAdapter({ fetchImpl });
    await expect(client.login('a', 'b')).rejects.toMatchObject({ status: 403, message: 'invalid_setup_token' });
    const error = await client.login('a', 'b').catch(err => err);
    expect(error).toMatchObject({ status: 422, message: 'body.password: Too short' });
    expect(JSON.stringify(error)).not.toContain('sensitive');
  });

  it('handles 200, 404, 401, 412, delete and network errors across appKv and userKv', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ user: SAMPLE_USER }))
      .mockResolvedValueOnce(jsonResponse({
        key: 'content/index',
        value: { schemaVersion: 2, lessons: [] },
        version: 'v1',
        updated_at: '2026-12-27T10:00:00.000Z',
      }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Not found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ error: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse({
        key: 'state/vocab',
        version: 'v2',
        updated_at: '2026-12-27T10:01:00.000Z',
      }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Version mismatch', code: 'version_conflict' }, 412))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ error: 'Conflict' }, 412))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const client = new SelfHostAdapter({ fetchImpl });

    await client.getAuthState();
    fetchImpl.mockClear();

    await expect(client.appKv.getEntry('content/index')).resolves.toEqual({
      key: 'content/index',
      value: { schemaVersion: 2, lessons: [] },
      version: 'v1',
      updated_at: '2026-12-27T10:00:00.000Z',
    });
    await expect(client.appKv.getEntry('content/lesson/missing#1')).resolves.toBeNull();
    await expect(client.userKv.getEntry('state/vocab')).rejects.toMatchObject({
      status: 401,
      message: 'Unauthorized',
    });

    await expect(client.userKv.set('state/vocab', { items: {} }, { ifVersion: 'v1' })).resolves.toEqual({
      key: 'state/vocab',
      version: 'v2',
      updated_at: '2026-12-27T10:01:00.000Z',
    });
    await expect(client.userKv.set('state/vocab', { items: {} }, { onlyIfAbsent: true })).rejects.toMatchObject({
      status: 412,
      code: 'version_conflict',
    });

    await expect(client.userKv.delete('state/vocab', { ifVersion: 'v2' })).resolves.toEqual({ ok: true });
    await expect(client.userKv.delete('state/vocab', { ifVersion: 'v1' })).rejects.toMatchObject({ status: 412 });
    await expect(client.appKv.getEntry('content/index')).rejects.toMatchObject({
      status: 0,
      code: 'selfhost_unavailable',
    });

    expect(fetchImpl.mock.calls[1][0]).toBe('/api/kv/app/content/lesson/missing%231');
    expect(fetchImpl.mock.calls[3]).toEqual([
      '/api/kv/user/state/vocab',
      expect.objectContaining({
        method: 'PUT',
        credentials: 'same-origin',
        body: JSON.stringify({ value: { items: {} }, ifVersion: 'v1' }),
      }),
    ]);
    expect(fetchImpl.mock.calls[4][1]?.body).toBe(JSON.stringify({ value: { items: {} }, onlyIfAbsent: true }));
    expect(fetchImpl.mock.calls[5][0]).toBe('/api/kv/user/state/vocab?ifVersion=v2');
    expect(fetchImpl.mock.calls[5][1]?.method).toBe('DELETE');
  });
});

describe('SelfHostAdapter studio endpoints', () => {
  it.each(['openai', 'anthropic', 'gemini', 'codex', 'claude'] as const)(
    'passes %s and explicit empty models through a versioned settings PUT', async llmProvider => {
      const settings = { ...SAMPLE_SETTINGS, settingsVersion: 5, llmProvider };
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ settings }));
      const { studio } = new SelfHostAdapter({ fetchImpl });
      const update = { expectedVersion: 4, llmProvider, llmModel: '', asrModel: '' };
      await expect(studio.updateSettings(update)).resolves.toEqual({ settings });
      expect(fetchImpl).toHaveBeenCalledWith('/api/studio/settings', expect.objectContaining({
        method: 'PUT', body: JSON.stringify(update),
      }));
    },
  );

  it('opts into setup examples and returns the seeded lesson IDs', async () => {
    const seededExamples = ['ja-r1', 'ja-l1'];
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ user: SAMPLE_USER, seededExamples }, 201));
    const client = new SelfHostAdapter({ fetchImpl });
    const payload = {
      setupToken: 'token', username: 'owner', password: 'password', defaultTargetLang: 'ja', seedExamples: true,
    };
    const result = await client.setup(payload);
    expect(result.seededExamples).toEqual(seededExamples);
    expect(fetchImpl).toHaveBeenCalledWith('/api/auth/setup', expect.objectContaining({
      method: 'POST', body: JSON.stringify(payload),
    }));
  });

  it('posts inspection data and retries encoded job IDs without a body', async () => {
    const inspection: YouTubeInspectResult = {
      videoId: 'abc', channel: 'Channel', title: 'Lesson', durationSec: null,
      captionStatus: 'none', matchedCaptionLang: null, availableCaptionLangs: ['de'],
      hasAsrConfigured: false, recommendedMode: 'manual_subtitles', warning: null,
    };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ inspection }))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ detail: 'audio_file_expired' }, 409));
    const { studio } = new SelfHostAdapter({ fetchImpl });
    const payload = { url: 'https://youtu.be/abc', targetLang: 'ja' };
    await expect(studio.inspectYouTube(payload)).resolves.toEqual({ inspection });
    await expect(studio.retryJob('a/b?#')).resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.retryJob('audio')).rejects.toMatchObject({ status: 409, message: 'audio_file_expired' });
    expect(fetchImpl.mock.calls[0][0]).toBe('/api/studio/import/youtube/inspect');
    expect(fetchImpl.mock.calls[0][1]?.body).toBe(JSON.stringify(payload));
    expect(fetchImpl.mock.calls[1][0]).toBe('/api/studio/jobs/a%2Fb%3F%23/retry');
    expect(fetchImpl.mock.calls[1][1]?.body).toBeUndefined();
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('X-LinguaLab-Request')).toBe('1');
    }
  });

  it('calls every studio import, job, lesson, example, source, settings, cookie, profile, invite and user endpoint', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ jobs: [SAMPLE_JOB] }))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, seeded: ['de', 'ja'] }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ sources: [SAMPLE_SOURCE] }))
      .mockResolvedValueOnce(jsonResponse({ source: SAMPLE_SOURCE }, 201))
      .mockResolvedValueOnce(jsonResponse({ source: { ...SAMPLE_SOURCE, enabled: false } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ job: SAMPLE_JOB }, 202))
      .mockResolvedValueOnce(jsonResponse({ settings: SAMPLE_SETTINGS }))
      .mockResolvedValueOnce(jsonResponse({ settings: { ...SAMPLE_SETTINGS, siteTitle: 'Updated' } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, hasCookies: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, hasCookies: false }))
      .mockResolvedValueOnce(jsonResponse({ profile: BUILTIN_LANGUAGE_PROFILES[0] }, 201))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ invites: [SAMPLE_INVITE] }))
      .mockResolvedValueOnce(jsonResponse({ invite: SAMPLE_INVITE }, 201))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ users: [SAMPLE_USER] }));

    const { studio } = new SelfHostAdapter({ fetchImpl });

    await expect(studio.importYouTube({ url: 'https://youtu.be/abc', targetLang: 'ja', nativeLang: 'en' }))
      .resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.importWeb({ url: 'https://example.com/article', targetLang: 'fr', nativeLang: 'en' }))
      .resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.importText({ text: 'Bonjour le monde', targetLang: 'fr', nativeLang: 'en' }))
      .resolves.toEqual({ job: SAMPLE_JOB });

    const audioBlob = new Blob(['fake-audio'], { type: 'audio/mpeg' });
    await expect(studio.importAudio({
      file: audioBlob,
      filename: 'clip.mp3',
      title: 'Clip 1',
      sourceName: 'Radio',
      targetLang: 'fr',
      nativeLang: 'en',
      level: 'B1',
      subtitle: '1\n00:00:00,000 --> 00:00:02,000\nBonjour',
    })).resolves.toEqual({ job: SAMPLE_JOB });

    await expect(studio.importPodcast({ feedUrl: 'https://example.com/feed.xml', targetLang: 'fr', nativeLang: 'en' }))
      .resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.listJobs()).resolves.toEqual({ jobs: [SAMPLE_JOB] });
    await expect(studio.getJob('job-1')).resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.deleteLesson('JA-01')).resolves.toEqual({ ok: true });
    await expect(studio.seedExamples({ languages: ['de', 'ja'] })).resolves.toEqual({ ok: true, seeded: ['de', 'ja'] });
    await expect(studio.clearExamples()).resolves.toEqual({ ok: true });
    await expect(studio.listSources()).resolves.toEqual({ sources: [SAMPLE_SOURCE] });
    await expect(studio.createSource({
      kind: 'youtube_channel',
      name: 'DW Deutsch',
      url: 'https://youtube.com/@dw',
      targetLang: 'de',
      nativeLang: 'zh-CN',
    })).resolves.toEqual({ source: SAMPLE_SOURCE });
    await expect(studio.updateSource('src-1', { enabled: false }))
      .resolves.toEqual({ source: { ...SAMPLE_SOURCE, enabled: false } });
    await expect(studio.deleteSource('src-1')).resolves.toEqual({ ok: true });
    await expect(studio.runSource('src-1')).resolves.toEqual({ job: SAMPLE_JOB });
    await expect(studio.getSettings()).resolves.toEqual({ settings: SAMPLE_SETTINGS });
    await expect(studio.updateSettings({ siteTitle: 'Updated', llmApiKey: 'sk-new' }))
      .resolves.toEqual({ settings: { ...SAMPLE_SETTINGS, siteTitle: 'Updated' } });
    await expect(studio.uploadCookies('# Netscape HTTP Cookie File')).resolves.toEqual({ ok: true, hasCookies: true });
    await expect(studio.deleteCookies()).resolves.toEqual({ ok: true, hasCookies: false });
    await expect(studio.saveProfile(BUILTIN_LANGUAGE_PROFILES[0]))
      .resolves.toEqual({ profile: BUILTIN_LANGUAGE_PROFILES[0] });
    await expect(studio.deleteProfile('ko')).resolves.toEqual({ ok: true });
    await expect(studio.listInvites()).resolves.toEqual({ invites: [SAMPLE_INVITE] });
    await expect(studio.createInvite({ maxUses: 5, note: 'Friends' })).resolves.toEqual({ invite: SAMPLE_INVITE });
    await expect(studio.deleteInvite('INV-123')).resolves.toEqual({ ok: true });
    await expect(studio.listUsers()).resolves.toEqual({ users: [SAMPLE_USER] });

    for (const [, init] of fetchImpl.mock.calls) {
      if (init?.method !== 'GET') expect(new Headers(init?.headers).get('X-LinguaLab-Request')).toBe('1');
    }
    // Verify FormData upload does not manually force JSON Content-Type
    const audioCall = fetchImpl.mock.calls[3];
    expect(audioCall[0]).toBe('/api/studio/import/audio');
    expect(audioCall[1]?.method).toBe('POST');
    expect(audioCall[1]?.body).toBeInstanceOf(FormData);
    expect((audioCall[1]?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    const form = audioCall[1]?.body as FormData;
    expect(form.get('title')).toBe('Clip 1');
    expect(form.get('sourceName')).toBe('Radio');
    expect(form.get('targetLang')).toBe('fr');
    expect(form.get('nativeLang')).toBe('en');

    // Verify route + method summary across all 25 calls
    expect(fetchImpl.mock.calls.map(([url, init]) => `${init?.method} ${url}`)).toEqual([
      'POST /api/studio/import/youtube',
      'POST /api/studio/import/web',
      'POST /api/studio/import/text',
      'POST /api/studio/import/audio',
      'POST /api/studio/import/podcast',
      'GET /api/studio/jobs',
      'GET /api/studio/jobs/job-1',
      'DELETE /api/studio/lessons/JA-01',
      'POST /api/studio/examples/seed',
      'POST /api/studio/examples/clear',
      'GET /api/studio/sources',
      'POST /api/studio/sources',
      'PATCH /api/studio/sources/src-1',
      'DELETE /api/studio/sources/src-1',
      'POST /api/studio/sources/src-1/run',
      'GET /api/studio/settings',
      'PUT /api/studio/settings',
      'POST /api/studio/cookies',
      'DELETE /api/studio/cookies',
      'POST /api/studio/profiles',
      'DELETE /api/studio/profiles/ko',
      'GET /api/studio/invites',
      'POST /api/studio/invites',
      'DELETE /api/studio/invites/INV-123',
      'GET /api/studio/users',
    ]);
  });
});

describe('createAutoAdapter', () => {
  function mockMoeAdapter(): MoeAdapter & {
    getAuthState: ReturnType<typeof vi.fn>;
    appKv: { getEntry: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
    userKv: { getEntry: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
  } {
    return {
      getAuthState: vi.fn(async () => ({
        authStatus: 'guest' as const,
        checked: true,
        role: 'guest' as const,
        canWrite: false,
        userId: null,
        username: null,
        loginUrl: '/_moe/auth/login',
      })),
      appKv: { getEntry: vi.fn(async () => null), set: vi.fn(), delete: vi.fn() },
      userKv: { getEntry: vi.fn(async () => null), set: vi.fn(), delete: vi.fn() },
    };
  }

  it('probes /api/config once, locks to selfhost, and never flips to MoEngine on later errors', async () => {
    const moeAdapter = mockMoeAdapter();
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse(SAMPLE_CONFIG))
      .mockResolvedValueOnce(jsonResponse({
        user: { id: 1, username: 'owner', role: 'owner' },
        role: 'owner',
        needsSetup: false,
        publicRead: true,
      }))
      .mockRejectedValueOnce(new Error('server rebooting'))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ...SAMPLE_CONFIG, siteTitle: 'Refreshed' }));

    const adapter = createAutoAdapter({ fetchImpl, moeAdapter });
    const [config, auth] = await Promise.all([
      adapter.getSiteConfig!(),
      adapter.getAuthState(),
    ]);

    expect(config).toEqual(SAMPLE_CONFIG);
    expect(auth).toMatchObject({ backendMode: 'selfhost', role: 'owner', canWrite: true });
    expect(adapter.mode).toBe('selfhost');
    expect(adapter.selfhost).toBeInstanceOf(SelfHostAdapter);

    // Subsequent KV error stays on selfhost and NEVER calls moeAdapter
    await expect(adapter.appKv.getEntry('content/index')).rejects.toMatchObject({
      status: 0,
      code: 'selfhost_unavailable',
    });
    await adapter.logout!();
    // Subsequent getSiteConfig fetches live config rather than stale initial probe
    await expect(adapter.getSiteConfig!()).resolves.toMatchObject({ siteTitle: 'Refreshed' });

    expect(moeAdapter.getAuthState).not.toHaveBeenCalled();
    expect(moeAdapter.appKv.getEntry).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/config',
      '/api/auth/me',
      '/api/kv/app/content/index',
      '/api/auth/logout',
      '/api/config',
    ]);
  });

  it.each([503, 502, 504, 0])('retries config discovery after transient failure %i', async status => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        if (!status) throw new TypeError('offline');
        return jsonResponse({}, status);
      })
      .mockResolvedValueOnce(jsonResponse(SAMPLE_CONFIG));
    const adapter = createAutoAdapter({ fetchImpl, moeAdapter: mockMoeAdapter() });
    await expect(adapter.getSiteConfig!()).resolves.toMatchObject({ mode: 'moengine' });
    expect(adapter.mode).toBeUndefined();
    await expect(adapter.getSiteConfig!()).resolves.toEqual(SAMPLE_CONFIG);
    expect(adapter.mode).toBe('selfhost');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['404 response', async () => jsonResponse({ error: 'not found' }, 404)],
    ['non-selfhost payload', async () => jsonResponse({ mode: 'other' }, 200)],
    ['HTML fallback response', async () => new Response('<html></html>', { status: 200 })],
  ])('falls back cleanly to MoEngine on %s and caches the decision', async (_label, responder) => {
    const moeAdapter = mockMoeAdapter();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(responder);

    const adapter = createAutoAdapter({ fetchImpl, moeAdapter });
    const config = await adapter.getSiteConfig!();
    const auth = await adapter.getAuthState();
    await adapter.appKv.getEntry('content/index');
    await adapter.logout!();

    expect(config).toEqual(createDefaultSiteConfig('moengine'));
    expect(adapter.mode).toBe('moengine');
    expect(adapter.selfhost).toBeUndefined();
    expect(auth).toMatchObject({ backendMode: 'moengine', authStatus: 'guest' });
    expect(moeAdapter.getAuthState).toHaveBeenCalledOnce();
    expect(moeAdapter.appKv.getEntry).toHaveBeenCalledExactlyOnceWith('content/index');
    // Only probed /api/config once
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
