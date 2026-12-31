import { build } from 'esbuild';
import { compile } from 'svelte/compiler';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultSiteConfig } from '../src/lib/adapter';
import { languageLabel, t, type TranslationKey } from '../src/lib/i18n';
import { BUILTIN_LANGUAGE_PROFILES } from '../src/lib/languages';
import type { SelfHostStudioClient } from '../src/lib/selfhost-client';
import type { LabSnapshot } from '../src/lib/sync-store';
import type {
  DictionaryLinkDef,
  InviteRecord,
  JobRecord,
  LanguageProfile,
  LessonSummary,
  MoeAuthState,
  SiteConfig,
  SourceRecord,
  StudioSettings,
  StudioSettingsUpdate,
  StudioUserRecord,
  YouTubeInspectResult,
} from '../src/lib/types';

type SettingsSectionId = 'site' | 'llm' | 'asr' | 'proxy';

type CompiledModule = {
  render: (component: unknown, options?: { props?: Record<string, unknown> }) => { body: string };
  LoginPage: unknown;
  InvalidToken: unknown;
  MismatchedPasswords: unknown;
  StudioPage: unknown;
  ProfileForm: unknown;
  SettingsDrafts: unknown;
  PresetClicks: unknown;
  ProviderSwitch: unknown;
  getUiLocale: () => string;
  syncUiLocaleToNativeLang: (nativeLang: string) => void;
  consumeInvite: () => string;
  inviteShareUrl: (code: string) => string;
  parseOptionalPositiveNumber: (value: string | number | null | undefined) => number | null;
  providerOrigin: (value: string) => string | null;
  pendingKeyForUrl: (key: string, origin: string | null, url: string) => string;
  changeSettingsTarget: (
    current: Pick<StudioSettings, 'defaultTargetLang' | 'defaultLevel' | 'siteTitle'>,
    nextLang: string, profiles?: readonly LanguageProfile[],
  ) => Pick<StudioSettings, 'defaultTargetLang' | 'defaultLevel' | 'siteTitle'>;
  diffSettings: (saved: StudioSettings, form: StudioSettingsUpdate, profiles?: readonly LanguageProfile[]) => StudioSettingsUpdate;
  diffSettingsSection: (
    section: SettingsSectionId, saved: StudioSettings, form: StudioSettingsUpdate, profiles?: readonly LanguageProfile[],
  ) => StudioSettingsUpdate;
  hasSettingsChanges: (update: StudioSettingsUpdate) => boolean;
  sectionsToSyncAfterServerUpdate: (
    dirtyBefore: readonly SettingsSectionId[], savedSection: SettingsSectionId, conflict: boolean,
  ) => SettingsSectionId[];
  isStudioLlmConfigured: (settings: StudioSettings | null, siteConfig: Pick<SiteConfig, 'hasLlmConfigured'>) => boolean;
  isAsrKeyRequired: (opts: {
    settingsLoaded: boolean;
    settings: StudioSettings | null;
    cfgAsrProvider: StudioSettings['asrProvider'];
    cfgAsrBaseUrl: string;
    cfgAsrApiKey: string;
    clearAsrApiKey: boolean;
  }) => boolean;
  saveStudioSettings: (
    studio: Pick<SelfHostStudioClient, 'updateSettings' | 'getSettings'>, update: StudioSettingsUpdate,
  ) => Promise<{ settings: StudioSettings; conflict: boolean }>;
  providerOriginChanged: (saved: string, current: string) => boolean;
  sanitizeReturnTo: (raw: string | null | undefined, fallback?: string) => string;
  resolveInitialLoginMode: (opts: {
    needsSetup: boolean;
    modeParam?: string | null;
    inviteParam?: string | null;
  }) => 'setup' | 'login' | 'register';
  splitCommaList: (value: string) => string[];
  parseGrammarCategoriesInput: (text: string) => Array<{ id: string; label: { zh: string; en: string } }>;
  parseDictionariesInput: (text: string) => DictionaryLinkDef[];
  resolveLessonHref: (lessonId: string, lessons: Array<{ id: string; type: 'reading' | 'listening' }>) => string;
  formatInspectionDuration: (seconds: number | null | undefined) => string;
  collectCompletedJobLessons: (
    prev: Map<string, JobRecord['status']>, next: readonly JobRecord[], lessons: readonly LessonSummary[], includeNewSubscriptions?: boolean,
  ) => Array<{ id: string; href: string }>;
  retryErrorKey: (error: unknown) => TranslationKey;
  getInviteStatus: (invite: InviteRecord, nowMs?: number) => 'active' | 'revoked' | 'exhausted' | 'expired';
};

let ui: CompiledModule;

beforeAll(async () => {
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string, encoding: 'utf8'): string }>('node:fs');
  const { fileURLToPath } = await vi.importActual<{ fileURLToPath(url: URL): string }>('node:url');
  const result = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src/components/pages', import.meta.url)),
      contents: [
        "export { render } from 'svelte/server';",
        "export { getUiLocale } from '../../lib/i18n';",
        "export { syncUiLocaleToNativeLang } from '../../lib/languages';",
        "export { default as LoginPage, consumeInvite, sanitizeReturnTo, resolveInitialLoginMode } from './LoginPage.svelte';",
        "export { formatInspectionDuration, collectCompletedJobLessons, retryErrorKey } from './StudioPage.svelte';",
        "export { default as InvalidToken } from './LoginPage.svelte?token';",
        "export { default as MismatchedPasswords } from './LoginPage.svelte?mismatch';",
        "export { default as ProfileForm } from './StudioPage.svelte?profile';",
        "export { default as SettingsDrafts } from './StudioPage.svelte?drafts';",
        "export { default as PresetClicks } from './StudioPage.svelte?presets';",
        "export { default as ProviderSwitch } from './StudioPage.svelte?providers';",
        "export { diffSettingsSection, hasSettingsChanges, sectionsToSyncAfterServerUpdate } from './StudioPage.svelte';",
        "export { isStudioLlmConfigured, isAsrKeyRequired } from './StudioPage.svelte';",
        "export { parseDictionariesInput } from './StudioPage.svelte';",
        "export { default as StudioPage, inviteShareUrl, parseOptionalPositiveNumber, providerOrigin, providerOriginChanged, pendingKeyForUrl, changeSettingsTarget, diffSettings, saveStudioSettings, splitCommaList, parseGrammarCategoriesInput, resolveLessonHref, getInviteStatus } from './StudioPage.svelte';",
      ].join('\n'),
    },
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    plugins: [{
      name: 'svelte-ssr',
      setup(builder) {
        builder.onLoad({ filter: /\.svelte$/ }, ({ path, suffix }) => {
          let source = readFileSync(path, 'utf8');
          // Seed UI states that normally require events, without exposing draft secrets as page props.
          if (suffix === '?token' || suffix === '?mismatch') {
            const key = suffix === '?token' ? 'invalid_setup_token' : 'password_mismatch';
            source = source.replace('let signedOut =', `errorKey = '${key}'; let signedOut =`);
          }
          if (suffix === '?profile') {
            source = source.replace('let profileFormOpen = $state(false)', 'let profileFormOpen = $state(true)')
              .replace('let profileError = $state<string | null>(null)', "let profileError = $state('Invalid profile code')");
          }
          if (suffix === '?drafts') {
            source = source.replace('applySettingsToForm(initialSettings);', `
              applySettingsToForm(initialSettings);
              cfgSiteTitle = 'Unsaved title';
              cfgAsrBaseUrl = 'https://other.example/v1';
              sectionFeedback.site = 'conflict';
              sectionFeedback.llm = 'saved';
              profileError = 'Could not delete profile';
            `);
          }
          if (suffix === '?presets') {
            // Server rendering drops event listeners. Invoke each real handler and record its result.
            source = source.replace(/({#snippet endpointPresets[\s\S]*?)onclick=\{(.+)\}/,
              `$1data-test-click={(($2)(), initialSettings.recordClick(preset.label,
                cfgLlmBaseUrls.openai, cfgLlmModels.openai, cfgAsrBaseUrl, cfgAsrModel))}`);
          }
          if (suffix === '?providers') {
            source = source.replace('applySettingsToForm(initialSettings);', `
              applySettingsToForm(initialSettings);
              cfgLlmApiKey = 'typed-secret';
              pendingLlmKeyOrigin = providerOrigin(initialSettings.llmBaseUrl);
              setLlmProvider('anthropic');
              setLlmBaseUrl('https://anthropic.example/v1');
              cfgLlmModels.anthropic = 'second-model';
              setLlmProvider('gemini');
              setLlmProvider(initialSettings.inspectProvider);
            `);
          }
          return { contents: compile(source, { filename: path, generate: 'server' }).js.code };
        });
      },
    }],
  });
  const code = encodeURIComponent(result.outputFiles[0].text);
  ui = await import(/* @vite-ignore */ 'data:text/javascript,' + code);
});

afterEach(() => vi.unstubAllGlobals());

const selfhostConfig: SiteConfig = {
  ...createDefaultSiteConfig('selfhost'),
  siteTitle: 'Lingua Lab',
  needsSetup: false,
  allowRegistration: false,
  hasLlmConfigured: false,
  profiles: [...BUILTIN_LANGUAGE_PROFILES],
};

const apiEndpoints = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};
const apiProviders = ['openai', 'anthropic', 'gemini'] as const;
const locales = ['zh', 'en', 'ja', 'fr', 'es', 'de'] as const;

const sampleInspection: YouTubeInspectResult = {
  videoId: 'youtube1234',
  title: 'Stadtleben in Berlin',
  channel: 'Berlin heute',
  durationSec: 125,
  captionStatus: 'manual',
  matchedCaptionLang: 'de-DE',
  availableCaptionLangs: ['de-DE', 'en-GB', 'es'],
  hasAsrConfigured: true,
  recommendedMode: 'captions',
  warning: null,
};

const ownerAuth: MoeAuthState = {
  backendMode: 'selfhost',
  needsSetup: false,
  publicRead: true,
  checked: true,
  authStatus: 'authenticated',
  role: 'owner',
  canWrite: true,
  userId: 1,
  username: 'admin',
  loginUrl: '/login',
};

const memberAuth: MoeAuthState = {
  ...ownerAuth,
  role: 'member',
  userId: 2,
  username: 'lena',
};

const guestAuth: MoeAuthState = {
  ...ownerAuth,
  authStatus: 'guest',
  role: 'guest',
  canWrite: false,
  userId: null,
  username: null,
};

const sampleLessons = [
  {
    id: 'R-2026-01',
    type: 'reading' as const,
    targetLang: 'de',
    nativeLang: 'zh-CN',
    date: '2026-05-01',
    title: 'Energiewende im Alltag',
    leadText: 'Energiewende im Alltag',
    topic: 'Energie',
    sourceName: 'Tagesschau',
    sourcePlatform: 'Web' as const,
    isExample: true,
  },
  {
    id: 'EP-2026-02',
    type: 'listening' as const,
    targetLang: 'ja',
    nativeLang: 'zh-CN',
    date: '2026-05-02',
    title: '東京の朝',
    leadText: '東京の朝',
    topic: '日常',
    sourceName: 'NHK',
    sourcePlatform: 'YouTube' as const,
  },
];

const ownerSnapshot: Partial<LabSnapshot> = {
  initialized: true,
  loading: false,
  siteConfig: selfhostConfig,
  auth: ownerAuth,
  sync: { status: 'idle', pendingCount: 0, errorMessage: null, lastSyncedAt: null },
  contentIndex: {
    schemaVersion: 2,
    updatedAt: '2026-05-02T10:00:00Z',
    lessons: sampleLessons,
  },
};

const sampleJobs: JobRecord[] = [
  {
    id: 'job-run-1',
    kind: 'import_youtube',
    status: 'running',
    progressMessage: 'Extracting subtitles...',
    targetLang: 'de',
    nativeLang: 'zh-CN',
    lessonIds: [],
    error: null,
    createdAt: '2026-05-02T10:00:00Z',
    startedAt: '2026-05-02T10:00:02Z',
    finishedAt: null,
  },
  {
    id: 'job-ok-2',
    kind: 'import_web',
    status: 'succeeded',
    progressMessage: 'Completed',
    targetLang: 'de',
    nativeLang: 'zh-CN',
    lessonIds: ['R-2026-01', 'EP-2026-02'],
    error: null,
    createdAt: '2026-05-01T08:00:00Z',
    startedAt: '2026-05-01T08:00:01Z',
    finishedAt: '2026-05-01T08:01:00Z',
  },
  {
    id: 'job-fail-3',
    kind: 'import_podcast',
    status: 'failed',
    progressMessage: 'Failed fetching audio',
    targetLang: 'en',
    nativeLang: 'zh-CN',
    lessonIds: [],
    error: 'HTTP 403 Forbidden from upstream feed',
    createdAt: '2026-05-01T07:00:00Z',
    startedAt: '2026-05-01T07:00:01Z',
    finishedAt: '2026-05-01T07:00:10Z',
  },
];

const sampleSources: SourceRecord[] = [
  {
    id: 'src-1',
    kind: 'youtube_channel',
    name: 'Easy German',
    url: 'https://www.youtube.com/@EasyGerman',
    targetLang: 'de',
    nativeLang: 'zh-CN',
    level: 'B1-B2',
    maxDurationSec: 900,
    checkIntervalHours: 24,
    enabled: true,
    lastCheckedAt: '2026-05-02T09:00:00Z',
    lastError: 'yt-dlp rate limited',
    createdAt: '2026-04-20T00:00:00Z',
  },
];

const sampleSettings: StudioSettings = {
  siteTitle: 'Lingua Lab',
  siteSubtitle: 'SPRACHJOURNAL',
  defaultTargetLang: 'de',
  defaultNativeLang: 'zh-CN',
  defaultLevel: 'B1-B2',
  publicRead: true,
  allowRegistration: false,
  llmProvider: 'openai',
  llmBaseUrl: 'https://api.openai.com/v1',
  llmModel: 'saved-model',
  llmApiKeyMasked: 'sk-••••9999',
  hasLlmApiKey: true,
  asrProvider: 'openai_whisper',
  asrBaseUrl: 'https://api.groq.com/openai/v1',
  asrModel: 'saved-transcriber',
  asrApiKeyMasked: 'gsk-••••1234',
  hasAsrApiKey: true,
  ytdlpProxy: 'socks5://127.0.0.1:1080',
  hasCookies: true,
};

const sampleInvites: InviteRecord[] = [
  {
    code: 'INV-ACTIVE-1',
    maxUses: 5,
    uses: 1,
    expiresAt: '2099-01-01T00:00:00Z',
    revoked: false,
    note: 'Study partner',
    createdAt: '2026-05-01T00:00:00Z',
  },
  {
    code: 'INV-REVOKED-2',
    maxUses: 1,
    uses: 0,
    expiresAt: null,
    revoked: true,
    note: null,
    createdAt: '2026-04-01T00:00:00Z',
  },
];

const sampleUsers: StudioUserRecord[] = [
  { id: 1, username: 'admin', role: 'owner', createdAt: '2026-04-01T00:00:00Z' },
  { id: 2, username: 'lena', role: 'member', createdAt: '2026-04-10T00:00:00Z' },
];

describe('pure login & studio helpers', () => {
  it.each([
    [null, '—'], [undefined, '—'], [NaN, '—'], [Infinity, '—'], [-1, '—'],
    [0, '00:00'], [9.9, '00:09'], [125, '02:05'], [3599, '59:59'],
    [3600, '1:00:00'], [3661, '1:01:01'], [86399, '23:59:59'],
  ] as const)('formats inspection duration %s as %s', (seconds, expected) => {
    expect(ui.formatInspectionDuration(seconds)).toBe(expected);
  });

  it('links each lesson once per new queued or running job completion, including before catalog refresh', () => {
    const previous = new Map<string, JobRecord['status']>([
      ['job-run-1', 'running'], ['job-ok-2', 'succeeded'], ['job-fail-3', 'failed'],
      ['job-queued', 'queued'], ['still-running', 'running'], ['now-failed', 'queued'],
    ]);
    const succeeded = sampleJobs[1];
    const next: JobRecord[] = [
      { ...succeeded, id: 'job-run-1', lessonIds: ['R-2026-01', 'special #1', 'R-2026-01'] },
      { ...succeeded, id: 'job-queued', lessonIds: ['special #1', 'EP-999'] },
      succeeded,
      { ...succeeded, id: 'job-fail-3' },
      { ...succeeded, id: 'first-seen' },
      { ...succeeded, id: 'still-running', status: 'running' },
      { ...succeeded, id: 'now-failed', status: 'failed' },
    ];
    const catalog = [...sampleLessons, { ...sampleLessons[1], id: 'special #1', type: 'listening' as const }];
    expect(ui.collectCompletedJobLessons(previous, next, catalog)).toEqual([
      { id: 'R-2026-01', href: '/reading?id=R-2026-01' },
      { id: 'special #1', href: '/listening?id=special%20%231' },
      { id: 'EP-999', href: '/listening?id=EP-999' },
    ]);
    expect(previous.get('job-run-1')).toBe('running');
    expect(ui.collectCompletedJobLessons(new Map(), next, catalog)).toEqual([]);
    expect(ui.collectCompletedJobLessons(new Map(next.map(j => [j.id, j.status])), next, catalog)).toEqual([]);
  });

  it('surfaces scheduled publications once, including partial checks between polls', () => {
    const job = { ...sampleJobs[2], kind: 'source_run', sourceId: 'src-1', lessonIds: ['EP-12'] };
    const published = [{ id: 'EP-12', href: '/listening?id=EP-12' }];
    expect(ui.collectCompletedJobLessons(new Map(), [job], [])).toEqual([]);
    expect(ui.collectCompletedJobLessons(new Map(), [job], [], true)).toEqual(published);
    expect(ui.collectCompletedJobLessons(new Map([[job.id, 'running']]), [job], [])).toEqual(published);
    expect(ui.collectCompletedJobLessons(new Map([[job.id, 'failed']]), [job], [], true)).toEqual([]);
    expect(ui.collectCompletedJobLessons(new Map(), [{ ...job, status: 'succeeded' }], [], true)).toEqual(published);
    expect(ui.collectCompletedJobLessons(new Map(), [{ ...job, lessonIds: [] }], [], true)).toEqual([]);
  });

  it.each(locales)('names scheduled jobs and explains missing captions in %s', initialLocale => {
    const job = { ...sampleJobs[2], kind: 'source_run', sourceId: 'src-1', lessonIds: ['EP-12'],
      error: 'No usable YouTube captions. Configure speech recognition or retry later. abcdefghijk' };
    const html = ui.render(ui.StudioPage, { props: {
      initialSnapshot: ownerSnapshot, initialTab: 'jobs', initialJobs: [job], initialSources: sampleSources, initialLocale,
    } }).body;
    expect(html).toContain('Easy German');
    expect(html).toContain('abcdefghijk');
    expect(html).not.toContain('No usable YouTube captions.');
    expect(html).toContain('/listening?id=EP-12');
  });

  it.each([
    ['job_not_retryable', 'studio.jobNotRetryable'],
    ['audio_file_expired', 'studio.audioFileExpired'],
    ['source_already_running', 'studio.sourceAlreadyRunning'],
    ['unknown_source', 'studio.unknownSource'],
    ['unknown_job', 'studio.unknownJob'],
    ['HTTP 500', 'studio.retryError'],
  ])('maps the retry detail %s to its translation', (detail, key) => {
    expect(ui.retryErrorKey(new Error(detail))).toBe(key);
  });

  it('validates same-origin return_to paths and blocks open redirects', () => {
    for (const unsafe of ['/.//evil.com', '/%2e//evil.com', '/a/..//evil.com', '/\\evil.com', '//evil.com']) {
      expect(ui.sanitizeReturnTo(unsafe, '/studio')).toBe('/studio');
    }
    expect(ui.sanitizeReturnTo('/a/../reading?x=1#seg')).toBe('/reading?x=1#seg');
    expect(ui.sanitizeReturnTo('/studio')).toBe('/studio');
    expect(ui.sanitizeReturnTo('/reading?id=R-01#seg-2')).toBe('/reading?id=R-01#seg-2');
    expect(ui.sanitizeReturnTo('  /archive?type=reading  ')).toBe('/archive?type=reading');
    expect(ui.sanitizeReturnTo('https://evil.example/phish')).toBe('/');
    expect(ui.sanitizeReturnTo('//evil.example/phish')).toBe('/');
    expect(ui.sanitizeReturnTo('/\\evil.example/phish')).toBe('/');
    expect(ui.sanitizeReturnTo('javascript:alert(1)')).toBe('/');
    expect(ui.sanitizeReturnTo('/studio\r\nSet-Cookie: a=b')).toBe('/');
    expect(ui.sanitizeReturnTo('/login?return_to=/studio', '/')).toBe('/');
    expect(ui.sanitizeReturnTo('', '/studio')).toBe('/studio');
    expect(ui.sanitizeReturnTo(null, '/studio')).toBe('/studio');
  });

  it('shares fragment-only invitations and removes both fragment and legacy query secrets from history', () => {
    const replaceState = vi.fn();
    const location = new URL('https://lab.test/login?invite=old&mode=register#invite=new%2Bcode');
    vi.stubGlobal('window', { location, history: { state: { id: 5 }, replaceState } });
    expect(ui.inviteShareUrl('new+code')).toBe('https://lab.test/login#invite=new%2Bcode');
    expect(ui.consumeInvite()).toBe('new+code');
    expect(replaceState).toHaveBeenLastCalledWith({ id: 5 }, '', 'https://lab.test/login?mode=register');
    location.hash = '';
    expect(ui.consumeInvite()).toBe('old');
    expect(replaceState).toHaveBeenLastCalledWith({ id: 5 }, '', 'https://lab.test/login?mode=register');
    location.hash = '#other';
    expect(ui.consumeInvite()).toBe('');
    expect(replaceState).toHaveBeenLastCalledWith({ id: 5 }, '', 'https://lab.test/login?mode=register#other');
  });

  it('parses positive numbers from numeric inputs and rejects empty or invalid values', () => {
    expect(ui.parseOptionalPositiveNumber(24)).toBe(24);
    expect(ui.parseOptionalPositiveNumber(' 3.5 ')).toBe(3.5);
    for (const value of ['', ' ', 'invalid', null, undefined, NaN, 0, -2, '-9', Infinity]) {
      expect(ui.parseOptionalPositiveNumber(value)).toBeNull();
    }
  });

  it('checks the saved provider scheme, host and port independently of URL paths', () => {
    const original = 'https://api.example/v1';
    expect(ui.providerOriginChanged(original, 'https://API.example:443/v2')).toBe(false);
    for (const url of ['http://api.example/v1', 'https://api.example:8443', 'https://other.example', '', 'invalid']) {
      expect(ui.providerOriginChanged(original, url)).toBe(true);
    }
  });

  it('keeps a pending key only for the same verified origin after manual or preset changes', () => {
    for (const url of [sampleSettings.llmBaseUrl, sampleSettings.asrBaseUrl]) {
      const origin = ui.providerOrigin(url);
      expect(ui.pendingKeyForUrl('pending', origin, origin + ':443/new-path')).toBe('pending');
      for (const changed of ['https://api.deepseek.com/v1', 'http://localhost:11434/v1', '', 'invalid', origin + ':444']) {
        expect(ui.pendingKeyForUrl('pending', origin, changed)).toBe('');
      }
      expect(ui.pendingKeyForUrl('pending', null, url)).toBe('');
    }
  });

  it('sends only changed settings and the loaded version, omitting masks and empty secrets', () => {
    const saved = { ...sampleSettings, settingsVersion: 7, asrModel: '', llmKeyOriginUnknown: true };
    expect(ui.diffSettings(saved, { ...saved, llmApiKey: '  ', clearAsrApiKey: false })).toEqual({ expectedVersion: 7 });
    expect(ui.diffSettings(saved, {
      ...saved, siteTitle: ' New title ', publicRead: false, ytdlpProxy: '',
      llmApiKey: ' replacement ', asrApiKey: 'ignored', clearAsrApiKey: true,
    })).toEqual({
      expectedVersion: 7, siteTitle: 'New title', publicRead: false, ytdlpProxy: '',
      llmApiKey: 'replacement', clearAsrApiKey: true,
    });
    expect(ui.diffSettings(sampleSettings, { ...sampleSettings, asrApiKey: 'new' })).toEqual({ asrApiKey: 'new' });
  });

  it('isolates each versioned card update even with edits and credentials on every other card', () => {
    const saved = { ...sampleSettings, settingsVersion: 0 };
    const site = {
      ...ui.changeSettingsTarget(saved, 'ja'), defaultNativeLang: 'fr', publicRead: false, allowRegistration: true,
    };
    const draft: StudioSettingsUpdate = {
      ...site, expectedVersion: 99, llmBaseUrl: ' https://api.deepseek.com/v1 ',
      llmApiKey: ' new-llm ', llmModel: ' deepseek-chat ', asrApiKey: ' new-asr ',
      asrBaseUrl: 'https://api.openai.com/v1', asrModel: 'another-transcriber', ytdlpProxy: '  ',
    };
    const expected = {
      site: { ...site, siteSubtitle: '日本語精読・精聴ジャーナル' },
      llm: { llmBaseUrl: 'https://api.deepseek.com/v1', llmApiKey: 'new-llm', llmModel: 'deepseek-chat' },
      asr: { asrBaseUrl: 'https://api.openai.com/v1', asrModel: 'another-transcriber', asrApiKey: 'new-asr' },
      proxy: { ytdlpProxy: '' },
    };
    for (const section of ['site', 'llm', 'asr', 'proxy'] as const) {
      const update = ui.diffSettingsSection(section, saved, draft);
      expect(update).toEqual({ expectedVersion: 0, ...expected[section] });
      expect(ui.hasSettingsChanges(update)).toBe(true);
      const clean = ui.diffSettingsSection(section, saved, { ...saved, llmApiKey: ' ', asrApiKey: '' });
      expect(clean).toEqual({ expectedVersion: 0 });
      expect(ui.hasSettingsChanges(clean)).toBe(false);
    }
    expect(ui.hasSettingsChanges({})).toBe(false);
    expect(ui.hasSettingsChanges({ publicRead: false })).toBe(true);
    expect(ui.diffSettings(saved, draft)).toEqual({ expectedVersion: 0, ...expected.site, ...expected.llm, ...expected.asr, ...expected.proxy });
    expect(ui.diffSettingsSection('llm', saved, { ...draft, llmProvider: 'codex', llmModel: ' local ', clearAsrApiKey: true }))
      .toEqual({ expectedVersion: 0, llmProvider: 'codex', llmModel: 'local' });
    expect(ui.diffSettingsSection('llm', sampleSettings, { llmApiKey: 'ignored', clearLlmApiKey: true }))
      .toEqual({ clearLlmApiKey: true });
  });

  it.each(['none', 'faster_whisper'] as const)('excludes dormant API fields for %s even with a pending key', asrProvider => {
    const saved = { ...sampleSettings, settingsVersion: 9 };
    const fields = { asrBaseUrl: 'https://changed.example/v1', asrApiKey: 'pending', asrModel: 'medium' };
    const model = asrProvider === 'none' ? {} : { asrModel: 'medium' };
    for (const clearAsrApiKey of [false, true]) {
      const draft = { ...fields, asrProvider, clearAsrApiKey };
      const expected = { expectedVersion: 9, asrProvider, ...model, ...(clearAsrApiKey && { clearAsrApiKey }) };
      expect(ui.diffSettingsSection('asr', saved, draft)).toEqual(expected);
      expect(ui.diffSettings(saved, draft)).toEqual(expected);
      expect(ui.diffSettingsSection('proxy', saved, draft)).toEqual({ expectedVersion: 9 });
    }
    expect(ui.diffSettings({ ...saved, asrProvider }, fields)).toEqual({ expectedVersion: 9, ...model });
    expect(ui.diffSettingsSection('asr', { ...saved, asrProvider }, { ...fields, asrProvider: 'openai_whisper' }))
      .toEqual({ expectedVersion: 9, asrProvider: 'openai_whisper', ...fields });
  });

  it('refreshes clean cards and the saved card on success, preserving all drafts on conflict', () => {
    const dirty = ['site', 'llm', 'asr'] as const;
    expect(ui.sectionsToSyncAfterServerUpdate(dirty, 'llm', false)).toEqual(['llm', 'proxy']);
    expect(ui.sectionsToSyncAfterServerUpdate(dirty, 'llm', true)).toEqual(['proxy']);
    expect(ui.sectionsToSyncAfterServerUpdate([...dirty, 'proxy'], 'site', true)).toEqual([]);
    expect(ui.sectionsToSyncAfterServerUpdate([], 'asr', false)).toEqual(['site', 'llm', 'asr', 'proxy']);
  });

  it('uses discovery only until settings load and treats both CLIs as ready with blank models', () => {
    for (const hasLlmConfigured of [false, true]) {
      expect(ui.isStudioLlmConfigured(null, { hasLlmConfigured })).toBe(hasLlmConfigured);
    }
    for (const llmProvider of ['codex', 'claude'] as const) {
      expect(ui.isStudioLlmConfigured({
        ...sampleSettings, llmProvider, llmModel: '', llmBaseUrl: '', hasLlmApiKey: false, llmKeyOriginUnknown: true,
      }, { hasLlmConfigured: false })).toBe(true);
    }
  });

  it.each(apiProviders)('requires a model, endpoint and verified origin for %s', llmProvider => {
    const yes = { hasLlmConfigured: true };
    const no = { hasLlmConfigured: false };
    const saved = { ...sampleSettings, llmProvider };
    for (const url of Object.values(apiEndpoints)) {
      const official = { ...saved, llmBaseUrl: ' ' + url + '/// ' };
      expect(ui.isStudioLlmConfigured(official, no)).toBe(true);
      expect(ui.isStudioLlmConfigured({ ...official, hasLlmApiKey: false }, yes)).toBe(false);
      expect(ui.isStudioLlmConfigured({ ...official, llmKeyOriginUnknown: true }, yes)).toBe(false);
    }
    const custom = { ...saved, hasLlmApiKey: false, llmBaseUrl: 'http://localhost:11434/v1' };
    expect(ui.isStudioLlmConfigured(custom, no)).toBe(true);
    expect(ui.isStudioLlmConfigured({ ...custom, llmKeyOriginUnknown: true }, yes)).toBe(false);
    for (const blank of ['', '   ']) {
      for (const settings of [saved, custom]) {
        expect(ui.isStudioLlmConfigured({ ...settings, llmBaseUrl: blank }, yes)).toBe(false);
        expect(ui.isStudioLlmConfigured({ ...settings, llmModel: blank }, yes)).toBe(false);
      }
    }
  });

  it.each(apiProviders)('accepts URL, replacement key, clear and model edits for %s', llmProvider => {
    const saved: StudioSettings = { ...sampleSettings, llmProvider: 'claude', settingsVersion: 5 };
    const fields = { llmProvider, llmBaseUrl: 'https://proxy.example/v1', llmModel: 'new-model' };
    const draft = { ...fields, llmApiKey: ' replacement ' };
    expect(ui.diffSettingsSection('llm', saved, draft))
      .toEqual({ expectedVersion: 5, ...fields, llmApiKey: 'replacement' });
    expect(ui.diffSettingsSection('llm', saved, { ...draft, clearLlmApiKey: true, llmModel: ' ' }))
      .toEqual({ expectedVersion: 5, ...fields, llmModel: '', clearLlmApiKey: true });
    expect(ui.diffSettingsSection('asr', saved, { asrModel: ' ' })).toEqual({ expectedVersion: 5, asrModel: '' });
  });

  it('only blocks an active ASR API origin change with a saved key and no replacement or clear', () => {
    const opts = {
      settingsLoaded: true, settings: sampleSettings, cfgAsrProvider: 'openai_whisper' as const,
      cfgAsrBaseUrl: 'https://api.openai.com/v1', cfgAsrApiKey: ' ', clearAsrApiKey: false,
    };
    expect(ui.isAsrKeyRequired(opts)).toBe(true);
    for (const cfgAsrProvider of ['none', 'faster_whisper'] as const) {
      expect(ui.isAsrKeyRequired({ ...opts, cfgAsrProvider })).toBe(false);
      expect(ui.isAsrKeyRequired({ ...opts, settings: { ...sampleSettings, asrProvider: cfgAsrProvider },
        cfgAsrBaseUrl: 'https://api.groq.com/another/path' })).toBe(false);
    }
    expect(ui.isAsrKeyRequired({ ...opts, settingsLoaded: false })).toBe(false);
    expect(ui.isAsrKeyRequired({ ...opts, settings: null })).toBe(false);
    expect(ui.isAsrKeyRequired({ ...opts, settings: { ...sampleSettings, hasAsrApiKey: false } })).toBe(false);
    expect(ui.isAsrKeyRequired({ ...opts, cfgAsrApiKey: 'replacement' })).toBe(false);
    expect(ui.isAsrKeyRequired({ ...opts, clearAsrApiKey: true })).toBe(false);
  });

  it.each(['codex', 'claude'] as const)('isolates API credentials and clears or edits %s models', llmProvider => {
    const api = { ...sampleSettings, settingsVersion: 3 };
    const cli = { ...api, llmProvider, llmModel: 'local-model' };
    const hidden = { llmBaseUrl: 'https://other.example/v1', llmApiKey: 'pending' };
    expect(ui.diffSettings(api, { ...hidden, llmProvider, llmModel: ' local-model ' }))
      .toEqual({ expectedVersion: 3, llmProvider, llmModel: 'local-model' });
    expect(ui.diffSettings(api, { ...hidden, llmProvider, clearLlmApiKey: true, llmModel: '' }))
      .toEqual({ expectedVersion: 3, llmProvider, llmModel: '' });
    expect(ui.diffSettings(cli, { ...hidden, clearLlmApiKey: true, llmModel: '  ' }))
      .toEqual({ expectedVersion: 3, llmModel: '' });
    expect(ui.diffSettings(cli, hidden)).toEqual({ expectedVersion: 3 });
    expect(ui.diffSettings({ ...cli, llmModel: '' }, { llmModel: '' })).toEqual({ expectedVersion: 3 });
    for (const provider of apiProviders) {
      expect(ui.diffSettings(cli, { ...hidden, llmProvider: provider }))
        .toEqual({ expectedVersion: 3, llmProvider: provider, ...hidden });
    }
  });

  it('reloads on a 409 conflict without retrying the stale PUT or hiding other errors', async () => {
    const settings = { ...sampleSettings, settingsVersion: 8, siteTitle: 'Other tab' };
    const studio = {
      updateSettings: vi.fn().mockRejectedValueOnce(Object.assign(new Error('settings_conflict'), { status: 409 })),
      getSettings: vi.fn(async () => ({ settings })),
    };
    const update = { expectedVersion: 7, publicRead: false };
    await expect(ui.saveStudioSettings(studio, update)).resolves.toEqual({ settings, conflict: true });
    expect(studio.updateSettings).toHaveBeenCalledExactlyOnceWith(update);
    studio.updateSettings.mockRejectedValueOnce(new Error('offline'));
    await expect(ui.saveStudioSettings(studio, update)).rejects.toThrow('offline');
    expect(studio.getSettings).toHaveBeenCalledOnce();
  });

  it('switches the default title, level and fixed subtitle together in the Studio update', () => {
    const saved = { ...sampleSettings, siteTitle: 'Deutsch Lab', settingsVersion: 4 };
    const ja = ui.changeSettingsTarget(saved, 'ja');
    expect(ja).toEqual({ defaultTargetLang: 'ja', defaultLevel: 'N3-N2', siteTitle: '日本語ラボ' });
    expect(ui.diffSettings(saved, ja)).toEqual({
      ...ja, expectedVersion: 4, siteSubtitle: '日本語精読・精聴ジャーナル',
    });
    // B1-B2 is valid in English, but was the German default.
    expect(ui.changeSettingsTarget(sampleSettings, 'en')).toEqual({
      defaultTargetLang: 'en', defaultLevel: 'B2', siteTitle: 'English Lab',
    });
    const branded = { ...saved, siteTitle: 'My Lab', defaultLevel: 'C1' };
    const en = ui.changeSettingsTarget(branded, 'en');
    expect(en).toEqual({ defaultTargetLang: 'en', defaultLevel: 'C1', siteTitle: 'My Lab' });
    expect(ui.diffSettings(branded, en)).toEqual({
      expectedVersion: 4, defaultTargetLang: 'en', siteSubtitle: 'LANGUAGE JOURNAL',
    });
    expect(ui.changeSettingsTarget(branded, 'ja').defaultLevel).toBe('N3-N2');
  });

  it('uses the custom profile name when switching in either direction', () => {
    const profiles = [{ ...BUILTIN_LANGUAGE_PROFILES[0], code: 'ko', nativeName: '한국어' }];
    const ko = ui.changeSettingsTarget(sampleSettings, 'ko', profiles);
    expect(ui.diffSettings(sampleSettings, ko, profiles)).toEqual({
      defaultTargetLang: 'ko', siteTitle: '한국어 Lab', siteSubtitle: '한국어 Journal',
    });
    expect(ui.changeSettingsTarget(ko, 'es', profiles).siteTitle).toBe('Español Lab');
  });

  it('syncs the UI for supported native languages and leaves other choices alone', () => {
    ui.syncUiLocaleToNativeLang('en-GB');
    expect(ui.getUiLocale()).toBe('en');
    ui.syncUiLocaleToNativeLang('ja');
    expect(ui.getUiLocale()).toBe('ja');
    ui.syncUiLocaleToNativeLang('ko');
    expect(ui.getUiLocale()).toBe('ja');
    for (const lang of ['fr', 'es', 'de']) {
      ui.syncUiLocaleToNativeLang(lang);
      expect(ui.getUiLocale()).toBe(lang);
    }
    ui.syncUiLocaleToNativeLang(' zh-CN ');
    expect(ui.getUiLocale()).toBe('zh');
  });

  it('resolves initial login mode from setup state and query parameters', () => {
    expect(ui.resolveInitialLoginMode({ needsSetup: true, inviteParam: 'ABC' })).toBe('setup');
    expect(ui.resolveInitialLoginMode({ needsSetup: false, inviteParam: 'INV-1' })).toBe('register');
    expect(ui.resolveInitialLoginMode({ needsSetup: false, modeParam: 'register' })).toBe('register');
    expect(ui.resolveInitialLoginMode({ needsSetup: false, modeParam: 'setup' })).toBe('login');
    expect(ui.resolveInitialLoginMode({ needsSetup: false })).toBe('login');
  });

  it('parses dictionary templates with derived or explicit IDs and keeps the first matching slug', () => {
    expect(ui.parseDictionariesInput([
      ' My Dictionary! | https://example.com/search/{q} ',
      'wiki KO | 한국어 사전 | https://ko.wiktionary.org/wiki/{q}',
      '',
      'my-dictionary | Duplicate | https://example.org/{q}',
      '字典 | https://example.com/?word={q}',
    ].join('\r\n'))).toEqual([
      { id: 'my-dictionary', label: 'My Dictionary!', urlTemplate: 'https://example.com/search/{q}' },
      { id: 'wiki-ko', label: '한국어 사전', urlTemplate: 'https://ko.wiktionary.org/wiki/{q}' },
      { id: '字典', label: '字典', urlTemplate: 'https://example.com/?word={q}' },
    ]);
  });

  it.each([
    'javascript:{q}',
    'http://example.com/{q}',
    'https://example.com/search',
    'https://example.com/search here/{q}',
    'https://example.com/\t{q}',
    'https://example.com/\x00{q}',
    'https://user:pass@example.com/{q}',
  ])('rejects unsafe or incomplete dictionary template %s', template => {
    expect(ui.parseDictionariesInput('Test | ' + template)).toEqual([]);
  });

  it('skips incomplete dictionary rows and extra fields', () => {
    expect(ui.parseDictionariesInput('\nNo URL\nid | | https://example.org/{q}\nID | Extra | Label | https://example.com/{q}')).toEqual([]);
  });

  it('parses custom profile comma lists, grammar categories, lesson links, and invite status', () => {
    expect(ui.splitCommaList(' à , è, , é ')).toEqual(['à', 'è', 'é']);
    expect(ui.parseGrammarCategoriesInput('verbs | 动词 | Verbs\nparticles | 助词 | Particles')).toEqual([
      { id: 'verbs', label: { zh: '动词', en: 'Verbs' } },
      { id: 'particles', label: { zh: '助词', en: 'Particles' } },
    ]);
    expect(ui.parseGrammarCategoriesInput('')).toEqual([
      { id: 'general', label: { zh: '综合语法', en: 'General Grammar' } },
    ]);
    expect(ui.resolveLessonHref('R-2026-01', sampleLessons)).toBe('/reading?id=R-2026-01');
    expect(ui.resolveLessonHref('EP-2026-02', sampleLessons)).toBe('/listening?id=EP-2026-02');
    expect(ui.resolveLessonHref('EP-999', [])).toBe('/listening?id=EP-999');
    expect(ui.resolveLessonHref('R-999', [])).toBe('/reading?id=R-999');

    const now = Date.parse('2026-06-01T00:00:00Z');
    expect(ui.getInviteStatus(sampleInvites[0], now)).toBe('active');
    expect(ui.getInviteStatus(sampleInvites[1], now)).toBe('revoked');
    expect(ui.getInviteStatus({ ...sampleInvites[0], uses: 5 }, now)).toBe('exhausted');
    expect(ui.getInviteStatus({ ...sampleInvites[0], expiresAt: '2026-05-01T00:00:00Z' }, now)).toBe('expired');
  });
});

describe('LoginPage SSR', () => {
  it.each(locales)('offers all six interface languages and localizes all three forms in %s', locale => {
    for (const mode of ['setup', 'login', 'register'] as const) {
      const html = ui.render(ui.LoginPage, {
        props: {
          initialLocale: locale,
          initialMode: mode,
          initialSnapshot: {
            initialized: true, auth: guestAuth, siteConfig: { ...selfhostConfig, needsSetup: mode === 'setup' },
          },
        },
      }).body;
      const selector = html.match(/<header[\s\S]*?(<select[^>]*>[\s\S]*?<\/select>)/)?.[1] ?? '';
      const cjkUi = locale === 'zh' || locale === 'ja';
      expect(html).toMatch(/<h1[^>]*font-de/);
      expect(/<h1[^>]*font-ui-serif/.test(html)).toBe(cjkUi);
      expect(selector).toContain(cjkUi ? 'font-zh-ui' : 'font-mono-tab');
      expect(selector).toContain('h-[34px] md:h-[26px]');
      expect(selector).not.toContain('font-ui-serif');
      expect(selector).toContain(`aria-label="${t('common.uiLanguage', locale)}"`);
      expect([...selector.matchAll(/<option[^>]*value="([^"]+)"/g)].map(m => m[1])).toEqual(locales);
      expect(selector).toMatch(new RegExp(`value="${locale}"[^>]*selected`));
      expect(html).toContain(t(`auth.${mode}`, locale));
      expect(html).toContain(t('auth.username', locale));
      expect(html).toContain(t('auth.password', locale));
      if (mode === 'setup') {
        expect(html).toContain(t('auth.setupToken', locale));
        expect(html).toContain(t('auth.seedExamples', locale));
        expect(html).toContain(t('auth.seedExamplesHint', locale));
      }
      if (mode === 'register') expect(html).toContain(t('auth.inviteCode', locale));
      if (locale !== 'zh') expect(html).not.toMatch(/站长账号|请输入|确认密码|选填|输入邀请码|至少 8 位|自动跟随学习语言/);
    }
  });

  it('renders cleanly with default props (initial checking state)', () => {
    const html = ui.render(ui.LoginPage).body;
    expect(html).toContain('max-w-[440px]');
    expect(html).toContain('border-[var(--ink-primary)]');
    expect(html).not.toMatch(/hover:opacity|rgba\(/);
  });

  it.each([true, false])('keeps an RTL brand independent of the Japanese login heading when checked=%s', checked => {
    const html = ui.render(ui.LoginPage, {
      props: {
        initialLocale: 'ja',
        initialSnapshot: {
          initialized: false, auth: { ...guestAuth, checked },
          siteConfig: { ...selfhostConfig, defaultTargetLang: 'ar', siteTitle: 'مختبر اللغة' },
        },
      },
    }).body;
    const header = html.split('</header>')[0];
    expect(header).toMatch(/<a[^>]*lang="ar"[^>]*dir="rtl"[^>]*font-target-rtl/);
    expect(header).toContain('مختبر اللغة');
    expect(header).not.toMatch(/<i\b/);
    const heading = html.match(/<h1[^>]*>/)?.[0];
    expect(heading).toContain(checked ? 'lang="ja"' : 'lang="ar"');
    expect(heading).toContain(checked ? 'font-ui-serif' : 'font-target-rtl');
    expect(heading).not.toContain(checked ? 'font-target-rtl' : 'font-ui-serif');
  });

  it('renders MoEngine notice when backend mode is not selfhost', () => {
    const html = ui.render(ui.LoginPage, {
      props: {
        initialSnapshot: {
          initialized: true,
          siteConfig: createDefaultSiteConfig('moengine'),
          auth: { ...guestAuth, backendMode: 'moengine' },
        },
      },
    }).body;
    expect(html).toContain('href="/_moe/auth/login"');
    expect(html).toContain('href="/"');
    expect(html).toContain('MOENGINE HOSTED MODE');
  });

  it.each([
    ['de', 'Deutsch Lab', 'SPRACHJOURNAL'],
    ['ja', '日本語ラボ', '日本語精読・精聴ジャーナル'],
    ['fr', 'Français Lab', 'JOURNAL DE LANGUE'],
    ['es', 'Español Lab', 'DIARIO DE IDIOMAS'],
    ['en', 'English Lab', 'LANGUAGE JOURNAL'],
  ])('renders language-first setup with the %s defaults and both token commands', (target, title, subtitle) => {
    const html = ui.render(ui.LoginPage, {
      props: {
        initialLocale: 'zh',
        initialSnapshot: {
          initialized: true,
          siteConfig: { ...selfhostConfig, needsSetup: true, defaultTargetLang: target },
          auth: guestAuth,
        },
      },
    }).body;
    expect(html).toContain(t('auth.setup', 'zh'));
    expect(html).toMatch(/<input[^>]*id="setup-seed-examples"[^>]*name="seedExamples"[^>]*type="checkbox"[^>]*checked/);
    expect(html).toMatch(/<input[^>]*id="setup-token"[^>]*required/);
    expect(html).toContain('docker compose exec -T lingualab cat /data/.setup_token');
    expect(html).toContain('按助手给出的方法查看令牌');
    expect(html).toMatch(/<button[^>]*lang="zh-CN"[^>]*aria-pressed="true"[^>]*>中文<\/button>/);
    expect(html).toContain('cat data/.setup_token');
    expect(html).not.toContain('cat .local-*-data/.setup_token');
    expect([...html.matchAll(/id="setup-([^"]+)"/g)].map(match => match[1])).toEqual([
      'target-lang', 'native-lang', 'site-title', 'subtitle', 'seed-examples', 'token', 'token-help', 'username', 'password', 'confirm',
    ]);
    expect(html).toContain('站点副标题 · 自动跟随学习语言');
    expect(html).toContain(`value="${title}"`);
    expect(html).toContain(`>${subtitle}</output>`);
    expect(html).not.toContain('role="tablist"');
  });

  it.each([
    ['InvalidToken', 'token', '初始化令牌无效。'],
    ['MismatchedPasswords', 'confirm', '两次输入的密码不一致。'],
  ] as const)('puts the %s message beside the invalid field', (variant, field, message) => {
    const html = ui.render(ui[variant], {
      props: { initialLocale: 'zh', initialSnapshot: {
        initialized: true, auth: guestAuth, siteConfig: { ...selfhostConfig, needsSetup: true },
      } },
    }).body;
    const group = html.split(`id="setup-${field}"`)[1].split('</div>')[0];
    expect(group).toContain('aria-invalid="true"');
    expect(group).toContain('aria-describedby="setup-error');
    expect(group).toContain(message);
    expect(html.match(/role="alert"/g)).toHaveLength(1);
  });

  it('mentions English fallback for an unsupported explanation language during setup', () => {
    const html = ui.render(ui.LoginPage, {
      props: {
        initialLocale: 'fr', initialMode: 'setup',
        initialSnapshot: { initialized: true, auth: guestAuth,
          siteConfig: { ...selfhostConfig, needsSetup: true, defaultTargetLang: 'en', defaultNativeLang: 'ko' } },
      },
    }).body;
    expect(html).toContain(t('auth.starterFallback', 'fr'));
    expect(html).not.toContain(t('auth.seedExamplesHint', 'fr'));
  });

  it('omits starter examples for a custom target language', () => {
    const ko = { ...BUILTIN_LANGUAGE_PROFILES[0], code: 'ko', name: 'Korean', nativeName: '한국어' };
    const html = ui.render(ui.LoginPage, {
      props: {
        initialLocale: 'en',
        initialSnapshot: {
          initialized: true,
          auth: guestAuth,
          siteConfig: { ...selfhostConfig, needsSetup: true, defaultTargetLang: 'ko', profiles: [...selfhostConfig.profiles, ko] },
        },
      },
    }).body;
    expect(html).toContain('id="setup-subtitle"');
    expect(html).toContain('한국어 Journal');
    expect(html).not.toContain('setup-seed-examples');
    expect(html).not.toContain(t('auth.seedExamples', 'en'));
  });

  it('renders Sign In and Invite Registration forms cleanly', () => {
    const loginHtml = ui.render(ui.LoginPage, {
      props: {
        initialSnapshot: { initialized: true, siteConfig: selfhostConfig, auth: guestAuth },
        initialMode: 'login',
      },
    }).body;
    expect(loginHtml).toContain('role="tablist"');
    expect(loginHtml).toContain('id="login-username"');
    expect(loginHtml).toContain('id="login-password"');

    const regLockedHtml = ui.render(ui.LoginPage, {
      props: {
        initialSnapshot: { initialized: true, siteConfig: selfhostConfig, auth: guestAuth },
        initialInvite: 'INV-42',
      },
    }).body;
    expect(regLockedHtml).toContain('id="reg-username"');
    expect(regLockedHtml).toContain('id="reg-invite"');
    expect(regLockedHtml).toContain('value="INV-42"');
    expect(regLockedHtml).toContain('required');

    const regOpenHtml = ui.render(ui.LoginPage, {
      props: {
        initialSnapshot: {
          initialized: true,
          siteConfig: { ...selfhostConfig, allowRegistration: true },
          auth: guestAuth,
        },
        initialMode: 'register',
      },
    }).body;
    expect(regOpenHtml).toContain('id="reg-invite"');
    expect(regOpenHtml).toMatch(/选填|Optional/);
  });

  it('renders signed-in banner with Studio link for owner only', () => {
    const ownerHtml = ui.render(ui.LoginPage, {
      props: { initialSnapshot: ownerSnapshot, initialLocale: 'en' },
    }).body;
    expect(ownerHtml).toContain('admin');
    expect(ownerHtml).toContain(t('auth.owner', 'en'));
    expect(ownerHtml).toContain('href="/studio"');
    expect(ownerHtml).toContain('href="/"');

    const memberHtml = ui.render(ui.LoginPage, {
      props: { initialSnapshot: { ...ownerSnapshot, auth: memberAuth }, initialLocale: 'en' },
    }).body;
    expect(memberHtml).toContain('lena');
    expect(memberHtml).toContain(t('auth.member', 'en'));
    expect(memberHtml).not.toContain('href="/studio"');
  });
});

describe('StudioPage SSR', () => {
  const settingsProps = {
    initialSnapshot: ownerSnapshot, initialTab: 'settings', initialLocale: 'en', initialSettings: sampleSettings,
  };
  const saveLabels = {
    zh: ['保存站点设置', '保存 AI 配置', '保存语音识别', '保存代理设置'],
    en: ['Save site settings', 'Save AI settings', 'Save ASR settings', 'Save proxy'],
    ja: ['サイト設定を保存', 'AI 設定を保存', '音声認識設定を保存', 'プロキシ設定を保存'],
    fr: ['Enregistrer les paramètres du site', 'Enregistrer les paramètres de l’IA', 'Enregistrer les paramètres de reconnaissance vocale', 'Enregistrer le proxy'],
    es: ['Guardar ajustes del sitio', 'Guardar ajustes de IA', 'Guardar ajustes de reconocimiento de voz', 'Guardar proxy'],
    de: ['Website-Einstellungen speichern', 'KI-Einstellungen speichern', 'Spracherkennung speichern', 'Proxy speichern'],
  };
  const configureAi = {
    zh: '配置 AI →', en: 'Configure AI →', ja: 'AI を設定 →',
    fr: 'Configurer l’IA →', es: 'Configurar IA →', de: 'KI einrichten →',
  };

  function settingsForm(html: string, section: SettingsSectionId) {
    const form = html.split(`id="settings-${section}"`)[1].split('</form>')[0];
    expect(form).not.toContain('<form');
    return form;
  }

  it.each(locales)('links every settings card and renders four independent clean forms in %s', initialLocale => {
    const html = ui.render(ui.StudioPage, { props: { ...settingsProps, initialLocale } }).body;
    const bar = html.split('<main')[1].split('</nav>')[0];
    const ids = ['site', 'llm', 'asr', 'proxy'] as const;
    const allIds = [...ids, 'cookies', 'invites', 'profiles'];
    expect(bar).toContain('<nav');
    expect([...bar.matchAll(/href="#settings-([^"]+)"/g)].map(m => m[1])).toEqual(allIds);
    expect([...html.matchAll(/<(?:form|section) [^>]*id="settings-([^"]+)"[^>]*scroll-mt-4/g)].map(m => m[1])).toEqual(allIds);
    expect([...html.matchAll(/<form [^>]*id="settings-([^"]+)"/g)].map(m => m[1])).toEqual(ids);
    expect(html).not.toMatch(/hover:opacity|rgba\(/);
    expect(bar).not.toContain('●');
    for (const [index, id] of ids.entries()) {
      const form = settingsForm(html, id);
      expect(form).not.toContain('●');
      expect(form.match(/type="submit"/g)).toHaveLength(1);
      expect(form).toMatch(/<button[^>]*type="submit"[^>]* disabled[ =>]/);
      expect(form.split('type="submit"')[1]).toContain(saveLabels[initialLocale][index]);
    }
  });

  it('scopes dirty indicators, conflicts, key blocking and the successful AI return action by card', () => {
    const html = ui.render(ui.SettingsDrafts, { props: settingsProps }).body;
    const bar = html.split('<main')[1].split('</nav>')[0];
    const site = settingsForm(html, 'site');
    const llm = settingsForm(html, 'llm');
    const asr = settingsForm(html, 'asr');
    const proxy = settingsForm(html, 'proxy');
    expect(bar.match(/●/g)).toHaveLength(2);
    for (const id of ['site', 'asr'] as const) {
      expect(bar.split(`href="#settings-${id}"`)[1].split('</a>')[0]).toContain('●');
      expect(settingsForm(html, id)).toContain('● Unsaved');
      expect(settingsForm(html, id)).toContain('Discard');
    }
    expect(site).toMatch(/role="alert"[^>]*>\s*Settings changed elsewhere.*save again\./);
    expect(site).not.toMatch(/type="submit"[^>]* disabled[ =>]/);
    expect(asr).toMatch(/type="submit"[^>]* disabled[ =>]/);
    expect(asr).toContain('The ASR origin changed');
    expect(llm.replace(/<!--.*?-->/g, '')).toMatch(/role="status"[^>]*>Saved<\/span>\s*<button[^>]*>\s*Return to Import →/);
    expect(llm + proxy).not.toMatch(/●|Discard|role="alert"/);
    expect(proxy).not.toContain('Return to Import');
    const unconfigured = ui.render(ui.SettingsDrafts, {
      props: { ...settingsProps, initialSettings: { ...sampleSettings, llmKeyOriginUnknown: true } },
    }).body;
    expect(unconfigured).not.toContain('Return to Import');
  });

  it.each(locales)('localizes the return action, dirty state, conflict and dormant ASR notice in %s', initialLocale => {
    const returnLabel = {
      zh: '返回导入素材 →', en: 'Return to Import →', ja: 'インポートに戻る →', fr: 'Retour à l’importation →',
      es: 'Volver a importar →', de: 'Zurück zum Import →',
    };
    const html = ui.render(ui.SettingsDrafts, {
      props: { ...settingsProps, initialLocale, initialSettings: { ...sampleSettings, asrProvider: 'none' } },
    }).body;
    const llm = settingsForm(html, 'llm');
    expect(llm).toContain(t('common.saved', initialLocale));
    expect(llm).toContain(returnLabel[initialLocale]);
    if (initialLocale !== 'en') {
      const forms = settingsForm(html, 'site') + settingsForm(html, 'asr');
      expect(forms).not.toMatch(/● Unsaved|Discard|Settings changed elsewhere|Saved key unused|Automatic transcription is off/);
    }
  });

  it.each(['', 'custom'])('changes only the endpoint when clicking each preset with "%s" models', model => {
    const recordClick = vi.fn();
    const llmModel = model && 'custom-llm';
    const asrModel = model && 'custom-asr';
    const initialSettings = { ...sampleSettings, llmModel, asrModel, recordClick };
    expect(ui.render(ui.PresetClicks, { props: { ...settingsProps, initialSettings } }).body).toContain('Presets');
    const ollama = 'http://localhost:11434/v1';
    const groq = 'https://api.groq.com/openai/v1';
    expect(recordClick.mock.calls).toEqual([
      ['OpenAI', apiEndpoints.openai, llmModel, groq, asrModel],
      ['DeepSeek', 'https://api.deepseek.com/v1', llmModel, groq, asrModel],
      ['OpenRouter', 'https://openrouter.ai/api/v1', llmModel, groq, asrModel],
      ['Groq', groq, llmModel, groq, asrModel],
      ['xAI', 'https://api.x.ai/v1', llmModel, groq, asrModel],
      ['Ollama', ollama, llmModel, groq, asrModel],
      ['OpenAI', ollama, llmModel, apiEndpoints.openai, asrModel],
      ['Groq', ollama, llmModel, groq, asrModel],
    ]);
  });

  it.each(apiProviders)('shows the %s endpoint, neutral model field and only applicable presets', llmProvider => {
    const llmBaseUrl = apiEndpoints[llmProvider];
    const initialSettings = { ...sampleSettings, llmProvider, llmBaseUrl, llmModel: '', hasLlmApiKey: false };
    const form = settingsForm(ui.render(ui.StudioPage, { props: { ...settingsProps, initialSettings } }).body, 'llm');
    const base = form.match(/<input id="cfg-llm-base"[^>]*>/)?.[0];
    expect(base).toContain(`placeholder="${llmBaseUrl}"`);
    expect(base).toContain(`value="${llmBaseUrl}"`);
    expect(form).toMatch(new RegExp(`<option value="${llmProvider}"[^>]*selected`));
    expect(form).toContain('id="cfg-llm-key"');
    expect(form).toContain('Model *');
    expect(form).toMatch(/id="cfg-llm-model"[^>]*placeholder="Enter model name"/);
    expect(form).not.toMatch(/id="cfg-llm-model"[^>]*value="[^"]+"|cfg-llm-model-hint|● Unsaved/);
    expect(form.includes('Presets')).toBe(llmProvider === 'openai');
  });

  it('keeps model and proxy drafts per provider while discarding cross-origin secrets', () => {
    const originalUrl = 'https://openai.example/v1';
    for (const [inspectProvider, url, model] of [
      ['openai', originalUrl, sampleSettings.llmModel],
      ['anthropic', 'https://anthropic.example/v1', 'second-model'],
      ['gemini', apiEndpoints.gemini, ''],
    ]) {
      const initialSettings = { ...sampleSettings, llmBaseUrl: originalUrl, inspectProvider };
      const form = settingsForm(ui.render(ui.ProviderSwitch, { props: { ...settingsProps, initialSettings } }).body, 'llm');
      expect(form).toContain(`value="${url}"`);
      expect(form.match(/id="cfg-llm-model"[^>]*value="([^"]*)"/)?.[1] ?? '').toBe(model);
      expect(form).not.toContain('typed-secret');
      expect(form).toContain('We cleared the typed key');
      expect(form.includes(sampleSettings.llmApiKeyMasked)).toBe(inspectProvider === 'openai');
      expect(form.includes('Enter a key for the new endpoint')).toBe(inspectProvider !== 'openai');
    }
  });

  it.each(locales)('offers all five providers and localized model guidance in %s', initialLocale => {
    const renderForm = (fields: Partial<StudioSettings>) => settingsForm(ui.render(ui.StudioPage, {
      props: { ...settingsProps, initialLocale, initialSettings: { ...sampleSettings, llmModel: '', ...fields } },
    }).body, 'llm');
    const api = renderForm({});
    expect([...api.matchAll(/<option value="([^"]*)"/g)].map(match => match[1]))
      .toEqual([...apiProviders, 'codex', 'claude']);
    for (const name of ['DeepSeek', 'OpenRouter', 'Ollama', 'Anthropic', 'Claude', 'Google', 'Gemini', 'codex exec', 'claude -p']) {
      expect(api).toContain(name);
    }
    const hint = api.match(/id="cfg-llm-model-hint"[^>]*>([^<]+)<\/p>/)?.[1];
    expect(hint).toBeTruthy();
    const proxy = renderForm({ llmProvider: 'anthropic', llmBaseUrl: 'https://proxy.example', hasLlmApiKey: false });
    expect(proxy).toContain(hint);
    expect(renderForm({ llmProvider: 'gemini', llmModel: 'model' })).not.toContain('cfg-llm-model-hint');
    const cli = renderForm({ llmProvider: 'codex' });
    expect(cli).toContain(`${t('studio.model', initialLocale)} (${t('common.optional', initialLocale)})`);
    expect(cli).not.toContain('cfg-llm-model-hint');
    if (initialLocale !== 'en') {
      expect(api + cli).not.toMatch(/Enter model name|Use the exact model name|Leave blank for CLI default|Local Codex CLI/);
    }
  });

  it('reveals the two ASR endpoint presets, model, endpoint and API key only for API transcription', () => {
    const asr = settingsForm(ui.render(ui.StudioPage, { props: settingsProps }).body, 'asr');
    for (const id of ['base', 'model', 'key']) expect(asr).toContain(`id="cfg-asr-${id}"`);
    expect(asr).toMatch(/>\s*OpenAI\s*<\/button>/);
    expect(asr).toMatch(/>\s*Groq\s*<\/button>/);
    expect(asr).toContain('Clear Key on save');
    expect(asr).not.toContain('Saved key unused');
    const noKeyAsr = settingsForm(ui.render(ui.StudioPage, {
      props: { ...settingsProps, initialSettings: { ...sampleSettings, hasAsrApiKey: false, asrKeyOriginUnknown: false } },
    }).body, 'asr');
    expect(noKeyAsr).not.toContain('Clear Key on save');
  });

  it.each(['none', 'faster_whisper'] as const)('discloses only relevant controls for %s with or without a dormant key', asrProvider => {
    for (const [hasAsrApiKey, asrKeyOriginUnknown] of [[true, false], [false, true], [false, false]]) {
      const initialSettings = { ...sampleSettings, asrProvider, hasAsrApiKey, asrKeyOriginUnknown };
      const asr = settingsForm(ui.render(ui.StudioPage, { props: { ...settingsProps, initialSettings } }).body, 'asr');
      expect(asr).not.toMatch(/id="cfg-asr-(base|key)"|Presets|>\s*(OpenAI|Groq)\s*<\/button>|role="alert"/);
      if (asrProvider === 'none') {
        expect(asr).not.toContain('id="cfg-asr-model"');
        expect(asr).toContain('Automatic transcription is off');
      } else {
        expect(asr).toContain('id="cfg-asr-model"');
        expect(asr).toContain('placeholder="Enter model name"');
        expect(asr).toContain('transcribes audio locally');
      }
      for (const text of ['Clear Key on save', 'Saved key unused', sampleSettings.asrApiKeyMasked]) {
        expect(asr.includes(text)).toBe(hasAsrApiKey || asrKeyOriginUnknown);
      }
    }
  });

  it.each(locales)('offers AI configuration once on the import form in %s even with a stale ready flag', initialLocale => {
    const props = {
      initialSnapshot: { ...ownerSnapshot, siteConfig: { ...selfhostConfig, hasLlmConfigured: true } }, initialLocale,
      initialSettings: { ...sampleSettings, llmKeyOriginUnknown: true },
    };
    const html = ui.render(ui.StudioPage, { props }).body;
    expect(html.split(configureAi[initialLocale])).toHaveLength(2);
    expect(html.split('<form')[1].split('type="submit"')[0]).toContain(configureAi[initialLocale]);
    const ready = ui.render(ui.StudioPage, { props: { ...props, initialSettings: sampleSettings } }).body;
    expect(ready).not.toContain(configureAi[initialLocale]);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*\sdisabled(?=[\s=>])/);
    expect(ready).not.toMatch(/<button[^>]*type="submit"[^>]*\sdisabled(?=[\s=>])/);
  });

  it.each(['queued', 'running', 'succeeded', 'failed'] as const)('keeps the %s result immediately before Queue Import Job', status => {
    const job = sampleJobs.find(j => j.status === status) ?? { ...sampleJobs[0], status, progressMessage: 'Queued for import' };
    const props = { initialSnapshot: ownerSnapshot, initialLocale: 'en', initialJobs: [job, ...sampleJobs.filter(j => j.id !== job.id)] };
    const html = ui.render(ui.StudioPage, { props: { ...props, initialLastSubmittedJobId: job.id } }).body;
    const form = html.split('<form')[1].split('</form>')[0];
    const inline = form.split('role="status"').at(-1)!.split('type="submit"')[0];
    expect(form).toContain('role="status"');
    expect(form).toContain('Queue Import Job');
    expect(inline).toContain(t(`status.${status}`, 'en'));
    expect(inline).toContain(`${job.id} · `);
    expect(inline).toContain(job.progressMessage);
    expect(inline).toContain('Jobs →');
    expect(inline).toContain('Close');
    if (status === 'succeeded') {
      expect(inline).toContain('href="/reading?id=R-2026-01"');
      expect(inline).toContain('href="/listening?id=EP-2026-02"');
      for (const id of job.lessonIds) expect(inline).toContain(`Start studying · ${id} ↗`);
    } else {
      expect(inline).not.toContain('Start studying');
    }
    if (status === 'failed') {
      expect(inline).toContain(job.error);
      expect(inline).toContain(`aria-label="Retry job · ${job.id}"`);
    } else {
      expect(inline).not.toContain('Retry job');
    }
    const dismissed = ui.render(ui.StudioPage, { props }).body.split('<form')[1].split('</form>')[0];
    expect(dismissed).not.toContain(job.id);
  });

  it('places profile validation errors just before the actions and deletion errors above the closed list', () => {
    const open = ui.render(ui.ProfileForm, { props: settingsProps }).body.split('id="settings-profiles"')[1];
    expect(open.split('<form')[0]).not.toContain('Invalid profile code');
    const form = open.split('<form')[1].split('</form>')[0];
    expect(form.split('id="prof-hints"')[1]).toMatch(/role="alert"[^>]*>\s*Invalid profile code\s*<\/div>.*?<button[^>]*>\s*Cancel.*?Save/s);
    const closed = ui.render(ui.SettingsDrafts, { props: settingsProps }).body.split('id="settings-profiles"')[1];
    expect(closed).not.toContain('<form');
    expect(closed).toMatch(/role="alert"[^>]*>\s*Could not delete profile.*BUILT-IN/s);
  });

  function renderInspection(inspection: YouTubeInspectResult) {
    const html = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialLocale: 'en', initialYtInspection: inspection },
    }).body;
    expect(html).toContain('data-testid="yt-inspect-result"');
    return html.split('data-testid="yt-inspect-result"')[1].split('class="studio-check"')[0];
  }

  it.each(locales)('limits reading aids to optional ruby and keeps dictionaries and dictation hints in the %s profile form', locale => {
    const html = ui.render(ui.ProfileForm, {
      props: { initialSnapshot: ownerSnapshot, initialLocale: locale, initialTab: 'settings', initialSettings: sampleSettings },
    }).body;
    const options = html.match(/<select id="prof-reading-aid"[^>]*>(.*?)<\/select>/s)?.[1] ?? '';
    expect([...options.matchAll(/<option value="([^"]*)"/g)].map(match => match[1])).toEqual(['', 'ruby']);
    expect(html).toContain('id="prof-dictionaries"');
    expect(html).toContain('id="prof-diacritic-hint"');
    expect(html).not.toContain('prof-speech-locales');
  });

  it.each(locales)('localizes the Studio tabs, inspection action, job status and retry in %s', locale => {
    const html = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialLocale: locale, initialJobs: sampleJobs },
    }).body;
    const tabs = html.split('role="tablist"')[1].split('</nav>')[0];
    const cjkUi = locale === 'zh' || locale === 'ja';
    expect(/<h1[^>]*font-ui-serif/.test(html)).toBe(cjkUi);
    const tabNav = html.split('role="tablist"')[0].split('<nav').at(-1);
    expect(tabNav).toContain(cjkUi ? 'font-ui-serif' : 'font-de');
    expect(tabNav).not.toContain('font-zh-ui');
    expect(html).toMatch(/<div[^>]*studio-shell[^>]*font-zh-ui/);
    expect(html).not.toMatch(/<(?:label|input|select)\b[^>]*font-ui-serif/);
    for (const key of ['studio.import', 'studio.sources', 'studio.jobs', 'studio.settings'] as const) {
      expect(tabs).toContain(t(key, locale));
    }
    expect(html).toContain(t('studio.inspectYouTube', locale));
    expect(html).toContain(t('studio.retryJob', locale));
    expect(html).toContain(t('status.failed', locale));
    expect(html).toMatch(/<button[^>]*id="yt-inspect-btn"[^>]*type="button"[^>]*disabled/);
    expect(html).not.toContain('data-testid="yt-inspect-result"');
  });

  it.each(['manual', 'auto'] as const)('previews %s captions with matched and available languages', captionStatus => {
    const card = renderInspection({ ...sampleInspection, captionStatus });
    expect(card).toMatch(/<h2[^>]*lang="de" dir="ltr"[^>]*font-de/);
    expect(card).toContain(sampleInspection.title);
    expect(card).toContain(sampleInspection.channel);
    expect(card).toContain('02:05');
    expect(card).toContain(captionStatus === 'manual' ? 'Manual captions' : 'Automatic captions');
    expect(card).toContain('· de-DE');
    expect(card).toContain('Use video captions');
    expect(card).toContain('Available caption languages');
    for (const lang of sampleInspection.availableCaptionLangs) expect(card).toContain(`>${lang}</span>`);
    const badge = card.match(/<dd[^>]*border[^>]*>/)?.[0] ?? '';
    expect(badge).toContain('border-[var(--ink-primary)]');
    expect(badge.includes('bg-[var(--ink-primary)]')).toBe(captionStatus === 'manual');
  });

  it('offers the subtitle panel and shows the warning when captions and ASR are unavailable', () => {
    const card = renderInspection({
      ...sampleInspection, durationSec: null, captionStatus: 'none', matchedCaptionLang: null,
      availableCaptionLangs: [], hasAsrConfigured: false, recommendedMode: 'manual_subtitles',
      warning: 'Check the provider and API key.',
    });
    expect(card).toContain('No matching captions');
    expect(card).toMatch(/<dd[^>]*border-\[var\(--signal-red\)\]/);
    expect(card).toContain('>—</dd>');
    expect(card).toContain('Speech recognition is not configured');
    expect(card).toContain('Check the provider and API key.');
    expect(card).toMatch(/<button[^>]*aria-expanded="false"[^>]*>\s*Provide subtitles manually/);
    expect(card).not.toContain('Available caption languages');
  });

  it('explains automatic ASR when no captions match the target language', () => {
    const card = renderInspection({
      ...sampleInspection, captionStatus: 'none', matchedCaptionLang: null,
      availableCaptionLangs: ['it'], recommendedMode: 'asr', durationSec: 3661,
    });
    expect(card).toContain('1:01:01');
    expect(card).toContain('Use speech recognition');
    expect(card).toContain('automatically unless you paste subtitles');
    expect(card).toContain('>it</span>');
    expect(card).not.toContain('Speech recognition is not configured');
  });

  it.each(['import', 'jobs'])('shows a retry action only for each failed job in %s', initialTab => {
    const html = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot, initialLocale: 'en', initialTab,
        initialJobs: [...sampleJobs, { ...sampleJobs[2], id: 'another-failure', error: null }],
      },
    }).body;
    const section = initialTab === 'import' ? html.split('<aside')[1].split('</aside>')[0] : html;
    expect([...section.matchAll(/<button[^>]*aria-label="Retry job · ([^"]+)"[^>]*>\s*Retry job/g)].map(m => m[1]))
      .toEqual(['job-fail-3', 'another-failure']);
  });

  it('puts direct study links and a close control in the job completion banner', () => {
    const initialLiveLessons = ui.collectCompletedJobLessons(new Map([['job-ok-2', 'running']]), sampleJobs, sampleLessons);
    const html = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialLocale: 'en', initialLiveLessons },
    }).body;
    const banner = html.split('<main')[1].split('role="status"')[1].split('</button>')[0];
    expect(banner).toContain('Job completed.');
    expect(banner).toContain('href="/reading?id=R-2026-01"');
    expect(banner).toContain('href="/listening?id=EP-2026-02"');
    expect(banner.match(/Start studying/g)).toHaveLength(2);
    expect(banner).toContain('Close');
  });

  it('renders native language quick presets below the input and marks the configured language', () => {
    const html = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot, initialTab: 'settings', initialLocale: 'fr',
        initialSettings: { ...sampleSettings, defaultNativeLang: 'es' },
      },
    }).body;
    const row = html.split('id="cfg-native"')[1].split('id="cfg-level"')[0];
    const presets = [...row.matchAll(/<button[^>]*lang="([^"]+)"[^>]*aria-pressed="(true|false)"[^>]*>\s*([^<]+)<\/button>/g)];
    expect(presets.map(m => m[1])).toEqual(['zh-CN', 'en', 'ja', 'fr', 'es', 'de', 'ko']);
    expect(presets.map(m => m[3].trim())).toEqual(['中文', 'English', '日本語', 'Français', 'Español', 'Deutsch', '한국어']);
    expect(presets.filter(m => m[2] === 'true').map(m => m[1])).toEqual(['es']);
  });

  it('places language and level before the editable title and fixed subtitle', () => {
    const html = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot,
        initialTab: 'settings', initialLocale: 'zh',
        initialSettings: { ...sampleSettings, ...ui.changeSettingsTarget(sampleSettings, 'ja') },
      },
    }).body;
    expect([...html.matchAll(/id="cfg-([^"]+)"/g)].slice(0, 5).map(match => match[1])).toEqual([
      'target', 'native', 'level', 'title', 'subtitle',
    ]);
    expect(html).toMatch(/<input[^>]*id="cfg-title"[^>]*value="日本語ラボ"/);
    expect(html).not.toMatch(/<input[^>]*id="cfg-subtitle"/);
    expect(html).toMatch(/<output[^>]*id="cfg-subtitle"[^>]*>日本語精読・精聴ジャーナル<\/output>/);
    expect(html).toContain('固定使用所选学习语言，切换语言时自动更新');
    expect(html).toContain('站点设置');
    expect(html).toContain('已同步');
  });

  it('renders loading state with default props and enforces all access guards', () => {
    const loadingHtml = ui.render(ui.StudioPage, { props: { initialLocale: 'en' } }).body;
    expect(loadingHtml).toContain(t('common.loading', 'en'));

    const moengineHtml = ui.render(ui.StudioPage, {
      props: {
        initialLocale: 'en',
        initialSnapshot: {
          initialized: true,
          siteConfig: createDefaultSiteConfig('moengine'),
          auth: guestAuth,
        },
      },
    }).body;
    expect(moengineHtml).toContain('STUDIO UNAVAILABLE');
    expect(moengineHtml).toContain('href="/"');

    const guestHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: { initialized: true, siteConfig: selfhostConfig, auth: guestAuth },
      },
    }).body;
    expect(guestHtml).toContain('href="/login?return_to=%2Fstudio"');

    const memberHtml = ui.render(ui.StudioPage, {
      props: {
        initialLocale: 'en',
        initialSnapshot: { initialized: true, siteConfig: selfhostConfig, auth: memberAuth },
      },
    }).body;
    expect(memberHtml).toContain(t('auth.member', 'en'));
    expect(memberHtml).toContain('Owner Privileges Required');
    expect(memberHtml).toContain('lena');
  });

  it('renders owner folio header and all 5 Import source types with LLM warning and live jobs', () => {
    const ytHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot,
        initialTab: 'import',
        initialImportKind: 'youtube',
        initialJobs: sampleJobs,
        initialLocale: 'en',
      },
    }).body;
    expect(ytHtml).toContain('href="/studio" aria-current="page"');
    expect(ytHtml).toContain('href="/vocabulary"');
    expect(ytHtml).toContain('href="/grammar"');
    expect(ytHtml).toContain('href="/archive"');
    expect(ytHtml).toContain('Configure AI →');
    expect(ytHtml).toContain('id="yt-url"');
    const sourceTabs = ytHtml.split('studio-sources')[1].split('</div>')[0];
    const buttons = sourceTabs.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(5);
    expect(sourceTabs).not.toContain('uppercase');
    expect(buttons.filter(button => button.includes('aria-selected="true"'))).toHaveLength(1);
    expect(buttons.every(button => button.includes('role="tab"'))).toBe(true);
    expect(ytHtml).toContain('LIVE JOB QUEUE');
    expect(ytHtml).toContain('job-run-1');
    expect(ytHtml).toContain('href="/reading?id=R-2026-01"');
    expect(ytHtml).toContain('href="/listening?id=EP-2026-02"');
    expect(ytHtml).not.toMatch(/hover:opacity|rgba\(/);

    const zhHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot,
        initialTab: 'import',
        initialImportKind: 'youtube',
        initialJobs: sampleJobs,
        initialLocale: 'zh',
      },
    }).body;
    expect(zhHtml).toContain('实时导入队列');
    expect(zhHtml).toContain('工作室');

    const webHtml = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialTab: 'import', initialImportKind: 'web' },
    }).body;
    expect(webHtml).toContain('id="web-url"');

    const textHtml = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialTab: 'import', initialImportKind: 'text' },
    }).body;
    expect(textHtml).toContain('id="txt-body"');

    const audioHtml = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialTab: 'import', initialImportKind: 'audio' },
    }).body;
    expect(audioHtml).toContain('accept=".mp3,.m4a,.wav,.ogg,.webm,.opus,audio/*"');
    expect(audioHtml).toContain('id="audio-sub"');

    const podcastHtml = ui.render(ui.StudioPage, {
      props: { initialSnapshot: ownerSnapshot, initialTab: 'import', initialImportKind: 'podcast' },
    }).body;
    expect(podcastHtml).toContain('id="pod-feed"');
    expect(podcastHtml).toContain('id="pod-ep"');
  });

  it.each(['claude', 'codex'] as const)('shows %s as ready without a key and hides API controls', llmProvider => {
    const props = {
      initialSnapshot: ownerSnapshot, initialLocale: 'en',
      initialSettings: { ...sampleSettings, llmProvider, llmModel: '', hasLlmApiKey: false },
    };
    const imported = ui.render(ui.StudioPage, { props }).body;
    expect(imported).toContain('Queue Import Job');
    expect(imported).not.toMatch(/<button[^>]*type="submit"[^>]*\sdisabled(?=[\s=>])/);
    expect(imported).not.toContain('[LLM REQUIRED]');

    const body = ui.render(ui.StudioPage, {
      props: {
        ...props, initialTab: 'settings',
        initialSettings: { ...props.initialSettings, hasLlmApiKey: true, llmKeyOriginUnknown: true },
      },
    }).body;
    expect(body).toContain('no extra API cost');
    expect(body).not.toContain('id="cfg-llm-base"');
    expect(body).not.toContain('id="cfg-llm-key"');
    expect(settingsForm(body, 'llm')).not.toContain('Presets');
    expect(body).not.toContain(sampleSettings.llmApiKeyMasked);
    expect(body).not.toContain('The saved LLM key has no verified origin');
    expect(body).not.toContain('The LLM origin changed');
    expect(body).toContain('id="cfg-asr-key"');
    expect(body).toContain('id="cfg-llm-model"');
    expect(body).toContain('Model (Optional)');
    expect(body).toContain('placeholder="Leave blank for CLI default"');
    expect(body).toContain('Leave Model blank for the CLI default.');
    expect(body).toContain(llmProvider === 'codex' ? 'codex exec' : 'claude -p');
    const custom = ui.render(ui.StudioPage, {
      props: { ...settingsProps, initialSettings: { ...props.initialSettings, llmModel: 'local-model' } },
    }).body;
    expect(custom).toMatch(/id="cfg-llm-model"[^>]*value="local-model"/);
  });

  it('warns the owner about legacy keys whose origins are unknown', () => {
    const body = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot, initialTab: 'settings', initialLocale: 'en',
        initialSettings: { ...sampleSettings, llmKeyOriginUnknown: true, asrKeyOriginUnknown: true },
      },
    }).body;
    expect(body).toContain('The saved LLM key has no verified origin');
    expect(body).toContain('The saved ASR key has no verified origin');
    expect(body).toContain('re-enter the key or select Clear Key on save');
  });

  it('uses the lesson language and direction for titles and fallback lead text', () => {
    const lessons = [
      ...sampleLessons,
      { ...sampleLessons[0], id: 'ko', targetLang: 'ko', title: '아침' },
      { ...sampleLessons[0], id: 'ar', targetLang: 'ar', title: '', leadText: 'صباح' },
    ];
    const html = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: { ...ownerSnapshot, contentIndex: { ...ownerSnapshot.contentIndex, lessons } },
        initialTab: 'jobs', initialLocale: 'en',
      },
    }).body;
    expect(html).toMatch(/<span lang="de" dir="ltr"[^>]*font-de[^>]*>Energiewende im Alltag/);
    expect(html).toMatch(/<span lang="ja" dir="ltr"[^>]*font-target font-target-cjk[^>]*>東京の朝/);
    expect(html).toMatch(/<span lang="ko" dir="ltr"[^>]*font-target font-target-cjk[^>]*>아침/);
    expect(html).toMatch(/<span lang="ar" dir="rtl"[^>]*font-target font-target-rtl[^>]*>صباح/);
  });

  it('shows a scheduled run in place and prevents starting it twice', () => {
    const props = {
      initialSnapshot: ownerSnapshot, initialLocale: 'zh', initialTab: 'subscriptions',
      initialSources: sampleSources, initialSettings: sampleSettings,
      initialJobs: [{ ...sampleJobs[0], kind: 'source_run', sourceId: 'src-1', status: 'running',
        progressMessage: 'Analyzing item 1/2: A short film' }],
    };
    const html = ui.render(ui.StudioPage, { props }).body.replace(/<!--.*?-->/gs, '');
    expect(html).toContain('正在制课 1/2: A short film');
    expect(html).not.toContain('yt-dlp rate limited');
    expect(html).toMatch(/<button[^>]*disabled[^>]*>\s*立即运行\s*<\/button>/);
  });

  it.each(locales)('requires AI for new subscriptions in %s, but still allows pausing', initialLocale => {
    const props = {
      initialSnapshot: ownerSnapshot, initialLocale, initialTab: 'subscriptions',
      initialSources: [...sampleSources, { ...sampleSources[0], id: 'paused', enabled: false }],
    };
    const html = ui.render(ui.StudioPage, { props }).body.replace(/<!--.*?-->/gs, '');
    expect(html.split(configureAi[initialLocale])).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*\sdisabled(?=[\s=>])/);
    const buttons = [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)];
    const runs = buttons.filter(m => m[2].trim() === t('studio.run', initialLocale));
    expect(runs).toHaveLength(2);
    for (const run of runs) expect(run[1]).toMatch(/\sdisabled(?=[\s=>])/);
    if (initialLocale === 'en') {
      expect(buttons.find(m => m[2].trim() === 'Disable')?.[1]).not.toMatch(/\sdisabled(?=[\s=>])/);
      expect(buttons.find(m => m[2].trim() === 'Enable')?.[1]).toMatch(/\sdisabled(?=[\s=>])/);
    }
    const ready = ui.render(ui.StudioPage, { props: { ...props, initialSettings: sampleSettings } }).body;
    expect(ready).not.toContain(configureAi[initialLocale]);
    expect(ready).not.toMatch(/<button[^>]*type="submit"[^>]*\sdisabled(?=[\s=>])/);
  });

  it.each(['en', 'ja', 'ko'])('selects only available examples for the %s learner', defaultTargetLang => {
    const html = ui.render(ui.StudioPage, { props: {
      initialSnapshot: { ...ownerSnapshot, siteConfig: { ...selfhostConfig, defaultTargetLang } },
      initialTab: 'jobs', initialLocale: 'en',
    } }).body;
    const checked = [...html.matchAll(/<input[^>]*type="checkbox"[^>]*value="([^"]+)"[^>]*\schecked\b/g)];
    expect(checked.map(m => m[1])).toEqual(defaultTargetLang === 'ko' ? [] : [defaultTargetLang]);
  });

  it('renders Subscriptions, Jobs & Lessons, and Settings & Access tabs completely', () => {
    const subsHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot,
        initialTab: 'subscriptions',
        initialSources: sampleSources,
        initialLocale: 'en',
      },
    }).body;
    expect(subsHtml).toContain('id="src-kind"');
    expect(subsHtml).toContain('Japanese · 日本語');
    expect(subsHtml).toContain('Easy German');
    expect(subsHtml).toContain('yt-dlp rate limited');
    expect(subsHtml).toContain('YouTube');
    expect(subsHtml).not.toMatch(/>\s*youtube_channel\s*</);

    const jobsHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: ownerSnapshot,
        initialTab: 'jobs',
        initialJobs: sampleJobs,
        initialLocale: 'en',
      },
    }).body;
    expect(jobsHtml).toContain(t('studio.examples', 'en'));
    for (const profile of BUILTIN_LANGUAGE_PROFILES) {
      expect(jobsHtml).toContain('>' + languageLabel(profile, 'en') + '<');
    }
    expect(jobsHtml).not.toContain('English · English');
    expect(jobsHtml).toContain('AUTO-POLL 3S');
    expect(jobsHtml).toContain('HTTP 403 Forbidden from upstream feed');
    expect(jobsHtml).toContain('Energiewende im Alltag');
    expect(jobsHtml).toContain(t('common.example', 'en'));

    const customProfile: LanguageProfile = {
      ...BUILTIN_LANGUAGE_PROFILES[0],
      code: 'ko',
      name: 'Korean',
      nativeName: '한국어',
    };
    const settingsHtml = ui.render(ui.StudioPage, {
      props: {
        initialSnapshot: {
          ...ownerSnapshot,
          siteConfig: {
            ...selfhostConfig,
            hasLlmConfigured: true,
            profiles: [...BUILTIN_LANGUAGE_PROFILES, customProfile],
          },
        },
        initialTab: 'settings',
        initialSettings: sampleSettings,
        initialInvites: sampleInvites,
        initialUsers: sampleUsers,
        initialLocale: 'en',
      },
    }).body;
    expect(settingsHtml).toContain('SITE &amp; ACCESS');
    expect(settingsHtml).toContain('Fixed in the target language; updates automatically when switching languages');
    expect(settingsHtml).toContain('>SPRACHJOURNAL</output>');
    expect(settingsHtml).toMatch(/<nav[^>]*lang="en"[^>]*font-de/);
    expect(settingsHtml).toContain('value="claude">Local Claude Code CLI (claude -p)');
    expect(settingsHtml).toContain('id="cfg-llm-base"');
    expect(settingsHtml).toContain('id="cfg-llm-key"');
    expect(settingsHtml).toContain('sk-••••9999');
    expect(settingsHtml).toContain('gsk-••••1234');
    expect(settingsHtml.match(/Clear Key on save/g)).toHaveLength(2);
    expect(settingsHtml).toContain('id="cfg-proxy"');
    expect(settingsHtml).toContain('id="cookies-txt"');
    expect(settingsHtml).toContain('Cookies configured');
    expect(settingsHtml).not.toMatch(/<h2[^>]*uppercase/);
    expect(settingsHtml).toContain('YouTube VPS Anti-Bot Proxy');
    const cookies = settingsHtml.split('id="settings-cookies"')[1].split('</section>')[0];
    const footer = cookies.slice(cookies.indexOf('</textarea>'));
    expect(footer).toContain('flex flex-wrap items-center justify-end gap-2.5');
    expect(footer).toMatch(/<button[^>]*>\s*Save\s*<\/button>\s*(?:<!--.*?-->\s*)*<button[^>]*>\s*Delete\s*<\/button>/);
    expect(settingsHtml).toContain('INV-ACTIVE-1');
    expect(settingsHtml).toContain('INV-REVOKED-2');
    expect(settingsHtml).toContain(t('studio.users', 'en'));
    expect(settingsHtml).toContain('BUILT-IN');
    expect(settingsHtml).toContain('CUSTOM');
    expect(settingsHtml).toContain('한국어');
  });
});
