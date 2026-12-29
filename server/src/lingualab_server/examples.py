"""Copyright-free original starter lessons for all 5 built-in languages plus a synthesized WAV listening lesson."""
from __future__ import annotations

import math
import struct
import wave
from pathlib import Path
from typing import Any

from . import kv
from .db import Database, atomic_write, now
from .models import (
    AnalysisGrammarNote,
    AnalysisVocab,
    Collocation,
    GrammarRulesStore,
    ListeningAnalysis,
    ListeningSegmentAnalysis,
    MediaSource,
    NewRuleMeta,
    RawListeningSource,
    RawReadingSource,
    ReadingAnalysis,
    TranscriptUnit,
)
from .processor import (
    GRAMMAR_KEY,
    delete_lesson,
    publish_listening,
    publish_reading,
    read_content_index,
    read_grammar_store,
)
from .profiles import load_profiles

SUPPORTED_EXAMPLE_LANGS = ("de", "en", "ja", "fr", "es")
EXAMPLE_AUDIO_FILENAME = "starter_en_morning_reading.wav"


def synthesize_example_wav(path: Path, segment_bounds: list[tuple[float, float]]) -> float:
    """Synthesize a small, valid 8kHz 16-bit mono WAV clip with gentle segment chimes."""
    sample_rate = 8000
    duration = max((end for _, end in segment_bounds), default=9.0)
    total_frames = int(round(duration * sample_rate))
    # Gentle musical tones (C4, E4, G4) for each segment so playback aligns clearly.
    freqs = [261.63, 329.63, 392.00, 440.00]
    samples = bytearray(total_frames * 2)

    for seg_idx, (start_s, end_s) in enumerate(segment_bounds):
        f1 = freqs[seg_idx % len(freqs)]
        f2 = f1 * 1.25
        i_start = max(0, int(start_s * sample_rate))
        i_end = min(total_frames, int(end_s * sample_rate))
        seg_len = max(1, i_end - i_start)
        fade = min(int(0.15 * sample_rate), seg_len // 4)
        for i in range(i_start, i_end):
            local = i - i_start
            t = local / sample_rate
            env = 1.0
            if fade > 0 and local < fade:
                env = local / fade
            elif fade > 0 and (i_end - i) < fade:
                env = (i_end - i) / fade
            # Soft pulse every 0.75s to simulate speech cadence gently.
            cadence = 0.55 + 0.45 * math.sin(2.0 * math.pi * 1.33 * t)
            val = env * cadence * 0.22 * (
                0.7 * math.sin(2.0 * math.pi * f1 * t)
                + 0.3 * math.sin(2.0 * math.pi * f2 * t)
            )
            pcm = max(-32767, min(32767, int(val * 32767)))
            struct.pack_into("<h", samples, i * 2, pcm)

    import io

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(samples))
    atomic_write(path, buf.getvalue())
    return round(total_frames / float(sample_rate), 3)


def _reading_examples() -> dict[str, tuple[RawReadingSource, ReadingAnalysis]]:
    today = "2026-01-15"

    de_text = (
        "In vielen Stadtteilen werden kleine Bibliotheken wieder zu ruhigen Treffpunkten, "
        "in denen Nachbarn gemeinsam lesen und Erfahrungen austauschen. "
        "Obwohl digitale Angebote ständig wachsen, schätzen viele Besucher den unmittelbaren Austausch vor Ort."
    )
    de_src = RawReadingSource(
        title="Kleine Bibliotheken als Treffpunkt im Viertel",
        text=de_text,
        source_name="LinguaLab Starter",
        source_platform="Text",
        published=today,
        kind="short",
        target_lang="de",
        native_lang="zh-CN",
        level="B1-B2",
    )
    de_analysis = ReadingAnalysis(
        title=de_src.title,
        topic="Stadtleben",
        text=de_text,
        translation=(
            "在许多社区里，小型图书馆正重新成为安静的聚会场所，邻里们在那里一起阅读并交流经验。"
            "尽管数字服务不断增长，许多访客依然珍视现场面对面的交流。"
        ),
        vocab=[
            AnalysisVocab(
                id="der-treffpunkt",
                lemma="der Treffpunkt",
                surfaceForms=["Treffpunkten"],
                pos="Nomen",
                morphology="m., Pl. die Treffpunkte (Dat. Pl. Treffpunkten)",
                meaning="聚会点、集合场所",
                collocations=[Collocation(target="ein beliebter Treffpunkt", native="受欢迎的聚会场所")],
            ),
            AnalysisVocab(
                id="austauschen",
                lemma="austauschen",
                surfaceForms=["austauschen"],
                pos="Verb",
                morphology="trennbar; tauscht aus, tauschte aus, hat ausgetauscht",
                meaning="交流、交换（意见或经验）",
                collocations=[Collocation(target="Erfahrungen austauschen", native="交流经验")],
            ),
            AnalysisVocab(
                id="unmittelbar",
                lemma="unmittelbar",
                surfaceForms=["unmittelbaren"],
                pos="Adjektiv",
                morphology="unmittelbar / unmittelbar- (hier Akk. Sg. m.)",
                meaning="直接的、当面的",
                collocations=[Collocation(target="unmittelbarer Austausch", native="直接交流")],
            ),
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-01",
                title="Konzessivsatz mit obwohl",
                explanation="obwohl 引导让步从句，从句变位动词（wachsen）置于句尾，主句紧跟其后并采取反语序（schätzen viele Besucher）。",
                highlightSpan="Obwohl digitale Angebote ständig wachsen, schätzen viele Besucher",
                clozeTarget="Obwohl",
                clozeHint="表示“尽管”的让步连词",
                newRule=NewRuleMeta(
                    category="syntax_clauses",
                    summary="用 obwohl 表达与主句结果相反的让步条件，注意尾语序与主句占位。",
                    formula="Obwohl + Subjekt + ... + Verb(Ende), + Verb(Pos.2) + Subjekt + ...",
                    points=[
                        "obwohl 是从属连词，变位动词位于从句末尾。",
                        "若从句置前，主句立刻以变位动词开头（动词碰动词）。",
                    ],
                    pitfalls=["避免在 obwohl 后使用主句正语序。"],
                ),
            ),
            AnalysisGrammarNote(
                ruleId="G-02",
                title="Relativsatz mit Präposition (in denen)",
                explanation="介词 in 搭配第三格复数关系代词 denen，回指前面的 Treffpunkten（在那些聚会场所里）。",
                highlightSpan="in denen Nachbarn gemeinsam lesen",
                clozeTarget="in denen",
                clozeHint="介词 + 复数第三格关系代词",
                newRule=NewRuleMeta(
                    category="prepositions_case",
                    summary="带介词的关系从句中，关系代词的格由介词支配，性数由先行词决定。",
                    formula="Bezugswort, + Präposition + Relativpronomen + ... + Verb(Ende)",
                    points=[
                        "复数第三格关系代词为 denen（不是 den）。",
                        "关系从句动词同样置于句末。",
                    ],
                    pitfalls=["复数 Dativ 关系代词常误写为 den。"],
                ),
            ),
        ],
    )

    en_text = (
        "Pocket forests planted on unused corners can cool surrounding blocks within just a few summers. "
        "By combining native shrubs with tall canopy trees, volunteers build resilient habitats that require very little upkeep once established."
    )
    en_src = RawReadingSource(
        title="How Pocket Forests Cool City Blocks",
        text=en_text,
        source_name="LinguaLab Starter",
        source_platform="Text",
        published=today,
        kind="short",
        target_lang="en",
        native_lang="zh-CN",
        level="B2",
    )
    en_analysis = ReadingAnalysis(
        title=en_src.title,
        topic="Urban Ecology",
        text=en_text,
        translation=(
            "种植在闲置街角的微型森林只需短短几个夏天就能为周边街区降温。"
            "通过将本土灌木与高大冠层乔木结合，志愿者们营造出一旦扎根便几乎无需维护的韧性栖息地。"
        ),
        vocab=[
            AnalysisVocab(
                id="resilient",
                lemma="resilient",
                surfaceForms=["resilient"],
                pos="adjective",
                morphology="comparative: more resilient",
                meaning="有韧性的、适应力强的",
                collocations=[Collocation(target="resilient habitats", native="有韧性的栖息地")],
            ),
            AnalysisVocab(
                id="upkeep",
                lemma="upkeep",
                surfaceForms=["upkeep"],
                pos="noun",
                morphology="uncountable",
                meaning="维护、保养（成本或工作）",
                collocations=[Collocation(target="require little upkeep", native="几乎不需要维护")],
            ),
            AnalysisVocab(
                id="canopy",
                lemma="canopy",
                surfaceForms=["canopy"],
                pos="noun",
                morphology="countable, pl. canopies",
                meaning="树冠层",
                collocations=[Collocation(target="tall canopy trees", native="高大冠层乔木")],
            ),
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-03",
                title="By + V-ing Instrumental Clause",
                explanation="by + 动名词短语位于句首，说明主句动作（build resilient habitats）实现的具体方式。",
                highlightSpan="By combining native shrubs with tall canopy trees",
                clozeTarget="By combining",
                clozeHint="表示“通过某种方式”的介词+动名词结构",
                newRule=NewRuleMeta(
                    category="clauses_syntax",
                    summary="用 by + V-ing 简洁表达达成目标的方法或手段。",
                    formula="By + V-ing + ..., Subject + Verb ...",
                    points=[
                        "介词 by 后必须接动名词（-ing 形式）。",
                        "逻辑主语应与主句主语（volunteers）保持一致。",
                    ],
                    pitfalls=["避免写成 By combine 或让主句主语与动名词逻辑主语脱节。"],
                ),
            ),
            AnalysisGrammarNote(
                ruleId="G-04",
                title="Reduced Past-Participle Time Clause (once + V-ed)",
                explanation="once established 是 once they are established 的省略形式，表示“一旦扎根/成形”。",
                highlightSpan="once established",
                clozeTarget="once established",
                clozeHint="连词 once + 过去分词构成的省略状语",
                newRule=NewRuleMeta(
                    category="clauses_syntax",
                    summary="时间或条件连词（once, when, if）后可省略与主语相同的 be 动词，直接接过去分词。",
                    formula="once / when / if + Past Participle",
                    points=[
                        "常用于科技、环保与正式说明文体，使表达更紧凑。",
                        "过去分词表达被动或完成状态。",
                    ],
                    pitfalls=["主动语态时应使用现在分词而非过去分词。"],
                ),
            ),
        ],
    )

    ja_text = (
        "朝の静かな喫茶店で、一日の予定をノートに書き出す習慣が広がっている。"
        "スマートフォンを閉じて紙に向き合うことで、考えが自然と整理されるという声も多い。"
    )
    ja_src = RawReadingSource(
        title="朝の喫茶店でノートを開く習慣",
        text=ja_text,
        source_name="LinguaLab Starter",
        source_platform="Text",
        published=today,
        kind="short",
        target_lang="ja",
        native_lang="zh-CN",
        level="N3-N2",
    )
    ja_analysis = ReadingAnalysis(
        title=ja_src.title,
        topic="暮らし",
        text=ja_text,
        translation=(
            "在清晨安静的咖啡馆里把一天的计划写进笔记本的习惯正在流行。"
            "也有很多人表示，合上手机面对纸张，思绪就会自然而然地整理清楚。"
        ),
        vocab=[
            AnalysisVocab(
                id="書き出す",
                lemma="書き出す",
                reading="かきだす",
                surfaceForms=["書き出す"],
                pos="動詞",
                morphology="五段活用・複合動詞（書く＋出す）",
                meaning="写出来、列出来",
                collocations=[Collocation(target="予定をノートに書き出す", native="把计划写到笔记本上")],
            ),
            AnalysisVocab(
                id="向き合う",
                lemma="向き合う",
                reading="むきあう",
                surfaceForms=["向き合う"],
                pos="動詞",
                morphology="五段活用（〜に向き合う）",
                meaning="面对、静下心来对待",
                collocations=[Collocation(target="紙に向き合う", native="静心面对纸张")],
            ),
            AnalysisVocab(
                id="整理される",
                lemma="整理する",
                reading="せいりする",
                surfaceForms=["整理される"],
                pos="動詞",
                morphology="サ変動詞・受身形（整理される）",
                meaning="被整理、理清（思路）",
                collocations=[Collocation(target="考えが整理される", native="思绪变得清晰")],
            ),
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-05",
                title="〜ことで（手段・原因）",
                explanation="动词辞书形 + ことで 表示“通过做某事从而带来某种结果”，此处说明整理思绪的方法。",
                highlightSpan="紙に向き合うことで、考えが自然と整理される",
                clozeTarget="ことで",
                clozeHint="接在动词辞书形后表示“通过……（手段）”",
                newRule=NewRuleMeta(
                    category="clause_connectors",
                    summary="用「V辞書形＋ことで」说明引发后项结果的方法、途径或原因。",
                    formula="V（辞書形 / た形）＋ことで、〜",
                    points=[
                        "后项多为客观变化或积极/自然产生的结果。",
                        "书面语和新闻解说中极为高频。",
                    ],
                    pitfalls=["不可直接接在名词后（名词需用「の＋ことで」或改用「によって」）。"],
                ),
            ),
            AnalysisGrammarNote(
                ruleId="G-06",
                title="〜という声も多い（引用・世論）",
                explanation="「〜という声」将前面的完整句子包装为人们的意见或反馈，常用于客观报道。",
                highlightSpan="整理されるという声も多い",
                clozeTarget="という声",
                clozeHint="引出人们意见或反馈的常用表达",
                newRule=NewRuleMeta(
                    category="expressions_nuance",
                    summary="用「普通形＋という声（意見・話）」客观转述社会大众的看法。",
                    formula="普通形＋という声も多い / がある",
                    points=[
                        "前面接简体（普通形）句子。",
                        "可替换为「という意見」「という指摘」等新闻高频名词。",
                    ],
                    pitfalls=["前面不要误用敬体（〜ますという声）。"],
                ),
            ),
        ],
    )

    fr_text = (
        "Chaque dimanche matin, le marché du quartier attire des habitants qui préfèrent acheter des produits locaux. "
        "Bien que les prix soient parfois légèrement plus élevés, la qualité et la convivialité fidélisent les clients."
    )
    fr_src = RawReadingSource(
        title="Le retour des marchés de quartier",
        text=fr_text,
        source_name="LinguaLab Starter",
        source_platform="Text",
        published=today,
        kind="short",
        target_lang="fr",
        native_lang="zh-CN",
        level="B1-B2",
    )
    fr_analysis = ReadingAnalysis(
        title=fr_src.title,
        topic="Vie locale",
        text=fr_text,
        translation=(
            "每个周日早晨，社区集市都会吸引偏爱购买本地农产品的居民。"
            "尽管价格有时略高一些，但品质与融洽的氛围留住了老顾客。"
        ),
        vocab=[
            AnalysisVocab(
                id="la-convivialite",
                lemma="la convivialité",
                surfaceForms=["convivialité"],
                pos="nom",
                morphology="f., invariable au sens abstrait",
                meaning="融洽欢快的氛围、人情味",
                collocations=[Collocation(target="un esprit de convivialité", native="融洽友好的氛围")],
            ),
            AnalysisVocab(
                id="fideliser",
                lemma="fidéliser",
                surfaceForms=["fidélisent"],
                pos="verbe",
                morphology="1er groupe; ils fidélisent",
                meaning="留住（老客户）、培养忠诚度",
                collocations=[Collocation(target="fidéliser les clients", native="留住顾客")],
            ),
            AnalysisVocab(
                id="le-quartier",
                lemma="le quartier",
                surfaceForms=["quartier"],
                pos="nom",
                morphology="m., pl. les quartiers",
                meaning="街区、社区",
                collocations=[Collocation(target="le marché du quartier", native="社区集市")],
            ),
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-07",
                title="Bien que + Subjonctif",
                explanation="让步连词 bien que 后面必须接虚拟式（subjonctif），此处 être 的第三人称复数虚拟式为 soient。",
                highlightSpan="Bien que les prix soient parfois légèrement plus élevés",
                clozeTarget="soient",
                clozeHint="être 的第三人称复数虚拟式",
                newRule=NewRuleMeta(
                    category="subjunctive_mood",
                    summary="bien que（尽管）引导让步从句，从句动词一律使用虚拟式。",
                    formula="Bien que + sujet + verbe au subjonctif, ...",
                    points=[
                        "être 的虚拟式为 que je sois, ..., qu'ils soient。",
                        "表达已经存在的事实让步时仍需使用虚拟式。",
                    ],
                    pitfalls=["常见错误是在 bien que 后使用直陈式 sont。"],
                ),
            ),
        ],
    )

    es_text = (
        "Al caer la tarde, las plazas del barrio se llenan de familias que salen a caminar para desconectar de la rutina. "
        "Aunque el ritmo de la ciudad sea acelerado, estos espacios abiertos permiten conversar sin prisas."
    )
    es_src = RawReadingSource(
        title="Las plazas como refugio al atardecer",
        text=es_text,
        source_name="LinguaLab Starter",
        source_platform="Text",
        published=today,
        kind="short",
        target_lang="es",
        native_lang="zh-CN",
        level="B1-B2",
    )
    es_analysis = ReadingAnalysis(
        title=es_src.title,
        topic="Vida urbana",
        text=es_text,
        translation=(
            "傍晚时分，街区广场上满是出门散步、暂别日常琐事的家庭。"
            "即便城市的节奏再快，这些开放空间依然让人们可以不紧不慢地交谈。"
        ),
        vocab=[
            AnalysisVocab(
                id="desconectar",
                lemma="desconectar",
                surfaceForms=["desconectar"],
                pos="verbo",
                morphology="1.ª conjugación (desconectar de algo)",
                meaning="放松抽离、暂时脱离（日常压力）",
                collocations=[Collocation(target="desconectar de la rutina", native="暂别日常琐事")],
            ),
            AnalysisVocab(
                id="la-rutina",
                lemma="la rutina",
                surfaceForms=["rutina"],
                pos="sustantivo",
                morphology="f., pl. las rutinas",
                meaning="日常惯例、单调的日常",
                collocations=[Collocation(target="romper la rutina", native="打破日常惯性")],
            ),
            AnalysisVocab(
                id="sin-prisas",
                lemma="sin prisas",
                surfaceForms=["sin prisas"],
                pos="locución",
                morphology="locución adverbial",
                meaning="不慌不忙地、从容地",
                collocations=[Collocation(target="conversar sin prisas", native="从容地交谈")],
            ),
        ],
        grammarNotes=[
            AnalysisGrammarNote(
                ruleId="G-08",
                title="Para + Infinitivo (Finalidad)",
                explanation="介词 para 后接动词原形（desconectar），表达散步的目的（“为了放松抽离”），而非原因 por。",
                highlightSpan="salen a caminar para desconectar de la rutina",
                clozeTarget="para desconectar",
                clozeHint="表示目的的介词 + 动词原形",
                newRule=NewRuleMeta(
                    category="ser_estar_por_para",
                    summary="用 para + 动词原形清晰表达动作的目的或意图；注意与表原因的 por 区分。",
                    formula="Verbo + para + Infinitivo",
                    points=[
                        "前后主语一致时直接用 para + 原形。",
                        "若主语不同，则用 para que + 虚拟式。",
                    ],
                    pitfalls=["切勿将表目的的 para 与表原因/经过的 por 混淆。"],
                ),
            ),
            AnalysisGrammarNote(
                ruleId="G-09",
                title="Aunque + Subjuntivo (Concesión)",
                explanation="aunque 搭配虚拟式 sea，弱化让步事实本身的重要性，强调“即便城市节奏很快（也无妨）”。",
                highlightSpan="Aunque el ritmo de la ciudad sea acelerado",
                clozeTarget="sea",
                clozeHint="ser 的第三人称单数虚拟式",
                newRule=NewRuleMeta(
                    category="subjunctive_mood",
                    summary="aunque 后接虚拟式表示假设让步或淡化已知困难，突出主句结果。",
                    formula="Aunque + Subjuntivo, + Oración principal",
                    points=[
                        "接直陈式重在陈述新信息；接虚拟式重在“哪怕……也……”。",
                        "ser 的现在虚拟式为 sea, seas, sea, seamos, sean。",
                    ],
                    pitfalls=["想表达“哪怕/即便”语气时不要一律用直陈式 es。"],
                ),
            ),
        ],
    )

    return {
        "de": (de_src, de_analysis),
        "en": (en_src, en_analysis),
        "ja": (ja_src, ja_analysis),
        "fr": (fr_src, fr_analysis),
        "es": (es_src, es_analysis),
    }


def _seed_en_listening(db: Database, profile) -> str:
    audio_path = db.media / EXAMPLE_AUDIO_FILENAME
    bounds = [(0.0, 3.0), (3.0, 6.0), (6.0, 9.0)]
    duration = synthesize_example_wav(audio_path, bounds)

    units = [
        TranscriptUnit(
            unit_id="u001", start_sec=0.0, end_sec=3.0,
            text="Setting aside ten quiet minutes each morning can transform your reading habit.",
        ),
        TranscriptUnit(
            unit_id="u002", start_sec=3.0, end_sec=6.0,
            text="Instead of chasing long chapters, focus on one short passage and replay it aloud.",
        ),
        TranscriptUnit(
            unit_id="u003", start_sec=6.0, end_sec=9.0,
            text="Over a few weeks, familiar phrases begin to surface naturally in conversation.",
        ),
    ]
    source = RawListeningSource(
        title="Ten Quiet Minutes: Building a Daily Listening Routine",
        source_name="LinguaLab Starter Audio",
        source_platform="Audio",
        media=MediaSource(
            kind="audio",
            audioUrl=f"/api/media/{EXAMPLE_AUDIO_FILENAME}",
            mimeType="audio/wav",
        ),
        published="2026-01-15",
        duration_sec=duration,
        target_lang="en",
        native_lang="zh-CN",
        level="B2",
        units=units,
    )
    analysis = ListeningAnalysis(
        title=source.title,
        topic="Study Habits",
        segments=[
            ListeningSegmentAnalysis(
                unit_ids=["u001"],
                text=units[0].text,
                translation="每天早晨留出十分钟安静时间，就能彻底改变你的阅读习惯。",
                skeletonWords=["Setting", "aside", "quiet", "minutes", "transform", "habit"],
                vocab=[
                    AnalysisVocab(
                        id="set-aside",
                        lemma="set aside",
                        surfaceForms=["Setting aside"],
                        pos="phrasal verb",
                        morphology="set aside / set aside",
                        meaning="留出、专门腾出（时间或资金）",
                        collocations=[Collocation(target="set aside ten minutes", native="留出十分钟")],
                    ),
                ],
                grammarNotes=[
                    AnalysisGrammarNote(
                        ruleId="G-10",
                        title="Gerund Phrase as Subject",
                        explanation="动名词短语 Setting aside ten quiet minutes each morning 充当整句主语，视为单数概念。",
                        highlightSpan="Setting aside ten quiet minutes each morning",
                        clozeTarget="Setting aside",
                        clozeHint="短语动词作主语需用动名词形式",
                        newRule=NewRuleMeta(
                            category="phrasal_collocations",
                            summary="动词或短语动词充当主语时使用 V-ing 动名词形式。",
                            formula="V-ing + Object + Modal/Singular Verb",
                            points=[
                                "短语动词 set aside 变为动名词时只变化中心动词（setting aside）。",
                                "动名词短语作主语时谓语用单数或情态动词。",
                            ],
                            pitfalls=["不要直接用原形 Set aside ... can transform。"],
                        ),
                    ),
                ],
            ),
            ListeningSegmentAnalysis(
                unit_ids=["u002"],
                text=units[1].text,
                translation="与其追逐冗长的章节，不如专注一段短文并大声跟读重听。",
                skeletonWords=["Instead", "chasing", "short", "passage", "replay", "aloud"],
                vocab=[
                    AnalysisVocab(
                        id="passage",
                        lemma="passage",
                        surfaceForms=["passage"],
                        pos="noun",
                        morphology="countable, pl. passages",
                        meaning="（文章的）段落、选段",
                        collocations=[Collocation(target="a short passage", native="一段短文")],
                    ),
                ],
                grammarNotes=[],
            ),
            ListeningSegmentAnalysis(
                unit_ids=["u003"],
                text=units[2].text,
                translation="几周之后，熟悉的表达就会在对话中自然浮现出来。",
                skeletonWords=["weeks", "familiar", "phrases", "surface", "naturally", "conversation"],
                vocab=[
                    AnalysisVocab(
                        id="surface",
                        lemma="surface",
                        surfaceForms=["surface"],
                        pos="verb",
                        morphology="surface, surfaced, surfacing",
                        meaning="浮现、自然涌现",
                        collocations=[Collocation(target="surface naturally", native="自然浮现")],
                    ),
                ],
                grammarNotes=[],
            ),
        ],
    )
    lesson = publish_listening(db, source, units, analysis, profile, is_example=True)
    return lesson.id


def seed_examples(db: Database, languages: list[str] | None = None) -> list[str]:
    """Seed original starter reading lessons (and synthesized WAV English listening lesson).

    Idempotent: skips any (type, targetLang) that already has an example lesson.
    Returns the list of newly created lesson IDs.
    """
    profiles = load_profiles(db)
    requested = list(SUPPORTED_EXAMPLE_LANGS) if not languages else [
        lang for lang in languages if lang in SUPPORTED_EXAMPLE_LANGS
    ]
    if not requested:
        return []

    with db.connect() as con:
        index = read_content_index(con)
    existing_examples = {
        (row.type, row.targetLang) for row in index.lessons if row.isExample
    }

    catalog = _reading_examples()
    seeded: list[str] = []

    for code in requested:
        if code not in profiles or code not in catalog:
            continue
        if ("reading", code) not in existing_examples:
            src, analysis = catalog[code]
            lesson = publish_reading(db, src, analysis, profiles[code], is_example=True)
            seeded.append(lesson.id)
            existing_examples.add(("reading", code))

    if "en" in requested and "en" in profiles and ("listening", "en") not in existing_examples:
        ep_id = _seed_en_listening(db, profiles["en"])
        seeded.append(ep_id)

    return seeded


def clear_examples(db: Database) -> list[str]:
    """Delete all starter example lessons, orphaned example grammar rules, and example media."""
    with db.connect() as con:
        index = read_content_index(con)
    example_ids = [row.id for row in index.lessons if row.isExample]
    removed: list[str] = []
    for lesson_id in example_ids:
        if delete_lesson(db, lesson_id):
            removed.append(lesson_id)

    # Prune any leftover isExample rules with zero occurrences.
    with db.connect(write=True) as con:
        grammar = read_grammar_store(con)
        kept = [r for r in grammar.rules if not (r.isExample and not r.occurrences)]
        if len(kept) != len(grammar.rules):
            kv.put(
                con,
                GRAMMAR_KEY,
                GrammarRulesStore(schemaVersion=2, updatedAt=now(), rules=kept).to_dict(),
            )

    # Ensure synthesized WAV is removed if no longer referenced.
    example_wav = db.media / EXAMPLE_AUDIO_FILENAME
    if example_wav.is_file():
        with db.connect() as con:
            idx = read_content_index(con)
            still_used = False
            for row in idx.lessons:
                if row.type == "listening":
                    raw = kv.get(con, f"content/lesson/{row.id}")
                    if raw and (raw["value"].get("media") or {}).get("audioUrl") == f"/api/media/{EXAMPLE_AUDIO_FILENAME}":
                        still_used = True
                        break
        if not still_used:
            example_wav.unlink(missing_ok=True)
    return removed
