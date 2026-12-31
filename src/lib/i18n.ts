import type { SiteConfig, UiLocale } from './types';

export const UI_LOCALES: ReadonlyArray<{ code: UiLocale; shortLabel: string; nativeName: string; htmlLang: string }> = [
  { code: 'zh', shortLabel: '中文', nativeName: '中文', htmlLang: 'zh-CN' },
  { code: 'en', shortLabel: 'EN', nativeName: 'English', htmlLang: 'en' },
  { code: 'ja', shortLabel: '日本語', nativeName: '日本語', htmlLang: 'ja' },
  { code: 'fr', shortLabel: 'FR', nativeName: 'Français', htmlLang: 'fr' },
  { code: 'es', shortLabel: 'ES', nativeName: 'Español', htmlLang: 'es' },
  { code: 'de', shortLabel: 'DE', nativeName: 'Deutsch', htmlLang: 'de' },
];

export const NATIVE_LANG_PRESETS = [
  ...UI_LOCALES.map(({ htmlLang: code, nativeName }) => ({ code, nativeName })),
  { code: 'ko', nativeName: '한국어' },
];

export function isUiLocale(value: string | null | undefined): value is UiLocale {
  return UI_LOCALES.some(({ code }) => code === value);
}

export function resolveUiLocaleFromLang(lang: string | null | undefined): UiLocale | null {
  const normalized = lang?.trim().toLowerCase().split(/[-_]/)[0];
  return UI_LOCALES.find(({ code }) => normalized === code)?.code ?? null;
}

export function uiHtmlLang(locale: UiLocale): string {
  return UI_LOCALES.find(({ code }) => code === locale)?.htmlLang ?? 'en';
}

export function languageLabel(profile: { code: string; name: string; nativeName: string }, locale: UiLocale): string {
  const name = profile.nativeName || profile.name;
  try {
    const translated = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }).of(profile.code);
    if (translated && translated.localeCompare(name, locale, { sensitivity: 'base' })) return translated + ' · ' + name;
  } catch {
    // A custom profile may use a code unknown to Intl.
  }
  return name;
}

let initialDocumentLang: string | undefined;

function applyDocumentLang(lang: string): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  initialDocumentLang ??= document.documentElement.lang;
  document.documentElement.lang = lang;
}

const STORAGE_KEY = 'lingualab:ui-locale';
const subscribers = new Set<(locale: UiLocale) => void>();
let defaultLocale: UiLocale = 'zh';
let preference: UiLocale | undefined;
let mode: SiteConfig['mode'] | undefined;

function readPreference(): UiLocale | undefined {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (isUiLocale(saved)) return saved;
  } catch {
    // Storage may be disabled by the browser.
  }
}

export function getUiLocale(): UiLocale {
  if (mode === 'moengine') return 'zh';
  preference ??= readPreference();
  return preference ?? defaultLocale;
}

function notify(previous: UiLocale): void {
  const locale = getUiLocale();
  if (!mode || mode === 'selfhost') {
    applyDocumentLang(uiHtmlLang(locale));
  } else if (initialDocumentLang !== undefined) {
    // Leave the original Deutsch Lab page language intact across backend changes.
    applyDocumentLang(initialDocumentLang);
    initialDocumentLang = undefined;
  }
  if (previous !== locale) for (const fn of subscribers) fn(locale);
}

/** Apply the site's default without overwriting an explicit user choice. */
export function configureUiLocale(site: Pick<SiteConfig, 'mode' | 'defaultNativeLang'>): void {
  const previous = getUiLocale();
  mode = site.mode;
  defaultLocale = resolveUiLocaleFromLang(site.defaultNativeLang)
    ?? resolveUiLocaleFromLang(globalThis.navigator?.language)
    ?? 'en';
  notify(previous);
}

// Selecting an explanation language must not replace a manually selected interface.
export function followNativeLocale(locale: UiLocale): void {
  if (mode === 'moengine') return;
  const previous = getUiLocale();
  defaultLocale = locale;
  notify(previous);
}

export function setUiLocale(locale: UiLocale): void {
  if (mode === 'moengine' || !isUiLocale(locale)) return;
  const previous = getUiLocale();
  preference = locale;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, locale);
  } catch {
    // Keep the selection for this session.
  }
  notify(previous);
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (mode === 'moengine' || (event.key !== STORAGE_KEY && event.key !== null)) return;
    const previous = preference ?? defaultLocale;
    preference = readPreference();
    notify(previous);
  });
}

export function subscribeUiLocale(fn: (locale: UiLocale) => void): () => void {
  subscribers.add(fn);
  fn(getUiLocale());
  return () => { subscribers.delete(fn); };
}

// Keep every message in the same order, with English as the fallback.
type Message = [zh: string, en: string, ja: string, fr: string, es: string, de: string];
const localeIndex: Record<UiLocale, number> = { zh: 0, en: 1, ja: 2, fr: 3, es: 4, de: 5 };

const messages = {
  'nav.today': ['今日', 'Today', '今日', 'Aujourd’hui', 'Hoy', 'Heute'],
  'nav.reading': ['阅读', 'Reading', '読解', 'Lecture', 'Lectura', 'Lesen'],
  'nav.listening': ['听力', 'Listening', 'リスニング', 'Écoute', 'Escucha', 'Hören'],
  'nav.vocab': ['词汇', 'Vocabulary', '単語帳', 'Lexique', 'Vocabulario', 'Wortschatz'],
  'nav.vocabulary': ['词汇', 'Vocabulary', '単語帳', 'Lexique', 'Vocabulario', 'Wortschatz'],
  'nav.grammar': ['语法', 'Grammar', '文法', 'Grammaire', 'Gramática', 'Grammatik'],
  'nav.archive': ['归档', 'Archive', 'アーカイブ', 'Archives', 'Archivo', 'Archiv'],
  'nav.studio': ['工作室', 'Studio', '管理', 'Studio', 'Estudio', 'Studio'],
  'nav.primary': ['主导航', 'Primary Navigation', 'メインナビゲーション', 'Navigation principale', 'Navegación principal', 'Hauptnavigation'],
  'nav.mobile': ['移动导航', 'Mobile Navigation', 'モバイルナビゲーション', 'Navigation mobile', 'Navegación móvil', 'Mobile Navigation'],

  'common.loading': ['加载中…', 'Loading…', '読み込み中…', 'Chargement…', 'Cargando…', 'Wird geladen…'],
  'common.allLanguages': ['全部语言', 'All languages', 'すべての言語', 'Toutes les langues', 'Todos los idiomas', 'Alle Sprachen'],
  'common.uiLanguage': ['界面语言', 'Interface language', '表示言語', 'Langue de l’interface', 'Idioma de la interfaz', 'Oberflächensprache'],
  'common.search': ['搜索', 'Search', '検索', 'Rechercher', 'Buscar', 'Suchen'],
  'common.save': ['保存', 'Save', '保存', 'Enregistrer', 'Guardar', 'Speichern'],
  'common.cancel': ['取消', 'Cancel', 'キャンセル', 'Annuler', 'Cancelar', 'Abbrechen'],
  'common.delete': ['删除', 'Delete', '削除', 'Supprimer', 'Eliminar', 'Löschen'],
  'common.retry': ['重试', 'Retry', '再試行', 'Réessayer', 'Reintentar', 'Erneut versuchen'],
  'common.close': ['关闭', 'Close', '閉じる', 'Fermer', 'Cerrar', 'Schließen'],
  'common.next': ['下一项', 'Next', '次へ', 'Suivant', 'Siguiente', 'Weiter'],
  'common.previous': ['上一项', 'Previous', '前へ', 'Précédent', 'Anterior', 'Zurück'],
  'common.all': ['全部', 'All', 'すべて', 'Tout', 'Todo', 'Alle'],
  'common.languageFilter': ['语言筛选', 'Language filter', '言語で絞り込む', 'Filtrer par langue', 'Filtrar por idioma', 'Nach Sprache filtern'],
  'common.back': ['返回', 'Back', '戻る', 'Retour', 'Volver', 'Zurück'],
  'common.done': ['完成', 'Done', '完了', 'Terminé', 'Listo', 'Fertig'],
  'common.reset': ['重置', 'Reset', 'リセット', 'Réinitialiser', 'Restablecer', 'Zurücksetzen'],
  'common.clear': ['清空', 'Clear', 'クリア', 'Effacer', 'Borrar', 'Leeren'],
  'common.edit': ['编辑', 'Edit', '編集', 'Modifier', 'Editar', 'Bearbeiten'],
  'common.confirm': ['确认', 'Confirm', '確認', 'Confirmer', 'Confirmar', 'Bestätigen'],
  'common.refresh': ['刷新', 'Refresh', '更新', 'Actualiser', 'Actualizar', 'Aktualisieren'],
  'common.more': ['更多', 'More', 'もっと見る', 'Voir plus', 'Ver más', 'Mehr'],
  'common.filter': ['筛选', 'Filter', '絞り込み', 'Filtrer', 'Filtrar', 'Filtern'],
  'common.sort': ['排序', 'Sort', '並べ替え', 'Trier', 'Ordenar', 'Sortieren'],
  'common.status': ['状态', 'Status', '状態', 'État', 'Estado', 'Status'],
  'common.progress': ['进度', 'Progress', '進捗', 'Progression', 'Progreso', 'Fortschritt'],
  'common.error': [
    '出错了',
    'Something went wrong',
    'エラーが発生しました',
    'Une erreur est survenue',
    'Se ha producido un error',
    'Ein Fehler ist aufgetreten',
  ],
  'common.loadError': [
    '加载失败',
    'Could not load content',
    '読み込めませんでした',
    'Chargement impossible',
    'No se pudo cargar el contenido',
    'Laden fehlgeschlagen',
  ],
  'common.saving': ['保存中…', 'Saving…', '保存中…', 'Enregistrement…', 'Guardando…', 'Wird gespeichert…'],
  'common.saved': ['已保存', 'Saved', '保存済み', 'Enregistré', 'Guardado', 'Gespeichert'],
  'common.optional': ['选填', 'Optional', '任意', 'Facultatif', 'Opcional', 'Optional'],
  'common.example': ['示例', 'Example', 'サンプル', 'Exemple', 'Ejemplo', 'Beispiel'],
  'common.source': ['来源', 'Source', '出典', 'Source', 'Fuente', 'Quelle'],
  'common.date': ['日期', 'Date', '日付', 'Date', 'Fecha', 'Datum'],
  'common.correct': ['正确', 'Correct', '正解', 'Correct', 'Correcto', 'Richtig'],
  'common.incorrect': ['错误', 'Incorrect', '不正解', 'Incorrect', 'Incorrecto', 'Falsch'],
  'common.shortcuts': ['快捷键', 'Keyboard shortcuts', 'キーボードショートカット', 'Raccourcis clavier', 'Atajos de teclado', 'Tastenkürzel'],
  'common.furigana': ['振假名', 'Furigana', 'ふりがな', 'Furigana', 'Furigana', 'Furigana'],
  'common.dictionaries': ['外部词典', 'Dictionaries', '外部辞書', 'Dictionnaires', 'Diccionarios', 'Wörterbücher'],

  'today.featured': ['今日头条', 'Featured lessons', '今日のおすすめ', 'Cours à la une', 'Lecciones destacadas', 'Empfohlene Lektionen'],
  'today.startReading': ['进入精读', 'Start reading', '精読を始める', 'Lire', 'Empezar a leer', 'Lesen starten'],
  'today.startListening': ['进入精听', 'Start listening', '精聴を始める', 'Écouter', 'Empezar a escuchar', 'Hören starten'],
  'today.tryDictation': [
    '先听一句，写下听到的词，再核对原文。', 'Listen to one sentence, write what you hear, then check the transcript.',
    '一文ずつ聞き取り、聞こえた言葉を書いてから原文と比べましょう。', 'Écoutez une phrase, écrivez ce que vous entendez, puis comparez avec le texte.',
    'Escucha una frase, escribe lo que oyes y compara tu respuesta con el texto.', 'Hör dir einen Satz an, schreib mit und vergleiche mit dem Original.',
  ],
  'today.issueDate': ['出版日期', 'Issue date', '発行日', 'Date de parution', 'Fecha de publicación', 'Erscheinungsdatum'],
  'today.resume': ['续听', 'Resume', '続きを聴く', 'Reprendre', 'Continuar', 'Fortsetzen'],
  'today.reviewAndArchive': ['复习与归档', 'Review and archive', '復習とアーカイブ', 'Révision et archives', 'Repaso y archivo', 'Wiederholung und Archiv'],
  'today.reviewCounts': [
    '{due} 个到期，{new} 个新词',
    '{due} due, {new} new',
    '復習 {due} 語、新規 {new} 語',
    'À réviser · {due} / Nouveaux mots · {new}',
    'Por repasar · {due} / Palabras nuevas · {new}',
    '{due} fällig, {new} neu',
  ],
  'today.noReviews': ['今日无到期复习词条', 'No words due today', '今日の復習はありません', 'Aucun mot à réviser aujourd’hui', 'Hoy no hay palabras pendientes', 'Heute sind keine Wörter fällig'],
  'today.startReview': ['开始今日复习', 'Start review', '今日の復習を開始', 'Commencer la révision', 'Empezar el repaso', 'Wiederholung starten'],

  'reading.title': ['阅读', 'Reading', '読解', 'Lecture', 'Lectura', 'Lesen'],
  'reading.translation': ['译文', 'Translation', '訳文', 'Traduction', 'Traducción', 'Übersetzung'],
  'reading.words': ['{count} 词', 'Words · {count}', '{count}語', 'Mots · {count}', 'Palabras · {count}', 'Wörter · {count}'],
  'reading.source': ['原文链接', 'View source', '出典を見る', 'Voir la source', 'Ver fuente', 'Zur Quelle'],
  'reading.complete': ['标记为已读', 'Mark as read', '既読にする', 'Marquer comme lu', 'Marcar como leído', 'Als gelesen markieren'],
  'reading.markUnread': ['标记为未读', 'Mark as unread', '未読にする', 'Marquer comme non lu', 'Marcar como no leído', 'Als ungelesen markieren'],
  'reading.read': ['已读', 'Read', '既読', 'Lu', 'Leído', 'Gelesen'],
  'reading.unread': ['未读', 'Unread', '未読', 'Non lu', 'Sin leer', 'Ungelesen'],
  'reading.original': ['原文', 'Original text', '原文', 'Texte original', 'Texto original', 'Originaltext'],
  'reading.showTranslation': ['显示译文', 'Show translation', '訳文を表示', 'Afficher la traduction', 'Mostrar traducción', 'Übersetzung anzeigen'],
  'reading.hideTranslation': ['隐藏译文', 'Hide translation', '訳文を隠す', 'Masquer la traduction', 'Ocultar traducción', 'Übersetzung ausblenden'],
  'reading.peek': [
    '按住查看译文',
    'Hold to peek at the translation',
    '長押しで訳文を表示',
    'Maintenir pour voir la traduction',
    'Mantén pulsado para ver la traducción',
    'Gedrückt halten für die Übersetzung',
  ],
  'reading.focus': ['专注纯读', 'Focus mode', '集中モード', 'Lecture sans distraction', 'Modo de concentración', 'Fokusmodus'],
  'reading.exitFocus': [
    '退出专注纯读',
    'Exit focus mode',
    '集中モードを終了',
    'Quitter la lecture sans distraction',
    'Salir del modo de concentración',
    'Fokusmodus verlassen',
  ],
  'reading.vocabulary': ['重点词汇', 'Key vocabulary', '重要単語', 'Lexique essentiel', 'Vocabulario clave', 'Schlüsselwörter'],
  'reading.grammar': ['语法要点', 'Grammar notes', '文法ポイント', 'Notes de grammaire', 'Notas gramaticales', 'Grammatikhinweise'],
  'reading.previous': ['上一篇', 'Previous article', '前の記事', 'Article précédent', 'Artículo anterior', 'Voriger Artikel'],
  'reading.next': ['下一篇', 'Next article', '次の記事', 'Article suivant', 'Artículo siguiente', 'Nächster Artikel'],

  'listening.title': ['听力', 'Listening', 'リスニング', 'Écoute', 'Escucha', 'Hören'],
  'listening.play': ['播放', 'Play', '再生', 'Lire', 'Reproducir', 'Abspielen'],
  'listening.pause': ['暂停', 'Pause', '一時停止', 'Pause', 'Pausar', 'Pause'],
  'listening.replay': ['重播', 'Replay', 'もう一度再生', 'Réécouter', 'Volver a escuchar', 'Erneut abspielen'],
  'listening.segment': [
    '第 {index} 段，共 {total} 段',
    'Segment {index} of {total}',
    '全{total}区間の{index}番目',
    'Extrait {index} sur {total}',
    'Fragmento {index} de {total}',
    'Abschnitt {index} von {total}',
  ],
  'listening.dictation': ['听写', 'Dictation', '書き取り', 'Dictée', 'Dictado', 'Diktat'],
  'listening.transcript': ['原文', 'Transcript', 'スクリプト', 'Transcription', 'Transcripción', 'Transkript'],
  'listening.check': ['核对', 'Check answer', '答え合わせ', 'Vérifier la réponse', 'Comprobar respuesta', 'Antwort prüfen'],
  'listening.listen': ['精听', 'Listen', '精聴', 'Écoute', 'Escucha', 'Hören'],
  'listening.shadow': ['跟读', 'Shadow', 'シャドーイング', 'Répétition', 'Repetición', 'Nachsprechen'],
  'listening.retell': ['复述', 'Retell', '要約', 'Résumé', 'Resumen', 'Nacherzählen'],
  'listening.loop': ['单句循环', 'Loop segment', '区間リピート', 'Répéter l’extrait', 'Repetir fragmento', 'Abschnitt wiederholen'],
  'listening.speed': ['播放速度', 'Playback speed', '再生速度', 'Vitesse de lecture', 'Velocidad de reproducción', 'Wiedergabegeschwindigkeit'],
  'listening.previous': ['上一句', 'Previous segment', '前の区間', 'Extrait précédent', 'Fragmento anterior', 'Voriger Abschnitt'],
  'listening.next': ['下一句', 'Next segment', '次の区間', 'Extrait suivant', 'Fragmento siguiente', 'Nächster Abschnitt'],
  'listening.star': ['收藏当前句', 'Save segment', '区間を保存', 'Enregistrer l’extrait', 'Guardar fragmento', 'Abschnitt speichern'],
  'listening.unstar': ['取消收藏', 'Remove saved segment', '保存を解除', 'Retirer des favoris', 'Quitar de favoritos', 'Aus Favoriten entfernen'],
  'listening.starred': ['已收藏', 'Saved segments', '保存した区間', 'Extraits favoris', 'Fragmentos guardados', 'Gespeicherte Abschnitte'],
  'listening.analysis': ['解析', 'Analysis', '解説', 'Analyse', 'Análisis', 'Analyse'],
  'listening.peek': [
    '按住查看原文',
    'Hold to reveal the transcript',
    '長押しで原文を表示',
    'Maintenir pour lire la transcription',
    'Mantén pulsado para ver la transcripción',
    'Gedrückt halten für das Transkript',
  ],
  'listening.placeholder': [
    '输入你听到的内容',
    'Type what you hear',
    '聞こえた内容を入力',
    'Saisissez ce que vous entendez',
    'Escribe lo que oyes',
    'Gib ein, was du hörst',
  ],
  'listening.accuracy': ['正确率', 'Accuracy', '正答率', 'Précision', 'Precisión', 'Trefferquote'],
  'listening.answer': ['你的答案', 'Your answer', 'あなたの解答', 'Votre réponse', 'Tu respuesta', 'Deine Antwort'],
  'listening.checkedThisSession': ['本轮已查看', 'Viewed this session', '今回確認した解答', 'Vues cette session', 'Vistas en esta sesión', 'In dieser Runde angesehen'],
  'listening.solution': ['参考答案', 'Model answer', '解答例', 'Réponse type', 'Respuesta modelo', 'Musterlösung'],
  'listening.showAnswer': ['显示答案', 'Show answer', '答えを表示', 'Afficher la réponse', 'Mostrar respuesta', 'Antwort anzeigen'],
  'listening.complete': ['完成精听', 'Finish listening', 'リスニングを完了', 'Terminer l’écoute', 'Finalizar la escucha', 'Hörübung abschließen'],
  'listening.playbackError': [
    '无法播放，请重试',
    'Playback failed. Try again.',
    '再生できません。もう一度お試しください。',
    'Lecture impossible. Réessayez.',
    'No se pudo reproducir. Inténtalo de nuevo.',
    'Wiedergabe fehlgeschlagen. Bitte erneut versuchen.',
  ],

  'vocab.title': ['词汇', 'Vocabulary', '単語帳', 'Lexique', 'Vocabulario', 'Wortschatz'],
  'vocab.add': ['加入生词本', 'Save word', '単語帳に追加', 'Enregistrer le mot', 'Guardar palabra', 'Wort speichern'],
  'vocab.review': ['复习', 'Review', '復習', 'Réviser', 'Repasar', 'Wiederholen'],
  'vocab.due': [
    '待复习 {count} 词',
    'Due for review · {count}',
    '復習する単語 · {count}語',
    'À réviser · {count}',
    'Por repasar · {count}',
    'Zur Wiederholung · {count}',
  ],
  'vocab.meaning': ['释义', 'Meaning', '意味', 'Sens', 'Significado', 'Bedeutung'],
  'vocab.collocations': ['搭配', 'Collocations', 'コロケーション', 'Collocations', 'Colocaciones', 'Kollokationen'],
  'vocab.note': ['笔记', 'Note', 'メモ', 'Note', 'Nota', 'Notiz'],
  'vocab.search': ['搜索词库', 'Search vocabulary', '単語帳を検索', 'Rechercher dans le lexique', 'Buscar en el vocabulario', 'Wortschatz durchsuchen'],
  'vocab.saved': ['已加入词库', 'Word saved', '追加済み', 'Mot enregistré', 'Palabra guardada', 'Wort gespeichert'],
  'vocab.remove': ['移出生词本', 'Remove word', '単語を削除', 'Retirer le mot', 'Quitar palabra', 'Wort entfernen'],
  'vocab.reading': ['读音', 'Reading', '読み方', 'Lecture', 'Lectura', 'Lesung'],
  'vocab.pos': ['词性', 'Part of speech', '品詞', 'Nature du mot', 'Categoría gramatical', 'Wortart'],
  'vocab.morphology': ['词形变化', 'Word forms', '語形変化', 'Formes du mot', 'Formas de la palabra', 'Wortformen'],
  'vocab.examples': ['例句', 'Examples', '例文', 'Exemples', 'Ejemplos', 'Beispiele'],
  'vocab.context': ['原句语境', 'Context', '文脈', 'Contexte', 'Contexto', 'Kontext'],
  'vocab.showContext': ['显示原句', 'Show context', '例文を表示', 'Afficher le contexte', 'Mostrar contexto', 'Kontext anzeigen'],
  'vocab.showAnswer': ['显示答案', 'Show answer', '答えを表示', 'Afficher la réponse', 'Mostrar respuesta', 'Antwort anzeigen'],
  'vocab.flip': ['翻面', 'Flip card', 'カードをめくる', 'Retourner la carte', 'Dar la vuelta', 'Karte umdrehen'],
  'vocab.startReview': ['开始复习', 'Start review', '復習を開始', 'Commencer la révision', 'Empezar el repaso', 'Wiederholung starten'],
  'vocab.endReview': ['结束复习', 'End review', '復習を終了', 'Terminer la révision', 'Terminar el repaso', 'Wiederholung beenden'],
  'vocab.reviewComplete': ['复习完成', 'Review complete', '復習完了', 'Révision terminée', 'Repaso completado', 'Wiederholung abgeschlossen'],
  'vocab.nextReview': ['下次复习', 'Next review', '次の復習', 'Prochaine révision', 'Próximo repaso', 'Nächste Wiederholung'],
  'vocab.new': ['新词', 'New', '新規', 'Nouveau', 'Nuevo', 'Neu'],
  'vocab.dueNow': ['待复习', 'Due', '要復習', 'À réviser', 'Pendiente', 'Fällig'],
  'vocab.learning': ['学习中', 'Learning', '学習中', 'En cours', 'En aprendizaje', 'In Arbeit'],
  'vocab.mastered': ['已掌握', 'Mastered', '習得済み', 'Acquis', 'Dominado', 'Beherrscht'],
  'vocab.exportAnki': [
    '导出 Anki TSV',
    'Export Anki TSV',
    'Anki 用 TSV を書き出す',
    'Exporter en TSV pour Anki',
    'Exportar TSV para Anki',
    'TSV für Anki exportieren',
  ],
  'vocab.exported': [
    '已导出 {count} 个单词',
    'Words exported · {count}',
    '{count} 語を書き出しました',
    'Mots exportés · {count}',
    'Palabras exportadas · {count}',
    'Exportierte Wörter · {count}',
  ],
  'vocab.exportError': [
    '词库导出失败',
    'Vocabulary export failed',
    '単語帳の書き出しに失敗しました',
    'Échec de l’export du lexique',
    'Error al exportar el vocabulario',
    'Export des Wortschatzes fehlgeschlagen',
  ],

  'grammar.title': ['语法', 'Grammar', '文法', 'Grammaire', 'Gramática', 'Grammatik'],
  'grammar.rules': ['语法规则', 'Grammar rules', '文法規則', 'Règles de grammaire', 'Reglas gramaticales', 'Grammatikregeln'],
  'grammar.examples': ['例句', 'Examples', '例文', 'Exemples', 'Ejemplos', 'Beispiele'],
  'grammar.drills': ['填空练习', 'Cloze exercises', '穴埋め練習', 'Exercices à trous', 'Ejercicios de huecos', 'Lückentexte'],
  'grammar.pitfalls': ['易错点', 'Common mistakes', 'よくある間違い', 'Erreurs fréquentes', 'Errores frecuentes', 'Häufige Fehler'],
  'grammar.mastered': ['已掌握', 'Mastered', '習得済み', 'Acquis', 'Dominado', 'Beherrscht'],
  'grammar.search': ['搜索语法', 'Search grammar', '文法を検索', 'Rechercher une règle', 'Buscar reglas', 'Grammatik durchsuchen'],
  'grammar.category': ['分类', 'Category', '分類', 'Catégorie', 'Categoría', 'Kategorie'],
  'grammar.mastery': ['掌握程度', 'Mastery', '習熟度', 'Maîtrise', 'Dominio', 'Lernstand'],
  'grammar.unmastered': ['未掌握', 'Not mastered', '未習得', 'Non acquis', 'Sin dominar', 'Noch nicht beherrscht'],
  'grammar.watch': ['易错关注', 'Watch list', '要注意', 'À surveiller', 'En observación', 'Beobachten'],
  'grammar.formula': ['结构', 'Structure', '構文', 'Structure', 'Estructura', 'Struktur'],
  'grammar.points': ['要点', 'Key points', 'ポイント', 'Points clés', 'Puntos clave', 'Kernpunkte'],
  'grammar.practice': ['开始练习', 'Start practice', '練習を開始', 'Commencer les exercices', 'Empezar a practicar', 'Übung starten'],
  'grammar.hint': ['提示', 'Hint', 'ヒント', 'Indice', 'Pista', 'Hinweis'],
  'grammar.check': ['核对答案', 'Check answer', '答え合わせ', 'Vérifier la réponse', 'Comprobar respuesta', 'Antwort prüfen'],
  'grammar.next': ['下一题', 'Next exercise', '次の問題', 'Exercice suivant', 'Siguiente ejercicio', 'Nächste Übung'],
  'grammar.retry': ['重新练习', 'Practice again', 'もう一度練習', 'Recommencer', 'Volver a practicar', 'Erneut üben'],
  'grammar.mistakes': ['听写错句', 'Dictation mistakes', '書き取りの間違い', 'Erreurs de dictée', 'Errores de dictado', 'Diktatfehler'],

  'archive.title': ['归档', 'Archive', 'アーカイブ', 'Archives', 'Archivo', 'Archiv'],
  'archive.search': ['搜索课程', 'Search lessons', '教材を検索', 'Rechercher un cours', 'Buscar lecciones', 'Lektionen suchen'],
  'archive.all': ['全部课程', 'All lessons', 'すべての教材', 'Tous les cours', 'Todas las lecciones', 'Alle Lektionen'],
  'archive.latest': ['最新优先', 'Newest first', '新しい順', 'Plus récents d’abord', 'Más recientes primero', 'Neueste zuerst'],
  'archive.oldest': ['最早优先', 'Oldest first', '古い順', 'Plus anciens d’abord', 'Más antiguos primero', 'Älteste zuerst'],
  'archive.source': ['按来源筛选', 'Filter by source', '出典で絞り込む', 'Filtrer par source', 'Filtrar por fuente', 'Nach Quelle filtern'],
  'archive.type': ['课程类型', 'Lesson type', '教材の種類', 'Type de cours', 'Tipo de lección', 'Lektionstyp'],
  'archive.completed': ['已完成', 'Completed', '完了', 'Terminé', 'Completado', 'Abgeschlossen'],
  'archive.inProgress': ['进行中', 'In progress', '学習中', 'En cours', 'En curso', 'In Bearbeitung'],
  'archive.notStarted': ['未开始', 'Not started', '未着手', 'Non commencé', 'Sin empezar', 'Nicht begonnen'],
  'archive.count': ['共 {count} 课', 'Lessons · {count}', '教材 · {count} 件', 'Cours · {count}', 'Lecciones · {count}', 'Lektionen · {count}'],

  'auth.login': ['登录', 'Sign in', 'ログイン', 'Se connecter', 'Iniciar sesión', 'Anmelden'],
  'auth.logout': ['退出登录', 'Sign out', 'ログアウト', 'Se déconnecter', 'Cerrar sesión', 'Abmelden'],
  'auth.register': ['注册', 'Register', '新規登録', 'S’inscrire', 'Registrarse', 'Registrieren'],
  'auth.setup': [
    '创建站长账号',
    'Create owner account',
    '管理者アカウントを作成',
    'Créer le compte propriétaire',
    'Crear cuenta de propietario',
    'Inhaberkonto erstellen',
  ],
  'auth.username': ['用户名', 'Username', 'ユーザー名', 'Nom d’utilisateur', 'Nombre de usuario', 'Benutzername'],
  'auth.password': ['密码', 'Password', 'パスワード', 'Mot de passe', 'Contraseña', 'Passwort'],
  'auth.inviteCode': ['邀请码', 'Invite code', '招待コード', 'Code d’invitation', 'Código de invitación', 'Einladungscode'],
  'auth.guest': ['访客', 'Guest', 'ゲスト', 'Invité', 'Invitado', 'Gast'],
  'auth.required': ['请先登录', 'Please sign in', 'ログインしてください', 'Veuillez vous connecter', 'Inicia sesión', 'Bitte anmelden'],
  'auth.logoutShort': ['退出', 'OUT', 'ログアウト', 'Quitter', 'Salir', 'Abmelden'],
  'auth.setupToken': ['初始化令牌', 'Setup token', '初期設定トークン', 'Jeton de configuration', 'Token de configuración', 'Einrichtungstoken'],
  'auth.seedExamples': [
    '自动添加示例课程',
    'Add example lessons automatically',
    'サンプル教材を自動で追加',
    'Ajouter automatiquement des exemples de cours',
    'Añadir lecciones de ejemplo automáticamente',
    'Beispiellektionen automatisch hinzufügen',
  ],
  'auth.seedExamplesHint': [
    '为所选学习语言添加示例，可在管理页清除。',
    'Add examples for the selected language. You can remove them in Studio.',
    '学習言語のサンプル教材を追加します。管理画面で削除できます。',
    'Ajoutez des exemples pour la langue choisie. Vous pourrez les retirer dans Studio.',
    'Añade ejemplos del idioma elegido. Puedes eliminarlos en Estudio.',
    'Beispiele für die gewählte Sprache hinzufügen. Du kannst sie im Studio entfernen.',
  ],
  'auth.starterFallback': [
    '这种母语暂无示例讲解，将使用英语。',
    'Explanations for these examples will be in English.',
    'この言語のサンプル解説は英語で表示されます。',
    'Les explications de ces exemples seront en anglais.',
    'Las explicaciones de estos ejemplos estarán en inglés.',
    'Die Erklärungen zu diesen Beispielen erscheinen auf Englisch.',
  ],
  'auth.seededExamples': [
    '已添加示例课程 · {count}',
    'Example lessons added · {count}',
    '追加したサンプル教材 · {count} 件',
    'Exemples ajoutés · {count}',
    'Ejemplos añadidos · {count}',
    'Hinzugefügte Beispiele · {count}',
  ],
  'auth.signingIn': ['正在登录…', 'Signing in…', 'ログイン中…', 'Connexion…', 'Iniciando sesión…', 'Anmeldung läuft…'],
  'auth.signingOut': ['正在退出…', 'Signing out…', 'ログアウト中…', 'Déconnexion…', 'Cerrando sesión…', 'Abmeldung läuft…'],
  'auth.creatingAccount': ['正在创建账号…', 'Creating account…', 'アカウントを作成中…', 'Création du compte…', 'Creando cuenta…', 'Konto wird erstellt…'],
  'auth.owner': ['站长', 'Owner', '管理者', 'Propriétaire', 'Propietario', 'Inhaber'],
  'auth.member': ['成员', 'Member', 'メンバー', 'Membre', 'Miembro', 'Mitglied'],

  'studio.title': ['工作室', 'Studio', '管理', 'Studio', 'Estudio', 'Studio'],
  'studio.import': ['导入', 'Import', 'インポート', 'Importer', 'Importar', 'Import'],
  'studio.jobs': ['任务', 'Jobs', 'ジョブ', 'Tâches', 'Tareas', 'Aufträge'],
  'studio.lessons': ['课程', 'Lessons', '教材', 'Cours', 'Lecciones', 'Lektionen'],
  'studio.sources': ['订阅源', 'Sources', '購読先', 'Sources', 'Fuentes', 'Quellen'],
  'studio.settings': ['站点设置', 'Settings', '設定', 'Réglages', 'Ajustes', 'Einstellungen'],
  'studio.profiles': ['语言配置', 'Language profiles', '言語プロファイル', 'Profils linguistiques', 'Perfiles de idioma', 'Sprachprofile'],
  'studio.readingAid': ['读音辅助', 'Reading aid', '読み補助', 'Aide à la lecture', 'Ayuda de lectura', 'Lesehilfe'],
  'studio.dictionaries': ['专属词典', 'Dictionaries', '外部辞書', 'Dictionnaires', 'Diccionarios', 'Wörterbücher'],
  'studio.invites': ['邀请码', 'Invites', '招待', 'Invitations', 'Invitaciones', 'Einladungen'],
  'studio.users': ['用户', 'Users', 'ユーザー', 'Utilisateurs', 'Usuarios', 'Benutzer'],
  'studio.examples': ['示例课程', 'Example lessons', 'サンプル教材', 'Exemples de cours', 'Lecciones de ejemplo', 'Beispiellektionen'],
  'studio.seed': ['添加示例', 'Add examples', 'サンプルを追加', 'Ajouter des exemples', 'Añadir ejemplos', 'Beispiele hinzufügen'],
  'studio.clear': ['清除示例', 'Clear examples', 'サンプルを削除', 'Supprimer les exemples', 'Borrar ejemplos', 'Beispiele entfernen'],
  'studio.run': ['立即运行', 'Run now', '今すぐ実行', 'Lancer maintenant', 'Ejecutar ahora', 'Jetzt ausführen'],
  'studio.youtube': ['YouTube 视频', 'YouTube video', 'YouTube 動画', 'Vidéo YouTube', 'Vídeo de YouTube', 'YouTube-Video'],
  'studio.web': ['网页', 'Web page', 'ウェブページ', 'Page web', 'Página web', 'Webseite'],
  'studio.text': ['文本', 'Text', 'テキスト', 'Texte', 'Texto', 'Text'],
  'studio.audio': ['音频', 'Audio', '音声', 'Audio', 'Audio', 'Audio'],
  'studio.podcast': ['播客', 'Podcast', 'ポッドキャスト', 'Podcast', 'Pódcast', 'Podcast'],
  'studio.url': ['链接', 'URL', 'URL', 'URL', 'URL', 'URL'],
  'studio.feedUrl': ['订阅地址', 'Feed URL', 'フィード URL', 'URL du flux', 'URL del canal', 'Feed-URL'],
  'studio.file': ['音频文件', 'Audio file', '音声ファイル', 'Fichier audio', 'Archivo de audio', 'Audiodatei'],
  'studio.lessonTitle': ['课程标题', 'Lesson title', '教材のタイトル', 'Titre du cours', 'Título de la lección', 'Lektionstitel'],
  'studio.sourceName': ['来源名称', 'Source name', '配信元の名前', 'Nom de la source', 'Nombre de la fuente', 'Quellenname'],
  'studio.topic': ['主题', 'Topic', 'トピック', 'Thème', 'Tema', 'Thema'],
  'studio.subtitle': ['字幕', 'Subtitles', '字幕', 'Sous-titres', 'Subtítulos', 'Untertitel'],
  'studio.targetLang': ['学习语言', 'Target language', '学習言語', 'Langue étudiée', 'Idioma de estudio', 'Lernsprache'],
  'studio.nativeLang': ['母语', 'Native language', '母語', 'Langue maternelle', 'Lengua materna', 'Muttersprache'],
  'studio.level': ['难度', 'Level', 'レベル', 'Niveau', 'Nivel', 'Niveau'],
  'studio.includeReading': [
    '生成阅读课程',
    'Create reading lesson',
    '読解教材を作成',
    'Créer un cours de lecture',
    'Crear lección de lectura',
    'Leselektion erstellen',
  ],
  'studio.includeListening': [
    '生成听力课程',
    'Create listening lesson',
    'リスニング教材を作成',
    'Créer un cours d’écoute',
    'Crear lección de escucha',
    'Hörlektion erstellen',
  ],
  'studio.forceAsr': [
    '强制语音识别',
    'Force speech recognition',
    '常に音声認識を使う',
    'Forcer la reconnaissance vocale',
    'Forzar reconocimiento de voz',
    'Spracherkennung erzwingen',
  ],
  'studio.siteTitle': ['站点标题', 'Site title', 'サイト名', 'Titre du site', 'Título del sitio', 'Seitentitel'],
  'studio.siteSubtitle': ['站点副标题', 'Site subtitle', 'サイトのサブタイトル', 'Sous-titre du site', 'Subtítulo del sitio', 'Untertitel der Website'],
  'studio.publicRead': [
    '允许访客阅读',
    'Allow public access',
    '一般公開する',
    'Autoriser l’accès public',
    'Permitir acceso público',
    'Öffentlichen Zugriff erlauben',
  ],
  'studio.allowRegistration': [
    '开放注册',
    'Allow registration',
    '新規登録を許可',
    'Autoriser les inscriptions',
    'Permitir el registro',
    'Registrierung erlauben',
  ],
  'studio.provider': ['服务提供商', 'Provider', 'プロバイダー', 'Fournisseur', 'Proveedor', 'Anbieter'],
  'studio.model': ['模型', 'Model', 'モデル', 'Modèle', 'Modelo', 'Modell'],
  'studio.apiKey': ['API 密钥', 'API key', 'API キー', 'Clé API', 'Clave de API', 'API-Schlüssel'],
  'studio.baseUrl': ['服务地址', 'Base URL', 'ベース URL', 'URL de base', 'URL base', 'Basis-URL'],
  'studio.cookies': ['Cookie 管理', 'Cookies', 'Cookie 管理', 'Cookies', 'Cookies', 'Cookies'],
  'studio.maxUses': ['最多使用次数', 'Maximum uses', '使用回数の上限', 'Nombre maximal d’utilisations', 'Máximo de usos', 'Maximale Nutzungen'],
  'studio.expiresInHours': ['有效时长（小时）', 'Expires in hours', '有効期間（時間）', 'Validité en heures', 'Validez en horas', 'Gültigkeit in Stunden'],
  'studio.inspectYouTube': [
    '检查 YouTube 视频',
    'Inspect YouTube video',
    'YouTube 動画を確認',
    'Analyser la vidéo YouTube',
    'Analizar vídeo de YouTube',
    'YouTube-Video prüfen',
  ],
  'studio.inspecting': ['正在检查视频…', 'Inspecting video…', '動画を確認中…', 'Analyse de la vidéo…', 'Analizando el vídeo…', 'Video wird geprüft…'],
  'studio.inspectError': [
    '视频检查失败',
    'Video inspection failed',
    '動画の確認に失敗しました',
    'Échec de l’analyse vidéo',
    'No se pudo analizar el vídeo',
    'Videoprüfung fehlgeschlagen',
  ],
  'studio.channel': ['频道', 'Channel', 'チャンネル', 'Chaîne', 'Canal', 'Kanal'],
  'studio.duration': ['时长', 'Duration', '再生時間', 'Durée', 'Duración', 'Dauer'],
  'studio.captionStatus': ['字幕状态', 'Caption status', '字幕の状態', 'État des sous-titres', 'Estado de los subtítulos', 'Untertitelstatus'],
  'studio.captionManual': ['人工字幕', 'Manual captions', '手動字幕', 'Sous-titres manuels', 'Subtítulos manuales', 'Manuelle Untertitel'],
  'studio.captionAuto': ['自动字幕', 'Automatic captions', '自動生成字幕', 'Sous-titres automatiques', 'Subtítulos automáticos', 'Automatische Untertitel'],
  'studio.captionNone': [
    '无匹配字幕',
    'No matching captions',
    '一致する字幕なし',
    'Aucun sous-titre correspondant',
    'Sin subtítulos coincidentes',
    'Keine passenden Untertitel',
  ],
  'studio.matchedCaptionLang': [
    '匹配的字幕语言',
    'Matched caption language',
    '一致した字幕言語',
    'Langue des sous-titres retenus',
    'Idioma de subtítulos coincidente',
    'Passende Untertitelsprache',
  ],
  'studio.availableCaptionLangs': [
    '可用字幕语言',
    'Available caption languages',
    '利用可能な字幕言語',
    'Langues de sous-titres disponibles',
    'Idiomas de subtítulos disponibles',
    'Verfügbare Untertitelsprachen',
  ],
  'studio.recommendedMode': ['推荐方式', 'Recommended method', '推奨方法', 'Méthode recommandée', 'Método recomendado', 'Empfohlene Methode'],
  'studio.useCaptions': [
    '使用视频字幕',
    'Use video captions',
    '動画の字幕を使用',
    'Utiliser les sous-titres de la vidéo',
    'Usar subtítulos del vídeo',
    'Videountertitel verwenden',
  ],
  'studio.useAsr': [
    '使用语音识别',
    'Use speech recognition',
    '音声認識を使用',
    'Utiliser la reconnaissance vocale',
    'Usar reconocimiento de voz',
    'Spracherkennung verwenden',
  ],
  'studio.manualSubtitles': [
    '手动提供字幕',
    'Provide subtitles manually',
    '字幕を手動で追加',
    'Ajouter les sous-titres manuellement',
    'Añadir subtítulos manualmente',
    'Untertitel manuell hinzufügen',
  ],
  'studio.asrUnavailable': [
    '未配置语音识别',
    'Speech recognition is not configured',
    '音声認識は未設定です',
    'Reconnaissance vocale non configurée',
    'Reconocimiento de voz sin configurar',
    'Spracherkennung nicht eingerichtet',
  ],
  'studio.retryJob': ['重试任务', 'Retry job', 'ジョブを再試行', 'Relancer la tâche', 'Reintentar tarea', 'Auftrag wiederholen'],
  'studio.retrying': ['正在重试…', 'Retrying…', '再試行中…', 'Nouvelle tentative…', 'Reintentando…', 'Erneuter Versuch…'],
  'studio.retryQueued': [
    '重试任务已排队',
    'Retry queued',
    '再試行をキューに追加しました',
    'Nouvelle tentative en attente',
    'Reintento en cola',
    'Neuer Versuch eingereiht',
  ],
  'studio.retryError': [
    '任务重试失败',
    'Could not retry job',
    'ジョブを再試行できませんでした',
    'Impossible de relancer la tâche',
    'No se pudo reintentar la tarea',
    'Auftrag konnte nicht wiederholt werden',
  ],
  'studio.jobNotRetryable': [
    '无法重试此任务',
    'This job cannot be retried',
    'このジョブは再試行できません',
    'Cette tâche ne peut pas être relancée',
    'No se puede reintentar esta tarea',
    'Dieser Auftrag kann nicht wiederholt werden',
  ],
  'studio.audioFileExpired': [
    '音频文件已过期，请重新上传',
    'Audio file expired. Upload it again.',
    '音声ファイルの期限が切れました。再度アップロードしてください。',
    'Fichier audio expiré. Renvoyez-le.',
    'El archivo de audio ha caducado. Vuelve a subirlo.',
    'Audiodatei abgelaufen. Bitte erneut hochladen.',
  ],
  'studio.sourceAlreadyRunning': [
    '此订阅源正在运行',
    'This source is already running',
    'この配信元は処理中です',
    'Cette source est déjà en cours de traitement',
    'Esta fuente ya se está procesando',
    'Diese Quelle wird bereits verarbeitet',
  ],
  'studio.unknownSource': ['订阅源不存在', 'Source not found', '配信元が見つかりません', 'Source introuvable', 'Fuente no encontrada', 'Quelle nicht gefunden'],
  'studio.unknownJob': ['任务不存在', 'Job not found', 'ジョブが見つかりません', 'Tâche introuvable', 'Tarea no encontrada', 'Auftrag nicht gefunden'],

  'sync.idle': ['已同步', 'Synced', '同期済み', 'Synchronisé', 'Sincronizado', 'Synchronisiert'],
  'sync.pending': ['待同步', 'Pending', '未同期', 'En attente', 'Pendiente', 'Ausstehend'],
  'sync.syncing': ['同步中', 'Syncing', '同期中', 'Synchronisation', 'Sincronizando', 'Synchronisierung läuft'],
  'sync.error': ['同步失败', 'Sync failed', '同期失敗', 'Échec de la synchronisation', 'Error de sincronización', 'Synchronisierung fehlgeschlagen'],
  'sync.offline': ['离线', 'Offline', 'オフライン', 'Hors ligne', 'Sin conexión', 'Offline'],
  'sync.guest': ['访客模式', 'Guest mode', 'ゲストモード', 'Mode invité', 'Modo invitado', 'Gastmodus'],
  'sync.setupTitle': [
    '初始化站点 · 创建站长账号',
    'Set up this site and create an owner account',
    '初期設定を行い、管理者アカウントを作成します',
    'Configurer le site et créer le compte propriétaire',
    'Configura el sitio y crea la cuenta de propietario',
    'Website einrichten und Inhaberkonto erstellen',
  ],
  'sync.signInTitle': [
    '请先登录以访问此站点',
    'Sign in to access this site',
    'このサイトを利用するにはログインしてください',
    'Connectez-vous pour accéder au site',
    'Inicia sesión para acceder al sitio',
    'Bitte anmelden, um auf diese Website zuzugreifen',
  ],
  'sync.guestTitle': [
    '未登录只读 · 点击登录以同步个人学习进度与词库',
    'Read only · Sign in to sync your progress and vocabulary',
    '閲覧のみ · ログインすると学習の進捗と単語帳を同期できます',
    'Lecture seule · Connectez-vous pour synchroniser votre progression et votre lexique',
    'Solo lectura · Inicia sesión para sincronizar tu progreso y vocabulario',
    'Nur lesen · Anmelden, um Lernfortschritt und Wortschatz zu synchronisieren',
  ],
  'sync.retryTitle': [
    '同步失败 · 点击立即重试',
    'Sync failed · Click to retry',
    '同期失敗 · クリックして再試行',
    'Échec de la synchronisation · Cliquez pour réessayer',
    'Error de sincronización · Haz clic para reintentar',
    'Synchronisierung fehlgeschlagen · Zum Wiederholen klicken',
  ],

  'empty.lessons': ['暂无课程', 'No lessons yet', '教材はまだありません', 'Aucun cours pour le moment', 'Aún no hay lecciones', 'Noch keine Lektionen'],
  'empty.reading': [
    '暂无阅读课程',
    'No reading lessons yet',
    '読解教材はまだありません',
    'Aucun cours de lecture',
    'Aún no hay lecciones de lectura',
    'Noch keine Leselektionen',
  ],
  'empty.listening': [
    '暂无听力课程',
    'No listening lessons yet',
    'リスニング教材はまだありません',
    'Aucun cours d’écoute',
    'Aún no hay lecciones de escucha',
    'Noch keine Hörlektionen',
  ],
  'empty.vocab': [
    '还没有收藏单词',
    'No saved words yet',
    '保存した単語はまだありません',
    'Aucun mot enregistré',
    'Aún no hay palabras guardadas',
    'Noch keine gespeicherten Wörter',
  ],
  'empty.grammar': [
    '暂无语法规则',
    'No grammar rules yet',
    '文法規則はまだありません',
    'Aucune règle de grammaire',
    'Aún no hay reglas gramaticales',
    'Noch keine Grammatikregeln',
  ],
  'empty.archive': [
    '暂无归档课程',
    'No archived lessons yet',
    'アーカイブに教材がありません',
    'Aucun cours archivé',
    'Aún no hay lecciones archivadas',
    'Noch keine archivierten Lektionen',
  ],
  'empty.search': ['没有匹配结果', 'No matching results', '一致する結果がありません', 'Aucun résultat', 'No hay coincidencias', 'Keine Treffer'],
  'empty.jobs': ['暂无任务', 'No jobs yet', 'ジョブはまだありません', 'Aucune tâche', 'Aún no hay tareas', 'Noch keine Aufträge'],
  'empty.sources': ['暂无订阅源', 'No sources yet', '購読先はまだありません', 'Aucune source', 'Aún no hay fuentes', 'Noch keine Quellen'],
  'empty.due': ['暂无待复习单词', 'No words due for review', '復習する単語はありません', 'Aucun mot à réviser', 'No hay palabras pendientes', 'Keine Wörter fällig'],
  'empty.drills': ['暂无练习', 'No exercises yet', '練習問題はまだありません', 'Aucun exercice', 'Aún no hay ejercicios', 'Noch keine Übungen'],
  'empty.starred': [
    '暂无收藏句子',
    'No saved segments yet',
    '保存した区間はありません',
    'Aucun extrait enregistré',
    'Aún no hay fragmentos guardados',
    'Noch keine gespeicherten Abschnitte',
  ],
  'empty.examples': ['暂无例句', 'No examples yet', '例文はまだありません', 'Aucun exemple', 'Aún no hay ejemplos', 'Noch keine Beispiele'],

  'furigana.show': ['显示振假名', 'Show furigana', 'ふりがなを表示', 'Afficher les furigana', 'Mostrar furigana', 'Furigana anzeigen'],
  'furigana.hide': ['隐藏振假名', 'Hide furigana', 'ふりがなを隠す', 'Masquer les furigana', 'Ocultar furigana', 'Furigana ausblenden'],
  'furigana.toggle': [
    '切换振假名',
    'Toggle furigana',
    'ふりがなの表示を切り替える',
    'Afficher ou masquer les furigana',
    'Mostrar u ocultar furigana',
    'Furigana ein- oder ausblenden',
  ],

  'readingAid.toggle': ['切换读音辅助', 'Toggle reading aid', '読み補助を切替', 'Afficher/masquer l’aide', 'Alternar ayuda de lectura', 'Lesehilfe umschalten'],
  'gender.maskArticles': ['考冠词', 'Quiz articles', '冠詞を隠す', 'Masquer l’article', 'Ocultar artículo', 'Artikel abfragen'],
  'gender.maskHint': [
    '正面隐藏名词冠词',
    'Hide noun articles on card front',
    'カード表面で冠詞を隠す',
    'Masquer l’article au recto',
    'Ocultar artículo en el anverso',
    'Artikel auf Vorderseite verbergen',
  ],
  'dictation.diacriticTolerant': ['重音宽容', 'Accent hints', 'アクセント寛容', 'Accents tolérés', 'Tildes flexibles', 'Akzent-Hinweise'],
  'dictation.diacriticStrict': ['严格重音', 'Strict accents', 'アクセント厳格', 'Accents stricts', 'Tildes estrictas', 'Strenge Akzente'],
  'dictation.accentNote': [
    '注意 {count} 处重音符号',
    'Check {count} accent mark(s)',
    'アクセント記号を {count} 箇所確認',
    'Vérifiez {count} accent(s)',
    'Revisa {count} tilde(s)',
    '{count} Akzentzeichen prüfen',
  ],

  'dictionary.lookup': ['查词', 'Look up word', '辞書で調べる', 'Chercher dans le dictionnaire', 'Buscar en el diccionario', 'Wort nachschlagen'],

  'fsrs.again': ['忘记', 'Again', 'もう一度', 'À revoir', 'Otra vez', 'Nochmal'],
  'fsrs.hard': ['困难', 'Hard', '難しい', 'Difficile', 'Difícil', 'Schwer'],
  'fsrs.good': ['良好', 'Good', '普通', 'Bien', 'Bien', 'Gut'],
  'fsrs.easy': ['简单', 'Easy', '簡単', 'Facile', 'Fácil', 'Einfach'],

  'status.queued': ['排队中', 'Queued', '待機中', 'En attente', 'En cola', 'In Warteschlange'],
  'status.running': ['运行中', 'Running', '実行中', 'En cours', 'En curso', 'Läuft'],
  'status.succeeded': ['成功', 'Succeeded', '成功', 'Réussite', 'Completada', 'Erfolgreich'],
  'status.failed': ['失败', 'Failed', '失敗', 'Échec', 'Fallida', 'Fehlgeschlagen'],
  'status.enabled': ['已启用', 'Enabled', '有効', 'Activé', 'Activado', 'Aktiviert'],
  'status.disabled': ['已停用', 'Disabled', '無効', 'Désactivé', 'Desactivado', 'Deaktiviert'],
  'status.unknown': ['未知', 'Unknown', '不明', 'Inconnu', 'Desconocido', 'Unbekannt'],

  'shortcuts.dialog': [
    '快捷键速查与数据备份',
    'Keyboard shortcuts and backup',
    'ショートカットとバックアップ',
    'Raccourcis clavier et sauvegarde',
    'Atajos de teclado y copia de seguridad',
    'Tastenkürzel und Datensicherung',
  ],
  'shortcuts.subtitle': [
    '输入时停用单字母快捷键，保留 macOS Option 组合键',
    'Single-letter shortcuts pause while typing. macOS Option keys stay available.',
    '入力中は単独の英字キーを無効にします。macOS の Option キーは使用できます。',
    'Les raccourcis à une lettre sont désactivés pendant la saisie. Les combinaisons Option restent disponibles sur macOS.',
    'Al escribir se desactivan los atajos de una letra. Las combinaciones con Opción de macOS siguen disponibles.',
    'Beim Tippen sind Einzeltasten deaktiviert. Die macOS-Wahltaste bleibt verfügbar.',
  ],
  'shortcuts.global': ['全局', 'General', '共通', 'Général', 'General', 'Allgemein'],
  'shortcuts.toggle': [
    '打开或关闭快捷键速查',
    'Show or hide keyboard shortcuts',
    'ショートカット一覧を開く・閉じる',
    'Afficher ou masquer les raccourcis',
    'Mostrar u ocultar los atajos',
    'Tastenkürzel ein- oder ausblenden',
  ],
  'shortcuts.escape': [
    '关闭弹窗、搜索框或退出专注与复习模式',
    'Exit a dialog, search, focus mode or review',
    'ダイアログ、検索、集中モード、復習を終了',
    'Fermer la fenêtre, la recherche, la lecture ciblée ou la révision',
    'Salir del diálogo, la búsqueda, el modo de concentración o el repaso',
    'Dialog, Suche, Fokusmodus oder Wiederholung schließen',
  ],
  'shortcuts.holdH': ['按住 H', 'Hold H', 'H 長押し', 'Maintenir H', 'Mantén H', 'H halten'],
  'shortcuts.reading': ['精读', 'Reading', '精読', 'Lecture', 'Lectura', 'Lesen'],
  'shortcuts.peekTranslation': [
    '按住查看译文，松开隐藏',
    'Show the translation until released',
    '押している間だけ訳文を表示',
    'Afficher la traduction tant que la touche est enfoncée',
    'Ver la traducción hasta soltar la tecla',
    'Übersetzung bis zum Loslassen anzeigen',
  ],
  'shortcuts.focus': [
    '切换专注纯读模式',
    'Toggle focus mode',
    '集中モードを切り替える',
    'Activer ou quitter la lecture sans distraction',
    'Activar o desactivar el modo de concentración',
    'Fokusmodus umschalten',
  ],
  'shortcuts.read': [
    '切换已读状态',
    'Mark as read or unread',
    '既読・未読を切り替える',
    'Marquer comme lu ou non lu',
    'Marcar como leído o sin leer',
    'Als gelesen oder ungelesen markieren',
  ],
  'shortcuts.listening': ['精听', 'Listening', '精聴', 'Écoute', 'Escucha', 'Hören'],
  'shortcuts.peekTranscript': [
    '按住查看当前原文或解析',
    'Peek at the current transcript or analysis',
    '押している間だけ原文や解説を表示',
    'Voir la transcription ou l’analyse de l’extrait',
    'Ver la transcripción o el análisis del fragmento',
    'Transkript oder Analyse kurz anzeigen',
  ],
  'shortcuts.play': [
    '播放或暂停 / 重播当前句',
    'Play or pause / replay segment',
    '再生・一時停止 / 区間を再生',
    'Lire ou mettre en pause / réécouter l’extrait',
    'Reproducir o pausar / repetir fragmento',
    'Wiedergabe oder Pause / Abschnitt wiederholen',
  ],
  'shortcuts.segments': [
    '上一句 / 下一句',
    'Previous / next segment',
    '前の区間 / 次の区間',
    'Extrait précédent / suivant',
    'Fragmento anterior / siguiente',
    'Voriger / nächster Abschnitt',
  ],
  'shortcuts.speed': [
    '减慢 / 加快播放速度',
    'Slow down / speed up playback',
    '再生速度を下げる / 上げる',
    'Ralentir / accélérer la lecture',
    'Reducir / aumentar la velocidad',
    'Wiedergabe langsamer / schneller',
  ],
  'shortcuts.loop': [
    '单句循环 / 收藏当前句',
    'Loop / save segment',
    '区間リピート / 保存',
    'Répéter / enregistrer l’extrait',
    'Repetir / guardar fragmento',
    'Abschnitt wiederholen / speichern',
  ],
  'shortcuts.modes': [
    '精听 / 听写 / 跟读 / 复述',
    'Listen / dictate / shadow / retell',
    '精聴 / 書き取り / シャドーイング / 要約',
    'Écoute / dictée / répétition / résumé',
    'Escucha / dictado / repetición / resumen',
    'Hören / Diktat / Nachsprechen / Nacherzählen',
  ],
  'shortcuts.dictation': [
    '听写时重听 / 核对答案或进入下一句',
    'Dictation · replay / check or advance',
    '書き取り · 再生 / 答え合わせまたは次へ',
    'Dictée · réécouter / vérifier ou avancer',
    'Dictado · repetir / comprobar o avanzar',
    'Diktat · erneut hören / prüfen oder weiter',
  ],
  'shortcuts.analysis': [
    '听写时查看解析',
    'Peek at the analysis during dictation',
    '書き取り中に解説を表示',
    'Voir l’analyse pendant la dictée',
    'Ver el análisis durante el dictado',
    'Analyse beim Diktat kurz anzeigen',
  ],
  'shortcuts.study': [
    '词库 / FSRS / 语法 / 归档',
    'Vocabulary / FSRS / Grammar / Archive',
    '単語帳 / FSRS / 文法 / アーカイブ',
    'Lexique / FSRS / Grammaire / Archives',
    'Vocabulario / FSRS / Gramática / Archivo',
    'Wortschatz / FSRS / Grammatik / Archiv',
  ],
  'shortcuts.browse': [
    '浏览单词或语法条目 · 聚焦搜索框',
    'Browse words or rules · focus search',
    '単語や文法を移動 · 検索欄に移動',
    'Parcourir les mots ou les règles · activer la recherche',
    'Recorrer palabras o reglas · ir al buscador',
    'Wörter oder Regeln durchgehen · zur Suche',
  ],
  'shortcuts.review': [
    '复习时显示语境 · 翻面 · 评分',
    'Review · show context, flip, rate',
    '復習時に文脈を表示・カードをめくる・評価',
    'Révision · voir le contexte, retourner, évaluer',
    'Repaso · ver contexto, girar, calificar',
    'Wiederholung · Kontext anzeigen, umdrehen, bewerten',
  ],
  'shortcuts.peekGrammar': [
    '查看所选语法例句的译文',
    'Peek at the selected example’s translation',
    '選んだ例文の訳文を表示',
    'Voir la traduction de l’exemple choisi',
    'Ver la traducción del ejemplo seleccionado',
    'Übersetzung des gewählten Beispiels anzeigen',
  ],
  'shortcuts.drills': [
    '填空练习时核对或前进 · 查看译文',
    'Cloze · check or advance / peek at translation',
    '穴埋め · 答え合わせまたは次へ / 訳文を表示',
    'Texte à trous · vérifier ou avancer / voir la traduction',
    'Huecos · comprobar o avanzar / ver traducción',
    'Lückentext · prüfen oder weiter / Übersetzung anzeigen',
  ],
  'shortcuts.login': [
    '登录同步个人进度 →',
    'Sign in to sync progress →',
    'ログインして学習の進捗を同期 →',
    'Se connecter pour synchroniser sa progression →',
    'Inicia sesión para sincronizar tu progreso →',
    'Anmelden und Fortschritt synchronisieren →',
  ],
  'shortcuts.signedIn': ['已登录', 'Signed in', 'ログイン済み', 'Connecté', 'Sesión iniciada', 'Angemeldet'],
  'shortcuts.privateSync': [
    '个人同步已启用',
    'Private sync active',
    '個人データの同期が有効です',
    'Synchronisation privée activée',
    'Sincronización privada activa',
    'Private Synchronisierung aktiv',
  ],
  'shortcuts.export': [
    '导出完整 JSON 备份',
    'Export full JSON backup',
    '完全バックアップを JSON で書き出す',
    'Exporter la sauvegarde complète en JSON',
    'Exportar copia completa en JSON',
    'Vollständige JSON-Sicherung exportieren',
  ],
  'shortcuts.exporting': [
    '正在打包…',
    'Preparing backup…',
    'バックアップを準備中…',
    'Préparation de la sauvegarde…',
    'Preparando copia…',
    'Sicherung wird vorbereitet…',
  ],
  'shortcuts.exported': [
    '已导出完整 JSON 备份 ({date})',
    'JSON backup exported ({date})',
    'JSON バックアップを書き出しました（{date}）',
    'Sauvegarde JSON exportée ({date})',
    'Copia JSON exportada ({date})',
    'JSON-Sicherung exportiert ({date})',
  ],
  'shortcuts.exportFailed': [
    '导出失败，请稍后重试',
    'Export failed. Try again later.',
    '書き出しに失敗しました。後でもう一度お試しください。',
    'Échec de l’export. Réessayez plus tard.',
    'No se pudo exportar. Inténtalo más tarde.',
    'Export fehlgeschlagen. Bitte später erneut versuchen.',
  ],
} satisfies Record<string, Message>;

export type TranslationKey = keyof typeof messages;

export function t(key: TranslationKey, locale = getUiLocale(), vars: Record<string, string | number> = {}): string {
  const row = messages[key];
  const message = row?.[localeIndex[locale]] ?? row?.[localeIndex.en] ?? key;
  return message.replace(/\{(\w+)\}/g, (token, name) => Object.hasOwn(vars, name) ? String(vars[name]) : token);
}
