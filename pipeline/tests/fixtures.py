"""Small synthetic fixtures. No live services."""
from dvl_pipeline.models import (
    CodexListeningAnalysis, CodexReadingAnalysis, GrammarRulesStore,
    TranscriptUnit, Tweet, Video,
)

NOW = "2026-12-16T10:30:00Z"
VID = "aB_012345-6"
VIDEO = Video(video_id=VID, title="Thema", published=NOW, duration_sec=12.5,
              url=f"https://www.youtube.com/watch?v={VID}")
TEXT = "Das lässt sich ändern."
POST = Tweet(id="123", text=TEXT, published=NOW, url="https://x.com/UlrichSiegmund/status/123")
UNITS = [
    TranscriptUnit(unit_id="u001", start_sec=0.0, end_sec=3.4, text="Das lässt"),
    TranscriptUnit(unit_id="u002", start_sec=3.4, end_sec=4.75, text="sich ändern"),
    TranscriptUnit(unit_id="u003", start_sec=5.0, end_sec=7.25, text="Es geht"),
]
CATALOG = GrammarRulesStore(schemaVersion=1, updatedAt=NOW, rules=[])
NOTE = dict(ruleId="G-01", title="lassen + sich", explanationZh="被动替代。",
            highlightSpan="lässt sich ändern", clozeTarget="lässt sich", clozeHintZh="可",
            newRule=dict(category="passive_alt", summaryZh="被动替代",
                         formula="lassen + sich + Inf.", pointsZh=["变位"], pitfallsZh=[]))
VOCAB = dict(id="aendern", lemma="ändern", pos="Verb", meaningZh="改变",
             morphology=None, surfaceForms=["ändern"], collocations=None)
READ = CodexReadingAnalysis(topic="Reform", textDe=TEXT, translationZh="这可以改变。",
                            vocab=[VOCAB], grammarNotes=[NOTE])
LISTEN = CodexListeningAnalysis(topic="Reform", title="Änderung", segments=[
    dict(unit_ids=["u001", "u002"], textDe=TEXT, translationZh="这可以改变。",
         skeletonWords=["ändern"], vocab=[VOCAB], grammarNotes=[NOTE]),
    dict(unit_ids=["u003"], textDe="Es geht.", translationZh="可以的。",
         skeletonWords=["geht"], vocab=[], grammarNotes=[]),
])
