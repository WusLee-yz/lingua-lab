<script module lang="ts">
  import {
    getLanguageProfile, getTargetLanguagePublication, isDefaultSiteTitle, syncUiLocaleToNativeLang,
  } from '../../lib/languages';
  import type { SelfHostStudioClient } from '../../lib/selfhost-client';
  import type { TranslationKey } from '../../lib/i18n';
  import type {
    DictionaryLinkDef, GrammarCategoryDef, InviteRecord, JobRecord, LanguageProfile, LessonSummary,
    ReadingAidConfig, SiteConfig, StudioSettings, StudioSettingsUpdate,
  } from '../../lib/types';

  export type StudioTab = 'import' | 'subscriptions' | 'jobs' | 'settings';
  export type SettingsSectionId = 'site' | 'llm' | 'asr' | 'proxy';
  export type ImportKind = 'youtube' | 'web' | 'text' | 'audio' | 'podcast';

  const SETTINGS_SECTIONS: readonly SettingsSectionId[] = ['site', 'llm', 'asr', 'proxy'];
  const SETTINGS_FIELDS = {
    site: ['siteTitle', 'defaultTargetLang', 'defaultNativeLang', 'defaultLevel', 'publicRead', 'allowRegistration'],
    llm: ['llmProvider', 'llmBaseUrl', 'llmModel'],
    asr: ['asrProvider', 'asrBaseUrl', 'asrModel'],
    proxy: ['ytdlpProxy'],
  } as const;

  const DEFAULT_LLM_BASE_URLS = {
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com',
    gemini: 'https://generativelanguage.googleapis.com/v1beta',
  };
  const EMPTY_LLM_MODELS = { openai: '', anthropic: '', gemini: '', codex: '', claude: '' };
  const OPENAI_ENDPOINT = { label: 'OpenAI', url: DEFAULT_LLM_BASE_URLS.openai };
  const GROQ_ENDPOINT = { label: 'Groq', url: 'https://api.groq.com/openai/v1' };
  const ASR_PRESETS = [OPENAI_ENDPOINT, GROQ_ENDPOINT] as const;
  const LLM_PRESETS = [
    OPENAI_ENDPOINT,
    { label: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
    { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
    GROQ_ENDPOINT,
    { label: 'xAI', url: 'https://api.x.ai/v1' },
    { label: 'Ollama', url: 'http://localhost:11434/v1' },
  ] as const;

  function isLlmApiProvider(provider: StudioSettings['llmProvider']): provider is keyof typeof DEFAULT_LLM_BASE_URLS {
    return provider === 'openai' || provider === 'anthropic' || provider === 'gemini';
  }

  function isOfficialDefaultLlmUrl(url: string): boolean {
    return Object.values(DEFAULT_LLM_BASE_URLS).includes(url.trim().replace(/\/+$/, ''));
  }

  export function isStudioLlmConfigured(
    settings: StudioSettings | null, siteConfig: Pick<SiteConfig, 'hasLlmConfigured'>,
  ): boolean {
    if (!settings) return Boolean(siteConfig.hasLlmConfigured);
    if (settings.llmProvider === 'codex' || settings.llmProvider === 'claude') return true;
    return !settings.llmKeyOriginUnknown && Boolean(settings.llmModel.trim()) && Boolean(settings.llmBaseUrl.trim())
      && (settings.hasLlmApiKey || !isOfficialDefaultLlmUrl(settings.llmBaseUrl));
  }

  export function isAsrKeyRequired(opts: {
    settingsLoaded: boolean;
    settings: StudioSettings | null;
    cfgAsrProvider: StudioSettings['asrProvider'];
    cfgAsrBaseUrl: string;
    cfgAsrApiKey: string;
    clearAsrApiKey: boolean;
  }): boolean {
    return opts.cfgAsrProvider === 'openai_whisper' && opts.settingsLoaded && Boolean(opts.settings?.hasAsrApiKey)
      && !opts.clearAsrApiKey && !opts.cfgAsrApiKey.trim()
      && providerOriginChanged(opts.settings?.asrBaseUrl ?? '', opts.cfgAsrBaseUrl);
  }

  export function formatInspectionDuration(seconds: number | null | undefined): string {
    if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '—';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = String(Math.floor(total / 60) % 60).padStart(2, '0');
    const rest = String(total % 60).padStart(2, '0');
    return `${hours ? hours + ':' : ''}${minutes}:${rest}`;
  }

  export function retryErrorKey(error: unknown): TranslationKey {
    switch (error instanceof Error ? error.message : error) {
      case 'job_not_retryable': return 'studio.jobNotRetryable';
      case 'audio_file_expired': return 'studio.audioFileExpired';
      case 'source_already_running': return 'studio.sourceAlreadyRunning';
      case 'unknown_source': return 'studio.unknownSource';
      case 'unknown_job': return 'studio.unknownJob';
      default: return 'studio.retryError';
    }
  }

  export function parseOptionalPositiveNumber(val: string | number | null | undefined): number | null {
    const value = Number(val);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  export function providerOrigin(value: string): string | null {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
      return url.origin;
    } catch {
      return null;
    }
  }

  export function providerOriginChanged(saved: string, current: string): boolean {
    if (saved.trim() === current.trim()) return false;
    const origin = providerOrigin(current);
    return !origin || origin !== providerOrigin(saved);
  }

  export function pendingKeyForUrl(key: string, origin: string | null, url: string): string {
    return origin && origin === providerOrigin(url) ? key : '';
  }

  export function changeSettingsTarget(
    current: Pick<StudioSettings, 'defaultTargetLang' | 'defaultLevel' | 'siteTitle'>,
    nextLang: string, profiles?: readonly LanguageProfile[],
  ) {
    const previous = getLanguageProfile(current.defaultTargetLang, profiles);
    const next = getLanguageProfile(nextLang, profiles);
    const autoTitle = isDefaultSiteTitle(current.siteTitle, profiles)
      || current.siteTitle.trim() === getTargetLanguagePublication(current.defaultTargetLang, profiles).defaultTitle;
    return {
      defaultTargetLang: nextLang,
      defaultLevel: current.defaultLevel === previous.defaultLevel || !next.levels.includes(current.defaultLevel)
        ? next.defaultLevel : current.defaultLevel,
      siteTitle: autoTitle ? getTargetLanguagePublication(nextLang, profiles).defaultTitle : current.siteTitle,
    };
  }

  export function diffSettings(
    saved: StudioSettings, form: StudioSettingsUpdate, profiles?: readonly LanguageProfile[],
  ): StudioSettingsUpdate {
    const update: StudioSettingsUpdate = {};
    for (const section of SETTINGS_SECTIONS) {
      Object.assign(update, diffSettingsSection(section, saved, form, profiles));
    }
    return update;
  }

  export function diffSettingsSection(
    section: SettingsSectionId, saved: StudioSettings, form: StudioSettingsUpdate, profiles?: readonly LanguageProfile[],
  ): StudioSettingsUpdate {
    const update: StudioSettingsUpdate = {};
    const usesLlmApi = isLlmApiProvider(form.llmProvider ?? saved.llmProvider);
    const asrProvider = form.asrProvider ?? saved.asrProvider;
    if (saved.settingsVersion !== undefined) update.expectedVersion = saved.settingsVersion;
    for (const field of SETTINGS_FIELDS[section]) {
      if (field === 'llmBaseUrl' && !usesLlmApi) continue;
      if (field === 'asrBaseUrl' && asrProvider !== 'openai_whisper') continue;
      if (field === 'asrModel' && asrProvider === 'none') continue;
      const raw = form[field];
      if (raw === undefined || raw === saved[field]) continue;
      const value = typeof raw === 'string' ? raw.trim() : raw;
      if (value !== saved[field]) Object.assign(update, { [field]: value });
    }
    if (update.defaultTargetLang) {
      update.siteSubtitle = getTargetLanguagePublication(update.defaultTargetLang, profiles).subtitle;
    }
    if (section === 'llm' && usesLlmApi) {
      if (form.clearLlmApiKey) update.clearLlmApiKey = true;
      else if (form.llmApiKey?.trim()) update.llmApiKey = form.llmApiKey.trim();
    }
    if (section === 'asr') {
      if (form.clearAsrApiKey) update.clearAsrApiKey = true;
      else if (asrProvider === 'openai_whisper' && form.asrApiKey?.trim()) update.asrApiKey = form.asrApiKey.trim();
    }
    return update;
  }

  export function hasSettingsChanges(update: StudioSettingsUpdate): boolean {
    return Object.keys(update).some(key => key !== 'expectedVersion');
  }

  export function sectionsToSyncAfterServerUpdate(
    dirtyBefore: readonly SettingsSectionId[], savedSection: SettingsSectionId, conflict: boolean,
  ): SettingsSectionId[] {
    return SETTINGS_SECTIONS.filter(section => !dirtyBefore.includes(section) || (!conflict && section === savedSection));
  }

  export async function saveStudioSettings(
    studio: Pick<SelfHostStudioClient, 'updateSettings' | 'getSettings'>, update: StudioSettingsUpdate,
  ) {
    try {
      const { settings } = await studio.updateSettings(update);
      return { settings, conflict: false };
    } catch (err) {
      if ((err as { status?: number })?.status !== 409) throw err;
      const { settings } = await studio.getSettings();
      return { settings, conflict: true };
    }
  }

  export function inviteShareUrl(code: string): string {
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    return `${origin}/login#invite=${encodeURIComponent(code)}`;
  }

  export function splitCommaList(value: string): string[] {
    return value
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }

  export function parseGrammarCategoriesInput(text: string): GrammarCategoryDef[] {
    const rows = text
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    const categories: GrammarCategoryDef[] = [];
    for (const row of rows) {
      const parts = row.split('|').map(part => part.trim());
      const id = parts[0]?.toLowerCase().replace(/[^a-z0-9_-]+/g, '_');
      if (!id) continue;
      const zh = parts[1] || parts[2] || id;
      const en = parts[2] || parts[1] || id;
      categories.push({ id, label: { zh, en } });
    }
    if (!categories.length) {
      return [{ id: 'general', label: { zh: '综合语法', en: 'General Grammar' } }];
    }
    return categories;
  }

  export function parseDictionariesInput(text: string): DictionaryLinkDef[] {
    const dictionaries: DictionaryLinkDef[] = [];
    const ids = new Set<string>();
    for (const line of text.split(/\r?\n/)) {
      const parts = line.split('|').map(part => part.trim());
      if (parts.length !== 2 && parts.length !== 3) continue;
      const [label, urlTemplate] = parts.slice(-2);
      if (!label || !urlTemplate.startsWith('https://') || !urlTemplate.includes('{q}')
        || /[\s\x00-\x1f\x7f-\x9f]/.test(urlTemplate) || !providerOrigin(urlTemplate)) continue;
      const id = (parts[0] || label).toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, '-').replace(/^-|-$/g, '');
      if (!id || ids.has(id)) continue;
      ids.add(id);
      dictionaries.push({ id, label, urlTemplate });
    }
    return dictionaries;
  }

  export function resolveLessonHref(lessonId: string, lessons: readonly LessonSummary[]): string {
    const found = lessons.find(lesson => lesson.id === lessonId);
    const type = found?.type ?? (/^(EP|L|LIS)/i.test(lessonId) ? 'listening' : 'reading');
    return `/${type}?id=${encodeURIComponent(lessonId)}`;
  }

  export function collectCompletedJobLessons(
    prevStatuses: Map<string, JobRecord['status']>,
    nextJobs: readonly JobRecord[],
    lessons: readonly LessonSummary[],
    includeNewSubscriptions = false,
  ): Array<{ id: string; href: string }> {
    const ids = new Set<string>();
    for (const job of nextJobs) {
      const prev = prevStatuses.get(job.id);
      const subscription = job.kind === 'source_run';
      // Scheduled checks may start and finish between polls, or publish only some items.
      if (prev !== 'queued' && prev !== 'running' && !(subscription && includeNewSubscriptions && !prev)) continue;
      if (job.status !== 'succeeded' && !(subscription && job.status === 'failed')) continue;
      for (const id of job.lessonIds) ids.add(id);
    }
    return Array.from(ids, id => ({ id, href: resolveLessonHref(id, lessons) }));
  }

  export function getInviteStatus(
    invite: InviteRecord,
    nowMs = Date.now(),
  ): 'active' | 'revoked' | 'exhausted' | 'expired' {
    if (invite.revoked) return 'revoked';
    if (invite.maxUses != null && invite.uses >= invite.maxUses) return 'exhausted';
    if (invite.expiresAt && Date.parse(invite.expiresAt) <= nowMs) return 'expired';
    return 'active';
  }
</script>

<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import TopNav from '../shared/TopNav.svelte';
  import { inspectCookieFile } from '../../lib/cookie-file';
  import { languageLabel, NATIVE_LANG_PRESETS, resolveUiLocaleFromLang, getUiLocale, subscribeUiLocale, t } from '../../lib/i18n';
  import { BUILTIN_LANGUAGE_PROFILES, getPublication } from '../../lib/languages';
  import { getLabStore, type LabSnapshot } from '../../lib/sync-store';
  import type {
    SourceRecord,
    StudioUserRecord,
    UiLocale,
    YouTubeInspectResult,
  } from '../../lib/types';

  export interface Props {
    initialSnapshot?: Partial<LabSnapshot>;
    initialTab?: StudioTab;
    initialImportKind?: ImportKind;
    initialYtInspection?: YouTubeInspectResult | null;
    initialLiveLessons?: Array<{ id: string; href: string }>;
    initialJobs?: JobRecord[];
    initialLastSubmittedJobId?: string | null;
    initialSources?: SourceRecord[];
    initialSettings?: StudioSettings | null;
    initialInvites?: InviteRecord[];
    initialUsers?: StudioUserRecord[];
    initialLocale?: UiLocale;
  }

  let {
    initialSnapshot,
    initialTab = 'import',
    initialImportKind = 'youtube',
    initialYtInspection = null,
    initialLiveLessons = [],
    initialJobs,
    initialLastSubmittedJobId = null,
    initialSources,
    initialSettings,
    initialInvites,
    initialUsers,
    initialLocale,
  }: Props = $props();

  const store = getLabStore();
  const snap = $derived(initialSnapshot ? { ...$store, ...initialSnapshot } : $store);
  const siteConfig = $derived(snap.siteConfig);
  const auth = $derived(snap.auth);
  const sync = $derived(snap.sync);
  const profiles = $derived(siteConfig.profiles?.length ? siteConfig.profiles : BUILTIN_LANGUAGE_PROFILES);
  const builtinCodes = new Set(BUILTIN_LANGUAGE_PROFILES.map(p => p.code.toLowerCase()));
  const lessons = $derived(
    [...snap.contentIndex.lessons].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)),
  );

  let localeOverride = $state<UiLocale | null>(null);
  const uiLocale = $derived<UiLocale>(localeOverride ?? initialLocale ?? getUiLocale());
  let tabOverride = $state<StudioTab | null>(null);
  let importKindOverride = $state<ImportKind | null>(null);

  const activeTab = $derived<StudioTab>(tabOverride ?? initialTab);
  const importKind = $derived<ImportKind>(importKindOverride ?? initialImportKind);

  const isOwnerReady = $derived(
    (snap.initialized || auth.checked)
    && siteConfig.mode === 'selfhost'
    && !siteConfig.needsSetup
    && auth.canWrite
    && auth.role === 'owner',
  );

  // Studio server data
  let jobsState = $state<JobRecord[] | null>(null);
  let sourcesState = $state<SourceRecord[] | null>(null);
  let settingsState = $state<StudioSettings | null | undefined>(undefined);
  let invitesState = $state<InviteRecord[] | null>(null);
  let usersState = $state<StudioUserRecord[] | null>(null);

  const jobs = $derived(jobsState ?? initialJobs ?? []);
  const sources = $derived(sourcesState ?? initialSources ?? []);
  const settings = $derived(settingsState !== undefined ? settingsState : (initialSettings ?? null));
  const invites = $derived(invitesState ?? initialInvites ?? []);
  const users = $derived(usersState ?? initialUsers ?? []);

  const activeJobsCount = $derived(jobs.filter(j => j.status === 'queued' || j.status === 'running').length);
  const watchingSources = $derived(activeTab !== 'settings' && sources.some(source => source.enabled));
  const hasLlmConfigured = $derived(isStudioLlmConfigured(settings, siteConfig));
  const configureAiLabel = $derived(local('配置 AI →', 'Configure AI →', 'AI を設定 →', 'Configurer l’IA →', 'Configurar IA →', 'KI einrichten →'));

  let studioDataLoaded = $state(false);
  let studioLoadError = $state<string | null>(null);
  let signingOut = $state(false);

  // Shared import defaults
  let impTargetLang = $state('de');
  let impNativeLang = $state('zh-CN');
  let impLevel = $state('B1-B2');
  let defaultsSeeded = $state(false);

  const impProfile = $derived(getLanguageProfile(impTargetLang, profiles));
  const impLevels = $derived(impProfile.levels.length ? impProfile.levels : ['A1', 'A2', 'B1', 'B1-B2', 'B2', 'C1', 'C2']);

  // YouTube import fields
  let ytUrl = $state('');
  let ytIncludeListening = $state(true);
  let ytIncludeReading = $state(true);
  let ytForceAsr = $state(false);
  let ytShowManualSub = $state(false);
  let ytManualSub = $state('');
  let ytSubtitleField = $state<HTMLTextAreaElement>();
  let ytInspecting = $state(false);
  let ytInspection = $state<YouTubeInspectResult | null>(untrack(() => initialYtInspection));
  let ytInspectError = $state<TranslationKey | null>(null);

  // Each edit creates a new request identity, even if the user later restores the old URL.
  const ytInput = $derived({ url: ytUrl.trim(), targetLang: impTargetLang });
  let previousYtInput = untrack(() => ytInput);
  $effect(() => {
    if (ytInput === previousYtInput) return;
    previousYtInput = ytInput;
    ytInspection = null;
    ytInspectError = null;
    ytInspecting = false;
  });

  // Web import fields
  let webUrl = $state('');
  let webTitle = $state('');
  let webSourceName = $state('');

  // Text import fields
  let textTitle = $state('');
  let textSourceName = $state('');
  let textSourceUrl = $state('');
  let textTopic = $state('');
  let textKind = $state<'short' | 'article'>('article');
  let textBody = $state('');

  // Audio import fields
  let audioFile = $state<File | null>(null);
  let audioTitle = $state('');
  let audioSourceName = $state('');
  let audioSubtitle = $state('');
  let audioInputEl = $state<HTMLInputElement>();

  // Podcast import fields
  let podFeedUrl = $state('');
  let podEpisodeRef = $state('');

  let importSubmitting = $state(false);
  let importError = $state<string | null>(null);
  let lastSubmittedJobId = $state<string | null>(untrack(() => initialLastSubmittedJobId));
  let lastSubmittedJobFallback = $state<JobRecord | null>(null);
  const lastSubmittedJob = $derived(lastSubmittedJobId
    ? (jobs.find(j => j.id === lastSubmittedJobId) ?? lastSubmittedJobFallback) : null);
  let liveSucceededLessons = $state<Array<{ id: string; href: string }>>(untrack(() => initialLiveLessons));
  let liveNoticeKind = $state<'completed' | 'published' | 'retry' | null>(untrack(() => initialLiveLessons.length ? 'completed' : null));
  const liveJobNotice = $derived(liveNoticeKind === 'retry' ? t('studio.retryQueued', uiLocale)
    : liveNoticeKind === 'published' ? local('已生成新课程。', 'New lessons available.', '新しいレッスンが追加されました。', 'De nouvelles leçons sont disponibles.', 'Hay nuevas lecciones.', 'Neue Lektionen verfügbar.')
    : liveNoticeKind === 'completed' ? local('任务已完成。', 'Job completed.', 'ジョブが完了しました。', 'Tâche terminée.', 'Tarea completada.', 'Auftrag abgeschlossen.') : null);
  let retryingJobId = $state<string | null>(null);
  let retryError = $state<{ jobId: string; key: TranslationKey } | null>(null);

  // Subscriptions form
  let srcKind = $state<SourceRecord['kind']>('youtube_channel');
  let srcName = $state('');
  let srcUrl = $state('');
  let srcTargetLang = $state('de');
  let srcNativeLang = $state('zh-CN');
  let srcLevel = $state('B1-B2');
  let srcMaxDuration = $state<string | number | null | undefined>('900');
  let srcIntervalHours = $state<string | number | null | undefined>('24');
  let srcSubmitting = $state(false);
  let srcError = $state<string | null>(null);
  let srcNotice = $state<string | null>(null);
  let srcBusyId = $state<string | null>(null);
  let confirmDeleteSourceId = $state<string | null>(null);

  const srcProfile = $derived(getLanguageProfile(srcTargetLang, profiles));
  const srcLevels = $derived(srcProfile.levels.length ? srcProfile.levels : ['A1', 'A2', 'B1', 'B1-B2', 'B2', 'C1', 'C2']);

  // Jobs & Lessons state
  let retryExampleLang = $state<string>();
  const defaultExampleLang = $derived(retryExampleLang ?? siteConfig.defaultTargetLang);
  let exampleLangs = $derived(builtinCodes.has(defaultExampleLang) ? [defaultExampleLang] : []);
  let examplesBusy = $state(false);
  let confirmClearExamples = $state(false);
  let examplesNotice = $state<string | null>(null);
  let examplesError = $state<string | null>(null);
  let jobsRefreshing = $state(false);
  let lessonFilter = $state('');
  let confirmDeleteLessonId = $state<string | null>(null);
  let deletingLessonId = $state<string | null>(null);
  let lessonNotice = $state<string | null>(null);
  let lessonError = $state<string | null>(null);

  const filteredLessons = $derived.by(() => {
    const q = lessonFilter.trim().toLowerCase();
    if (!q) return lessons;
    return lessons.filter(lesson =>
      [lesson.id, lesson.title, lesson.topic, lesson.targetLang ?? 'de', lesson.type, lesson.date]
        .some(field => field.toLowerCase().includes(q)),
    );
  });

  // Settings form state
  let cfgSiteTitle = $state('');
  let cfgDefaultTargetLang = $state('de');
  let cfgDefaultNativeLang = $state('zh-CN');
  let cfgDefaultLevel = $state('B1-B2');
  let cfgPublicRead = $state(true);
  let cfgAllowRegistration = $state(false);
  let cfgLlmProvider = $state<StudioSettings['llmProvider']>('openai');
  const apiProvider = $derived(isLlmApiProvider(cfgLlmProvider) ? cfgLlmProvider : null);
  const usesLlmApi = $derived(apiProvider !== null);
  let cfgLlmBaseUrls = $state({ ...DEFAULT_LLM_BASE_URLS });
  const cfgLlmBaseUrl = $derived(apiProvider ? cfgLlmBaseUrls[apiProvider] : '');
  let cfgLlmModels = $state({ ...EMPTY_LLM_MODELS });
  let cfgLlmApiKey = $state('');
  let cfgAsrProvider = $state<StudioSettings['asrProvider']>('none');
  const usesAsrApi = $derived(cfgAsrProvider === 'openai_whisper');
  const hasStoredAsrKey = $derived(settings?.hasAsrApiKey || settings?.asrKeyOriginUnknown);
  let cfgAsrBaseUrl = $state('');
  let cfgAsrModel = $state('');
  let cfgAsrApiKey = $state('');
  let pendingLlmKeyOrigin = $state<string | null>(null);
  let pendingAsrKeyOrigin = $state<string | null>(null);
  let llmKeyDiscarded = $state(false);
  let asrKeyDiscarded = $state(false);
  let cfgYtdlpProxy = $state('');
  const settingsLoaded = $derived(settings !== null);
  let clearLlmApiKey = $state(false);
  let clearAsrApiKey = $state(false);
  const llmOriginChanged = $derived(usesLlmApi && settings?.hasLlmApiKey
    && providerOriginChanged(settings.llmBaseUrl, cfgLlmBaseUrl));
  const llmKeyRequired = $derived(llmOriginChanged && !clearLlmApiKey && !cfgLlmApiKey.trim());
  const savedLlmKeyMask = $derived(usesLlmApi && settings?.hasLlmApiKey && !settings.llmKeyOriginUnknown
    && !llmOriginChanged ? settings.llmApiKeyMasked : undefined);
  const modelPlaceholder = $derived(local(
    '输入模型名称', 'Enter model name', 'モデル名を入力', 'Saisissez le nom du modèle',
    'Introduce el nombre del modelo', 'Modellnamen eingeben',
  ));
  const missingLlmModel = $derived(usesLlmApi && !cfgLlmModels[cfgLlmProvider].trim() && (
    (!clearLlmApiKey && ((!llmOriginChanged && settings?.hasLlmApiKey) || Boolean(cfgLlmApiKey.trim())))
    || (Boolean(cfgLlmBaseUrl.trim()) && !isOfficialDefaultLlmUrl(cfgLlmBaseUrl))
  ));
  const asrKeyRequired = $derived(isAsrKeyRequired({
    settingsLoaded, settings, cfgAsrProvider, cfgAsrBaseUrl, cfgAsrApiKey, clearAsrApiKey,
  }));
  let savingSection = $state<SettingsSectionId | null>(null);
  let sectionFeedback = $state<Partial<Record<SettingsSectionId, 'saved' | 'conflict' | { error: string }>>>({});

  const cfgPublication = $derived(getTargetLanguagePublication(cfgDefaultTargetLang, profiles));
  const cfgProfile = $derived(getLanguageProfile(cfgDefaultTargetLang, profiles));
  const cfgLevels = $derived(cfgProfile.levels.length ? cfgProfile.levels : ['A1', 'A2', 'B1', 'B1-B2', 'B2', 'C1', 'C2']);

  const settingsDraft = $derived<StudioSettingsUpdate>({
    siteTitle: cfgSiteTitle.trim() || cfgPublication.defaultTitle,
    defaultTargetLang: cfgDefaultTargetLang,
    defaultNativeLang: cfgDefaultNativeLang,
    defaultLevel: cfgDefaultLevel,
    publicRead: cfgPublicRead,
    allowRegistration: cfgAllowRegistration,
    llmProvider: cfgLlmProvider,
    llmBaseUrl: cfgLlmBaseUrl,
    llmModel: cfgLlmModels[cfgLlmProvider],
    llmApiKey: cfgLlmApiKey,
    clearLlmApiKey,
    asrProvider: cfgAsrProvider,
    asrBaseUrl: cfgAsrBaseUrl,
    asrModel: cfgAsrModel,
    asrApiKey: cfgAsrApiKey,
    clearAsrApiKey,
    ytdlpProxy: cfgYtdlpProxy,
  });
  const dirtySections = $derived(SETTINGS_SECTIONS.filter(section => hasSettingsChanges(sectionUpdate(section))));
  const unsavedLabel = $derived(local('未保存', 'Unsaved', '未保存', 'Non enregistré', 'Sin guardar', 'Ungespeichert'));
  const saveLabels = $derived({
    site: local('保存站点设置', 'Save site settings', 'サイト設定を保存', 'Enregistrer les paramètres du site', 'Guardar ajustes del sitio', 'Website-Einstellungen speichern'),
    llm: local('保存 AI 配置', 'Save AI settings', 'AI 設定を保存', 'Enregistrer les paramètres de l’IA', 'Guardar ajustes de IA', 'KI-Einstellungen speichern'),
    asr: local('保存语音识别', 'Save ASR settings', '音声認識設定を保存', 'Enregistrer les paramètres de reconnaissance vocale', 'Guardar ajustes de reconocimiento de voz', 'Spracherkennung speichern'),
    proxy: local('保存代理设置', 'Save proxy', 'プロキシ設定を保存', 'Enregistrer le proxy', 'Guardar proxy', 'Proxy speichern'),
  });

  function sectionUpdate(section: SettingsSectionId): StudioSettingsUpdate {
    if (!settings) return {};
    // Legacy default titles (e.g. Lingua Lab) appear as the target language's title in the form.
    const saved = section === 'site' && isDefaultSiteTitle(settings.siteTitle, profiles)
      ? { ...settings, siteTitle: getTargetLanguagePublication(settings.defaultTargetLang, profiles).defaultTitle }
      : settings;
    return diffSettingsSection(section, saved, settingsDraft, profiles);
  }

  function keyBlocked(section: SettingsSectionId) {
    return (section === 'llm' && llmKeyRequired) || (section === 'asr' && asrKeyRequired);
  }

  // Cookies manager
  let cookiesInput = $state('');
  const cookieFile = $derived(inspectCookieFile(cookiesInput));
  const cookieHint = $derived(local(
    '只接受仅包含 youtube.com 及其子域名的 Netscape 文件。',
    'Use a Netscape file containing only youtube.com and its subdomains.',
    'youtube.com とそのサブドメインのみを含む Netscape 形式のファイルを使用してください。',
    'Utilisez un fichier Netscape limité à youtube.com et ses sous-domaines.',
    'Usa un archivo Netscape solo con youtube.com y sus subdominios.',
    'Nur Netscape-Dateien für youtube.com und dessen Subdomains sind zulässig.',
  ));
  let cookiesBusy = $state(false);
  let cookiesNotice = $state<string | null>(null);
  let cookiesError = $state<string | null>(null);

  // Invites
  let invMaxUses = $state<string | number | null | undefined>('5');
  let invExpiresHours = $state<string | number | null | undefined>('168');
  let invNote = $state('');
  let invCreating = $state(false);
  let invError = $state<string | null>(null);
  let lastCreatedInvite = $state<InviteRecord | null>(null);
  let copiedInviteCode = $state<string | null>(null);
  let revokingCode = $state<string | null>(null);

  // Custom language profile creator
  let profileFormOpen = $state(false);
  let profCode = $state('');
  let profName = $state('');
  let profNativeName = $state('');
  let profDirection = $state<'ltr' | 'rtl'>('ltr');
  let profSegmentation = $state<'whitespace' | 'segmenter'>('whitespace');
  let profFontFamily = $state<'serif-latin' | 'serif-cjk' | 'serif-rtl'>('serif-latin');
  let profCaseSensitive = $state(false);
  let profCharsLower = $state('');
  let profCharsUpper = $state('');
  let profDefaultLevel = $state('B1-B2');
  let profLevels = $state('A1, A2, B1, B1-B2, B2, C1, C2');
  let profCaptionLangs = $state('');
  let profWhisperLang = $state('');
  let profStripArticle = $state('');
  let profReadingAid = $state<ReadingAidConfig['display'] | ''>('');
  let profReadingLabelZh = $state('');
  let profReadingLabelEn = $state('');
  const readingLabelDefaults = { zh: '拼音', en: 'Pinyin' };
  let profDiacriticHint = $state(false);
  let profDictionaries = $state('');
  let profGrammarCategories = $state('verbs | 动词与时态 | Verbs & Tenses\nsyntax | 句法与从句 | Syntax & Clauses');
  let profPromptHints = $state('');
  let profileSaving = $state(false);
  let profileNotice = $state<string | null>(null);
  let profileError = $state<string | null>(null);
  let confirmDeleteProfileCode = $state<string | null>(null);
  let deletingProfileCode = $state<string | null>(null);

  const { chrome, chromeLang, isCjkUi, pageTitle } = $derived(getPublication(siteConfig, snap.activeLang, uiLocale));

  function local(zh: string, en: string, ja: string, fr: string, es: string, de: string): string {
    return { zh, en, ja, fr, es, de }[uiLocale] ?? en;
  }

  function inviteStatusLabel(status: ReturnType<typeof getInviteStatus>): string {
    switch (status) {
      case 'active': return local('有效', 'Active', '有効', 'Valide', 'Activa', 'Aktiv');
      case 'revoked': return local('已吊销', 'Revoked', '取り消し済み', 'Révoquée', 'Revocada', 'Widerrufen');
      case 'expired': return local('已过期', 'Expired', '期限切れ', 'Expirée', 'Caducada', 'Abgelaufen');
      case 'exhausted': return local('已用完', 'Used up', '使用上限', 'Épuisée', 'Agotada', 'Aufgebraucht');
    }
  }

  function targetFontClass(langCode: string): string {
    const { fontFamily } = getLanguageProfile(langCode, profiles);
    if (fontFamily === 'serif-cjk') return 'font-target font-target-cjk';
    if (fontFamily === 'serif-rtl') return 'font-target font-target-rtl';
    return 'font-de';
  }

  function jobKindLabel(kind: string, sourceId?: string): string {
    switch (kind) {
      case 'import_youtube': return t('studio.youtube', uiLocale);
      case 'import_web': return t('studio.web', uiLocale);
      case 'import_audio': return t('studio.audio', uiLocale);
      case 'import_text': return t('studio.text', uiLocale);
      case 'import_podcast': return t('studio.podcast', uiLocale);
      case 'source_run': return sources.find(s => s.id === sourceId)?.name || t('studio.sources', uiLocale);
      default: return kind;
    }
  }

  function jobStatusLabel(job: JobRecord): string {
    if (job.kind === 'source_run' && job.status === 'failed' && job.lessonIds.length) {
      return local('部分成功', 'Partial success', '一部成功', 'Réussite partielle', 'Éxito parcial', 'Teilerfolg');
    }
    return t(`status.${job.status}`, uiLocale);
  }

  function jobProgress(job: JobRecord): string {
    if (job.kind !== 'source_run') return job.progressMessage;
    if (job.status === 'succeeded') {
      return job.lessonIds.length ? '' : local('没有符合条件的新内容。', 'No new items matched.', '新しい対象コンテンツはありません。', 'Aucun nouveau contenu correspondant.', 'No hay contenido nuevo que cumpla los requisitos.', 'Keine passenden neuen Inhalte.');
    }
    if (job.status === 'failed' || job.status === 'queued') return '';
    const item = /^(Importing|Analyzing) item (.+)$/.exec(job.progressMessage);
    if (!item) return local('正在检查更新…', 'Checking for updates…', '更新を確認中…', 'Recherche de nouveautés…', 'Buscando novedades…', 'Suche nach neuen Inhalten…');
    const action = item[1] === 'Analyzing'
      ? local('正在制课', 'Creating lesson', 'レッスン作成中', 'Création de la leçon', 'Creando lección', 'Lektion wird erstellt')
      : local('正在导入', 'Importing', '取り込み中', 'Importation', 'Importando', 'Import');
    return action + ' ' + item[2];
  }

  function sourceError(message: string): string {
    return message.replace('No usable YouTube captions. Configure speech recognition or retry later.',
      local('未取得可用字幕。可启用语音识别，或等下次检查时重试。', 'No usable captions. Enable speech recognition or wait for the next check.', '利用できる字幕がありません。音声認識を有効にするか、次の確認をお待ちください。', 'Aucun sous-titre utilisable. Activez la reconnaissance vocale ou attendez la prochaine vérification.', 'No hay subtítulos disponibles. Activa el reconocimiento de voz o espera a la próxima comprobación.', 'Keine nutzbaren Untertitel. Aktiviere die Spracherkennung oder warte auf die nächste Prüfung.'));
  }

  function formatDateTime(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat(uiLocale, { dateStyle: 'short', timeStyle: 'short' }).format(d);
  }

  function extractError(err: unknown, fallback: string): string {
    if (!(err instanceof Error) || !err.message) return fallback;
    // Keep localized form validation and avoid exposing raw server messages.
    if (!('status' in err)) return err.message;
    if (err.message === 'source_already_running') return t('studio.sourceAlreadyRunning', uiLocale);
    if (err.message === 'duplicate_youtube_source') return local('该学习语言已订阅此频道或播放列表。', 'Already subscribed to this channel or playlist for this language.', 'この言語ではこのチャンネルまたは再生リストを登録済みです。', 'Cette chaîne ou playlist est déjà suivie pour cette langue.', 'Ya sigues este canal o esta lista en este idioma.', 'Dieser Kanal oder diese Playlist ist für diese Sprache bereits abonniert.');
    if (err.message === 'invalid_youtube_source') return local('请填写频道 @名称、频道链接或播放列表链接。单个视频请在「导入」中添加。', 'Enter a channel @handle, channel URL or playlist URL. Use Import for a single video.', 'チャンネルの @ハンドル、チャンネル URL、再生リスト URL を入力してください。動画単体は「インポート」で追加できます。', 'Saisissez un @identifiant ou un lien de chaîne ou de playlist. Pour une seule vidéo, utilisez l’importation.', 'Introduce un @usuario o un enlace de canal o lista. Para un solo vídeo, usa Importar.', 'Gib einen @Namen, einen Kanal- oder Playlist-Link ein. Einzelne Videos kannst du direkt importieren.');
    if (err.status === 401) return local('请重新登录。', 'Please sign in again.', 'もう一度ログインしてください。', 'Reconnectez-vous.', 'Vuelve a iniciar sesión.', 'Bitte melde dich erneut an.');
    if (err.status === 0) return local('连接失败，请检查网络后重试。', 'Check your connection and try again.', '接続を確認してやり直してください。', 'Vérifiez votre connexion et réessayez.', 'Comprueba la conexión y vuelve a intentarlo.', 'Prüfe deine Verbindung und versuche es erneut.');
    return fallback;
  }

  function applySettingsToForm(s: StudioSettings) {
    settingsState = s;
    sectionFeedback = {};
    for (const section of SETTINGS_SECTIONS) resetSection(section, s);
  }

  function resetSection(section: SettingsSectionId, s: StudioSettings, keepOtherProviders = false) {
    if (section === 'site') {
      cfgDefaultTargetLang = s.defaultTargetLang;
      cfgSiteTitle = isDefaultSiteTitle(s.siteTitle, profiles)
        ? getTargetLanguagePublication(s.defaultTargetLang, profiles).defaultTitle
        : s.siteTitle;
      cfgDefaultNativeLang = s.defaultNativeLang;
      cfgDefaultLevel = s.defaultLevel;
      cfgPublicRead = s.publicRead;
      cfgAllowRegistration = s.allowRegistration;
    } else if (section === 'llm') {
      pendingLlmKeyOrigin = null;
      llmKeyDiscarded = clearLlmApiKey = false;
      // The server stores one provider. Keep other non-secret drafts across saves in this tab.
      if (!keepOtherProviders) {
        cfgLlmBaseUrls = { ...DEFAULT_LLM_BASE_URLS };
        cfgLlmModels = { ...EMPTY_LLM_MODELS };
      }
      cfgLlmProvider = s.llmProvider;
      if (isLlmApiProvider(s.llmProvider)) cfgLlmBaseUrls[s.llmProvider] = s.llmBaseUrl;
      cfgLlmModels[s.llmProvider] = s.llmModel;
      cfgLlmApiKey = '';
    } else if (section === 'asr') {
      pendingAsrKeyOrigin = null;
      asrKeyDiscarded = clearAsrApiKey = false;
      cfgAsrProvider = s.asrProvider;
      cfgAsrBaseUrl = s.asrBaseUrl;
      cfgAsrModel = s.asrModel;
      cfgAsrApiKey = '';
    } else {
      cfgYtdlpProxy = s.ytdlpProxy;
    }
  }

  function discardSection(section: SettingsSectionId) {
    if (savingSection !== null || !settingsState) return;
    resetSection(section, settingsState);
    delete sectionFeedback[section];
  }

  function setLlmProvider(provider: StudioSettings['llmProvider']) {
    cfgLlmProvider = provider;
    clearLlmApiKey = false;
    checkLlmKeyOrigin(isLlmApiProvider(provider) ? cfgLlmBaseUrls[provider] : '');
  }

  function setLlmBaseUrl(value: string) {
    if (!isLlmApiProvider(cfgLlmProvider)) return;
    cfgLlmBaseUrls[cfgLlmProvider] = value;
    checkLlmKeyOrigin(value);
  }

  function checkLlmKeyOrigin(value: string) {
    delete sectionFeedback.llm;
    if (cfgLlmApiKey && !pendingKeyForUrl(cfgLlmApiKey, pendingLlmKeyOrigin, value)) {
      cfgLlmApiKey = '';
      pendingLlmKeyOrigin = null;
      llmKeyDiscarded = true;
    }
  }

  function setAsrBaseUrl(value: string) {
    delete sectionFeedback.asr;
    cfgAsrBaseUrl = value;
    if (cfgAsrApiKey && !pendingKeyForUrl(cfgAsrApiKey, pendingAsrKeyOrigin, value)) {
      cfgAsrApiKey = '';
      pendingAsrKeyOrigin = null;
      asrKeyDiscarded = true;
    }
  }

  function handleImportLangChange(nextLang: string) {
    impTargetLang = nextLang;
    const prof = getLanguageProfile(nextLang, profiles);
    if (prof.levels.length && !prof.levels.includes(impLevel)) {
      impLevel = prof.defaultLevel || prof.levels[0];
    }
  }

  function handleSourceLangChange(nextLang: string) {
    srcTargetLang = nextLang;
    const prof = getLanguageProfile(nextLang, profiles);
    if (prof.levels.length && !prof.levels.includes(srcLevel)) {
      srcLevel = prof.defaultLevel || prof.levels[0];
    }
  }

  function handleSettingsLangChange(nextLang: string) {
    const next = changeSettingsTarget({
      defaultTargetLang: cfgDefaultTargetLang, defaultLevel: cfgDefaultLevel, siteTitle: cfgSiteTitle,
    }, nextLang, profiles);
    cfgDefaultTargetLang = next.defaultTargetLang;
    cfgDefaultLevel = next.defaultLevel;
    cfgSiteTitle = next.siteTitle;
  }

  async function copyInviteLink(code: string) {
    const url = inviteShareUrl(code);
    invError = null;
    try {
      await navigator.clipboard.writeText(url);
      copiedInviteCode = code;
      setTimeout(() => {
        if (copiedInviteCode === code) copiedInviteCode = null;
      }, 2000);
    } catch {
      copiedInviteCode = null;
      invError = local('复制失败，请手动复制链接。', 'Copy failed. Copy the link manually.', 'コピーできませんでした。リンクを手動でコピーしてください。', 'Échec de la copie. Copiez le lien manuellement.', 'No se pudo copiar. Copia el enlace manualmente.', 'Kopieren fehlgeschlagen. Kopiere den Link manuell.');
    }
  }

  let prevJobStatuses = new Map<string, JobRecord['status']>(untrack(() => jobs.map(j => [j.id, j.status])));
  let jobsRevision = 0;

  function updateJobsWithTransitionCheck(nextJobs: JobRecord[]) {
    const published = collectCompletedJobLessons(prevJobStatuses, nextJobs, lessons, studioDataLoaded);
    if (published.length) {
      liveSucceededLessons = published;
      liveNoticeKind = nextJobs.some(job => job.kind === 'source_run' && published.some(item => job.lessonIds.includes(item.id)))
        ? 'published' : 'completed';
      void store.refreshContent();
    }
    prevJobStatuses = new Map(nextJobs.map(j => [j.id, j.status]));
    jobsState = nextJobs;
    // Retain the last known result even if the job later leaves the queue listing.
    if (lastSubmittedJobId) lastSubmittedJobFallback = lastSubmittedJob;
  }

  async function refreshJobs() {
    const client = store.getSelfHostClient();
    if (!client || jobsRefreshing) return;
    const revision = jobsRevision;
    jobsRefreshing = true;
    try {
      const res = await client.studio.listJobs();
      if (revision !== jobsRevision) return;
      const sourceChanged = res.jobs.some(job => job.kind === 'source_run' && prevJobStatuses.get(job.id) !== job.status);
      updateJobsWithTransitionCheck(res.jobs);
      if (sourceChanged || activeTab === 'subscriptions') {
        const before = sources;
        const latest = await client.studio.listSources();
        // A create, toggle or delete during this request takes precedence.
        if (sources === before && !srcSubmitting && !srcBusyId) sourcesState = latest.sources;
      }
    } catch {
      // Keep current jobs list on transient poll failure
    } finally {
      if (revision === jobsRevision) jobsRefreshing = false;
    }
  }

  async function loadAllStudioData() {
    const client = store.getSelfHostClient();
    if (!client) return;
    studioLoadError = null;
    const revision = jobsRevision;
    try {
      const [jobsRes, sourcesRes, settingsRes, invitesRes, usersRes] = await Promise.all([
        client.studio.listJobs(),
        client.studio.listSources(),
        client.studio.getSettings(),
        client.studio.listInvites(),
        client.studio.listUsers(),
      ]);
      if (revision === jobsRevision) updateJobsWithTransitionCheck(jobsRes.jobs);
      sourcesState = sourcesRes.sources;
      applySettingsToForm(settingsRes.settings);
      invitesState = invitesRes.invites;
      usersState = usersRes.users;
      studioDataLoaded = true;
    } catch (err) {
      studioLoadError = extractError(err, local('加载工作室数据失败。', 'Failed to load Studio data.', 'スタジオを読み込めませんでした。', 'Impossible de charger le studio.', 'No se pudo cargar el estudio.', 'Studio konnte nicht geladen werden.'));
    }
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    document.title = pageTitle(chrome.nav.studio);
  });

  // Sync defaults once siteConfig arrives
  $effect(() => {
    if (!defaultsSeeded && snap.initialized) {
      defaultsSeeded = true;
      impTargetLang = siteConfig.defaultTargetLang || 'de';
      impNativeLang = siteConfig.defaultNativeLang || 'zh-CN';
      impLevel = siteConfig.defaultLevel || getLanguageProfile(impTargetLang, profiles).defaultLevel;
      srcTargetLang = impTargetLang;
      srcNativeLang = impNativeLang;
      srcLevel = impLevel;
    }
  });

  // Auto-load Studio data when owner session becomes ready
  $effect(() => {
    if (isOwnerReady && !studioDataLoaded && !initialSnapshot && typeof window !== 'undefined') {
      void loadAllStudioData();
    }
  });

  // A scheduled job can appear even when the queue was empty on the last visit.
  $effect(() => {
    if (!isOwnerReady || typeof window === 'undefined' || (!activeJobsCount && !watchingSources)) return;
    const poll = () => {
      if (!document.hidden) void refreshJobs();
    };
    const timer = window.setInterval(poll, activeJobsCount ? 3000 : 15000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  });

  untrack(() => {
    if (initialSettings) {
      applySettingsToForm(initialSettings);
    }
  });

  onMount(() => {
    const unsubLocale = subscribeUiLocale(next => {
      localeOverride = next;
    });

    const params = new URLSearchParams(window.location.search);
    if (params.get('retryExamples') === '1') {
      const seedLang = params.get('lang');
      if (seedLang && builtinCodes.has(seedLang)) {
        retryExampleLang = seedLang;
        params.delete('lang');
      }
      examplesError = local(
        '站长账号已创建。示例课未能全部添加，请在这里重试。', 'Account created. Some examples could not be added. Retry here.',
        'アカウントを作成しました。サンプルの追加をここで再試行してください。', 'Compte créé. Réessayez ici l’ajout des exemples manquants.',
        'Cuenta creada. Vuelve a añadir los ejemplos pendientes aquí.', 'Konto erstellt. Füge die fehlenden Beispiele hier erneut hinzu.',
      );
      params.delete('retryExamples');
      history.replaceState(history.state, '', window.location.pathname + '?' + params + window.location.hash);
    }
    const tabParam = params.get('tab');
    if (tabParam === 'import' || tabParam === 'subscriptions' || tabParam === 'jobs' || tabParam === 'settings') {
      tabOverride = tabParam;
    }

    void store.bootstrap();

    return () => {
      unsubLocale();
    };
  });

  function prependJob(job: JobRecord, showImportNotice = true) {
    // A poll started before this POST must not drop the new job and stop polling.
    jobsRevision++;
    jobsRefreshing = false;
    prevJobStatuses.set(job.id, job.status);
    jobsState = [job, ...jobs.filter(existing => existing.id !== job.id)];
    if (showImportNotice) {
      lastSubmittedJobId = job.id;
      lastSubmittedJobFallback = job;
    }
  }

  async function handleRetryJob(jobId: string) {
    if (retryingJobId) return;
    const client = store.getSelfHostClient();
    if (!client) {
      retryError = { jobId, key: 'studio.retryError' };
      return;
    }
    retryingJobId = jobId;
    retryError = null;
    try {
      const { job } = await client.studio.retryJob(jobId);
      prependJob(job, jobId === lastSubmittedJobId);
      liveSucceededLessons = [];
      liveNoticeKind = 'retry';
      await refreshJobs();
    } catch (err) {
      retryError = { jobId, key: retryErrorKey(err) };
    } finally {
      retryingJobId = null;
    }
  }

  // ---- Tab 1: Import handlers ----
  function navigateTabs(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.currentTarget instanceof HTMLButtonElement)) return;
    const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const index = tabs.indexOf(event.currentTarget);
    if (index < 0) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    event.preventDefault();
    tabs[next].focus();
    tabs[next].click();
  }

  let returnToSources = $state(false);

  async function jumpToLlmSettings() {
    returnToSources = activeTab === 'subscriptions';
    tabOverride = 'settings';
    await tick();
    document.getElementById('settings-llm')?.scrollIntoView();
    document.getElementById('cfg-llm-provider')?.focus({ preventScroll: true });
  }

  async function returnFromLlmSettings() {
    tabOverride = returnToSources ? 'subscriptions' : 'import';
    await tick();
    document.getElementById(returnToSources ? 'src-kind' : 'imp-target-lang')?.focus();
  }

  async function handleInspectYouTube() {
    const input = ytInput;
    if (!input.url || ytInspecting) return;
    const client = store.getSelfHostClient();
    ytInspection = null;
    if (!client) {
      ytInspectError = 'studio.inspectError';
      return;
    }
    ytInspectError = null;
    ytInspecting = true;
    try {
      const { inspection } = await client.studio.inspectYouTube(input);
      if (input === ytInput) ytInspection = inspection;
    } catch {
      if (input === ytInput) ytInspectError = 'studio.inspectError';
    } finally {
      if (input === ytInput) ytInspecting = false;
    }
  }

  async function openManualSubtitles() {
    ytShowManualSub = true;
    await tick();
    ytSubtitleField?.focus();
  }

  async function handleImportSubmit(event: SubmitEvent) {
    event.preventDefault();
    if (!hasLlmConfigured) return jumpToLlmSettings();
    importError = null;

    const client = store.getSelfHostClient();
    if (!client) {
      importError = local('自托管后端不可用。', 'Self-hosted backend client unavailable.', 'サーバーを利用できません。', 'Serveur indisponible.', 'Servidor no disponible.', 'Server nicht verfügbar.');
      return;
    }

    importSubmitting = true;
    try {
      if (importKind === 'youtube') {
        if (!ytUrl.trim()) throw new Error(local('请输入 YouTube 链接。', 'Please enter a YouTube URL.', 'YouTube の URL を入力してください。', 'Saisissez une URL YouTube.', 'Introduce una URL de YouTube.', 'Gib eine YouTube-URL ein.'));
        if (!ytIncludeListening && !ytIncludeReading) {
          throw new Error(local('请至少勾选「生成听力课程」或「生成阅读课程」。', 'Select at least one of Listening or Reading.', 'リスニングか読解を選んでください。', 'Choisissez la lecture ou l’écoute.', 'Elige lectura o escucha.', 'Wähle Lesen oder Hören aus.'));
        }
        const { job } = await client.studio.importYouTube({
          url: ytUrl.trim(),
          targetLang: impTargetLang,
          nativeLang: impNativeLang.trim() || 'zh-CN',
          level: impLevel,
          includeListening: ytIncludeListening,
          includeReading: ytIncludeReading,
          forceAsr: ytForceAsr,
          ...(ytManualSub.trim() ? { manualSubtitle: ytManualSub.trim() } : {}),
        });
        prependJob(job);
        ytUrl = '';
        ytManualSub = '';
      } else if (importKind === 'web') {
        if (!webUrl.trim()) throw new Error(local('请输入网页 URL。', 'Please enter a webpage URL.', 'ウェブページの URL を入力してください。', 'Saisissez l’URL de la page.', 'Introduce la URL de la página.', 'Gib die URL der Seite ein.'));
        const { job } = await client.studio.importWeb({
          url: webUrl.trim(),
          targetLang: impTargetLang,
          nativeLang: impNativeLang.trim() || 'zh-CN',
          level: impLevel,
          ...(webTitle.trim() ? { title: webTitle.trim() } : {}),
          ...(webSourceName.trim() ? { sourceName: webSourceName.trim() } : {}),
        });
        prependJob(job);
        webUrl = '';
        webTitle = '';
        webSourceName = '';
      } else if (importKind === 'text') {
        if (!textBody.trim()) throw new Error(local('请输入待导入的正文或 Markdown 文本。', 'Please enter text or Markdown content.', 'テキストか Markdown を入力してください。', 'Saisissez du texte ou du Markdown.', 'Introduce texto o Markdown.', 'Gib Text oder Markdown ein.'));
        const { job } = await client.studio.importText({
          text: textBody.trim(),
          targetLang: impTargetLang,
          nativeLang: impNativeLang.trim() || 'zh-CN',
          level: impLevel,
          kind: textKind,
          ...(textTitle.trim() ? { title: textTitle.trim() } : {}),
          ...(textSourceName.trim() ? { sourceName: textSourceName.trim() } : {}),
          ...(textSourceUrl.trim() ? { sourceUrl: textSourceUrl.trim() } : {}),
          ...(textTopic.trim() ? { topic: textTopic.trim() } : {}),
        });
        prependJob(job);
        textTitle = '';
        textSourceName = '';
        textSourceUrl = '';
        textTopic = '';
        textBody = '';
      } else if (importKind === 'audio') {
        if (!audioFile) throw new Error(local('请选择要上传的音频文件。', 'Please choose an audio file to upload.', '音声ファイルを選んでください。', 'Choisissez un fichier audio.', 'Elige un archivo de audio.', 'Wähle eine Audiodatei.'));
        if (!audioTitle.trim()) throw new Error(local('请输入音频课程标题。', 'Please enter a lesson title.', 'レッスン名を入力してください。', 'Saisissez le titre du cours.', 'Escribe el título de la lección.', 'Gib den Titel der Lektion ein.'));
        const { job } = await client.studio.importAudio({
          file: audioFile,
          filename: audioFile.name,
          title: audioTitle.trim(),
          targetLang: impTargetLang,
          nativeLang: impNativeLang.trim() || 'zh-CN',
          level: impLevel,
          ...(audioSourceName.trim() ? { sourceName: audioSourceName.trim() } : {}),
          ...(audioSubtitle.trim() ? { subtitle: audioSubtitle.trim() } : {}),
        });
        prependJob(job);
        audioFile = null;
        audioTitle = '';
        audioSourceName = '';
        audioSubtitle = '';
        if (audioInputEl) audioInputEl.value = '';
      } else {
        if (!podFeedUrl.trim()) throw new Error(local('请输入 Podcast RSS 地址。', 'Please enter a Podcast RSS feed URL.', 'ポッドキャストの RSS URL を入力してください。', 'Saisissez l’URL du flux RSS du podcast.', 'Introduce la URL del canal RSS del pódcast.', 'Gib die RSS-Adresse des Podcasts ein.'));
        const ref = podEpisodeRef.trim();
        const isUrl = /^https?:\/\//i.test(ref);
        const { job } = await client.studio.importPodcast({
          feedUrl: podFeedUrl.trim(),
          targetLang: impTargetLang,
          nativeLang: impNativeLang.trim() || 'zh-CN',
          level: impLevel,
          ...(ref ? (isUrl ? { episodeUrl: ref } : { episodeGuid: ref }) : {}),
        });
        prependJob(job);
        podFeedUrl = '';
        podEpisodeRef = '';
      }
    } catch (err) {
      importError = extractError(err, local('提交导入任务失败。', 'Failed to queue import job.', 'インポートを開始できませんでした。', 'Impossible de lancer l’importation.', 'No se pudo iniciar la importación.', 'Import konnte nicht gestartet werden.'));
    } finally {
      importSubmitting = false;
    }
  }

  // ---- Tab 2: Subscriptions handlers ----
  async function handleCreateSource(event: SubmitEvent) {
    event.preventDefault();
    if (!hasLlmConfigured) return jumpToLlmSettings();
    srcError = null;
    srcNotice = null;
    const client = store.getSelfHostClient();
    if (!client) return;

    srcSubmitting = true;
    try {
      if (!srcName.trim() || !srcUrl.trim()) {
        throw new Error(local('请填写订阅源名称与链接。', 'Name and URL are required.', '名前と URL は必須です。', 'Le nom et l’URL sont obligatoires.', 'Se requieren el nombre y la URL.', 'Name und URL sind erforderlich.'));
      }
      const { source } = await client.studio.createSource({
        kind: srcKind,
        name: srcName.trim(),
        url: srcUrl.trim(),
        targetLang: srcTargetLang,
        nativeLang: srcNativeLang.trim() || 'zh-CN',
        level: srcLevel || null,
        maxDurationSec: parseOptionalPositiveNumber(srcMaxDuration),
        checkIntervalHours: parseOptionalPositiveNumber(srcIntervalHours) ?? 24,
        enabled: true,
      });
      sourcesState = [source, ...sources];
      srcName = '';
      srcUrl = '';
      srcNotice = local(`已添加订阅源：${source.name}`, `Subscription added: ${source.name}`, `購読を追加しました · ${source.name}`, `Source ajoutée · ${source.name}`, `Fuente añadida · ${source.name}`, `Quelle hinzugefügt · ${source.name}`);
    } catch (err) {
      srcError = extractError(err, local('添加订阅源失败。', 'Failed to create subscription.', '購読を追加できませんでした。', 'Impossible d’ajouter la source.', 'No se pudo añadir la fuente.', 'Quelle konnte nicht hinzugefügt werden.'));
    } finally {
      srcSubmitting = false;
    }
  }

  async function handleToggleSource(source: SourceRecord) {
    const client = store.getSelfHostClient();
    if (!client) return;
    srcBusyId = source.id;
    srcError = null;
    try {
      const { source: updated } = await client.studio.updateSource(source.id, { enabled: !source.enabled });
      sourcesState = sources.map(s => (s.id === source.id ? updated : s));
    } catch (err) {
      srcError = extractError(err, local('更新订阅状态失败。', 'Failed to update subscription.', '購読を更新できませんでした。', 'Impossible de mettre à jour la source.', 'No se pudo actualizar la fuente.', 'Quelle konnte nicht aktualisiert werden.'));
    } finally {
      srcBusyId = null;
    }
  }

  async function handleRunSource(source: SourceRecord) {
    const client = store.getSelfHostClient();
    if (!client) return;
    srcBusyId = source.id;
    srcError = null;
    srcNotice = null;
    try {
      const { job } = await client.studio.runSource(source.id);
      prependJob(job, false);
    } catch (err) {
      srcError = extractError(err, local('立即运行失败。', 'Failed to trigger source run.', '取得を開始できませんでした。', 'Impossible de lancer la récupération.', 'No se pudo iniciar la descarga.', 'Abruf konnte nicht gestartet werden.'));
    } finally {
      srcBusyId = null;
    }
  }

  async function handleDeleteSource(sourceId: string) {
    const client = store.getSelfHostClient();
    if (!client) return;
    srcBusyId = sourceId;
    srcError = null;
    try {
      await client.studio.deleteSource(sourceId);
      sourcesState = sources.filter(s => s.id !== sourceId);
      confirmDeleteSourceId = null;
    } catch (err) {
      srcError = extractError(err, local('删除订阅源失败。', 'Failed to delete subscription.', '購読を削除できませんでした。', 'Impossible de supprimer la source.', 'No se pudo eliminar la fuente.', 'Quelle konnte nicht gelöscht werden.'));
    } finally {
      srcBusyId = null;
    }
  }

  // ---- Tab 3: Examples & Lesson deletion ----
  async function handleSeedExamples() {
    const client = store.getSelfHostClient();
    if (!client) return;
    if (!exampleLangs.length) {
      examplesError = local('请至少勾选一种示例语言。', 'Select at least one language to seed.', '言語を選んでください。', 'Choisissez au moins une langue.', 'Elige al menos un idioma.', 'Wähle mindestens eine Sprache.');
      return;
    }
    examplesBusy = true;
    examplesError = null;
    examplesNotice = null;
    try {
      const res = await client.studio.seedExamples({ languages: exampleLangs });
      await store.refreshContent();
      const ids = res.seeded.join(', ');
      examplesNotice = ids
        ? local('已添加示例', 'Examples added', 'サンプルを追加しました', 'Exemples ajoutés', 'Ejemplos añadidos', 'Beispiele hinzugefügt') + ' · ' + ids
        : local('所选示例已存在。', 'The examples already exist.', 'サンプルはすでに存在します。', 'Ces exemples existent déjà.', 'Los ejemplos ya existen.', 'Diese Beispiele sind bereits vorhanden.');
    } catch (err) {
      examplesError = extractError(err, local('写入示例课程失败。', 'Failed to seed examples.', 'サンプルを追加できませんでした。', 'Impossible d’ajouter les exemples.', 'No se pudieron añadir los ejemplos.', 'Beispiele konnten nicht hinzugefügt werden.'));
    } finally {
      examplesBusy = false;
    }
  }

  async function handleClearExamples() {
    const client = store.getSelfHostClient();
    if (!client) return;
    examplesBusy = true;
    examplesError = null;
    examplesNotice = null;
    try {
      await client.studio.clearExamples();
      await store.refreshContent();
      confirmClearExamples = false;
      examplesNotice = local('已清除所有示例课程。', 'Cleared all starter example lessons.', 'サンプルを削除しました。', 'Exemples supprimés.', 'Ejemplos eliminados.', 'Beispiele gelöscht.');
    } catch (err) {
      examplesError = extractError(err, local('清除示例课程失败。', 'Failed to clear examples.', 'サンプルを削除できませんでした。', 'Impossible de supprimer les exemples.', 'No se pudieron eliminar los ejemplos.', 'Beispiele konnten nicht gelöscht werden.'));
    } finally {
      examplesBusy = false;
    }
  }

  async function handleDeleteLesson(lessonId: string) {
    const client = store.getSelfHostClient();
    if (!client) return;
    deletingLessonId = lessonId;
    lessonError = null;
    lessonNotice = null;
    try {
      await client.studio.deleteLesson(lessonId);
      await store.refreshContent();
      confirmDeleteLessonId = null;
      lessonNotice = local(`已删除课程 ${lessonId}。`, `Deleted lesson ${lessonId}.`, `レッスン ${lessonId} を削除しました。`, `Cours ${lessonId} supprimé.`, `Lección ${lessonId} eliminada.`, `Lektion ${lessonId} gelöscht.`);
    } catch (err) {
      lessonError = extractError(err, local('删除课程失败。', 'Failed to delete lesson.', 'レッスンを削除できませんでした。', 'Impossible de supprimer le cours.', 'No se pudo eliminar la lección.', 'Lektion konnte nicht gelöscht werden.'));
    } finally {
      deletingLessonId = null;
    }
  }

  // ---- Tab 4: Settings, Cookies, Invites, Profiles ----
  async function handleSaveSettings(event: SubmitEvent, section: SettingsSectionId) {
    event.preventDefault();
    const client = store.getSelfHostClient();
    if (!client || !settingsLoaded || savingSection !== null || keyBlocked(section)) return;
    const update = sectionUpdate(section);
    if (!hasSettingsChanges(update)) return;
    if (section === 'llm' && missingLlmModel) {
      sectionFeedback.llm = { error: local(
        '请输入模型名称后再保存。', 'Enter a model name before saving.', '保存する前にモデル名を入力してください。',
        'Saisissez un nom de modèle avant d’enregistrer.', 'Introduce un nombre de modelo antes de guardar.',
        'Gib vor dem Speichern einen Modellnamen ein.',
      ) };
      document.getElementById('cfg-llm-model')?.focus();
      return;
    }

    // Recheck only credentials that will actually be sent, including after a conflict reload.
    if (section === 'llm' && update.llmApiKey && !pendingKeyForUrl(update.llmApiKey, pendingLlmKeyOrigin, cfgLlmBaseUrl)) {
      setLlmBaseUrl(cfgLlmBaseUrl);
      return;
    }
    if (section === 'asr' && usesAsrApi && update.asrApiKey
      && !pendingKeyForUrl(update.asrApiKey, pendingAsrKeyOrigin, cfgAsrBaseUrl)) {
      setAsrBaseUrl(cfgAsrBaseUrl);
      return;
    }

    savingSection = section;
    delete sectionFeedback[section];
    try {
      const res = await saveStudioSettings(client.studio, update);
      // Other cards remain editable during the request. Compare them with the old version now.
      const toSync = sectionsToSyncAfterServerUpdate(dirtySections, section, res.conflict);
      settingsState = res.settings;
      for (const id of toSync) resetSection(id, res.settings, true);
      sectionFeedback[section] = res.conflict ? 'conflict' : 'saved';
      if (!res.conflict && section === 'site' && update.defaultNativeLang !== undefined) {
        syncUiLocaleToNativeLang(res.settings.defaultNativeLang);
      }
      await store.refreshContent(res.settings.publicRead);
    } catch (err) {
      sectionFeedback[section] = { error: extractError(err, local(
        '保存设置失败。', 'Failed to save settings.', '設定を保存できませんでした。',
        'Impossible d’enregistrer les paramètres.', 'No se pudieron guardar los ajustes.', 'Einstellungen konnten nicht gespeichert werden.',
      )) };
    } finally {
      savingSection = null;
    }
  }

  async function handleUploadCookies() {
    const client = store.getSelfHostClient();
    if (!client) return;
    if (!cookieFile) return;
    cookiesBusy = true;
    cookiesError = null;
    cookiesNotice = null;
    try {
      const res = await client.studio.uploadCookies(cookieFile.content);
      if (settings) settingsState = { ...settings, hasCookies: res.hasCookies };
      cookiesInput = '';
      cookiesNotice = local('YouTube cookies.txt 已保存。', 'YouTube cookies.txt saved.', 'YouTube の Cookie を保存しました。', 'Cookies YouTube enregistrés.', 'Cookies de YouTube guardadas.', 'YouTube-Cookies gespeichert.');
    } catch (err) {
      cookiesError = extractError(err, local('保存 cookies.txt 失败。', 'Failed to upload cookies.', 'Cookie を保存できませんでした。', 'Impossible d’enregistrer les cookies.', 'No se pudieron guardar las cookies.', 'Cookies konnten nicht gespeichert werden.'));
    } finally {
      cookiesBusy = false;
    }
  }

  async function handleDeleteCookies() {
    const client = store.getSelfHostClient();
    if (!client) return;
    cookiesBusy = true;
    cookiesError = null;
    cookiesNotice = null;
    try {
      const res = await client.studio.deleteCookies();
      if (settings) settingsState = { ...settings, hasCookies: res.hasCookies };
      cookiesNotice = local('已移除 cookies.txt。', 'Removed cookies.txt.', 'Cookie を削除しました。', 'Cookies supprimés.', 'Cookies eliminadas.', 'Cookies gelöscht.');
    } catch (err) {
      cookiesError = extractError(err, local('移除 cookies.txt 失败。', 'Failed to remove cookies.', 'Cookie を削除できませんでした。', 'Impossible de supprimer les cookies.', 'No se pudieron eliminar las cookies.', 'Cookies konnten nicht gelöscht werden.'));
    } finally {
      cookiesBusy = false;
    }
  }

  async function handleCreateInvite(event: SubmitEvent) {
    event.preventDefault();
    const client = store.getSelfHostClient();
    if (!client) return;
    invCreating = true;
    invError = null;

    try {
      const { invite } = await client.studio.createInvite({
        maxUses: parseOptionalPositiveNumber(invMaxUses),
        expiresInHours: parseOptionalPositiveNumber(invExpiresHours),
        note: invNote.trim() || null,
      });
      invitesState = [invite, ...invites];
      lastCreatedInvite = invite;
      invNote = '';
    } catch (err) {
      invError = extractError(err, local('创建邀请码失败。', 'Failed to create invite code.', '招待コードを作成できませんでした。', 'Impossible de créer l’invitation.', 'No se pudo crear la invitación.', 'Einladung konnte nicht erstellt werden.'));
    } finally {
      invCreating = false;
    }
  }

  async function handleRevokeInvite(code: string) {
    const client = store.getSelfHostClient();
    if (!client) return;
    revokingCode = code;
    invError = null;
    try {
      await client.studio.deleteInvite(code);
      invitesState = invites.map(inv => (inv.code === code ? { ...inv, revoked: true } : inv));
    } catch (err) {
      invError = extractError(err, local('吊销邀请码失败。', 'Failed to revoke invite.', '招待を取り消せませんでした。', 'Impossible de révoquer l’invitation.', 'No se pudo revocar la invitación.', 'Einladung konnte nicht widerrufen werden.'));
    } finally {
      revokingCode = null;
    }
  }

  async function handleSaveProfile(event: SubmitEvent) {
    event.preventDefault();
    const client = store.getSelfHostClient();
    if (!client) return;
    profileError = null;
    profileNotice = null;

    const code = profCode.trim().toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/.test(code)) {
      profileError = local(
        '语言代码格式无效（如 ko、it、pt-BR）。', 'Invalid language code (e.g. ko, it, pt-BR).',
        '言語コードの形式が無効です（例：ko、it、pt-BR）。', 'Code de langue incorrect (ex. ko, it, pt-BR).',
        'Código de idioma no válido (p. ej., ko, it, pt-BR).', 'Ungültiger Sprachcode (z. B. ko, it, pt-BR).',
      );
      return;
    }
    if (!profName.trim() || !profNativeName.trim()) {
      profileError = local(
        '请填写语言英文名与原生名称。', 'Language name and native name are required.',
        '言語名を英語とその言語の両方で入力してください。', 'Indiquez le nom de la langue en anglais et dans la langue d’origine.',
        'Indica el nombre del idioma en inglés y en el idioma original.', 'Gib den Namen der Sprache auf Englisch und in der Originalsprache an.',
      );
      return;
    }

    const baseCode = code.split('-')[0];
    const parsedLevels = splitCommaList(profLevels);
    const levels = parsedLevels.length ? parsedLevels : ['A1', 'A2', 'B1', 'B1-B2', 'B2', 'C1', 'C2'];
    const parsedCaptions = splitCommaList(profCaptionLangs);

    const profile: LanguageProfile = {
      code,
      name: profName.trim(),
      nativeName: profNativeName.trim(),
      direction: profDirection,
      wordSegmentation: profSegmentation,
      caseSensitiveDictation: profCaseSensitive,
      specialChars: {
        lower: splitCommaList(profCharsLower),
        upper: splitCommaList(profCharsUpper),
      },
      fontFamily: profFontFamily,
      defaultLevel: profDefaultLevel.trim() || levels[0],
      levels,
      captionLangs: parsedCaptions.length ? parsedCaptions : (code === baseCode ? [code] : [code, baseCode]),
      whisperLang: profWhisperLang.trim() || baseCode,
      stripArticlePattern: profStripArticle.trim(),
      grammarCategories: parseGrammarCategoriesInput(profGrammarCategories),
      promptHints: profPromptHints.trim(),
    };
    if (profReadingAid) {
      profile.readingAid = {
        display: profReadingAid,
        label: {
          zh: profReadingLabelZh.trim() || readingLabelDefaults.zh,
          en: profReadingLabelEn.trim() || readingLabelDefaults.en,
        },
      };
    }
    if (profDiacriticHint) profile.diacriticHint = true;
    const dictionaries = parseDictionariesInput(profDictionaries);
    if (dictionaries.length) profile.dictionaries = dictionaries;

    profileSaving = true;
    try {
      await client.studio.saveProfile(profile);
      await store.refreshContent();
      profileNotice = local(`已保存自定义语言配置：${profile.name} (${profile.code})`, `Saved language profile: ${profile.name} (${profile.code})`, `言語設定を保存しました · ${profile.name}`, `Profil enregistré · ${profile.name}`, `Perfil guardado · ${profile.name}`, `Sprachprofil gespeichert · ${profile.name}`);
      profCode = '';
      profName = '';
      profNativeName = '';
      profCharsLower = '';
      profCharsUpper = '';
      profCaptionLangs = '';
      profWhisperLang = '';
      profStripArticle = '';
      profReadingAid = '';
      profReadingLabelZh = '';
      profReadingLabelEn = '';
      profDiacriticHint = false;
      profDictionaries = '';
      profPromptHints = '';
      profileFormOpen = false;
    } catch (err) {
      profileError = extractError(err, local(
        '保存语言配置失败。', 'Failed to save language profile.', '言語プロファイルを保存できませんでした。',
        'Impossible d’enregistrer le profil linguistique.', 'No se pudo guardar el perfil de idioma.', 'Sprachprofil konnte nicht gespeichert werden.',
      ));
    } finally {
      profileSaving = false;
    }
  }

  async function handleDeleteProfile(code: string) {
    const client = store.getSelfHostClient();
    if (!client) return;
    deletingProfileCode = code;
    profileError = null;
    profileNotice = null;
    try {
      await client.studio.deleteProfile(code);
      await store.refreshContent();
      confirmDeleteProfileCode = null;
      profileNotice = local(`已删除语言配置 ${code}。`, `Deleted language profile ${code}.`, `言語設定を削除しました · ${code}`, `Profil supprimé · ${code}`, `Perfil eliminado · ${code}`, `Sprachprofil gelöscht · ${code}`);
    } catch (err) {
      profileError = extractError(err, local(
        '删除语言配置失败。', 'Failed to delete language profile.', '言語プロファイルを削除できませんでした。',
        'Impossible de supprimer le profil linguistique.', 'No se pudo eliminar el perfil de idioma.', 'Sprachprofil konnte nicht gelöscht werden.',
      ));
    } finally {
      deletingProfileCode = null;
    }
  }

  async function handleLogout() {
    if (signingOut) return;
    signingOut = true;
    try {
      await store.logout();
    } catch {
      // The signed-out view below displays the store's logout error.
    } finally {
      studioDataLoaded = false;
      signingOut = false;
    }
  }
</script>

{#snippet settingsHeader(section: SettingsSectionId, title: string, maskedKey?: string)}
  <div class="py-3.5 border-b border-[var(--ink-primary)] flex flex-wrap items-center justify-between gap-2">
    <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">{title}</h2>
    <div class="flex flex-wrap items-center gap-2 font-mono-tab text-[11px]">
      {#if maskedKey}
        <span class="text-[var(--ink-secondary)]">{t('studio.apiKey', uiLocale)} · {maskedKey}</span>
      {/if}
      {#if dirtySections.includes(section)}
        <span class="border border-[var(--signal-red)] text-[var(--signal-red)] px-2 py-0.5">● {unsavedLabel}</span>
      {/if}
    </div>
  </div>
{/snippet}

{#snippet endpointPresets(presets: readonly { label: string; url: string }[], setBaseUrl: (url: string) => void)}
  <div class="flex flex-wrap items-center gap-1.5">
    <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)] mr-1">{local('常用预设', 'Presets', 'プリセット', 'Préréglages', 'Preajustes', 'Voreinstellungen')}</span>
    {#each presets as preset}
      <button
        type="button"
        onclick={() => setBaseUrl(preset.url)}
        class="font-mono-tab text-[11px] px-2 py-0.5 border border-[var(--rule-soft)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
      >
        {preset.label}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet keyWarnings(kind: 'LLM' | 'ASR', discarded: boolean, unknownOrigin: boolean | undefined, required: boolean | undefined)}
  {#if discarded}
    <p role="alert" class="mt-2 text-[13px] text-[var(--signal-red)]">
      {local(
        `${kind} 地址已更改或无效，已清空刚输入的密钥。请确认地址后重新输入。`,
        `The ${kind} origin changed or is invalid. We cleared the typed key. Check the URL and re-enter the key.`,
        `${kind} の接続先が変更されたか無効なため、入力したキーを消去しました。URL を確認して再入力してください。`,
        `L’adresse du service ${kind} a changé ou est invalide. La clé saisie a été effacée. Vérifiez l’URL et saisissez-la à nouveau.`,
        `La dirección del servicio ${kind} cambió o no es válida. Se borró la clave introducida. Comprueba la URL y vuelve a introducirla.`,
        `Die ${kind}-Adresse wurde geändert oder ist ungültig. Der eingegebene Schlüssel wurde gelöscht. Prüfe die URL und gib den Schlüssel erneut ein.`,
      )}
    </p>
  {/if}
  {#if unknownOrigin}
    <div role="alert" class="mt-2 border border-[var(--signal-red)] px-4 py-3 text-[13px] text-[var(--signal-red)]">
      {local(
        `无法确认原 ${kind} 密钥的服务商地址。请核对地址并重新输入密钥，或在保存时清除密钥。`,
        `The saved ${kind} key has no verified origin. Check the URL and re-enter the key or select Clear Key on save.`,
        `保存済みの ${kind} キーの接続先を確認できません。URL を確認してキーを再入力するか、保存時に削除してください。`,
        `L’origine de la clé ${kind} est inconnue. Vérifiez l’URL et saisissez à nouveau la clé ou effacez-la à l’enregistrement.`,
        `No se ha verificado el origen de la clave de ${kind}. Comprueba la URL y vuelve a introducir la clave o bórrala al guardar.`,
        `Die Herkunft des gespeicherten ${kind}-Schlüssels ist unklar. Prüfe die URL und gib den Schlüssel erneut ein oder lösche ihn beim Speichern.`,
      )}
    </div>
  {:else if required}
    <p class="mt-2 text-[13px] text-[var(--signal-red)]" role="alert">
      {local(
        `${kind} 服务地址已更改。请为新服务输入密钥，或选择保存时清除密钥。`,
        `The ${kind} origin changed. Enter a key for the new endpoint or select Clear Key on save.`,
        `${kind} の接続先が変更されました。新しいキーを入力するか、保存時に削除してください。`,
        `L’adresse du service ${kind} a changé. Saisissez une nouvelle clé ou effacez-la à l’enregistrement.`,
        `La dirección del servicio ${kind} cambió. Introduce una clave nueva o bórrala al guardar.`,
        `Die ${kind}-Adresse wurde geändert. Gib einen neuen Schlüssel ein oder lösche den bisherigen beim Speichern.`,
      )}
    </p>
  {/if}
{/snippet}

{#snippet settingsFooter(section: SettingsSectionId)}
  {@const dirty = dirtySections.includes(section)}
  {@const feedback = sectionFeedback[section]}
  <div class="py-3.5 flex flex-wrap items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-3 text-[13px] [overflow-wrap:anywhere]">
      {#if feedback === 'saved'}
        <span role="status">{t('common.saved', uiLocale)}</span>
        {#if section === 'llm' && hasLlmConfigured}
          <button
            type="button"
            onclick={returnFromLlmSettings}
            class="font-mono-tab text-[12px] underline underline-offset-4 hover:text-[var(--signal-red)]"
          >
            {returnToSources
              ? local('返回订阅源 →', 'Return to Sources →', '購読先に戻る →', 'Retour aux sources →', 'Volver a las fuentes →', 'Zurück zu den Quellen →')
              : local('返回导入素材 →', 'Return to Import →', 'インポートに戻る →', 'Retour à l’importation →', 'Volver a importar →', 'Zurück zum Import →')}
          </button>
        {/if}
      {:else if feedback}
        <p role="alert" class="text-[var(--signal-red)]">
          {feedback === 'conflict' ? local(
            '设置已在其他地方更新。已保留你的更改，请检查后再次保存。',
            'Settings changed elsewhere. Your edits are still here. Review them and save again.',
            '他の場所で設定が更新されました。編集内容は保持されています。確認してもう一度保存してください。',
            'Les paramètres ont été modifiés ailleurs. Vos changements sont conservés. Vérifiez-les et enregistrez à nouveau.',
            'Los ajustes cambiaron en otro lugar. Tus cambios se han conservado. Revísalos y vuelve a guardar.',
            'Die Einstellungen wurden an anderer Stelle geändert. Deine Änderungen sind erhalten. Prüfe sie und speichere erneut.',
          ) : feedback.error}
        </p>
      {/if}
    </div>
    <div class="ml-auto flex flex-wrap justify-end gap-2 font-mono-tab text-[12px]">
      {#if dirty}
        <button
          type="button"
          disabled={savingSection !== null}
          onclick={() => discardSection(section)}
          class="min-h-[40px] px-4 border border-[var(--rule-soft)] text-[var(--ink-secondary)] enabled:hover:border-[var(--ink-primary)] enabled:hover:text-[var(--ink-primary)] disabled:cursor-not-allowed"
        >
          {local('放弃更改', 'Discard', '変更を破棄', 'Annuler les modifications', 'Descartar cambios', 'Änderungen verwerfen')}
        </button>
      {/if}
      <button
        type="submit"
        disabled={!settingsLoaded || !dirty || savingSection !== null || keyBlocked(section)}
        class="min-h-[44px] px-5 py-2 bg-[var(--ink-primary)] text-[var(--bg-paper)] enabled:hover:bg-[var(--signal-red)] disabled:bg-[var(--bg-inset)] disabled:text-[var(--ink-secondary)] disabled:border disabled:border-[var(--rule-soft)] disabled:cursor-not-allowed transition-colors duration-[var(--motion-mechanical)] ease-linear"
      >
        {savingSection === section ? t('common.saving', uiLocale) : saveLabels[section]}
      </button>
    </div>
  </div>
{/snippet}

{#snippet jobBadge(job: JobRecord)}
  <span
    class="font-mono-tab text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
    class:bg-[var(--ink-primary)]={job.status === 'running'}
    class:text-[var(--bg-paper)]={job.status === 'running' || job.status === 'failed'}
    class:border-[var(--ink-primary)]={job.status === 'running' || job.status === 'succeeded'}
    class:bg-[var(--signal-red)]={job.status === 'failed'}
    class:border-[var(--signal-red)]={job.status === 'failed'}
    class:border-[var(--rule-soft)]={job.status === 'queued'}
    class:text-[var(--ink-secondary)]={job.status === 'queued'}
  >
    {jobStatusLabel(job)}
  </span>
{/snippet}

{#snippet studyLink(id: string, href: string)}
  <a
    {href}
    class="px-2.5 py-1 border border-[var(--ink-primary)] bg-[var(--ink-primary)] text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase [overflow-wrap:anywhere] hover:bg-[var(--bg-paper)] hover:text-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
  >
    {local('开始学习', 'Start studying', '学習を始める', 'Commencer le cours', 'Empezar a estudiar', 'Lernen starten')} · {id} ↗
  </a>
{/snippet}

{#snippet retryAction(job: JobRecord)}
  {#if job.status === 'failed'}
    <button
      type="button"
      disabled={retryingJobId !== null}
      aria-label={`${t('studio.retryJob', uiLocale)} · ${job.id}`}
      onclick={() => handleRetryJob(job.id)}
      class="min-h-[30px] px-3 border border-[var(--ink-primary)] bg-[var(--bg-paper)] font-mono-tab text-[11px] uppercase tracking-[0.06em] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] disabled:text-[var(--ink-secondary)] disabled:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
    >
      {retryingJobId === job.id ? t('studio.retrying', uiLocale) : t('studio.retryJob', uiLocale)}
    </button>
    {#if retryError?.jobId === job.id}
      <p role="alert" class="text-[12px] text-[var(--signal-red)]">{t(retryError.key, uiLocale)}</p>
    {/if}
  {/if}
{/snippet}

<div lang={siteConfig.mode === 'selfhost' ? chromeLang : undefined} class="studio-shell min-h-[100dvh] flex flex-col bg-[var(--bg-paper)] text-[var(--ink-primary)] font-zh-ui">
  <TopNav
    active="studio"
    {uiLocale}
    {siteConfig}
    activeLang={snap.activeLang}
    {auth}
    {sync}
    onRetrySync={() => store.retrySync()}
    onLogout={handleLogout}
  />

  <!-- Access Guard vs Owner Console -->
  {#if !snap.initialized && !auth.checked}
    <main class="flex-1 flex items-center justify-center px-4 py-16">
      <p class="font-mono-tab text-[12px] tracking-[0.14em] uppercase text-[var(--ink-secondary)]">
        {t('studio.title', uiLocale)} · {t('common.loading', uiLocale)}
      </p>
    </main>

  {:else if siteConfig.mode !== 'selfhost'}
    <main class="flex-1 flex items-center justify-center px-4 py-12">
      <section class="w-full max-w-[480px] border border-[var(--ink-primary)] bg-[var(--bg-paper)]">
        <div class="px-6 py-4 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)]">
          <p class="font-mono-tab text-[11px] uppercase tracking-[0.12em] text-[var(--ink-secondary)]">{local('工作室不可用', 'STUDIO UNAVAILABLE', '管理画面は利用できません', 'Studio indisponible', 'Estudio no disponible', 'Studio nicht verfügbar')}</p>
          <h1 class:font-ui-serif={isCjkUi} class="font-de font-bold text-[24px] mt-1">{local('仅限自托管模式', 'Self-Hosted Deployment Only', 'セルフホスト版限定', 'Auto-hébergement uniquement', 'Solo para servidores propios', 'Nur für selbst gehostete Websites')}</h1>
        </div>
        <div class="px-6 py-6 space-y-4">
          <p class="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {local(
              'Studio 内容管理台（素材导入、自动订阅源、AI 配置与邀请码管理）仅在自托管服务器部署下可用。',
              'The Studio console (material import, subscriptions, LLM/ASR settings, and invites) is only available in self-hosted server deployments.',
            )}
          </p>
          <a
            href="/"
            class="inline-flex min-h-[42px] px-5 items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
          >
            ← {t('nav.today', uiLocale)}
          </a>
        </div>
      </section>
    </main>

  {:else if siteConfig.needsSetup}
    <main class="flex-1 flex items-center justify-center px-4 py-12">
      <section class="w-full max-w-[480px] border border-[var(--ink-primary)] bg-[var(--bg-paper)]">
        <div class="px-6 py-4 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)]">
          <p class="font-mono-tab text-[11px] uppercase tracking-[0.12em] text-[var(--ink-secondary)]">{chrome.sections.setupKicker}</p>
          <h1 class:font-ui-serif={isCjkUi} class="font-de font-bold text-[24px] mt-1">{local('请先完成站点初始化', 'First-Run Setup Required', '初期設定が必要です', 'Configuration initiale requise', 'Se requiere la configuración inicial', 'Ersteinrichtung erforderlich')}</h1>
        </div>
        <div class="px-6 py-6 space-y-4">
          <p class="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {local('尚未创建站长账号。请先前往初始化页面创建站长账号。', 'No owner account exists yet. Complete first-run setup to unlock Studio.', 'まず初期設定で管理者アカウントを作成してください。', 'Créez d’abord le compte propriétaire pour accéder à Studio.', 'Primero crea la cuenta de propietario para acceder a Estudio.', 'Erstelle zuerst das Inhaberkonto, um Studio zu öffnen.')}
          </p>
          <a
            href="/login?mode=setup"
            class="inline-flex min-h-[42px] px-5 items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
          >
            {t('auth.setup', uiLocale)} →
          </a>
        </div>
      </section>
    </main>

  {:else if !auth.canWrite}
    <main class="flex-1 flex items-center justify-center px-4 py-12">
      <section class="w-full max-w-[480px] border border-[var(--ink-primary)] bg-[var(--bg-paper)]">
        <div class="px-6 py-4 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)]">
          <p class="font-mono-tab text-[11px] uppercase tracking-[0.12em] text-[var(--ink-secondary)]">{t('auth.required', uiLocale)}</p>
          <h1 class:font-ui-serif={isCjkUi} class="font-de font-bold text-[24px] mt-1">{local('需要站长账号登录', 'Sign In to Access Studio', '管理者としてログイン', 'Connexion propriétaire requise', 'Inicia sesión como propietario', 'Als Inhaber anmelden')}</h1>
        </div>
        <div class="px-6 py-6 space-y-4">
          {#if sync.errorMessage}
            <p role="alert" class="text-[14px] text-[var(--signal-red)]">{sync.errorMessage}</p>
          {/if}
          <p class="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {local('请使用站长账号登录后管理导入任务、订阅源与站点设置。', 'Please sign in with an owner account to manage imports, subscriptions, and server settings.', 'インポートや購読、サイト設定の管理には管理者としてログインしてください。', 'Connectez-vous avec le compte propriétaire pour gérer les importations, les sources et les paramètres.', 'Inicia sesión como propietario para gestionar las importaciones, las fuentes y los ajustes.', 'Melde dich als Inhaber an, um Importe, Quellen und Einstellungen zu verwalten.')}
          </p>
          <div class="flex flex-wrap gap-2.5">
            <a
              href="/login?return_to=%2Fstudio"
              class="inline-flex min-h-[42px] px-5 items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {t('auth.login', uiLocale)} →
            </a>
            <a
              href="/"
              class="inline-flex min-h-[42px] px-5 items-center justify-center border border-[var(--ink-primary)] text-[var(--ink-primary)] hover:bg-[var(--bg-inset)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              ← {t('nav.today', uiLocale)}
            </a>
          </div>
        </div>
      </section>
    </main>

  {:else if auth.role !== 'owner'}
    <main class="flex-1 flex items-center justify-center px-4 py-12">
      <section class="w-full max-w-[480px] border border-[var(--ink-primary)] bg-[var(--bg-paper)]">
        <div class="px-6 py-4 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)]">
          <p class="font-mono-tab text-[11px] uppercase tracking-[0.12em] text-[var(--signal-red)]">{t('auth.member', uiLocale)}</p>
          <h1 class:font-ui-serif={isCjkUi} class="font-de font-bold text-[24px] mt-1">{local('仅限站长访问 Studio', 'Owner Privileges Required', '管理者のみアクセス可能', 'Accès réservé au propriétaire', 'Solo para propietarios', 'Zugriff nur für Inhaber')}</h1>
        </div>
        <div class="px-6 py-6 space-y-4">
          <p class="text-[14px] leading-relaxed text-[var(--ink-secondary)]">
            {auth.username} · {local(
              '请使用站长账号登录。', 'Sign in with the owner account.', '管理者アカウントでログインしてください。',
              'Connectez-vous avec le compte propriétaire.', 'Inicia sesión con la cuenta de propietario.',
              'Melde dich mit dem Inhaberkonto an.',
            )}
          </p>
          <div class="flex flex-wrap gap-2.5">
            <a
              href="/"
              class="inline-flex min-h-[42px] px-5 items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              ← {t('nav.today', uiLocale)}
            </a>
            <button
              type="button"
              onclick={handleLogout}
              class="inline-flex min-h-[42px] px-5 items-center justify-center border border-[var(--ink-primary)] text-[var(--ink-primary)] hover:bg-[var(--bg-inset)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {t('auth.logout', uiLocale)}
            </button>
          </div>
        </div>
      </section>
    </main>

  {:else}
    <header class="w-full max-w-[1200px] mx-auto px-4 md:px-6 pt-4 flex flex-wrap items-baseline gap-x-4">
      <h1 class:font-ui-serif={isCjkUi} class="font-de font-bold text-[24px] md:text-[28px] leading-tight">
        {t('studio.title', uiLocale)}
      </h1>
      <span class="text-[13px] text-[var(--ink-secondary)] [overflow-wrap:anywhere]">{auth.username}</span>
      <button type="button" disabled={signingOut} onclick={handleLogout}
        class="md:hidden ml-auto min-h-[40px] text-[13px] hover:underline">
        {t('auth.logout', uiLocale)}
      </button>
    </header>

    <!-- 4-Tab Zeitung Segmented Navigation -->
    <nav
      lang={chromeLang}
      class:font-ui-serif={isCjkUi}
      class:font-de={!isCjkUi}
      class="border-b border-[var(--ink-primary)] bg-[var(--bg-paper)]"
    >
      <div class="max-w-[1200px] mx-auto px-4 md:px-6 flex justify-between items-stretch md:grid md:grid-cols-4" role="tablist" aria-label={t('studio.title', uiLocale)}>
        {#each [
          { id: 'import', label: t('studio.import', uiLocale) },
          { id: 'subscriptions', label: t('studio.sources', uiLocale) },
          { id: 'jobs', label: t('studio.jobs', uiLocale) },
          { id: 'settings', label: t('studio.settings', uiLocale) },
        ] as tab (tab.id)}
          {@const isSelected = activeTab === tab.id}
          <button
            type="button"
            role="tab"
            onkeydown={navigateTabs}
            tabindex={isSelected ? 0 : -1}
            aria-selected={isSelected}
            onclick={() => tabOverride = tab.id as StudioTab}
            class="studio-tab text-[13px] md:text-[15px]"
          >
            {tab.label}
            {#if tab.id === 'jobs' && activeJobsCount > 0}
              <span class="led-dot sync-led-pulsing bg-[var(--signal-red)]"></span>
            {/if}
          </button>
        {/each}
      </div>
    </nav>

    <!-- Main Studio Body -->
    <main class="flex-1 w-full max-w-[1200px] mx-auto px-4 md:px-6 py-3 md:py-5 space-y-6">
      {#if studioLoadError}
        <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-4 py-3 flex items-center justify-between gap-3 text-[13px] text-[var(--signal-red)]">
          <span>{studioLoadError}</span>
          <button
            type="button"
            onclick={loadAllStudioData}
            class="font-mono-tab text-[11px] uppercase px-2.5 py-1 border border-[var(--signal-red)] hover:bg-[var(--signal-red)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
          >
            {t('common.retry', uiLocale)}
          </button>
        </div>
      {/if}

      {#if liveJobNotice}
        <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-4 py-2.5 flex items-center justify-between gap-3 text-[13px]">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span>{liveJobNotice}</span>
            {#each liveSucceededLessons as item (item.id)}
              {@render studyLink(item.id, item.href)}
            {/each}
          </div>
          <button
            type="button"
            onclick={() => {
              liveNoticeKind = null;
              liveSucceededLessons = [];
            }}
            class="shrink-0 font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
          >
            {t('common.close', uiLocale)}
          </button>
        </div>
      {/if}

      <!-- =================================================================== -->
      <!-- TAB 1: IMPORT MATERIAL                                              -->
      <!-- =================================================================== -->
      {#if activeTab === 'import'}
        <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-6 items-start">
          <!-- Left: Import Source Card -->
          <section class="min-w-0">
            <!-- 5 Source Type Sub-Tabs -->
            <div class="studio-sources flex flex-wrap items-center justify-between sm:justify-start sm:gap-x-6" role="tablist" aria-label={t('common.source', uiLocale)}>
              {#each [
                { id: 'youtube', label: 'YouTube' },
                { id: 'web', label: local('网页', 'Web', 'ウェブ', 'Web', 'Web', 'Web') },
                { id: 'text', label: t('studio.text', uiLocale) },
                { id: 'audio', label: t('studio.audio', uiLocale) },
                { id: 'podcast', label: t('studio.podcast', uiLocale) },
              ] as src (src.id)}
                {@const active = importKind === src.id}
                <button
                  type="button"
                  role="tab"
                  onkeydown={navigateTabs}
                  tabindex={active ? 0 : -1}
                  aria-selected={active}
                  onclick={() => {
                    importKindOverride = src.id as ImportKind;
                    importError = null;
                  }}
                  class="studio-tab text-[13px]"
                >
                  {src.label}
                </button>
              {/each}
            </div>

            <form onsubmit={handleImportSubmit} class="pt-3 space-y-4">
              {#if !hasLlmConfigured}
                <div class="flex flex-wrap items-baseline gap-x-3 text-[13px]">
                  <button type="button" onclick={jumpToLlmSettings} class="min-h-[40px] font-medium underline underline-offset-4">
                    {configureAiLabel}
                  </button>
                </div>
              {/if}
              <!-- Shared Language / Level Row -->
              <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 items-end [&>div]:min-w-0 [&>div:first-child]:col-span-2 sm:[&>div:first-child]:col-span-1">
                <div>
                  <label for="imp-target-lang" class="studio-label">{t('studio.targetLang', uiLocale)}</label>
                  <select
                    id="imp-target-lang"
                    value={impTargetLang}
                    onchange={(e) => handleImportLangChange(e.currentTarget.value)}
                    class="studio-input w-full"
                  >
                    {#each profiles as profile (profile.code)}
                      <option value={profile.code}>{languageLabel(profile, uiLocale)}</option>
                    {/each}
                  </select>
                </div>
                <div>
                  <label for="imp-native-lang" class="studio-label">{t('studio.nativeLang', uiLocale)}</label>
                  <datalist id="native-languages">
                    {#each NATIVE_LANG_PRESETS as { code } (code)}
                      <option value={code}>{new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code)}</option>
                    {/each}
                  </datalist>
                  <input list="native-languages" id="imp-native-lang" type="text" bind:value={impNativeLang} placeholder="zh-CN" class="studio-input w-full" />
                </div>
                <div>
                  <label for="imp-level" class="studio-label">{t('studio.level', uiLocale)}</label>
                  <select id="imp-level" bind:value={impLevel} class="studio-input w-full">
                    {#each impLevels as lv}
                      <option value={lv}>{lv}</option>
                    {/each}
                  </select>
                </div>
              </div>

              {#if importKind === 'youtube'}
                <div class="space-y-4">
                  <div>
                    <label for="yt-url" class="studio-label">YouTube {t('studio.url', uiLocale)} *</label>
                    <div class="flex flex-wrap gap-2">
                      <input
                        id="yt-url"
                        type="url"
                        required
                        bind:value={ytUrl}
                        placeholder="https://youtu.be/…"
                        class="studio-input min-w-0 flex-[1_1_14rem] font-mono-tab"
                      />
                      <button
                        id="yt-inspect-btn"
                        type="button"
                        disabled={!ytUrl.trim() || ytInspecting}
                        onclick={handleInspectYouTube}
                        class="min-h-[40px] px-3 border border-[var(--ink-primary)] font-mono-tab text-[11px] tracking-[0.06em] enabled:hover:bg-[var(--ink-primary)] enabled:hover:text-[var(--bg-paper)] disabled:border-transparent disabled:cursor-not-allowed disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                      >
                        {ytInspecting ? t('studio.inspecting', uiLocale) : t('studio.inspectYouTube', uiLocale)}
                      </button>
                    </div>
                  </div>

                  {#if ytInspectError}
                    <p role="alert" class="text-[13px] text-[var(--signal-red)]">{t(ytInspectError, uiLocale)}</p>
                  {/if}
                  {#if ytInspection}
                    {@const status = ytInspection.captionStatus}
                    <div data-testid="yt-inspect-result" role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-4 py-3 space-y-2.5 text-[13px] [overflow-wrap:anywhere]">
                      <h2 lang={impTargetLang} dir={impProfile.direction} class={`${targetFontClass(impTargetLang)} text-[18px] leading-tight font-semibold`}>{ytInspection.title}</h2>
                      <dl class="flex flex-wrap items-baseline gap-y-1.5 gap-x-5">
                        <div class="flex items-baseline flex-wrap gap-1.5">
                          <dt class="text-[var(--ink-secondary)]">{t('studio.channel', uiLocale)}</dt>
                          <dd>{ytInspection.channel || '—'}</dd>
                        </div>
                        <div class="flex items-baseline gap-1.5">
                          <dt class="text-[var(--ink-secondary)]">{t('studio.duration', uiLocale)}</dt>
                          <dd class="font-mono-tab">{formatInspectionDuration(ytInspection.durationSec)}</dd>
                        </div>
                        <div class="flex flex-wrap items-baseline gap-1.5">
                          <dt class="text-[var(--ink-secondary)]">{t('studio.captionStatus', uiLocale)}</dt>
                          <dd
                            class="font-mono-tab text-[11px] border px-2 py-0.5"
                            class:border-[var(--ink-primary)]={status !== 'none'}
                            class:bg-[var(--ink-primary)]={status === 'manual'}
                            class:text-[var(--bg-paper)]={status === 'manual'}
                            class:text-[var(--ink-primary)]={status === 'auto'}
                            class:border-[var(--signal-red)]={status === 'none'}
                            class:text-[var(--signal-red)]={status === 'none'}
                          >
                            {#if status === 'none'}
                              {t('studio.captionNone', uiLocale)}
                            {:else}
                              {status === 'manual' ? t('studio.captionManual', uiLocale) : t('studio.captionAuto', uiLocale)}
                              {#if ytInspection.matchedCaptionLang}
                                <span title={t('studio.matchedCaptionLang', uiLocale)}>· {ytInspection.matchedCaptionLang}</span>
                              {/if}
                            {/if}
                          </dd>
                        </div>
                      </dl>
                      <div class="flex flex-wrap items-baseline gap-2 border-t border-[var(--rule-soft)] pt-2.5">
                        <span class="text-[var(--ink-secondary)]">{t('studio.recommendedMode', uiLocale)}</span>
                        {#if ytInspection.recommendedMode === 'manual_subtitles'}
                          <button
                            type="button"
                            onclick={openManualSubtitles}
                            aria-expanded={ytShowManualSub}
                            class="font-medium underline underline-offset-4 hover:text-[var(--signal-red)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                          >
                            {t('studio.manualSubtitles', uiLocale)} ↓
                          </button>
                          {#if !ytInspection.hasAsrConfigured}
                            <span class="text-[var(--signal-red)]">{t('studio.asrUnavailable', uiLocale)}</span>
                          {/if}
                        {:else if ytInspection.recommendedMode === 'asr'}
                          <span class="font-medium">{t('studio.useAsr', uiLocale)}</span>
                          <p class="text-[12px] text-[var(--ink-secondary)]">
                            {local(
                              '未粘贴字幕时将自动转写。', 'Transcription runs automatically unless you paste subtitles.',
                              '字幕を貼り付けない場合は自動で文字起こしします。', 'La transcription est automatique si vous ne collez pas de sous-titres.',
                              'Si no pegas subtítulos, la transcripción será automática.', 'Ohne eingefügte Untertitel wird der Ton automatisch transkribiert.',
                            )}
                          </p>
                        {:else}
                          <span class="font-medium">{t('studio.useCaptions', uiLocale)}</span>
                        {/if}
                      </div>
                      {#if ytInspection.availableCaptionLangs.length}
                        <div class="flex flex-wrap items-center gap-1.5 text-[12px]">
                          <span class="text-[var(--ink-secondary)]">{t('studio.availableCaptionLangs', uiLocale)}</span>
                          {#each ytInspection.availableCaptionLangs as lang}
                            <span class="border border-[var(--rule-soft)] bg-[var(--bg-paper)] px-1.5 font-mono-tab text-[11px]">{lang}</span>
                          {/each}
                        </div>
                      {/if}
                      {#if ytInspection.warning}
                        <p class="text-[12px] text-[var(--signal-red)]">{ytInspection.warning}</p>
                      {/if}
                    </div>
                  {/if}

                  <div class="flex flex-wrap gap-x-6 gap-y-2.5 pt-1">
                    <label class="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                      <input type="checkbox" bind:checked={ytIncludeListening} class="studio-check" />
                      <span>{t('studio.includeListening', uiLocale)}</span>
                    </label>
                    <label class="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                      <input type="checkbox" bind:checked={ytIncludeReading} class="studio-check" />
                      <span>{t('studio.includeReading', uiLocale)}</span>
                    </label>
                    <label class="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                      <input type="checkbox" bind:checked={ytForceAsr} class="studio-check" />
                      <span>{t('studio.forceAsr', uiLocale)}</span>
                    </label>
                  </div>

                  <div class="bg-[var(--bg-inset)]">
                    <button
                      type="button"
                      onclick={() => ytShowManualSub = !ytShowManualSub}
                      aria-expanded={ytShowManualSub}
                      class="w-full py-2.5 flex items-center gap-3 justify-between text-start font-mono-tab text-[11px] tracking-[0.06em] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                    >
                      <span>{t('studio.manualSubtitles', uiLocale)} <span class="whitespace-nowrap">· SRT / VTT</span></span>
                      <span>{ytShowManualSub ? '−' : '+'}</span>
                    </button>
                    {#if ytShowManualSub}
                      <div class="p-3.5 border-t border-[var(--rule-soft)] bg-[var(--bg-paper)]">
                        <textarea
                          bind:this={ytSubtitleField}
                          aria-label={t('studio.manualSubtitles', uiLocale)}
                          rows={6}
                          bind:value={ytManualSub}
                          placeholder="1&#10;00:00:00,000 --> 00:00:04,500&#10;..."
                          class="studio-input w-full font-mono-tab text-[13px] py-2"
                        ></textarea>
                      </div>
                    {/if}
                  </div>
                </div>

              {:else if importKind === 'web'}
                <div class="space-y-4">
                  <div>
                    <label for="web-url" class="studio-label">{t('studio.url', uiLocale)} *</label>
                    <input
                      id="web-url"
                      type="url"
                      required
                      bind:value={webUrl}
                      placeholder="https://www.tagesschau.de/..."
                      class="studio-input w-full font-mono-tab"
                    />
                  </div>
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label for="web-title" class="studio-label">{t('studio.lessonTitle', uiLocale)} ({t('common.optional', uiLocale)})</label>
                      <input id="web-title" type="text" bind:value={webTitle} placeholder={local('留空自动提取标题', 'Auto-extracted if blank', '空欄なら自動取得', 'Extraction automatique si vide', 'Se extrae si se deja en blanco', 'Automatisch, wenn leer')} class="studio-input w-full" />
                    </div>
                    <div>
                      <label for="web-source" class="studio-label">{t('studio.sourceName', uiLocale)} ({t('common.optional', uiLocale)})</label>
                      <input id="web-source" type="text" bind:value={webSourceName} placeholder="Tagesschau / Economist" class="studio-input w-full" />
                    </div>
                  </div>
                </div>

              {:else if importKind === 'text'}
                <div class="space-y-4">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label for="txt-title" class="studio-label">{t('studio.lessonTitle', uiLocale)}</label>
                      <input id="txt-title" type="text" bind:value={textTitle} placeholder={t('studio.lessonTitle', uiLocale)} class="studio-input w-full" />
                    </div>
                    <div>
                      <label for="txt-source" class="studio-label">{t('studio.sourceName', uiLocale)}</label>
                      <input id="txt-source" type="text" bind:value={textSourceName} placeholder={t('studio.sourceName', uiLocale)} class="studio-input w-full" />
                    </div>
                  </div>
                  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label for="txt-url" class="studio-label">{t('studio.url', uiLocale)} ({t('common.optional', uiLocale)})</label>
                      <input id="txt-url" type="url" bind:value={textSourceUrl} placeholder="https://..." class="studio-input w-full font-mono-tab" />
                    </div>
                    <div>
                      <label for="txt-topic" class="studio-label">{t('studio.topic', uiLocale)} ({t('common.optional', uiLocale)})</label>
                      <input id="txt-topic" type="text" bind:value={textTopic} placeholder="Politik / Tech" class="studio-input w-full" />
                    </div>
                    <div>
                      <label for="txt-kind" class="studio-label">{local('篇幅类型', 'Reading Length', '文章の長さ', 'Longueur', 'Extensión', 'Textlänge')}</label>
                      <select id="txt-kind" bind:value={textKind} class="studio-input w-full">
                        <option value="article">{local('长文 (article)', 'Article', '記事', 'Article', 'Artículo', 'Artikel')}</option>
                        <option value="short">{local('短文 (short)', 'Short', '短文', 'Texte court', 'Texto breve', 'Kurztext')}</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label for="txt-body" class="studio-label">{t('studio.text', uiLocale)} / Markdown *</label>
                    <textarea
                      id="txt-body"
                      rows={9}
                      required
                      bind:value={textBody}
                      placeholder={local('粘贴外语文章、段落或 Markdown 文本…', 'Paste foreign-language text or Markdown here...', 'テキストか Markdown を貼り付け…', 'Collez du texte ou du Markdown…', 'Pega texto o Markdown…', 'Text oder Markdown einfügen…')}
                      class="studio-input w-full py-2.5 leading-relaxed"
                    ></textarea>
                  </div>
                </div>

              {:else if importKind === 'audio'}
                <div class="space-y-4">
                  <div>
                    <label for="audio-file" class="studio-label">{t('studio.file', uiLocale)} (.mp3, .m4a, .wav, .ogg, .webm, .opus) *</label>
                    <input
                      id="audio-file"
                      bind:this={audioInputEl}
                      type="file"
                      required
                      accept=".mp3,.m4a,.wav,.ogg,.webm,.opus,audio/*"
                      onchange={(e) => {
                        audioFile = e.currentTarget.files?.[0] ?? null;
                        if (audioFile && !audioTitle.trim()) {
                          audioTitle = audioFile.name.replace(/\.[^.]+$/, '');
                        }
                      }}
                      class="studio-input w-full py-2 file:mr-3 file:border file:border-[var(--ink-primary)] file:bg-[var(--bg-inset)] file:px-3 file:py-1 file:font-mono-tab file:text-[11px] file:uppercase"
                    />
                    {#if audioFile}
                      <p class="mt-1.5 font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                        {audioFile.name} · {(audioFile.size / (1024 * 1024)).toFixed(2)} MB
                      </p>
                    {/if}
                  </div>
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label for="audio-title" class="studio-label">{t('studio.lessonTitle', uiLocale)} *</label>
                      <input id="audio-title" type="text" required bind:value={audioTitle} placeholder={t('studio.lessonTitle', uiLocale)} class="studio-input w-full" />
                    </div>
                    <div>
                      <label for="audio-source" class="studio-label">{t('studio.sourceName', uiLocale)} ({t('common.optional', uiLocale)})</label>
                      <input id="audio-source" type="text" bind:value={audioSourceName} placeholder="Podcast / Lecture" class="studio-input w-full" />
                    </div>
                  </div>
                  <div>
                    <label for="audio-sub" class="studio-label">{t('studio.subtitle', uiLocale)} · SRT / VTT ({local('留空自动转写', 'ASR if blank', '空欄なら自動文字起こし', 'Transcription automatique si vide', 'Transcripción automática si está vacío', 'Leer lassen für automatische Transkription')})</label>
                    <textarea
                      id="audio-sub"
                      rows={5}
                      bind:value={audioSubtitle}
                      placeholder="1&#10;00:00:00,000 --> 00:00:05,000&#10;..."
                      class="studio-input w-full font-mono-tab text-[13px] py-2"
                    ></textarea>
                  </div>
                </div>

              {:else}
                <div class="space-y-4">
                  <div>
                    <label for="pod-feed" class="studio-label">{t('studio.feedUrl', uiLocale)} *</label>
                    <input
                      id="pod-feed"
                      type="url"
                      required
                      bind:value={podFeedUrl}
                      placeholder="https://feeds.example.com/podcast.xml"
                      class="studio-input w-full font-mono-tab"
                    />
                  </div>
                  <div>
                    <label for="pod-ep" class="studio-label">{local('指定单集 URL 或 GUID（留空导入最新一期）', 'Episode URL or GUID (Optional — defaults to latest episode)', 'エピソードの URL または GUID（空欄なら最新）', 'URL ou GUID de l’épisode (dernier par défaut)', 'URL o GUID del episodio (por defecto, el último)', 'URL oder GUID der Folge (leer für neueste Folge)')}</label>
                    <input
                      id="pod-ep"
                      type="text"
                      bind:value={podEpisodeRef}
                      placeholder="https://... / GUID"
                      class="studio-input w-full font-mono-tab"
                    />
                  </div>
                </div>
              {/if}

              {#if importError}
                <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2.5 text-[13px] text-[var(--signal-red)]">
                  {importError}
                </div>
              {/if}

              {#if lastSubmittedJob}
                {@const job = lastSubmittedJob}
                <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-4 py-3 space-y-2 text-[13px] [overflow-wrap:anywhere]">
                  <div class="flex flex-wrap items-center gap-2 font-mono-tab text-[12px]">
                    {@render jobBadge(job)}
                    <span>{job.id} · {jobKindLabel(job.kind, job.sourceId)}</span>
                    <button
                      type="button"
                      onclick={() => tabOverride = 'jobs'}
                      class="ml-auto underline underline-offset-4 hover:text-[var(--signal-red)]"
                    >
                      {t('studio.jobs', uiLocale)} →
                    </button>
                    <button
                      type="button"
                      onclick={() => {
                        lastSubmittedJobId = null;
                        lastSubmittedJobFallback = null;
                      }}
                      class="px-2 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--ink-primary)] hover:text-[var(--ink-primary)]"
                    >
                      {t('common.close', uiLocale)}
                    </button>
                  </div>
                  {#if jobProgress(job)}
                    <p class="text-[var(--ink-secondary)]">{jobProgress(job)}</p>
                  {/if}
                  {#if job.status === 'succeeded'}
                    <div class="flex flex-wrap gap-2">
                      {#each job.lessonIds as lid}
                        {@render studyLink(lid, resolveLessonHref(lid, lessons))}
                      {/each}
                    </div>
                  {:else if job.status === 'failed'}
                    {#if job.error}
                      <p class="text-[var(--signal-red)]">{sourceError(job.error)}</p>
                    {/if}
                    {@render retryAction(job)}
                  {/if}
                </div>
              {/if}

              <div class="pt-1">
                <button
                  type="submit"
                  disabled={importSubmitting || !hasLlmConfigured}
                  class="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 bg-[var(--ink-primary)] text-[var(--bg-paper)] enabled:hover:bg-[var(--signal-red)] disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-primary)] disabled:cursor-not-allowed font-mono-tab text-[12px] uppercase tracking-[0.1em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                >
                  {#if !hasLlmConfigured}
                    <svg width="14" height="16" viewBox="0 0 14 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
                      <rect x="1.5" y="6.5" width="11" height="8" />
                      <path d="M4 6.5V4a3 3 0 0 1 6 0v2.5M7 9.5v2" />
                    </svg>
                  {/if}
                  {importSubmitting ? local('正在入队…', 'QUEUING...', '追加中…', 'Ajout en cours…', 'Enviando…', 'Wird eingereiht…') : local('开始导入生成', 'Queue Import Job', 'インポートを開始', 'Lancer l’importation', 'Iniciar importación', 'Import starten')}
                </button>
              </div>
            </form>
          </section>

          <!-- Right: Live Jobs Queue Rail -->
          <aside class="min-w-0 [overflow-wrap:anywhere]">
            <div class="py-3 border-b border-[var(--ink-primary)] flex flex-wrap gap-2 items-center justify-between">
              <div class="flex items-center gap-2">
                {#if activeJobsCount > 0}
                  <span class="led-dot sync-led-pulsing bg-[var(--signal-red)]"></span>
                {/if}
                <h2 class="font-mono-tab text-[11px] tracking-[0.1em] font-semibold">
                  {local('实时导入队列', 'LIVE JOB QUEUE', 'ジョブキュー', 'File des tâches', 'Cola de tareas', 'Auftragswarteschlange')}
                </h2>
              </div>
              <button
                type="button"
                disabled={jobsRefreshing}
                onclick={refreshJobs}
                class="font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {jobsRefreshing ? '...' : t('common.refresh', uiLocale)}
              </button>
            </div>

            {#if jobs.length === 0}
              <p class="px-4 py-8 text-center font-mono-tab text-[12px] text-[var(--ink-secondary)]">
                {t('empty.jobs', uiLocale)}
              </p>
            {:else}
              <ul class="divide-y divide-[var(--rule-soft)]">
                {#each jobs.slice(0, 6) as job (job.id)}
                  <li class="px-4 py-3 space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)] truncate">{job.id}</span>
                      {@render jobBadge(job)}
                    </div>
                    <p class="text-[12px] font-mono-tab text-[var(--ink-primary)]">
                      {jobKindLabel(job.kind, job.sourceId)} · {job.targetLang.toUpperCase()}→{job.nativeLang}
                    </p>
                    {#if jobProgress(job)}
                      <p class="text-[12px] text-[var(--ink-secondary)] leading-snug">{jobProgress(job)}</p>
                    {/if}
                    {#if job.lessonIds?.length}
                      <div class="flex flex-wrap gap-1.5 pt-1">
                        {#each job.lessonIds as lid}
                          <a
                            href={resolveLessonHref(lid, lessons)}
                            class="font-mono-tab text-[11px] px-2 py-0.5 border border-[var(--ink-primary)] bg-[var(--bg-focus)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                          >
                            {lid} →
                          </a>
                        {/each}
                      </div>
                    {/if}
                    {#if job.error}
                      <p class="text-[12px] text-[var(--signal-red)] break-words">{sourceError(job.error)}</p>
                    {/if}
                    {@render retryAction(job)}
                  </li>
                {/each}
              </ul>
            {/if}
          </aside>
        </div>

      <!-- =================================================================== -->
      <!-- TAB 2: SUBSCRIPTIONS                                                -->
      <!-- =================================================================== -->
      {:else if activeTab === 'subscriptions'}
        <section class="min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)]">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {local('新增自动订阅源', 'ADD SUBSCRIPTION SOURCE', '購読先を追加', 'Ajouter une source', 'Añadir fuente', 'Quelle hinzufügen')}
            </h2>
          </div>

          <form onsubmit={handleCreateSource} class="py-5 space-y-4">
            <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label for="src-kind" class="studio-label">{local('订阅类型', 'Source Kind', '購読の種類', 'Type de source', 'Tipo de fuente', 'Quellentyp')}</label>
                <select id="src-kind" bind:value={srcKind} class="studio-input w-full">
                  <option value="youtube_channel">YouTube · {t('studio.channel', uiLocale)} / {local('播放列表', 'Playlist', '再生リスト', 'Playlist', 'Lista de reproducción', 'Playlist')}</option>
                  <option value="rss_reading">RSS / Atom · {t('nav.reading', uiLocale)}</option>
                  <option value="podcast_rss">{t('studio.podcast', uiLocale)} · RSS</option>
                </select>
              </div>
              <div>
                <label for="src-name" class="studio-label">{t('studio.sourceName', uiLocale)} *</label>
                <input id="src-name" type="text" required bind:value={srcName} placeholder="Easy German / Tagesschau" class="studio-input w-full" />
              </div>
              <div>
                <label for="src-url" class="studio-label">
                  {srcKind === 'youtube_channel'
                    ? `YouTube · ${t('studio.channel', uiLocale)} · URL / @handle *`
                    : `${t('studio.url', uiLocale)} *`}
                </label>
                <input
                  id="src-url"
                  type={srcKind === 'youtube_channel' ? 'text' : 'url'}
                  required
                  bind:value={srcUrl}
                  placeholder={srcKind === 'youtube_channel'
                    ? 'https://www.youtube.com/@creator'
                    : 'https://.../feed.xml'}
                  class="studio-input w-full font-mono-tab"
                />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
              <div>
                <label for="src-target" class="studio-label">{t('studio.targetLang', uiLocale)}</label>
                <select
                  id="src-target"
                  value={srcTargetLang}
                  onchange={(e) => handleSourceLangChange(e.currentTarget.value)}
                  class="studio-input w-full"
                >
                  {#each profiles as profile (profile.code)}
                    <option value={profile.code}>{languageLabel(profile, uiLocale)}</option>
                  {/each}
                </select>
              </div>
              <div>
                <label for="src-native" class="studio-label">{t('studio.nativeLang', uiLocale)}</label>
                <datalist id="source-languages">
                  {#each NATIVE_LANG_PRESETS as { code } (code)}
                    <option value={code}>{new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code)}</option>
                  {/each}
                </datalist>
                <input list="source-languages" id="src-native" type="text" bind:value={srcNativeLang} placeholder="zh-CN" class="studio-input w-full" />
              </div>
              <div>
                <label for="src-level" class="studio-label">{t('studio.level', uiLocale)}</label>
                <select id="src-level" bind:value={srcLevel} class="studio-input w-full">
                  {#each srcLevels as lv}
                    <option value={lv}>{lv}</option>
                  {/each}
                </select>
              </div>
              <div>
                <label for="src-maxdur" class="studio-label">{local('最大时长（秒）', 'Max Duration (sec)', '最長時間（秒）', 'Durée maximale (s)', 'Duración máxima (s)', 'Maximale Dauer (s)')}</label>
                <input id="src-maxdur" type="number" min="1" max="86400" bind:value={srcMaxDuration} placeholder="900" class="studio-input w-full font-mono-tab" />
              </div>
              <div>
                <label for="src-interval" class="studio-label">{local('检查周期（小时）', 'Check Interval (hrs)', '確認間隔（時間）', 'Intervalle (h)', 'Intervalo (h)', 'Prüfintervall (h)')}</label>
                <input id="src-interval" type="number" min="1" max="720" step="any" bind:value={srcIntervalHours} placeholder="24" class="studio-input w-full font-mono-tab" />
              </div>
            </div>

            {#if srcError}
              <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                {srcError}
              </div>
            {/if}
            {#if srcNotice}
              <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px]">
                {srcNotice}
              </div>
            {/if}

            <div class="flex flex-wrap items-center justify-end gap-x-4">
              {#if !hasLlmConfigured}
                <button type="button" onclick={jumpToLlmSettings} class="min-h-[42px] text-[13px] font-medium underline underline-offset-4">
                  {configureAiLabel}
                </button>
              {/if}
              <button
                type="submit"
                disabled={srcSubmitting || !hasLlmConfigured}
                class="min-h-[42px] px-6 bg-[var(--ink-primary)] text-[var(--bg-paper)] enabled:hover:bg-[var(--signal-red)] disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-secondary)] disabled:cursor-not-allowed font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {srcSubmitting ? t('common.saving', uiLocale) : local('添加订阅源', 'Add Subscription', '購読先を追加', 'Ajouter une source', 'Añadir fuente', 'Quelle hinzufügen')}
              </button>
            </div>
          </form>
        </section>

        <section class="min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)] flex items-center justify-between">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {t('studio.sources', uiLocale)} ({sources.length})
            </h2>
          </div>

          {#if sources.length === 0}
            <p class="px-5 py-10 text-center font-mono-tab text-[12px] text-[var(--ink-secondary)]">
              {t('empty.sources', uiLocale)}
            </p>
          {:else}
            <div class="divide-y divide-[var(--rule-soft)]">
              {#each sources as source (source.id)}
                {@const busy = srcBusyId === source.id}
                {@const checking = jobs.find(j => j.sourceId === source.id && (j.status === 'running' || j.status === 'queued'))}
                <div class="p-4 md:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span
                        class="font-mono-tab text-[10px] uppercase tracking-[0.06em] px-1.5 py-0.5 border"
                        class:border-[var(--ink-primary)]={source.enabled}
                        class:bg-[var(--ink-primary)]={source.enabled}
                        class:text-[var(--bg-paper)]={source.enabled}
                        class:border-[var(--rule-soft)]={!source.enabled}
                        class:text-[var(--ink-secondary)]={!source.enabled}
                      >
                        {source.enabled ? t('status.enabled', uiLocale) : t('status.disabled', uiLocale)}
                      </span>
                      <span class="font-mono-tab text-[11px]">
                        {source.kind === 'youtube_channel' ? 'YouTube' : source.kind === 'podcast_rss' ? t('studio.podcast', uiLocale) : 'RSS'}
                      </span>
                      <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                        {source.targetLang.toUpperCase()}→{source.nativeLang}
                        {#if source.level} · {source.level}{/if}
                        · {source.checkIntervalHours}h
                      </span>
                    </div>
                    <p class="font-medium text-[15px] text-[var(--ink-primary)] truncate">{source.name}</p>
                    <p class="font-mono-tab text-[12px] text-[var(--ink-secondary)] truncate" title={source.url}>{source.url}</p>
                    <p class="font-mono-tab text-[11px] text-[var(--ink-secondary)] break-words">
                      {#if checking}
                        {jobProgress(checking) || jobStatusLabel(checking)}
                      {:else}
                        {local('上次检查', 'Last checked', '最終確認', 'Dernière vérification', 'Última comprobación', 'Letzte Prüfung')}: {formatDateTime(source.lastCheckedAt)}
                      {/if}
                    </p>
                    {#if source.lastError && !checking}
                      <p class="text-[12px] text-[var(--signal-red)] break-words">
                        {local('最近错误', 'Last error', '直近のエラー', 'Dernière erreur', 'Último error', 'Letzter Fehler')}: {sourceError(source.lastError)}
                      </p>
                    {/if}
                  </div>

                  <div class="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busy || (!source.enabled && !hasLlmConfigured)}
                      onclick={() => handleToggleSource(source)}
                      class="min-h-[36px] px-3 border border-[var(--ink-primary)] font-mono-tab text-[11px] uppercase tracking-[0.06em] disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-secondary)] disabled:cursor-not-allowed enabled:hover:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                    >
                      {source.enabled ? local('停用', 'Disable', '無効にする', 'Désactiver', 'Desactivar', 'Deaktivieren') : local('启用', 'Enable', '有効にする', 'Activer', 'Activar', 'Aktivieren')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !!checking || !hasLlmConfigured}
                      onclick={() => handleRunSource(source)}
                      class="min-h-[36px] px-3 bg-[var(--ink-primary)] text-[var(--bg-paper)] disabled:bg-[var(--bg-focus)] disabled:text-[var(--ink-secondary)] disabled:cursor-not-allowed enabled:hover:bg-[var(--signal-red)] font-mono-tab text-[11px] uppercase tracking-[0.06em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                    >
                      {t('studio.run', uiLocale)}
                    </button>
                    {#if confirmDeleteSourceId === source.id}
                      <button
                        type="button"
                        disabled={busy}
                        onclick={() => handleDeleteSource(source.id)}
                        class="min-h-[36px] px-3 bg-[var(--signal-red)] text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase tracking-[0.06em]"
                      >
                        {t('common.confirm', uiLocale)}
                      </button>
                      <button
                        type="button"
                        onclick={() => confirmDeleteSourceId = null}
                        class="min-h-[36px] px-2.5 border border-[var(--rule-soft)] text-[var(--ink-secondary)] font-mono-tab text-[11px] uppercase"
                      >
                        {t('common.cancel', uiLocale)}
                      </button>
                    {:else}
                      <button
                        type="button"
                        disabled={busy}
                        onclick={() => confirmDeleteSourceId = source.id}
                        class="min-h-[36px] px-3 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[11px] uppercase tracking-[0.06em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                      >
                        {t('common.delete', uiLocale)}
                      </button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </section>

      <!-- =================================================================== -->
      <!-- TAB 3: JOBS & LESSONS                                               -->
      <!-- =================================================================== -->
      {:else if activeTab === 'jobs'}
        <!-- Starter Examples Panel -->
        <section class="min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)]">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {t('studio.examples', uiLocale)}
            </h2>
          </div>
          <div class="py-5 space-y-4">
            <p class="text-[13px] text-[var(--ink-secondary)]">
              {local(
                '五种语言都有精读课，英语另含精听课。',
                'Each language includes a reading lesson. English also includes listening.',
                '各言語に読解教材があります。英語にはリスニング教材もあります。',
                'Chaque langue propose une lecture. L’anglais propose aussi une écoute.',
                'Todos los idiomas incluyen lectura. El inglés también incluye un ejercicio de escucha.',
                'Für jede Sprache gibt es einen Lesetext, für Englisch auch eine Hörübung.',
              )}
              {#if !resolveUiLocaleFromLang(settings?.defaultNativeLang ?? siteConfig.defaultNativeLang)}
                {t('auth.starterFallback', uiLocale)}
              {/if}
            </p>
            <div class="flex flex-wrap gap-3">
              {#each BUILTIN_LANGUAGE_PROFILES as prof (prof.code)}
                <label class="inline-flex items-center gap-2 py-2 cursor-pointer text-[13px]">
                  <input type="checkbox" value={prof.code} bind:group={exampleLangs} class="studio-check" />
                  <span>{languageLabel(prof, uiLocale)}</span>
                </label>
              {/each}
            </div>
            {#if examplesError}
              <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                {examplesError}
              </div>
            {/if}
            {#if examplesNotice}
              <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px]">
                {examplesNotice}
              </div>
            {/if}
            <div class="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={examplesBusy}
                onclick={handleSeedExamples}
                class="min-h-[40px] px-5 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {examplesBusy ? local('处理中…', 'WORKING...', '処理中…', 'En cours…', 'Procesando…', 'In Arbeit…') : t('studio.seed', uiLocale)}
              </button>
              {#if confirmClearExamples}
                <button
                  type="button"
                  disabled={examplesBusy}
                  onclick={handleClearExamples}
                  class="min-h-[40px] px-4 bg-[var(--signal-red)] text-[var(--bg-paper)] font-mono-tab text-[12px] uppercase tracking-[0.08em]"
                >
                  {local('确认清除全部示例', 'Confirm Clear All Examples', 'すべてのサンプルを削除する', 'Confirmer la suppression des exemples', 'Confirmar eliminación de ejemplos', 'Alle Beispiele entfernen')}
                </button>
                <button
                  type="button"
                  onclick={() => confirmClearExamples = false}
                  class="min-h-[40px] px-3 border border-[var(--rule-soft)] text-[var(--ink-secondary)] font-mono-tab text-[11px] uppercase"
                >
                  {t('common.cancel', uiLocale)}
                </button>
              {:else}
                <button
                  type="button"
                  disabled={examplesBusy}
                  onclick={() => confirmClearExamples = true}
                  class="min-h-[40px] px-4 border border-[var(--ink-primary)] text-[var(--ink-primary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                >
                  {t('studio.clear', uiLocale)}
                </button>
              {/if}
            </div>
          </div>
        </section>

        <!-- Recent Jobs List -->
        <section class="min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)] flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
              <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
                {t('studio.jobs', uiLocale)} ({jobs.length})
              </h2>
              {#if activeJobsCount > 0}
                <span class="font-mono-tab text-[10px] uppercase tracking-[0.06em] text-[var(--signal-red)] flex items-center gap-1.5">
                  <span class="led-dot sync-led-pulsing bg-[var(--signal-red)]"></span>
                  {local('每 3 秒刷新', 'AUTO-POLL 3S', '3 秒ごとに更新', 'Actualisation toutes les 3 s', 'Actualización cada 3 s', 'Aktualisierung alle 3 s')}
                </span>
              {/if}
            </div>
            <button
              type="button"
              disabled={jobsRefreshing}
              onclick={refreshJobs}
              class="min-h-[30px] px-3 border border-[var(--ink-primary)] bg-[var(--bg-paper)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase tracking-[0.06em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {jobsRefreshing ? local('刷新中…', 'REFRESHING...', '更新中…', 'Actualisation…', 'Actualizando…', 'Wird aktualisiert…') : t('common.refresh', uiLocale)}
            </button>
          </div>

          {#if jobs.length === 0}
            <p class="px-5 py-10 text-center font-mono-tab text-[12px] text-[var(--ink-secondary)]">
              {t('empty.jobs', uiLocale)}
            </p>
          {:else}
            <div class="divide-y divide-[var(--rule-soft)]">
              {#each jobs as job (job.id)}
                <div class="p-4 md:px-5 space-y-2">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                      <span
                        class="font-mono-tab text-[10px] uppercase tracking-[0.08em] px-2 py-0.5 border inline-flex items-center gap-1.5"
                        class:bg-[var(--ink-primary)]={job.status === 'running'}
                        class:text-[var(--bg-paper)]={job.status === 'running' || job.status === 'failed'}
                        class:border-[var(--ink-primary)]={job.status === 'running' || job.status === 'succeeded'}
                        class:bg-[var(--signal-red)]={job.status === 'failed'}
                        class:border-[var(--signal-red)]={job.status === 'failed'}
                        class:border-[var(--ink-secondary)]={job.status === 'queued'}
                        class:text-[var(--ink-secondary)]={job.status === 'queued'}
                      >
                        {#if job.status === 'running'}
                          <span class="led-dot sync-led-pulsing bg-[var(--bg-paper)]"></span>
                        {/if}
                        {jobStatusLabel(job)}
                      </span>
                      <span class="font-mono-tab text-[12px] font-medium">{jobKindLabel(job.kind, job.sourceId)}</span>
                      <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                        {job.targetLang.toUpperCase()} → {job.nativeLang}
                      </span>
                      <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">#{job.id}</span>
                    </div>
                    <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                      {formatDateTime(job.createdAt)}
                      {#if job.finishedAt} → {formatDateTime(job.finishedAt)}{/if}
                    </span>
                  </div>

                  {#if jobProgress(job)}
                    <p class="text-[13px] text-[var(--ink-primary)]">{jobProgress(job)}</p>
                  {/if}

                  {#if job.lessonIds?.length}
                    <div class="flex flex-wrap items-center gap-2 pt-0.5">
                      <span class="font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)]">
                        {t('studio.lessons', uiLocale)}:
                      </span>
                      {#each job.lessonIds as lid}
                        <a
                          href={resolveLessonHref(lid, lessons)}
                          class="font-mono-tab text-[11px] px-2.5 py-0.5 border border-[var(--ink-primary)] bg-[var(--bg-focus)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                        >
                          {lid} →
                        </a>
                      {/each}
                    </div>
                  {/if}

                  {#if job.error}
                    <pre class="mt-1 p-3 border border-[var(--signal-red)] bg-[var(--bg-focus)] text-[var(--signal-red)] font-mono-tab text-[12px] whitespace-pre-wrap break-words">{sourceError(job.error)}</pre>
                  {/if}
                  {@render retryAction(job)}
                </div>
              {/each}
            </div>
          {/if}
        </section>

        <!-- Lesson Library Table -->
        <section class="min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {t('studio.lessons', uiLocale)} ({filteredLessons.length}/{lessons.length})
            </h2>
            <input
              type="search"
              bind:value={lessonFilter}
              aria-label={t('archive.search', uiLocale)}
              placeholder={local('按编号、语言或标题筛选…', 'Filter by ID, language, or title...', 'ID・言語・タイトルで絞り込み…', 'Filtrer par ID, langue ou titre…', 'Filtrar por ID, idioma o título…', 'Nach ID, Sprache oder Titel filtern…')}
              class="studio-input sm:w-[260px] h-[34px] text-[13px]"
            />
          </div>

          {#if lessonError}
            <div role="alert" class="m-4 border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
              {lessonError}
            </div>
          {/if}
          {#if lessonNotice}
            <div role="status" class="m-4 border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px]">
              {lessonNotice}
            </div>
          {/if}

          {#if filteredLessons.length === 0}
            <p class="px-5 py-10 text-center font-mono-tab text-[12px] text-[var(--ink-secondary)]">
              {t('empty.lessons', uiLocale)}
            </p>
          {:else}
            <div class="overflow-x-auto">
              <table class="w-full border-collapse text-left">
                <thead class="border-b border-[var(--ink-primary)] bg-[var(--bg-paper)] font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)]">
                  <tr>
                    <th class="py-2.5 px-4">ID</th>
                    <th class="py-2.5 px-3">{t('archive.type', uiLocale)}</th>
                    <th class="py-2.5 px-3">{local('语言', 'Lang', '言語', 'Langue', 'Idioma', 'Sprache')}</th>
                    <th class="py-2.5 px-3">{t('common.date', uiLocale)}</th>
                    <th class="py-2.5 px-3">{t('studio.lessonTitle', uiLocale)}</th>
                    <th class="py-2.5 px-4 text-right">{local('操作', 'Actions', '操作', 'Actions', 'Acciones', 'Aktionen')}</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-[var(--rule-soft)] text-[13px]">
                  {#each filteredLessons as lesson (lesson.id)}
                    {@const href = `/${lesson.type}?id=${encodeURIComponent(lesson.id)}`}
                    {@const langCode = lesson.targetLang ?? 'de'}
                    <tr class="hover:bg-[var(--bg-focus)] transition-colors duration-[var(--motion-mechanical)] ease-linear">
                      <td class="py-3 px-4 font-mono-tab text-[12px] whitespace-nowrap">{lesson.id}</td>
                      <td class="py-3 px-3 font-mono-tab text-[11px] uppercase whitespace-nowrap">{t(`nav.${lesson.type}`, uiLocale)}</td>
                      <td class="py-3 px-3 font-mono-tab text-[11px] uppercase whitespace-nowrap">{langCode}</td>
                      <td class="py-3 px-3 font-mono-tab text-[12px] whitespace-nowrap">{lesson.date}</td>
                      <td class="py-3 px-3 min-w-[200px]">
                        <span lang={langCode} dir={getLanguageProfile(langCode, profiles).direction} class={`${targetFontClass(langCode)} text-[14.5px]`}>{lesson.title || lesson.leadText}</span>
                        {#if lesson.isExample}
                          <span class="ml-2 font-mono-tab text-[10px] uppercase px-1.5 py-0.5 border border-[var(--rule-soft)] text-[var(--ink-secondary)]">
                            {t('common.example', uiLocale)}
                          </span>
                        {/if}
                      </td>
                      <td class="py-3 px-4 text-right whitespace-nowrap">
                        <div class="inline-flex items-center gap-2">
                          <a
                            {href}
                            class="px-2.5 py-1 border border-[var(--ink-primary)] font-mono-tab text-[11px] uppercase hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                          >
                            {local('打开', 'Open', '開く', 'Ouvrir', 'Abrir', 'Öffnen')}
                          </a>
                          {#if confirmDeleteLessonId === lesson.id}
                            <button
                              type="button"
                              disabled={deletingLessonId === lesson.id}
                              onclick={() => handleDeleteLesson(lesson.id)}
                              class="px-2.5 py-1 bg-[var(--signal-red)] text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase"
                            >
                              {t('common.confirm', uiLocale)}
                            </button>
                            <button
                              type="button"
                              onclick={() => confirmDeleteLessonId = null}
                              class="px-2 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] font-mono-tab text-[11px] uppercase"
                            >
                              {t('common.cancel', uiLocale)}
                            </button>
                          {:else}
                            <button
                              type="button"
                              onclick={() => confirmDeleteLessonId = lesson.id}
                              class="px-2.5 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[11px] uppercase transition-colors duration-[var(--motion-mechanical)] ease-linear"
                            >
                              {t('common.delete', uiLocale)}
                            </button>
                          {/if}
                        </div>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {/if}
        </section>

      <!-- =================================================================== -->
      <!-- TAB 4: SETTINGS & ACCESS                                            -->
      <!-- =================================================================== -->
      {:else}
        <nav aria-label={t('studio.settings', uiLocale)} class="flex flex-wrap border border-[var(--rule-soft)] bg-[var(--bg-focus)] font-mono-tab text-[12px]">
          {#each [
            { id: 'site', label: local('站点', 'Site', 'サイト', 'Site', 'Sitio', 'Website') },
            { id: 'llm', label: local('AI 配置', 'AI', 'AI', 'IA', 'IA', 'KI') },
            { id: 'asr', label: local('语音识别', 'ASR', '音声認識', 'Reconnaissance vocale', 'Reconocimiento de voz', 'Spracherkennung') },
            { id: 'proxy', label: local('代理', 'Proxy', 'プロキシ', 'Proxy', 'Proxy', 'Proxy') },
            { id: 'cookies', label: t('studio.cookies', uiLocale) },
            { id: 'invites', label: t('studio.invites', uiLocale) },
            { id: 'profiles', label: t('studio.profiles', uiLocale) },
          ] as link}
            <a href="#settings-{link.id}" class="px-3 py-2 hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)]">
              {link.label}
              {#if dirtySections.some(section => section === link.id)}
                <span class="text-[var(--signal-red)]" aria-hidden="true">●</span>
                <span class="sr-only">{unsavedLabel}</span>
              {/if}
            </a>
          {/each}
        </nav>

        <!-- 4A. Site & Access -->
        <form
          id="settings-site"
          onsubmit={event => handleSaveSettings(event, 'site')}
          oninput={() => delete sectionFeedback.site}
          class="scroll-mt-4 min-w-0"
        >
          {@render settingsHeader('site', local('站点信息与访问控制', 'SITE & ACCESS', 'サイトとアクセス管理', 'Site et accès', 'Sitio y acceso', 'Website und Zugriff'))}
          <fieldset disabled={savingSection === 'site'} class="min-w-0 py-5 space-y-4">
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label for="cfg-target" class="studio-label">{t('studio.targetLang', uiLocale)}</label>
                <select
                  id="cfg-target"
                  value={cfgDefaultTargetLang}
                  onchange={(e) => handleSettingsLangChange(e.currentTarget.value)}
                  class="studio-input w-full"
                >
                  {#each profiles as profile (profile.code)}
                    <option value={profile.code}>{languageLabel(profile, uiLocale)}</option>
                  {/each}
                </select>
              </div>
              <div>
                <label for="cfg-native" class="studio-label">{t('studio.nativeLang', uiLocale)}</label>
                <input id="cfg-native" type="text" bind:value={cfgDefaultNativeLang} class="studio-input w-full" />
                <div class="flex flex-wrap gap-1.5 mt-2">
                  {#each NATIVE_LANG_PRESETS as { code, nativeName } (code)}
                    <button
                      type="button"
                      lang={code}
                      onclick={() => {
                        cfgDefaultNativeLang = code;
                        delete sectionFeedback.site;
                      }}
                      aria-pressed={cfgDefaultNativeLang === code}
                      class="text-[13px] min-h-[36px] px-2 transition-colors duration-[var(--motion-mechanical)] ease-linear"
                      class:bg-[var(--ink-primary)]={cfgDefaultNativeLang === code}
                      class:text-[var(--bg-paper)]={cfgDefaultNativeLang === code}
                      class:text-[var(--ink-secondary)]={cfgDefaultNativeLang !== code}
                    >
                      {nativeName}
                    </button>
                  {/each}
                </div>
              </div>
              <div>
                <label for="cfg-level" class="studio-label">{t('studio.level', uiLocale)}</label>
                <select id="cfg-level" bind:value={cfgDefaultLevel} class="studio-input w-full">
                  {#each cfgLevels as lv}
                    <option value={lv}>{lv}</option>
                  {/each}
                </select>
              </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label for="cfg-title" class="studio-label">{t('studio.siteTitle', uiLocale)}</label>
                <input id="cfg-title" type="text" bind:value={cfgSiteTitle} placeholder={cfgPublication.defaultTitle} class="studio-input w-full" />
              </div>
              <div>
                <label for="cfg-subtitle" class="studio-label">{t('studio.siteSubtitle', uiLocale)}</label>
                <output
                  id="cfg-subtitle"
                  lang={cfgDefaultTargetLang}
                  class="inline-block border border-[var(--rule-soft)] bg-[var(--bg-inset)] px-3 py-1.5 text-[13px] font-semibold tracking-wide"
                >{cfgPublication.subtitle}</output>
                <p class="mt-1.5 text-[12px] text-[var(--ink-secondary)]">
                  {local('固定使用所选学习语言，切换语言时自动更新', 'Fixed in the target language; updates automatically when switching languages', '学習言語を変更すると自動で更新されます。', 'Mis à jour automatiquement selon la langue étudiée.', 'Se actualiza al cambiar el idioma de estudio.', 'Wird beim Wechsel der Lernsprache automatisch aktualisiert.')}
                </p>
              </div>
            </div>
            <div class="flex flex-wrap gap-x-6 gap-y-2.5 pt-1">
              <label class="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                <input type="checkbox" bind:checked={cfgPublicRead} class="studio-check" />
                <span>{t('studio.publicRead', uiLocale)}</span>
              </label>
              <label class="inline-flex items-center gap-2 text-[13px] cursor-pointer">
                <input type="checkbox" bind:checked={cfgAllowRegistration} class="studio-check" />
                <span>{t('studio.allowRegistration', uiLocale)}</span>
              </label>
            </div>
          </fieldset>
          {@render settingsFooter('site')}
        </form>

        <!-- 4B. AI / LLM Provider -->
        <form
          id="settings-llm"
          onsubmit={event => handleSaveSettings(event, 'llm')}
          oninput={() => delete sectionFeedback.llm}
          class="scroll-mt-4 min-w-0"
        >
          {@render settingsHeader('llm', `LLM · ${t('studio.provider', uiLocale)}`, savedLlmKeyMask)}
          <fieldset disabled={savingSection === 'llm'} class="min-w-0 py-5 space-y-4">
            <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div class={usesLlmApi ? 'md:col-span-2' : ''}>
                <label for="cfg-llm-provider" class="studio-label">{t('studio.provider', uiLocale)}</label>
                <select
                  id="cfg-llm-provider"
                  value={cfgLlmProvider}
                  onchange={e => setLlmProvider(e.currentTarget.value as StudioSettings['llmProvider'])}
                  class="studio-input w-full"
                >
                  <option value="openai">{local(
                    'OpenAI 兼容 API（OpenAI / DeepSeek / OpenRouter / Ollama 等）',
                    'OpenAI-Compatible API (OpenAI / DeepSeek / OpenRouter / Ollama…)',
                    'OpenAI 互換 API（OpenAI / DeepSeek / OpenRouter / Ollama など）',
                    'API compatible OpenAI (OpenAI / DeepSeek / OpenRouter / Ollama…)',
                    'API compatible con OpenAI (OpenAI / DeepSeek / OpenRouter / Ollama…)',
                    'OpenAI-kompatible API (OpenAI / DeepSeek / OpenRouter / Ollama…)',
                  )}</option>
                  <option value="anthropic">{local('Anthropic Claude API', 'Anthropic Claude API', 'Anthropic Claude API', 'API Claude d’Anthropic', 'API de Claude de Anthropic', 'Anthropic Claude API')}</option>
                  <option value="gemini">{local('Google Gemini API', 'Google Gemini API', 'Google Gemini API', 'API Gemini de Google', 'API de Gemini de Google', 'Google Gemini API')}</option>
                  <option value="codex">{local('本地 Codex CLI', 'Local Codex CLI', 'ローカル Codex CLI', 'CLI Codex locale', 'CLI local de Codex', 'Lokale Codex CLI')} (codex exec)</option>
                  <option value="claude">{local('本地 Claude Code CLI', 'Local Claude Code CLI', 'ローカル Claude Code CLI', 'CLI Claude Code locale', 'CLI local de Claude Code', 'Lokale Claude Code CLI')} (claude -p)</option>
                </select>
              </div>
              {#if apiProvider}
                <div>
                  <label for="cfg-llm-base" class="studio-label">{t('studio.baseUrl', uiLocale)}</label>
                  <input id="cfg-llm-base" type="text" value={cfgLlmBaseUrl} oninput={e => setLlmBaseUrl(e.currentTarget.value)} placeholder={DEFAULT_LLM_BASE_URLS[apiProvider]} class="studio-input w-full font-mono-tab" />
                </div>
              {/if}
              <div>
                <label for="cfg-llm-model" class="studio-label">
                  {t('studio.model', uiLocale)} {usesLlmApi ? '*' : `(${t('common.optional', uiLocale)})`}
                </label>
                <input
                  id="cfg-llm-model"
                  type="text"
                  bind:value={cfgLlmModels[cfgLlmProvider]}
                  aria-required={usesLlmApi}
                  aria-invalid={missingLlmModel && typeof sectionFeedback.llm === 'object'}
                  aria-describedby={missingLlmModel ? 'cfg-llm-model-hint' : undefined}
                  placeholder={usesLlmApi ? modelPlaceholder : local(
                    '留空使用 CLI 默认配置', 'Leave blank for CLI default', '空欄で CLI の既定値を使用',
                    'Laissez vide pour utiliser le modèle par défaut de la CLI',
                    'Deja en blanco para usar el modelo predeterminado de la CLI',
                    'Leer lassen für den CLI-Standard',
                  )}
                  class="studio-input w-full font-mono-tab"
                />
                {#if missingLlmModel}
                  <p id="cfg-llm-model-hint" class="mt-2 text-[13px] text-[var(--ink-secondary)]">{local(
                    '请使用 API 服务商列出的完整模型名称。', 'Use the exact model name listed by your API provider.',
                    'API プロバイダーが指定する正確なモデル名を入力してください。',
                    'Utilisez le nom exact du modèle indiqué par votre fournisseur d’API.',
                    'Usa el nombre exacto del modelo que indica tu proveedor de API.',
                    'Verwende den genauen Modellnamen deines API-Anbieters.',
                  )}</p>
                {/if}
              </div>
            </div>
            {#if usesLlmApi}
              {#if cfgLlmProvider === 'openai'}
                {@render endpointPresets(LLM_PRESETS, setLlmBaseUrl)}
              {/if}
              <div>
                <label for="cfg-llm-key" class="studio-label">{t('studio.apiKey', uiLocale)}</label>
                <input
                  id="cfg-llm-key"
                  type="password"
                  autocomplete="off"
                  value={cfgLlmApiKey}
                  oninput={e => {
                    cfgLlmApiKey = e.currentTarget.value;
                    pendingLlmKeyOrigin = cfgLlmApiKey ? providerOrigin(cfgLlmBaseUrl) : null;
                    llmKeyDiscarded = false;
                  }}
                  disabled={clearLlmApiKey}
                  placeholder={savedLlmKeyMask && !clearLlmApiKey
                    ? `${savedLlmKeyMask} (${local('留空保持原密钥不变', 'leave blank to keep existing', '空欄で現在のキーを維持', 'laisser vide pour conserver la clé', 'dejar en blanco para conservar la clave', 'leer lassen zum Beibehalten')})`
                    : t('studio.apiKey', uiLocale)}
                  class="studio-input w-full font-mono-tab"
                />
                {@render keyWarnings('LLM', llmKeyDiscarded, settings?.llmKeyOriginUnknown, llmKeyRequired)}
                {#if settings?.hasLlmApiKey || settings?.llmKeyOriginUnknown}
                  <label class="flex items-center gap-2 mt-2 text-[13px]">
                    <input type="checkbox" class="studio-check" bind:checked={clearLlmApiKey} />
                    {local('保存时清除密钥', 'Clear Key on save', '保存時にキーを削除', 'Effacer la clé à l’enregistrement', 'Borrar la clave al guardar', 'Schlüssel beim Speichern löschen')}
                  </label>
                {/if}
              </div>
            {:else}
              <p class="text-[13px] text-[var(--ink-secondary)]">
                {#if cfgLlmProvider === 'claude'}
                  {local(
                    '服务器会用当前用户已登录的 Claude 订阅运行 claude -p，无需另付 API 费用。',
                    'The server runs claude -p using your signed-in Claude subscription at no extra API cost.',
                    'サーバーはログイン済みの Claude サブスクリプションで claude -p を実行します。API の追加料金はかかりません。',
                    'Le serveur exécute claude -p avec votre abonnement Claude connecté, sans frais d’API supplémentaires.',
                    'El servidor ejecuta claude -p con tu sesión de Claude, sin costes adicionales de API.',
                    'Der Server nutzt dein angemeldetes Claude-Abo für claude -p ohne zusätzliche API-Kosten.',
                  )}
                {:else}
                  {local(
                    '服务器会用当前用户已登录的 ChatGPT / Codex 订阅运行 codex exec，无需另付 API 费用。',
                    'The server runs codex exec using your signed-in ChatGPT / Codex subscription at no extra API cost.',
                    'サーバーはログイン済みの ChatGPT / Codex サブスクリプションで codex exec を実行します。API の追加料金はかかりません。',
                    'Le serveur exécute codex exec avec votre abonnement ChatGPT / Codex connecté, sans frais d’API supplémentaires.',
                    'El servidor ejecuta codex exec con tu sesión de ChatGPT / Codex, sin costes adicionales de API.',
                    'Der Server nutzt dein angemeldetes ChatGPT- oder Codex-Abo für codex exec ohne zusätzliche API-Kosten.',
                  )}
                {/if}
                {local(
                  '模型留空时使用 CLI 默认值。', 'Leave Model blank for the CLI default.',
                  'モデルを空欄にすると CLI の既定値を使います。', 'Laissez le modèle vide pour utiliser celui de la CLI.',
                  'Deja el modelo en blanco para usar el predeterminado de la CLI.', 'Lass das Modell für den CLI-Standard leer.',
                )}
              </p>
            {/if}
          </fieldset>
          {@render settingsFooter('llm')}
        </form>

        <!-- 4C. Speech-to-Text (ASR) -->
        <form
          id="settings-asr"
          onsubmit={event => handleSaveSettings(event, 'asr')}
          oninput={() => delete sectionFeedback.asr}
          class="scroll-mt-4 min-w-0"
        >
          {@render settingsHeader('asr', `ASR · ${t('studio.provider', uiLocale)}`, usesAsrApi && hasStoredAsrKey ? settings?.asrApiKeyMasked : undefined)}
          <fieldset disabled={savingSection === 'asr'} class="min-w-0 py-5 space-y-4">
            <div class="grid grid-cols-1 gap-4 {usesAsrApi ? 'md:grid-cols-3' : 'md:grid-cols-2'}">
              <div>
                <label for="cfg-asr-provider" class="studio-label">{t('studio.provider', uiLocale)}</label>
                <select id="cfg-asr-provider" bind:value={cfgAsrProvider} class="studio-input w-full">
                  <option value="none">{local('仅字幕', 'None (subtitles only)', '字幕のみ', 'Sous-titres uniquement', 'Solo subtítulos', 'Nur Untertitel')}</option>
                  <option value="openai_whisper">OpenAI / Groq Whisper API (openai_whisper)</option>
                  <option value="faster_whisper">{local('本地', 'Local', 'ローカル', 'Local', 'Local', 'Lokal')} faster-whisper (faster_whisper)</option>
                </select>
              </div>
              {#if usesAsrApi}
                <div>
                  <label for="cfg-asr-base" class="studio-label">{t('studio.baseUrl', uiLocale)}</label>
                  <input id="cfg-asr-base" type="text" value={cfgAsrBaseUrl} oninput={e => setAsrBaseUrl(e.currentTarget.value)} placeholder={OPENAI_ENDPOINT.url} class="studio-input w-full font-mono-tab" />
                </div>
              {/if}
              {#if cfgAsrProvider !== 'none'}
                <div>
                  <label for="cfg-asr-model" class="studio-label">{t('studio.model', uiLocale)}</label>
                  <input id="cfg-asr-model" type="text" bind:value={cfgAsrModel} placeholder={modelPlaceholder} class="studio-input w-full font-mono-tab" />
                </div>
              {/if}
            </div>
            {#if usesAsrApi}
              {@render endpointPresets(ASR_PRESETS, setAsrBaseUrl)}
              <div>
                <label for="cfg-asr-key" class="studio-label">{t('studio.apiKey', uiLocale)}</label>
                <input
                  id="cfg-asr-key"
                  type="password"
                  autocomplete="off"
                  value={cfgAsrApiKey}
                  oninput={e => {
                    cfgAsrApiKey = e.currentTarget.value;
                    pendingAsrKeyOrigin = cfgAsrApiKey ? providerOrigin(cfgAsrBaseUrl) : null;
                    asrKeyDiscarded = false;
                  }}
                  disabled={clearAsrApiKey}
                  placeholder={settings?.hasAsrApiKey && !settings.asrKeyOriginUnknown && !asrKeyRequired && !clearAsrApiKey
                    ? `${settings.asrApiKeyMasked} (${local('留空保持原密钥不变', 'leave blank to keep existing', '空欄で現在のキーを維持', 'laisser vide pour conserver la clé', 'dejar en blanco para conservar la clave', 'leer lassen zum Beibehalten')})`
                    : t('studio.apiKey', uiLocale)}
                  class="studio-input w-full font-mono-tab"
                />
                {@render keyWarnings('ASR', asrKeyDiscarded, settings?.asrKeyOriginUnknown, asrKeyRequired)}
              </div>
            {:else}
              <p class="text-[13px] text-[var(--ink-secondary)]">
                {#if cfgAsrProvider === 'faster_whisper'}
                  {local(
                    '请填写本地模型名称（如 small）。服务器使用 faster-whisper 转写音频，无需 API 密钥。',
                    'Choose a model such as small. The server transcribes audio locally with faster-whisper without an API key.',
                    'small などのローカルモデルを指定してください。サーバー上の faster-whisper で文字起こしを行います。API キーは不要です。',
                    'Choisissez un modèle local comme small. Le serveur transcrit l’audio avec faster-whisper, sans clé API.',
                    'Elige un modelo local como small. El servidor transcribe el audio con faster-whisper, sin clave de API.',
                    'Wähle ein lokales Modell wie small. Der Server transkribiert Audio mit faster-whisper. Ein API-Schlüssel ist nicht nötig.',
                  )}
                {:else}
                  {local(
                    '仅使用已有或手动添加的字幕，不自动转写音频。',
                    'Imports use existing or manually supplied subtitles only. Automatic transcription is off.',
                    '既存の字幕または手動で追加した字幕のみを使用します。自動文字起こしは無効です。',
                    'Seuls les sous-titres existants ou ajoutés manuellement sont utilisés. La transcription automatique est désactivée.',
                    'Solo se usan subtítulos existentes o añadidos manualmente. La transcripción automática está desactivada.',
                    'Nur vorhandene oder manuell hinzugefügte Untertitel werden verwendet. Die automatische Transkription ist deaktiviert.',
                  )}
                {/if}
              </p>
              {#if hasStoredAsrKey}
                <p class="text-[13px] text-[var(--ink-secondary)]">
                  {local('当前模式不使用已保存的密钥', 'Saved key unused in this mode', 'このモードでは保存済みのキーは使用されません', 'Clé enregistrée inutilisée dans ce mode', 'La clave guardada no se usa en este modo', 'Gespeicherter Schlüssel in diesem Modus inaktiv')}
                  {settings?.asrApiKeyMasked || '••••'}
                </p>
              {/if}
            {/if}
            {#if hasStoredAsrKey}
              <label class="flex items-center gap-2 text-[13px]">
                <input type="checkbox" class="studio-check" bind:checked={clearAsrApiKey} />
                {local('保存时清除密钥', 'Clear Key on save', '保存時にキーを削除', 'Effacer la clé à l’enregistrement', 'Borrar la clave al guardar', 'Schlüssel beim Speichern löschen')}
              </label>
            {/if}
          </fieldset>
          {@render settingsFooter('asr')}
        </form>

        <!-- 4D. YouTube VPS Anti-Bot Proxy -->
        <form
          id="settings-proxy"
          onsubmit={event => handleSaveSettings(event, 'proxy')}
          oninput={() => delete sectionFeedback.proxy}
          class="scroll-mt-4 min-w-0"
        >
          {@render settingsHeader('proxy', local('YouTube VPS 反风控代理', 'YouTube VPS Anti-Bot Proxy', 'YouTube プロキシ', 'Proxy YouTube', 'Proxy de YouTube', 'YouTube-Proxy'))}
          <fieldset disabled={savingSection === 'proxy'} class="min-w-0 py-5 space-y-4">
            <div>
              <label for="cfg-proxy" class="studio-label">yt-dlp · {t('studio.url', uiLocale)}</label>
              <input
                id="cfg-proxy"
                type="text"
                bind:value={cfgYtdlpProxy}
                placeholder="socks5://user:pass@proxy-host:1080 / http://..."
                class="studio-input w-full font-mono-tab"
              />
            </div>
          </fieldset>
          {@render settingsFooter('proxy')}
        </form>

        <!-- 4E. YouTube cookies.txt Manager -->
        <section id="settings-cookies" class="scroll-mt-4 min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)] flex items-center justify-between gap-2">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              YouTube · {t('studio.cookies', uiLocale)}
            </h2>
            <span
              class="font-mono-tab text-[11px] px-2 py-0.5 border"
              class:bg-[var(--ink-primary)]={settings?.hasCookies}
              class:text-[var(--bg-paper)]={settings?.hasCookies}
              class:border-[var(--ink-primary)]={settings?.hasCookies}
              class:border-[var(--rule-soft)]={!settings?.hasCookies}
              class:text-[var(--ink-secondary)]={!settings?.hasCookies}
            >
              {settings?.hasCookies ? local('Cookies 已配置', 'Cookies configured', 'Cookie 設定済み', 'Cookies configurés', 'Cookies configuradas', 'Cookies eingerichtet') : local('未配置', 'Not configured', '未設定', 'Non configuré', 'Sin configurar', 'Nicht eingerichtet')}
            </span>
          </div>
          <div class="py-5 space-y-3">
            <label for="cookies-txt" class="studio-label">
              {local('粘贴 Netscape 格式的 cookies.txt 内容', 'Paste Netscape-format cookies.txt content', 'Netscape 形式の cookies.txt を貼り付け', 'Coller le contenu de cookies.txt au format Netscape', 'Pegar cookies.txt en formato Netscape', 'cookies.txt im Netscape-Format einfügen')}
            </label>
            <textarea
              id="cookies-txt"
              rows={5}
              bind:value={cookiesInput}
              autocomplete="off" spellcheck="false" autocorrect="off" autocapitalize="off"
              oninput={() => { cookiesError = null; cookiesNotice = null; }}
              aria-describedby="cookie-preview" aria-invalid={!!cookiesInput && !cookieFile}
              placeholder="# Netscape HTTP Cookie File&#10;.youtube.com	TRUE	/	TRUE	..."
              class="studio-input w-full font-mono-tab text-[12px] py-2"
            ></textarea>
            <p id="cookie-preview" aria-live="polite" class="text-[13px] [overflow-wrap:anywhere]"
              class:text-[var(--signal-red)]={!!cookiesInput && !cookieFile}>
              {cookieFile ? cookieFile.domains.join(' · ') : cookieHint}
            </p>
            {#if cookiesError}
              <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                {cookiesError}
              </div>
            {/if}
            {#if cookiesNotice}
              <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px]">
                {cookiesNotice}
              </div>
            {/if}
          </div>
          <div class="py-3 flex flex-wrap items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={cookiesBusy || !cookieFile}
              onclick={handleUploadCookies}
              class="min-h-[40px] px-5 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[11px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {t('common.save', uiLocale)}
            </button>
            {#if settings?.hasCookies}
              <button
                type="button"
                disabled={cookiesBusy}
                onclick={handleDeleteCookies}
                class="min-h-[40px] px-4 border border-[var(--signal-red)] text-[var(--signal-red)] hover:bg-[var(--signal-red)] hover:text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {t('common.delete', uiLocale)}
              </button>
            {/if}
          </div>
        </section>

        <!-- 4F. Invite Codes & Registered Members -->
        <section id="settings-invites" class="scroll-mt-4 min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)]">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {t('studio.invites', uiLocale)} · {t('studio.users', uiLocale)}
            </h2>
          </div>
          <div class="py-5 space-y-6">
            <form onsubmit={handleCreateInvite} class="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label for="inv-uses" class="studio-label">{t('studio.maxUses', uiLocale)}</label>
                <input id="inv-uses" type="number" min="1" bind:value={invMaxUses} placeholder={local('留空不限', 'Unlimited', '無制限', 'Illimité', 'Sin límite', 'Unbegrenzt')} class="studio-input w-full font-mono-tab" />
              </div>
              <div>
                <label for="inv-hours" class="studio-label">{t('studio.expiresInHours', uiLocale)}</label>
                <input id="inv-hours" type="number" min="1" bind:value={invExpiresHours} placeholder="168" class="studio-input w-full font-mono-tab" />
              </div>
              <div>
                <label for="inv-note" class="studio-label">{local('备注', 'Note', 'メモ', 'Note', 'Nota', 'Notiz')}</label>
                <input id="inv-note" type="text" bind:value={invNote} placeholder={local('给朋友 / 测试用', 'Optional note', '任意のメモ', 'Note facultative', 'Nota opcional', 'Optionale Notiz')} class="studio-input w-full" />
              </div>
              <button
                type="submit"
                disabled={invCreating}
                class="min-h-[42px] px-4 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[11px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {invCreating ? local('生成中…', 'CREATING...', '作成中…', 'Création…', 'Creando…', 'Wird erstellt…') : local('生成邀请码', 'Create Invite', '招待コードを作成', 'Créer une invitation', 'Crear invitación', 'Einladung erstellen')}
              </button>
            </form>

            {#if invError}
              <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                {invError}
              </div>
            {/if}

            {#if lastCreatedInvite}
              <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div class="min-w-0">
                  <p class="font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)]">{local('已生成可分享邀请链接', 'SHAREABLE INVITE LINK', '招待リンク', 'Lien d’invitation', 'Enlace de invitación', 'Einladungslink')}</p>
                  <p class="font-mono-tab text-[13px] break-all mt-0.5">{inviteShareUrl(lastCreatedInvite.code)}</p>
                </div>
                <button
                  type="button"
                  onclick={() => copyInviteLink(lastCreatedInvite!.code)}
                  class="shrink-0 min-h-[34px] px-3.5 border border-[var(--ink-primary)] bg-[var(--bg-paper)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase transition-colors duration-[var(--motion-mechanical)] ease-linear"
                >
                  {copiedInviteCode === lastCreatedInvite.code ? local('已复制', 'COPIED', 'コピー済み', 'Copié', 'Copiado', 'Kopiert') : local('复制链接', 'Copy Link', 'リンクをコピー', 'Copier le lien', 'Copiar enlace', 'Link kopieren')}
                </button>
              </div>
            {/if}

            <!-- Invites list -->
            <div class="space-y-2">
              <h3 class="font-mono-tab text-[11px] tracking-[0.08em] text-[var(--ink-secondary)]">
                {t('studio.invites', uiLocale)} ({invites.length})
              </h3>
              {#if invites.length === 0}
                <p class="font-mono-tab text-[12px] text-[var(--ink-secondary)] py-2">{local('暂无邀请码', 'No invite codes yet', '招待コードはまだありません', 'Aucune invitation', 'Aún no hay invitaciones', 'Noch keine Einladungen')}</p>
              {:else}
                <div class="border border-[var(--rule-soft)] divide-y divide-[var(--rule-soft)]">
                  {#each invites as inv (inv.code)}
                    {@const status = getInviteStatus(inv)}
                    <div class="p-3 flex flex-col md:flex-row md:items-center justify-between gap-2 text-[13px]">
                      <div class="min-w-0 space-y-0.5">
                        <div class="flex flex-wrap items-center gap-2">
                          <code class="font-mono-tab font-semibold">{inv.code}</code>
                          <span
                            class="font-mono-tab text-[10px] uppercase px-1.5 py-0.5 border"
                            class:border-[var(--ink-primary)]={status === 'active'}
                            class:border-[var(--signal-red)]={status === 'revoked'}
                            class:text-[var(--signal-red)]={status === 'revoked'}
                            class:border-[var(--rule-soft)]={status === 'exhausted' || status === 'expired'}
                            class:text-[var(--ink-secondary)]={status === 'exhausted' || status === 'expired'}
                          >
                            {inviteStatusLabel(status)}
                          </span>
                          <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                            {inv.uses}/{inv.maxUses ?? '∞'} {local('次', 'uses', '回', 'utilisations', 'usos', 'Nutzungen')}
                          </span>
                          {#if inv.expiresAt}
                            <span class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                              exp {formatDateTime(inv.expiresAt)}
                            </span>
                          {/if}
                        </div>
                        {#if inv.note}
                          <p class="text-[12px] text-[var(--ink-secondary)]">{inv.note}</p>
                        {/if}
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onclick={() => copyInviteLink(inv.code)}
                          class="px-2.5 py-1 border border-[var(--ink-primary)] font-mono-tab text-[11px] uppercase hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                        >
                          {copiedInviteCode === inv.code ? local('已复制', 'Copied', 'コピー済み', 'Copié', 'Copiado', 'Kopiert') : local('复制链接', 'Copy', 'リンクをコピー', 'Copier le lien', 'Copiar enlace', 'Link kopieren')}
                        </button>
                        {#if !inv.revoked}
                          <button
                            type="button"
                            disabled={revokingCode === inv.code}
                            onclick={() => handleRevokeInvite(inv.code)}
                            class="px-2.5 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[11px] uppercase transition-colors duration-[var(--motion-mechanical)] ease-linear"
                          >
                            {local('吊销', 'Revoke', '取り消す', 'Révoquer', 'Revocar', 'Widerrufen')}
                          </button>
                        {/if}
                      </div>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>

            <!-- Registered Users list -->
            <div class="space-y-2 border-t border-[var(--rule-soft)] pt-5">
              <h3 class="font-mono-tab text-[11px] tracking-[0.08em] text-[var(--ink-secondary)]">
                {t('studio.users', uiLocale)} ({users.length})
              </h3>
              {#if users.length === 0}
                <p class="font-mono-tab text-[12px] text-[var(--ink-secondary)] py-2">{local('暂无用户记录', 'No users loaded', 'ユーザーがいません', 'Aucun utilisateur', 'No hay usuarios', 'Keine Benutzer')}</p>
              {:else}
                <div class="border border-[var(--rule-soft)] overflow-x-auto">
                  <table class="w-full border-collapse text-left text-[13px]">
                    <thead class="border-b border-[var(--rule-soft)] bg-[var(--bg-inset)] font-mono-tab text-[11px] uppercase text-[var(--ink-secondary)]">
                      <tr>
                        <th class="py-2 px-3">ID</th>
                        <th class="py-2 px-3">{t('auth.username', uiLocale)}</th>
                        <th class="py-2 px-3">{local('角色', 'Role', '権限', 'Rôle', 'Rol', 'Rolle')}</th>
                        <th class="py-2 px-3">{local('注册时间', 'Created', '登録日', 'Inscription', 'Registro', 'Registriert')}</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-[var(--rule-soft)]">
                      {#each users as user (user.id)}
                        <tr>
                          <td class="py-2 px-3 font-mono-tab text-[12px]">{user.id}</td>
                          <td class="py-2 px-3 font-medium">{user.username}</td>
                          <td class="py-2 px-3">
                            <span
                              class="font-mono-tab text-[10px] uppercase px-1.5 py-0.5 border"
                              class:bg-[var(--ink-primary)]={user.role === 'owner'}
                              class:text-[var(--bg-paper)]={user.role === 'owner'}
                              class:border-[var(--ink-primary)]={user.role === 'owner'}
                              class:border-[var(--rule-soft)]={user.role !== 'owner'}
                            >
                              {user.role === 'owner' ? t('auth.owner', uiLocale) : t('auth.member', uiLocale)}
                            </span>
                          </td>
                          <td class="py-2 px-3 font-mono-tab text-[12px] text-[var(--ink-secondary)]">{formatDateTime(user.createdAt)}</td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                </div>
              {/if}
            </div>
          </div>
        </section>

        <!-- 4G. Language Profiles & Custom Profile Creator -->
        <section id="settings-profiles" class="scroll-mt-4 min-w-0">
          <div class="py-3.5 border-b border-[var(--ink-primary)] flex flex-wrap items-center justify-between gap-2">
            <h2 class="font-mono-tab text-[12px] tracking-[0.1em] font-semibold">
              {t('studio.profiles', uiLocale)} ({profiles.length})
            </h2>
            <button
              type="button"
              onclick={() => {
                profileError = null;
                profileFormOpen = !profileFormOpen;
              }}
              aria-expanded={profileFormOpen}
              class="min-h-[32px] px-3 border border-[var(--ink-primary)] bg-[var(--bg-paper)] hover:bg-[var(--ink-primary)] hover:text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase tracking-[0.06em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {profileFormOpen ? local('收起表单 −', 'Hide Form −', '閉じる −', 'Masquer −', 'Ocultar −', 'Ausblenden −') : local('+ 新增自定义语言', '+ Add Custom Profile', '+ 言語を追加', '+ Ajouter un profil', '+ Añadir perfil', '+ Profil hinzufügen')}
            </button>
          </div>

          <div class="py-5 space-y-5">
            {#if !profileFormOpen && profileError}
              <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                {profileError}
              </div>
            {/if}
            {#if profileNotice}
              <div role="status" class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-3.5 py-2 text-[13px]">
                {profileNotice}
              </div>
            {/if}

            {#if profileFormOpen}
              <form onsubmit={handleSaveProfile} class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] p-4 md:p-5 space-y-4">
                <p class="font-mono-tab text-[11px] tracking-[0.08em] text-[var(--ink-secondary)]">
                  {local('创建或覆盖自定义语言配置', 'CREATE CUSTOM LANGUAGE PROFILE', '言語プロファイルの作成・更新', 'Créer ou modifier un profil', 'Crear o editar perfil', 'Sprachprofil erstellen oder ersetzen')}
                </p>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label for="prof-code" class="studio-label">{local('语言代码', 'Code', '言語コード', 'Code de langue', 'Código de idioma', 'Sprachcode')} *</label>
                    <input id="prof-code" type="text" required bind:value={profCode} placeholder="ko / it / ar" class="studio-input w-full font-mono-tab" />
                  </div>
                  <div>
                    <label for="prof-name" class="studio-label">{local('英文名称', 'English Name', '英語名', 'Nom anglais', 'Nombre en inglés', 'Englischer Name')} *</label>
                    <input id="prof-name" type="text" required bind:value={profName} placeholder="Korean" class="studio-input w-full" />
                  </div>
                  <div>
                    <label for="prof-native" class="studio-label">{local('原生名称', 'Native Name', '現地語名', 'Nom local', 'Nombre nativo', 'Eigenbezeichnung')} *</label>
                    <input id="prof-native" type="text" required bind:value={profNativeName} placeholder="한국어" class="studio-input w-full" />
                  </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label for="prof-dir" class="studio-label">{local('书写方向', 'Direction', '文字方向', 'Sens d’écriture', 'Dirección de escritura', 'Schreibrichtung')}</label>
                    <select id="prof-dir" bind:value={profDirection} class="studio-input w-full">
                      <option value="ltr">LTR · {local('从左到右', 'Left to right', '左から右', 'De gauche à droite', 'De izquierda a derecha', 'Links nach rechts')}</option>
                      <option value="rtl">RTL · {local('从右到左', 'Right to left', '右から左', 'De droite à gauche', 'De derecha a izquierda', 'Rechts nach links')}</option>
                    </select>
                  </div>
                  <div>
                    <label for="prof-seg" class="studio-label">{local('分词方式', 'Word Segmentation', '単語分割', 'Segmentation des mots', 'Segmentación de palabras', 'Wortsegmentierung')}</label>
                    <select id="prof-seg" bind:value={profSegmentation} class="studio-input w-full">
                      <option value="whitespace">{local('空格', 'Whitespace', '空白', 'Espaces', 'Espacios', 'Leerzeichen')}</option>
                      <option value="segmenter">Intl.Segmenter (CJK/Thai)</option>
                    </select>
                  </div>
                  <div>
                    <label for="prof-font" class="studio-label">{local('字体族', 'Font Family', 'フォント', 'Police', 'Familia tipográfica', 'Schriftfamilie')}</label>
                    <select id="prof-font" bind:value={profFontFamily} class="studio-input w-full">
                      <option value="serif-latin">serif-latin</option>
                      <option value="serif-cjk">serif-cjk</option>
                      <option value="serif-rtl">serif-rtl</option>
                    </select>
                  </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label for="prof-lower" class="studio-label">{local('小写特殊字符（逗号分隔）', 'Special Chars Lower (comma-separated)', '特殊小文字（カンマ区切り）', 'Minuscules spéciales (séparées par des virgules)', 'Minúsculas especiales (separadas por comas)', 'Sonderzeichen klein (kommagetrennt)')}</label>
                    <input id="prof-lower" type="text" bind:value={profCharsLower} placeholder="à, è, é, ì, ò, ù" class="studio-input w-full" />
                  </div>
                  <div>
                    <label for="prof-upper" class="studio-label">{local('大写特殊字符（逗号分隔）', 'Special Chars Upper (comma-separated)', '特殊大文字（カンマ区切り）', 'Majuscules spéciales (séparées par des virgules)', 'Mayúsculas especiales (separadas por comas)', 'Sonderzeichen groß (kommagetrennt)')}</label>
                    <input id="prof-upper" type="text" bind:value={profCharsUpper} placeholder="À, È, É, Ì, Ò, Ù" class="studio-input w-full" />
                  </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label for="prof-deflevel" class="studio-label">{t('studio.level', uiLocale)}</label>
                    <input id="prof-deflevel" type="text" bind:value={profDefaultLevel} placeholder="B1-B2" class="studio-input w-full" />
                  </div>
                  <div class="sm:col-span-2">
                    <label for="prof-levels" class="studio-label">{local('可选难度列表（逗号分隔）', 'Levels (comma-separated)', 'レベル（カンマ区切り）', 'Niveaux (séparés par des virgules)', 'Niveles (separados por comas)', 'Niveaus (kommagetrennt)')}</label>
                    <input id="prof-levels" type="text" bind:value={profLevels} class="studio-input w-full" />
                  </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label for="prof-caps" class="studio-label">{local('字幕语言码（选填）', 'Caption Langs (Optional)', '字幕の言語コード（任意）', 'Langues des sous-titres (facultatif)', 'Idiomas de subtítulos (opcional)', 'Untertitelsprachen (optional)')}</label>
                    <input id="prof-caps" type="text" bind:value={profCaptionLangs} placeholder="ko, ko-KR" class="studio-input w-full font-mono-tab" />
                  </div>
                  <div>
                    <label for="prof-whisper" class="studio-label">Whisper · {local('语言', 'Language', '言語', 'Langue', 'Idioma', 'Sprache')} ({t('common.optional', uiLocale)})</label>
                    <input id="prof-whisper" type="text" bind:value={profWhisperLang} placeholder="ko" class="studio-input w-full font-mono-tab" />
                  </div>
                  <div>
                    <label for="prof-article" class="studio-label">{local('冠词剥离正则（选填）', 'Strip Article Regex (Optional)', '冠詞削除の正規表現（任意）', 'Expression régulière pour retirer l’article (facultatif)', 'Expresión regular para quitar artículos (opcional)', 'Regulärer Ausdruck zum Entfernen von Artikeln (optional)')}</label>
                    <input id="prof-article" type="text" bind:value={profStripArticle} placeholder="^(il|la|lo)\\s+" class="studio-input w-full font-mono-tab" />
                  </div>
                </div>

                <div class="flex flex-wrap gap-x-5 gap-y-2 text-[13px]">
                  <label class="inline-flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" bind:checked={profCaseSensitive} class="studio-check" />
                    <span>{local('听写区分大小写 (Case-sensitive dictation)', 'Case-sensitive dictation', '書き取りで大文字と小文字を区別', 'Respecter la casse en dictée', 'Distinguir mayúsculas en el dictado', 'Groß- und Kleinschreibung im Diktat beachten')}</span>
                  </label>
                  <label class="inline-flex items-center gap-2 cursor-pointer">
                    <input id="prof-diacritic-hint" type="checkbox" bind:checked={profDiacriticHint} class="studio-check" />
                    <span>{t('listening.dictation', uiLocale)} · {t('dictation.diacriticTolerant', uiLocale)}</span>
                  </label>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label for="prof-reading-aid" class="studio-label">{t('studio.readingAid', uiLocale)}</label>
                    <select id="prof-reading-aid" bind:value={profReadingAid} class="studio-input w-full">
                      <option value="">{local('无', 'None', 'なし', 'Aucune', 'Ninguna', 'Keine')}</option>
                      <option value="ruby">Ruby &lt;ruby&gt;</option>
                    </select>
                  </div>
                  {#if profReadingAid}
                    <div>
                      <label for="prof-reading-label-zh" class="studio-label">
                        {local('中文标签', 'Chinese label', '中国語ラベル', 'Libellé chinois', 'Etiqueta en chino', 'Chinesische Bezeichnung')} ({t('common.optional', uiLocale)})
                      </label>
                      <input id="prof-reading-label-zh" type="text" bind:value={profReadingLabelZh} placeholder={readingLabelDefaults.zh} class="studio-input w-full" />
                    </div>
                    <div>
                      <label for="prof-reading-label-en" class="studio-label">
                        {local('英文标签', 'English label', '英語ラベル', 'Libellé anglais', 'Etiqueta en inglés', 'Englische Bezeichnung')} ({t('common.optional', uiLocale)})
                      </label>
                      <input id="prof-reading-label-en" type="text" bind:value={profReadingLabelEn} placeholder={readingLabelDefaults.en} class="studio-input w-full" />
                    </div>
                  {/if}
                </div>

                <div>
                  <label for="prof-dictionaries" class="studio-label">
                    {t('studio.dictionaries', uiLocale)} ({local('每行一条', 'one per line', '1 行に 1 件', 'un par ligne', 'uno por línea', 'eines pro Zeile')})
                  </label>
                  <textarea id="prof-dictionaries" rows={2} bind:value={profDictionaries}
                    placeholder={'Wiktionary | https://en.wiktionary.org/wiki/{q}'} class="studio-input w-full font-mono-tab text-[12px] py-2"></textarea>
                </div>

                <div>
                  <label for="prof-cats" class="studio-label">
                    {local('语法分类（每行：id | 中文名 | 英文名）', 'Grammar Categories (one per line: id | zh label | en label)',
                      '文法分類（1行ずつ id | 中国語名 | 英語名）', 'Catégories de grammaire (par ligne, id | nom chinois | nom anglais)',
                      'Categorías gramaticales (por línea, id | nombre chino | nombre inglés)', 'Grammatikkategorien (pro Zeile id | chinesischer Name | englischer Name)')}
                  </label>
                  <textarea id="prof-cats" rows={3} bind:value={profGrammarCategories} class="studio-input w-full font-mono-tab text-[12px] py-2"></textarea>
                </div>

                <div>
                  <label for="prof-hints" class="studio-label">{local('LLM 提示词补充 (Prompt Hints)', 'LLM Prompt Hints', 'LLM への補足指示', 'Indications pour le modèle', 'Indicaciones para el modelo', 'Zusatzhinweise für das Sprachmodell')}</label>
                  <textarea id="prof-hints" rows={3} bind:value={profPromptHints} placeholder={local('针对该语言的词汇形态或语法解析提示…', 'Language-specific hints for AI vocabulary & grammar generation...', '語彙・文法の生成に関する言語別の補足…', 'Conseils sur le vocabulaire et la grammaire de cette langue…', 'Indicaciones sobre el vocabulario y la gramática del idioma…', 'Hinweise zu Wortschatz und Grammatik dieser Sprache…')} class="studio-input w-full py-2"></textarea>
                </div>

                {#if profileError}
                  <div role="alert" class="border border-[var(--signal-red)] px-3.5 py-2 text-[13px] text-[var(--signal-red)]">
                    {profileError}
                  </div>
                {/if}
                <div class="flex justify-end gap-2">
                  <button
                    type="button"
                    onclick={() => {
                      profileFormOpen = false;
                      profileError = null;
                    }}
                    class="min-h-[40px] px-4 border border-[var(--rule-soft)] text-[var(--ink-secondary)] font-mono-tab text-[11px] uppercase"
                  >
                    {t('common.cancel', uiLocale)}
                  </button>
                  <button
                    type="submit"
                    disabled={profileSaving}
                    class="min-h-[40px] px-5 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[11px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
                  >
                    {profileSaving ? t('common.saving', uiLocale) : t('common.save', uiLocale)}
                  </button>
                </div>
              </form>
            {/if}

            <div class="border border-[var(--rule-soft)] divide-y divide-[var(--rule-soft)]">
              {#each profiles as prof (prof.code)}
                {@const isBuiltin = builtinCodes.has(prof.code.toLowerCase())}
                <div class="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px]">
                  <div class="space-y-0.5">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-mono-tab font-semibold uppercase">{prof.code}</span>
                      <span class="font-medium">{languageLabel(prof, uiLocale)}</span>
                      {#if isBuiltin}
                        <span class="font-mono-tab text-[10px] uppercase px-1.5 py-0.5 border border-[var(--rule-soft)] text-[var(--ink-secondary)]">
                          {local('内置', 'BUILT-IN', '標準', 'Intégré', 'Integrado', 'Integriert')}
                        </span>
                      {:else}
                        <span class="font-mono-tab text-[10px] uppercase px-1.5 py-0.5 border border-[var(--ink-primary)]">
                          {local('自定义', 'CUSTOM', 'カスタム', 'Personnalisé', 'Personalizado', 'Benutzerdefiniert')}
                        </span>
                      {/if}
                    </div>
                    <p class="font-mono-tab text-[11px] text-[var(--ink-secondary)]">
                      {prof.direction.toUpperCase()} · {prof.wordSegmentation} · {t('studio.level', uiLocale)} {prof.defaultLevel}
                      {#if prof.specialChars?.lower?.length} · {prof.specialChars.lower.join(' ')}{/if}
                    </p>
                  </div>

                  {#if !isBuiltin}
                    <div class="flex items-center gap-2 shrink-0">
                      {#if confirmDeleteProfileCode === prof.code}
                        <button
                          type="button"
                          disabled={deletingProfileCode === prof.code}
                          onclick={() => handleDeleteProfile(prof.code)}
                          class="px-2.5 py-1 bg-[var(--signal-red)] text-[var(--bg-paper)] font-mono-tab text-[11px] uppercase"
                        >
                          {t('common.confirm', uiLocale)}
                        </button>
                        <button
                          type="button"
                          onclick={() => confirmDeleteProfileCode = null}
                          class="px-2 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] font-mono-tab text-[11px] uppercase"
                        >
                          {t('common.cancel', uiLocale)}
                        </button>
                      {:else}
                        <button
                          type="button"
                          onclick={() => confirmDeleteProfileCode = prof.code}
                          class="px-2.5 py-1 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[11px] uppercase transition-colors duration-[var(--motion-mechanical)] ease-linear"
                        >
                          {t('common.delete', uiLocale)}
                        </button>
                      {/if}
                    </div>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        </section>
      {/if}
    </main>
  {/if}
</div>

<style>
  .studio-shell :global(:focus-visible) {
    outline: 1px solid var(--ink-primary);
    outline-offset: 1px;
  }

  .studio-tab {
    min-height: 44px;
    padding-block: 5px;
    color: var(--ink-secondary);
    min-width: 0;
    overflow-wrap: anywhere;
    hyphens: none;
    text-wrap: balance;
    line-height: 1.3;
  }

  .studio-tab:hover, .studio-tab[aria-selected="true"] {
    color: var(--ink-primary);
    text-decoration: underline;
    text-underline-offset: 5px;
  }

  .studio-tab[aria-selected="true"] {
    font-weight: 700;
    text-decoration-thickness: 2px;
  }

  .studio-sources .studio-tab {
    min-width: 42px;
  }

  .studio-label {
    display: block;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    letter-spacing: 0.08em;
    color: var(--ink-secondary);
    margin-bottom: 6px;
  }

  .studio-input {
    min-height: 40px;
    padding: 0 11px;
    background-color: var(--bg-focus);
    border: 0;
    border-bottom: 1px solid var(--rule-soft);
    color: var(--ink-primary);
    font-size: 14px;
    transition: border-color var(--motion-mechanical) var(--ease-mechanical);
  }

  select.studio-input {
    padding-right: 34px;
    background-position: right 12px center;
  }

  select.studio-input:dir(rtl) {
    padding-left: 34px;
    padding-right: 11px;
    background-position: left 12px center;
  }

  .studio-input:focus {
    outline: 2px solid var(--ink-primary);
    outline-offset: 1px;
  }

  .studio-check {
    width: 16px;
    height: 16px;
    accent-color: var(--ink-primary);
  }

  @media (max-width: 767px) {
    .studio-input {
      min-height: 44px;
      font-size: 16px;
    }
  }
</style>
