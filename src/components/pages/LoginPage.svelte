<script module lang="ts">
  export type LoginMode = 'setup' | 'login' | 'register';

  export function sanitizeReturnTo(raw: string | null | undefined, fallback = '/'): string {
    if (!raw) return fallback;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/')) return fallback;
    if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback;
    if (/[\r\n\t\0]/.test(trimmed)) return fallback;
    try {
      const parsed = new URL(trimmed, 'http://localhost');
      if (parsed.origin !== 'http://localhost') return fallback;
      if (parsed.pathname.startsWith('//') || parsed.pathname.startsWith('/\\')) return fallback;
      if (parsed.pathname === '/login') return fallback;
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return fallback;
    }
  }

  export function consumeInvite(): string {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const code = url.hash ? fragment.get('invite') : url.searchParams.get('invite');
    if (fragment.has('invite') || url.searchParams.has('invite')) {
      if (fragment.has('invite')) {
        fragment.delete('invite');
        url.hash = fragment.toString();
      }
      url.searchParams.delete('invite');
      window.history.replaceState(window.history.state, '', url.href);
    }
    return code ?? '';
  }

  export function resolveInitialLoginMode(opts: {
    needsSetup: boolean;
    modeParam?: string | null;
    inviteParam?: string | null;
  }): LoginMode {
    if (opts.needsSetup) return 'setup';
    if (opts.inviteParam && opts.inviteParam.trim()) return 'register';
    if (opts.modeParam === 'register') return 'register';
    return 'login';
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { languageLabel, getUiLocale, isUiLocale, setUiLocale, subscribeUiLocale, t, UI_LOCALES } from '../../lib/i18n';
  import {
    BUILTIN_LANGUAGE_PROFILES, getPublication, getTargetLanguagePublication, isDefaultSiteTitle, syncUiLocaleToNativeLang,
  } from '../../lib/languages';
  import { getLabStore, type LabSnapshot } from '../../lib/sync-store';
  import type { UiLocale } from '../../lib/types';

  export interface Props {
    initialSnapshot?: Partial<LabSnapshot>;
    initialMode?: LoginMode;
    initialInvite?: string;
    initialReturnTo?: string;
    initialLocale?: UiLocale;
  }

  let {
    initialSnapshot,
    initialMode,
    initialInvite = '',
    initialReturnTo = '',
    initialLocale,
  }: Props = $props();

  const store = getLabStore();
  const snap = $derived(initialSnapshot ? { ...$store, ...initialSnapshot } : $store);
  const siteConfig = $derived(snap.siteConfig);
  const auth = $derived(snap.auth);
  const checkingAuth = $derived(!snap.initialized && !auth.checked);
  const profiles = $derived(siteConfig.profiles?.length ? siteConfig.profiles : BUILTIN_LANGUAGE_PROFILES);

  let localeOverride = $state<UiLocale | null>(null);
  const uiLocale = $derived<UiLocale>(localeOverride ?? initialLocale ?? getUiLocale());
  let modeOverride = $state<LoginMode | null>(null);
  let returnToParam = $state<string>('');
  let urlParsed = $state(false);

  // Form states
  let loginUsername = $state('');
  let loginPassword = $state('');

  let setupUsername = $state('');
  let setupToken = $state('');
  let setupPassword = $state('');
  let setupConfirmPassword = $state('');
  const STARTER_EXAMPLE_LANGS = new Set(['de', 'en', 'ja', 'fr', 'es']);
  let setupSeedExamples = $state(true);
  // Follow the initial config until the learner edits a field, even across session refreshes.
  let setupTargetDraft = $state<string>();
  let setupNativeDraft = $state<string>();
  let setupTitleDraft = $state<string>();
  const setupTargetLang = $derived(setupTargetDraft ?? (siteConfig.defaultTargetLang || profiles[0]?.code || 'de'));
  const hasStarterExample = $derived(STARTER_EXAMPLE_LANGS.has(setupTargetLang.toLowerCase()));
  const setupNativeLang = $derived(setupNativeDraft ?? (siteConfig.defaultNativeLang || 'zh-CN'));
  const setupPublication = $derived(getTargetLanguagePublication(setupTargetLang, profiles));
  const setupSiteTitle = $derived(setupTitleDraft ?? (
    siteConfig.siteTitle && !isDefaultSiteTitle(siteConfig.siteTitle, profiles)
      ? siteConfig.siteTitle : setupPublication.defaultTitle
  ));

  const {
    chrome, chromeLang, displayLang, displayDir, isCjkUi, isSelfHost,
    siteTitle, titleParts, cjkMasthead, rtlMasthead, uprightMasthead, pageTitle,
  } = $derived(
    getPublication(siteConfig, siteConfig.needsSetup ? setupTargetLang : snap.activeLang, uiLocale),
  );

  function changeSetupTarget(nextLang: string) {
    if (isDefaultSiteTitle(setupSiteTitle, profiles)) setupTitleDraft = undefined;
    setupTargetDraft = nextLang;
  }

  function changeSetupNative(nextLang: string) {
    setupNativeDraft = nextLang;
    syncUiLocaleToNativeLang(nextLang);
  }

  let regUsername = $state('');
  let regPassword = $state('');
  let regConfirmPassword = $state('');
  let regInviteCode = $state('');
  let invitePreFilled = $state(false);

  let submitting = $state(false);
  let signingOut = $state(false);
  let errorKey = $state<keyof typeof authErrors | null>(null);
  let signedOut = $state(false);

  const NATIVE_LANG_PRESETS = ['zh-CN', 'en', 'ja', 'fr', 'es', 'de', 'ko'] as const;

  const effectiveInvite = $derived(invitePreFilled ? regInviteCode : (regInviteCode || initialInvite));
  const effectiveReturnTo = $derived(urlParsed ? returnToParam : initialReturnTo);

  const activeMode = $derived.by<LoginMode>(() => {
    if (siteConfig.needsSetup) return 'setup';
    if (modeOverride) return modeOverride;
    if (initialMode) {
      return initialMode === 'setup' && !siteConfig.needsSetup ? 'login' : initialMode;
    }
    return resolveInitialLoginMode({
      needsSetup: siteConfig.needsSetup,
      inviteParam: effectiveInvite,
    });
  });

  function local(zh: string, en: string, ja: string, fr: string, es: string, de: string): string {
    return { zh, en, ja, fr, es, de }[uiLocale];
  }

  const authenticationLabel = $derived(local('账户认证', 'Authentication', '認証', 'Authentification', 'Autenticación', 'Anmeldung'));
  const passwordHint = $derived(local('至少 8 位', 'Min 8 chars', '8文字以上', '8 caractères min.', 'Mín. 8 caracteres', 'Mind. 8 Zeichen'));
  const confirmLabel = $derived(local('确认密码', 'Confirm Password', 'パスワードの確認', 'Confirmer le mot de passe', 'Confirmar contraseña', 'Passwort bestätigen'));
  const confirmHint = $derived(local('再次输入密码', 'Repeat password', 'パスワードを再入力', 'Répéter le mot de passe', 'Repetir contraseña', 'Passwort wiederholen'));

  const authErrors = {
    token_required: ['请输入初始化令牌。', 'Enter the setup token.', '初期設定トークンを入力してください。', 'Saisissez le jeton de configuration.', 'Introduce el token de configuración.', 'Gib das Einrichtungstoken ein.'],
    invalid_setup_token: ['初始化令牌无效。', 'Invalid setup token.', '初期設定トークンが無効です。', 'Jeton de configuration invalide.', 'Token de configuración no válido.', 'Ungültiges Einrichtungstoken.'],
    already_configured: ['站点已初始化，请登录。', 'Setup is complete. Sign in.', '設定済みです。ログインしてください。', 'Configuration terminée. Connectez-vous.', 'Configuración completada. Inicia sesión.', 'Einrichtung abgeschlossen. Bitte anmelden.'],
    unknown_profile: ['找不到语言配置。', 'Language profile not found.', '言語プロファイルが見つかりません。', 'Profil linguistique introuvable.', 'No se encontró el perfil de idioma.', 'Sprachprofil nicht gefunden.'],
    username_required: ['请输入用户名。', 'Enter a username.', 'ユーザー名を入力してください。', 'Saisissez un nom d’utilisateur.', 'Introduce un nombre de usuario.', 'Gib einen Benutzernamen ein.'],
    username_taken: ['用户名已被使用。', 'Username already taken.', 'このユーザー名は使用中です。', 'Ce nom d’utilisateur est déjà pris.', 'Este nombre de usuario ya existe.', 'Dieser Benutzername ist bereits vergeben.'],
    password_too_short: ['密码至少需要 8 个字符。', 'Use at least 8 characters for the password.', 'パスワードは8文字以上で入力してください。', 'Utilisez au moins 8 caractères pour le mot de passe.', 'Usa al menos 8 caracteres para la contraseña.', 'Verwende mindestens 8 Zeichen für das Passwort.'],
    password_mismatch: ['两次输入的密码不一致。', 'Passwords do not match.', 'パスワードが一致しません。', 'Les mots de passe ne correspondent pas.', 'Las contraseñas no coinciden.', 'Die Passwörter stimmen nicht überein.'],
    invite_required: ['注册需要邀请码。', 'An invite code is required.', '招待コードが必要です。', 'Un code d’invitation est requis.', 'Se necesita un código de invitación.', 'Ein Einladungscode ist erforderlich.'],
    invalid_invite: ['邀请码无效或已过期。', 'Invalid or expired invite code.', '招待コードが無効か期限切れです。', 'Code d’invitation invalide ou expiré.', 'Código de invitación no válido o caducado.', 'Ungültiger oder abgelaufener Einladungscode.'],
    credentials_required: ['请输入用户名和密码。', 'Enter your username and password.', 'ユーザー名とパスワードを入力してください。', 'Saisissez votre nom d’utilisateur et votre mot de passe.', 'Introduce tu usuario y contraseña.', 'Gib Benutzername und Passwort ein.'],
    invalid_credentials: ['请核对用户名或密码。', 'Check your username and password.', 'ユーザー名とパスワードを確認してください。', 'Vérifiez votre nom d’utilisateur et votre mot de passe.', 'Comprueba tu usuario y contraseña.', 'Überprüfe Benutzername und Passwort.'],
    too_many_attempts: ['尝试次数过多，请稍后重试。', 'Too many attempts. Try again later.', '試行回数が多すぎます。しばらくしてからお試しください。', 'Trop de tentatives. Réessayez plus tard.', 'Demasiados intentos. Inténtalo más tarde.', 'Zu viele Versuche. Versuche es später erneut.'],
    selfhost_unavailable: ['自托管后端不可用。', 'Server unavailable.', 'サーバーに接続できません。', 'Serveur indisponible.', 'Servidor no disponible.', 'Server nicht erreichbar.'],
    setup_failed: ['初始化失败，请检查输入。', 'Setup failed. Check your entries.', '初期設定に失敗しました。入力内容を確認してください。', 'Échec de la configuration. Vérifiez les champs.', 'Error de configuración. Revisa los datos.', 'Einrichtung fehlgeschlagen. Prüfe deine Angaben.'],
    login_failed: ['登录失败，请重试。', 'Sign-in failed. Try again.', 'ログインできませんでした。再試行してください。', 'Échec de la connexion. Réessayez.', 'No se pudo iniciar sesión. Inténtalo de nuevo.', 'Anmeldung fehlgeschlagen. Bitte erneut versuchen.'],
    register_failed: ['注册失败，请检查用户名或邀请码。', 'Registration failed. Check your username or invite code.', '登録できませんでした。ユーザー名と招待コードを確認してください。', 'Échec de l’inscription. Vérifiez vos informations.', 'Error de registro. Revisa tus datos.', 'Registrierung fehlgeschlagen. Prüfe deine Angaben.'],
    logout_failed: ['退出登录失败。', 'Failed to sign out.', 'ログアウトできませんでした。', 'Échec de la déconnexion.', 'No se pudo cerrar sesión.', 'Abmeldung fehlgeschlagen.'],
  } satisfies Record<string, [string, string, string, string, string, string]>;
  const errorMessage = $derived(errorKey ? local(...authErrors[errorKey]) : null);

  function authErrorKey(err: unknown, fallback: keyof typeof authErrors): keyof typeof authErrors {
    if (!(err instanceof Error)) return fallback;
    if ('code' in err && err.code === 'selfhost_unavailable') return err.code;
    return Object.hasOwn(authErrors, err.message) ? err.message as keyof typeof authErrors : fallback;
  }

  function switchMode(next: LoginMode) {
    if (siteConfig.needsSetup && next !== 'setup') return;
    modeOverride = next;
    errorKey = null;
    signedOut = false;
  }

  $effect(() => {
    if (typeof document === 'undefined') return;
    if (isSelfHost) {
      const labels = { setup: chrome.sync.setup, register: chrome.register, login: chrome.sync.signIn };
      document.title = pageTitle(labels[activeMode]);
      return;
    }
    document.title = pageTitle(t(`auth.${activeMode}`, uiLocale));
  });

  onMount(() => {
    const unsubLocale = subscribeUiLocale(next => {
      localeOverride = next;
    });

    const params = new URLSearchParams(window.location.search);
    const modeParam = params.get('mode');
    const inviteParam = consumeInvite();
    returnToParam = params.get('return_to') ?? '';
    urlParsed = true;

    if (inviteParam) {
      regInviteCode = inviteParam;
      invitePreFilled = true;
    } else if (initialInvite && !regInviteCode) {
      regInviteCode = initialInvite;
      invitePreFilled = true;
    }

    void store.bootstrap().then(() => {
      const current = store.getSnapshot().siteConfig;
      if (!current.needsSetup && !modeOverride) {
        modeOverride = resolveInitialLoginMode({
          needsSetup: false,
          modeParam,
          inviteParam,
        });
      }
    });

    return () => {
      unsubLocale();
    };
  });

  async function handleSetupSubmit(event: SubmitEvent) {
    event.preventDefault();
    errorKey = null;
    signedOut = false;

    const username = setupUsername.trim();
    if (!setupToken.trim()) {
      errorKey = 'token_required';
      return;
    }
    if (!username) {
      errorKey = 'username_required';
      return;
    }
    if (setupPassword.length < 8) {
      errorKey = 'password_too_short';
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      errorKey = 'password_mismatch';
      return;
    }

    const client = store.getSelfHostClient();
    if (!client) {
      errorKey = 'selfhost_unavailable';
      return;
    }

    submitting = true;
    try {
      const seedExamples = Boolean(setupSeedExamples && hasStarterExample);
      const result = await client.setup({
        username,
        setupToken: setupToken.trim(),
        password: setupPassword,
        siteTitle: setupSiteTitle.trim() || setupPublication.defaultTitle,
        defaultTargetLang: setupTargetLang,
        defaultNativeLang: setupNativeLang.trim() || 'zh-CN',
        seedExamples,
      });
      setupToken = '';
      store.broadcastAuthChange();
      window.location.assign(result.seedWarning
        ? '/studio?tab=jobs&retryExamples=1&lang=' + encodeURIComponent(setupTargetLang)
        : sanitizeReturnTo(effectiveReturnTo, seedExamples ? '/' : '/studio'));
    } catch (err) {
      errorKey = authErrorKey(err, 'setup_failed');
    } finally {
      submitting = false;
    }
  }

  async function handleLoginSubmit(event: SubmitEvent) {
    event.preventDefault();
    errorKey = null;
    signedOut = false;

    const username = loginUsername.trim();
    if (!username || !loginPassword) {
      errorKey = 'credentials_required';
      return;
    }

    const client = store.getSelfHostClient();
    if (!client) {
      errorKey = 'selfhost_unavailable';
      return;
    }

    submitting = true;
    try {
      await client.login(username, loginPassword);
      store.broadcastAuthChange();
      window.location.assign(sanitizeReturnTo(effectiveReturnTo, '/'));
    } catch (err) {
      errorKey = authErrorKey(err, 'login_failed');
    } finally {
      submitting = false;
    }
  }

  async function handleRegisterSubmit(event: SubmitEvent) {
    event.preventDefault();
    errorKey = null;
    signedOut = false;

    const username = regUsername.trim();
    const inviteCode = (invitePreFilled ? regInviteCode : effectiveInvite).trim();
    if (!username) {
      errorKey = 'username_required';
      return;
    }
    if (regPassword.length < 8) {
      errorKey = 'password_too_short';
      return;
    }
    if (regPassword !== regConfirmPassword) {
      errorKey = 'password_mismatch';
      return;
    }
    if (!siteConfig.allowRegistration && !inviteCode) {
      errorKey = 'invite_required';
      return;
    }

    const client = store.getSelfHostClient();
    if (!client) {
      errorKey = 'selfhost_unavailable';
      return;
    }

    submitting = true;
    try {
      await client.register({
        username,
        password: regPassword,
        ...(inviteCode ? { inviteCode } : {}),
      });
      store.broadcastAuthChange();
      window.location.assign(sanitizeReturnTo(effectiveReturnTo, '/'));
    } catch (err) {
      errorKey = authErrorKey(err, 'register_failed');
    } finally {
      submitting = false;
    }
  }

  async function handleLogout() {
    signingOut = true;
    errorKey = null;
    try {
      await store.logout();
      signedOut = true;
    } catch (err) {
      errorKey = authErrorKey(err, 'logout_failed');
    } finally {
      signingOut = false;
    }
  }
</script>

<div class="login-shell min-h-[100dvh] flex flex-col bg-[var(--bg-paper)] text-[var(--ink-primary)] font-zh-ui">
  <!-- Minimal Zeitung running folio header -->
  <header
    class="w-full min-h-[calc(44px+env(safe-area-inset-top,0px))] pt-[env(safe-area-inset-top,0px)] md:min-h-0 md:h-[var(--topbar-h)] md:pt-0 px-4 md:px-6 bg-[var(--bg-paper)] border-b border-[var(--ink-primary)] flex items-center justify-between select-none"
  >
    <a
      href="/"
      aria-label={siteTitle}
      lang={isSelfHost ? displayLang : 'en'}
      dir={displayDir}
      class:font-target-cjk={cjkMasthead}
      class:font-target-rtl={rtlMasthead}
      class="publication-title truncate mr-3 font-de font-bold text-[18px] md:text-[21px] tracking-[-0.03em] leading-tight text-[var(--ink-primary)] hover:underline underline-offset-4 decoration-1 transition-colors duration-[var(--motion-mechanical)] ease-linear"
    >
      {#if uprightMasthead || !titleParts.italic}
        {siteTitle}
      {:else}
        {titleParts.prefix}&nbsp;<i class="font-normal italic">{titleParts.italic}</i>
      {/if}
    </a>

    <div class="flex shrink-0 items-center gap-3">
      <a
        href="/"
        lang={chromeLang}
        class:font-zh-ui={isCjkUi}
        class:font-mono-tab={!isCjkUi}
        class="text-[11px] uppercase tracking-[0.06em] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:underline underline-offset-4 transition-colors duration-[var(--motion-mechanical)] ease-linear"
      >
        ← {chrome.nav.today}
      </a>
      <select
        lang={chromeLang}
        aria-label={t('common.uiLanguage', uiLocale)}
        title={t('common.uiLanguage', uiLocale)}
        value={uiLocale}
        onchange={(e) => {
          const locale = e.currentTarget.value;
          if (isUiLocale(locale)) setUiLocale(locale);
        }}
        class:font-zh-ui={isCjkUi}
        class:font-mono-tab={!isCjkUi}
        class="select-compact h-[34px] md:h-[26px] pl-2 pr-6 border border-[var(--rule-soft)] text-[11px] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:border-[var(--ink-primary)] hover:bg-[var(--bg-inset)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
      >
        {#each UI_LOCALES as locale (locale.code)}
          <option value={locale.code} lang={locale.htmlLang} title={locale.nativeName}>{locale.shortLabel}</option>
        {/each}
      </select>
    </div>
  </header>

  <!-- Centered broadsheet authentication folio card -->
  <main class="flex-1 flex items-center justify-center px-4 py-8 md:py-12">
    <section
      aria-label={authenticationLabel}
      class="min-w-0 w-full max-w-[440px] [overflow-wrap:anywhere] border border-[var(--ink-primary)] bg-[var(--bg-paper)]"
    >
      <!-- Card Masthead -->
      <div class="px-6 py-5 bg-[var(--bg-inset)] border-b border-[var(--ink-primary)]">
        <p class="font-mono-tab text-[11px] uppercase tracking-[0.12em] text-[var(--ink-secondary)]">
          {#if checkingAuth}
            {authenticationLabel}
          {:else if siteConfig.mode !== 'selfhost'}
            MOENGINE HOSTED MODE
          {:else if auth.canWrite}
            {local('当前账号', 'Active account', '現在のアカウント', 'Compte actif', 'Cuenta activa', 'Aktives Konto')}
          {:else if activeMode === 'setup'}
            {chrome.sections.setupKicker}
          {:else if activeMode === 'register'}
            {t('auth.member', uiLocale)} · {t('auth.register', uiLocale)}
          {:else}
            SELF-HOSTED · {t('auth.login', uiLocale)}
          {/if}
        </p>
        <h1
          lang={checkingAuth ? displayLang : isSelfHost ? chromeLang : undefined}
          dir={checkingAuth ? displayDir : undefined}
          class:font-target-cjk={cjkMasthead && checkingAuth}
          class:font-target-rtl={rtlMasthead && checkingAuth}
          class:font-ui-serif={isCjkUi && (snap.initialized || auth.checked)}
          class="font-de font-bold text-[26px] leading-[1.15] tracking-[-0.02em] mt-1.5 text-[var(--ink-primary)]"
        >
          {#if checkingAuth}
            {siteTitle}
          {:else if siteConfig.mode !== 'selfhost'}
            {local('托管登录模式', 'Hosted Authentication', 'ホスト版ログイン', 'Connexion au site hébergé', 'Acceso al sitio alojado', 'Anmeldung über den Host')}
          {:else if auth.canWrite}
            {t('shortcuts.signedIn', uiLocale)}
          {:else if activeMode === 'setup'}
            {t('auth.setup', uiLocale)}
          {:else if activeMode === 'register'}
            {t('auth.register', uiLocale)}
          {:else}
            {t('auth.login', uiLocale)}
          {/if}
        </h1>
        {#if siteConfig.mode === 'selfhost' && !auth.canWrite && (snap.initialized || auth.checked)}
          <p class="text-[13px] text-[var(--ink-secondary)] mt-1.5 leading-relaxed">
            {#if activeMode === 'setup'}
              {local(
                '创建站长账号，并选择站点的默认学习语言和母语。',
                'Create the owner account and choose the default languages for your site.',
                '管理者アカウントを作成し、学習言語と母語の初期値を選択します。',
                'Créez le compte propriétaire et choisissez les langues par défaut du site.',
                'Crea la cuenta de propietario y elige los idiomas predeterminados del sitio.',
                'Erstelle das Inhaberkonto und wähle die Standardsprachen für deine Website.',
              )}
            {:else if activeMode === 'register'}
              {siteConfig.allowRegistration
                ? local('创建个人学习账号以同步进度、生词本与语法记录。', 'Create a personal account to sync study progress, vocabulary, and grammar.',
                  'アカウントを作成すると、学習の進捗、単語帳、文法の記録を同期できます。', 'Créez un compte pour synchroniser vos progrès, votre lexique et vos notes de grammaire.', 'Crea una cuenta para sincronizar tu progreso, vocabulario y gramática.', 'Erstelle ein Konto, um Lernfortschritt, Wortschatz und Grammatik zu synchronisieren.')
                : local('输入站长提供的邀请码以注册学习账号。', 'Enter an invite code from the site owner to create your account.',
                  '管理者から受け取った招待コードを入力してください。', 'Saisissez le code d’invitation fourni par le propriétaire du site.', 'Introduce el código de invitación del propietario del sitio.', 'Gib den Einladungscode des Website-Inhabers ein.')}
            {:else}
              {local('登录以跨设备同步学习进度、FSRS 词库与语法状态。', 'Sign in to sync your learning progress, FSRS vocabulary, and grammar state.',
                  'ログインすると、学習の進捗、FSRS 単語帳、文法の記録を端末間で同期できます。', 'Connectez-vous pour synchroniser vos progrès, votre lexique FSRS et votre grammaire sur tous vos appareils.', 'Inicia sesión para sincronizar tu progreso, vocabulario FSRS y gramática entre dispositivos.', 'Melde dich an, um Lernfortschritt, FSRS-Wortschatz und Grammatik auf allen Geräten zu synchronisieren.')}
            {/if}
          </p>
        {/if}
      </div>

      <!-- Body states -->
      {#if checkingAuth}
        <div class="px-6 py-10 text-center">
          <p class="font-mono-tab text-[12px] tracking-[0.12em] uppercase text-[var(--ink-secondary)]">
            {t('common.loading', uiLocale)}
          </p>
        </div>

      {:else if siteConfig.mode !== 'selfhost'}
        <div class="px-6 py-6 space-y-5">
          <p class="text-[14px] leading-relaxed text-[var(--ink-primary)]">
            {local(
              '当前部署运行在托管 / 预览模式下，未启用自托管账户系统。请使用 MoEngine 账户登录以同步个人学习进度。',
              'Sign in through MoEngine to sync your study progress on this hosted site.',
              '学習の進捗を同期するには、MoEngine でログインしてください。',
              'Connectez-vous via MoEngine pour synchroniser votre progression.',
              'Inicia sesión con MoEngine para sincronizar tu progreso.',
              'Melde dich über MoEngine an, um deinen Lernfortschritt zu synchronisieren.',
            )}
          </p>
          <div class="flex flex-col gap-2.5">
            <a
              href="/_moe/auth/login"
              class="min-h-[44px] px-4 flex items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              MoEngine · {t('auth.login', uiLocale)} →
            </a>
            <a
              href="/"
              class="min-h-[44px] px-4 flex items-center justify-center border border-[var(--ink-primary)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-inset)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              ← {t('nav.today', uiLocale)}
            </a>
          </div>
        </div>

      {:else if auth.canWrite}
        <div class="px-6 py-6 space-y-5">
          <div class="border border-[var(--ink-primary)] bg-[var(--bg-focus)] px-4 py-3.5">
            <div class="flex items-center gap-2">
              <span class="led-dot bg-[var(--ink-primary)]"></span>
              <span class="font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)]">
                {auth.role === 'owner' ? t('auth.owner', uiLocale) : t('auth.member', uiLocale)}
              </span>
            </div>
            <p class="mt-1.5 text-[15px] font-medium text-[var(--ink-primary)]">
              {auth.username}
            </p>
          </div>

          {#if errorMessage}
            <div role="alert" class="border border-[var(--signal-red)] bg-[var(--bg-focus)] text-[var(--signal-red)] px-3.5 py-2.5 text-[13px]">
              {errorMessage}
            </div>
          {/if}

          <div class="flex flex-col gap-2.5">
            {#if auth.role === 'owner'}
              <a
                href="/studio"
                class="min-h-[44px] px-4 flex items-center justify-center bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {t('studio.title', uiLocale)} →
              </a>
            {/if}
            <a
              href="/"
              class="min-h-[44px] px-4 flex items-center justify-center border border-[var(--ink-primary)] bg-[var(--bg-paper)] text-[var(--ink-primary)] hover:bg-[var(--bg-inset)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {t('nav.today', uiLocale)} →
            </a>
            <button
              type="button"
              disabled={signingOut}
              onclick={handleLogout}
              class="min-h-[44px] px-4 border border-[var(--rule-soft)] text-[var(--ink-secondary)] hover:border-[var(--signal-red)] hover:text-[var(--signal-red)] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
            >
              {signingOut ? t('auth.signingOut', uiLocale) : t('auth.logout', uiLocale)}
            </button>
          </div>
        </div>

      {:else}
        <!-- Mode Switcher (Sign In / Register when already set up) -->
        {#if !siteConfig.needsSetup}
          <div class="grid grid-cols-2 border-b border-[var(--ink-primary)]" role="tablist" aria-label={t('auth.login', uiLocale) + ' / ' + t('auth.register', uiLocale)}>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'login'}
              onclick={() => switchMode('login')}
              class="min-h-[42px] font-mono-tab text-[12px] uppercase tracking-[0.08em] border-r border-[var(--ink-primary)] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              class:bg-[var(--ink-primary)]={activeMode === 'login'}
              class:text-[var(--bg-paper)]={activeMode === 'login'}
              class:text-[var(--ink-secondary)]={activeMode !== 'login'}
              class:hover:bg-[var(--bg-inset)]={activeMode !== 'login'}
              class:hover:text-[var(--ink-primary)]={activeMode !== 'login'}
            >
              {t('auth.login', uiLocale)}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'register'}
              onclick={() => switchMode('register')}
              class="min-h-[42px] font-mono-tab text-[12px] uppercase tracking-[0.08em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              class:bg-[var(--ink-primary)]={activeMode === 'register'}
              class:text-[var(--bg-paper)]={activeMode === 'register'}
              class:text-[var(--ink-secondary)]={activeMode !== 'register'}
              class:hover:bg-[var(--bg-inset)]={activeMode !== 'register'}
              class:hover:text-[var(--ink-primary)]={activeMode !== 'register'}
            >
              {t('auth.register', uiLocale)}
            </button>
          </div>
        {/if}

        <div class="px-6 py-6">
          {#if signedOut}
            <div role="status" class="mb-4 border border-[var(--ink-primary)] bg-[var(--bg-inset)] px-3.5 py-2.5 text-[13px] text-[var(--ink-primary)]">
              {local('已退出登录。', 'Signed out.', 'ログアウトしました。', 'Déconnexion réussie.', 'Sesión cerrada.', 'Abgemeldet.')}
            </div>
          {/if}

          {#if errorMessage}
            <div role="alert" class="mb-4 border border-[var(--signal-red)] bg-[var(--bg-focus)] text-[var(--signal-red)] px-3.5 py-2.5 text-[13px]">
              {errorMessage}
            </div>
          {/if}

          {#if activeMode === 'setup'}
            <form onsubmit={handleSetupSubmit} class="space-y-4">
              <fieldset class="space-y-3">
                <legend class="setup-step">01 · {local('语言组合', 'Language Pair', '言語の組み合わせ', 'Langues', 'Par de idiomas', 'Sprachpaar')}</legend>
                <div>
                  <label for="setup-target-lang" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('studio.targetLang', uiLocale)}
                  </label>
                  <select
                    id="setup-target-lang"
                    name="defaultTargetLang"
                    value={setupTargetLang}
                    onchange={(e) => changeSetupTarget(e.currentTarget.value)}
                    class="auth-field w-full min-h-[42px] pl-3 pr-9 text-[16px] md:text-[14px]"
                  >
                    {#each profiles as profile (profile.code)}
                      <option value={profile.code}>
                        {languageLabel(profile, uiLocale)}
                      </option>
                    {/each}
                  </select>
                </div>

                <div>
                  <label for="setup-native-lang" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('studio.nativeLang', uiLocale)}
                  </label>
                  <input
                    id="setup-native-lang"
                    name="defaultNativeLang"
                    type="text"
                    value={setupNativeLang}
                    oninput={(e) => changeSetupNative(e.currentTarget.value)}
                    placeholder="zh-CN"
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                  <div class="flex flex-wrap gap-1.5 mt-2">
                    {#each NATIVE_LANG_PRESETS as code}
                      <button
                        type="button"
                        onclick={() => changeSetupNative(code)}
                        aria-pressed={setupNativeLang === code}
                        class="font-mono-tab text-[12px] min-h-[36px] px-2 transition-colors duration-[var(--motion-mechanical)] ease-linear"
                        class:bg-[var(--ink-primary)]={setupNativeLang === code}
                        class:text-[var(--bg-paper)]={setupNativeLang === code}
                        class:text-[var(--ink-secondary)]={setupNativeLang !== code}
                      >
                        {code}
                      </button>
                    {/each}
                  </div>
                </div>
              </fieldset>

              <fieldset class="space-y-3">
                <legend class="setup-step">02 · {local('刊物信息', 'Publication Identity', '刊行物の情報', 'Identité de la publication', 'Identidad de la publicación', 'Angaben zur Publikation')}</legend>
                <div>
                  <label for="setup-site-title" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('studio.siteTitle', uiLocale)}
                  </label>
                  <input
                    id="setup-site-title"
                    name="siteTitle"
                    type="text"
                    value={setupSiteTitle}
                    oninput={(e) => setupTitleDraft = e.currentTarget.value}
                    placeholder={setupPublication.defaultTitle}
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                </div>
                <div>
                  <label for="setup-subtitle" class="block text-[12px] text-[var(--ink-secondary)] mb-1.5">
                    {t('studio.siteSubtitle', uiLocale)} · {local('自动跟随学习语言', 'Follows the target language', '学習言語に連動', 'Selon la langue étudiée', 'Según el idioma de estudio', 'Folgt der Lernsprache')}
                  </label>
                  <output
                    id="setup-subtitle"
                    lang={setupTargetLang}
                    class="inline-block border border-[var(--rule-soft)] bg-[var(--bg-inset)] px-3 py-1.5 text-[13px] font-semibold tracking-wide"
                  >{setupPublication.subtitle}</output>
                </div>
                {#if hasStarterExample}
                  <label for="setup-seed-examples" class="flex items-start gap-2.5 pt-1 text-[13px] cursor-pointer">
                    <input id="setup-seed-examples" name="seedExamples" type="checkbox" bind:checked={setupSeedExamples} class="mt-0.5 accent-[var(--ink-primary)]" />
                    <span>
                      <span class="block font-medium text-[var(--ink-primary)]">{t('auth.seedExamples', uiLocale)}</span>
                      <span class="block text-[12px] text-[var(--ink-secondary)] mt-0.5">{t('auth.seedExamplesHint', uiLocale)}</span>
                    </span>
                  </label>
                {/if}
              </fieldset>

              <fieldset class="space-y-3">
                <legend class="setup-step">03 · {local('站长账号与令牌', 'Owner Account & Token', '管理者アカウントとトークン', 'Compte propriétaire et jeton', 'Cuenta de propietario y token', 'Inhaberkonto und Token')}</legend>
                <div>
                  <label for="setup-token" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('auth.setupToken', uiLocale)} *
                  </label>
                  <input
                    id="setup-token"
                    name="setupToken"
                    type="password"
                    required
                    autocomplete="off"
                    aria-describedby="setup-token-help"
                    bind:value={setupToken}
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                  <p id="setup-token-help" class="mt-1.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                    <span class="block">{local('本地', 'Local', 'ローカル', 'En local', 'Local', 'Lokal')} · <code>cat .local-*-data/.setup_token</code></span>
                    <span class="block">Docker · <code>docker compose exec -T lingualab cat /data/.setup_token</code></span>
                  </p>
                </div>
                <div>
                  <label for="setup-username" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('auth.username', uiLocale)} *
                  </label>
                  <input
                    id="setup-username"
                    name="username"
                    type="text"
                    required
                    autocomplete="username"
                    bind:value={setupUsername}
                    placeholder="admin"
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label for="setup-password" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                      {t('auth.password', uiLocale)} *
                    </label>
                    <input
                      id="setup-password"
                      name="password"
                      type="password"
                      required
                      minlength={8}
                      autocomplete="new-password"
                      bind:value={setupPassword}
                      placeholder={passwordHint}
                      class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                    />
                  </div>
                  <div>
                    <label for="setup-confirm" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                      {confirmLabel} *
                    </label>
                    <input
                      id="setup-confirm"
                      name="confirmPassword"
                      type="password"
                      required
                      minlength={8}
                      autocomplete="new-password"
                      bind:value={setupConfirmPassword}
                      placeholder={confirmHint}
                      class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                    />
                  </div>
                </div>
              </fieldset>

              <button
                type="submit"
                disabled={submitting}
                class="w-full min-h-[44px] mt-2 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] disabled:bg-[var(--ink-secondary)] font-mono-tab text-[12px] uppercase tracking-[0.1em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {submitting ? t('auth.creatingAccount', uiLocale) : t('auth.setup', uiLocale)}
              </button>
            </form>

          {:else if activeMode === 'login'}
            <form onsubmit={handleLoginSubmit} class="space-y-4">
              <div>
                <label for="login-username" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                  {t('auth.username', uiLocale)}
                </label>
                <input
                  id="login-username"
                  name="username"
                  type="text"
                  required
                  autocomplete="username"
                  bind:value={loginUsername}
                  placeholder={t('auth.username', uiLocale)}
                  class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                />
              </div>

              <div>
                <label for="login-password" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                  {t('auth.password', uiLocale)}
                </label>
                <input
                  id="login-password"
                  name="password"
                  type="password"
                  required
                  autocomplete="current-password"
                  bind:value={loginPassword}
                  placeholder={t('auth.password', uiLocale)}
                  class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                class="w-full min-h-[44px] mt-2 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] disabled:bg-[var(--ink-secondary)] font-mono-tab text-[12px] uppercase tracking-[0.1em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {submitting ? t('auth.signingIn', uiLocale) : t('auth.login', uiLocale)}
              </button>
            </form>

          {:else}
            <form onsubmit={handleRegisterSubmit} class="space-y-4">
              <div>
                <label for="reg-username" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                  {t('auth.username', uiLocale)} *
                </label>
                <input
                  id="reg-username"
                  name="username"
                  type="text"
                  required
                  autocomplete="username"
                  bind:value={regUsername}
                  placeholder={t('auth.username', uiLocale)}
                  class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                />
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label for="reg-password" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {t('auth.password', uiLocale)} *
                  </label>
                  <input
                    id="reg-password"
                    name="password"
                    type="password"
                    required
                    minlength={8}
                    autocomplete="new-password"
                    bind:value={regPassword}
                    placeholder={passwordHint}
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                </div>
                <div>
                  <label for="reg-confirm" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                    {confirmLabel} *
                  </label>
                  <input
                    id="reg-confirm"
                    name="confirmPassword"
                    type="password"
                    required
                    minlength={8}
                    autocomplete="new-password"
                    bind:value={regConfirmPassword}
                    placeholder={confirmHint}
                    class="auth-field w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                  />
                </div>
              </div>

              <div>
                <label for="reg-invite" class="block font-mono-tab text-[11px] uppercase tracking-[0.08em] text-[var(--ink-secondary)] mb-1.5">
                  {t('auth.inviteCode', uiLocale)}
                  {#if siteConfig.allowRegistration}
                    <span class="normal-case tracking-normal text-[var(--ink-secondary)]">
                      ({t('common.optional', uiLocale)})
                    </span>
                  {:else}
                    *
                  {/if}
                </label>
                <input
                  id="reg-invite"
                  name="inviteCode"
                  type="text"
                  required={!siteConfig.allowRegistration}
                  value={effectiveInvite}
                  oninput={(e) => {
                    invitePreFilled = true;
                    regInviteCode = e.currentTarget.value;
                  }}
                  placeholder={t('auth.inviteCode', uiLocale)}
                  class="auth-field font-mono-tab w-full min-h-[42px] px-3 text-[16px] md:text-[14px]"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                class="w-full min-h-[44px] mt-2 bg-[var(--ink-primary)] text-[var(--bg-paper)] hover:bg-[var(--signal-red)] disabled:bg-[var(--ink-secondary)] font-mono-tab text-[12px] uppercase tracking-[0.1em] transition-colors duration-[var(--motion-mechanical)] ease-linear"
              >
                {submitting ? t('auth.creatingAccount', uiLocale) : t('auth.register', uiLocale)}
              </button>
            </form>
          {/if}
        </div>
      {/if}

      <!-- Footer strip -->
      <div class="px-6 py-3 border-t border-[var(--rule-soft)] bg-[var(--bg-inset)] flex items-center justify-between text-[11px] font-mono-tab text-[var(--ink-secondary)]">
        <a href="/" class="hover:text-[var(--ink-primary)] hover:underline underline-offset-4 transition-colors duration-[var(--motion-mechanical)] ease-linear">
          ← {local('返回首页', 'Back to site', 'ホームに戻る', 'Retour au site', 'Volver al sitio', 'Zur Startseite')}
        </a>
        <span class="uppercase tracking-[0.08em]">
          {siteConfig.mode === 'selfhost' ? 'SELF-HOSTED' : siteConfig.mode.toUpperCase()}
        </span>
      </div>
    </section>
  </main>
</div>

<style>
  .login-shell :global(:focus-visible) {
    outline: 1px solid var(--ink-primary);
    outline-offset: 1px;
  }

  .setup-step {
    width: 100%;
    border-bottom: 1px solid var(--rule-soft);
    padding-bottom: 6px;
    font-size: 14px;
    font-weight: 600;
  }

  #setup-token-help code {
    overflow-wrap: anywhere;
  }

  .auth-field {
    background-color: var(--bg-focus);
    border: 1px solid var(--rule-soft);
    color: var(--ink-primary);
    transition: border-color var(--motion-mechanical) var(--ease-mechanical);
  }

  select.auth-field {
    padding-right: 34px;
    background-position: right 12px center;
  }

  select.auth-field:dir(rtl) {
    padding-left: 34px;
    padding-right: 11px;
    background-position: left 12px center;
  }

  .auth-field:focus {
    outline: none;
    border-color: var(--ink-primary);
  }
</style>
