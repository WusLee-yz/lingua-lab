import json
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .db import Database, atomic_write

CODE = r"^[a-z]{2,8}(-[a-z0-9]{2,8})?$"
Code = Annotated[str, Field(pattern=CODE)]
Text = Annotated[str, Field(min_length=1, pattern=r"\S")]


class StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)


class SpecialChars(StrictModel):
    lower: list[str]
    upper: list[str]


class Category(StrictModel):
    id: Text
    label: dict[str, Text] = Field(min_length=1)


class ReadingAidConfig(StrictModel):
    display: Literal["ruby"]
    label: dict[str, Text] = Field(min_length=1)


class ArticleGenderRule(StrictModel):
    pattern: Text
    code: Text
    label: dict[str, Text] = Field(min_length=1)

    @field_validator("pattern")
    @classmethod
    def valid_pattern(cls, value: str) -> str:
        try:
            re.compile(value)
        except (re.error, OverflowError, RecursionError) as exc:
            raise ValueError("Invalid article gender regex") from exc
        return value


class ArticleGenderConfig(StrictModel):
    maskOnFlashcard: bool = True
    articles: list[ArticleGenderRule]


class DictionaryLinkDef(StrictModel):
    id: Text
    label: Text
    urlTemplate: Text

    @field_validator("urlTemplate")
    @classmethod
    def valid_template(cls, value: str) -> str:
        if not value.startswith("https://") or "{q}" not in value or re.search(r"[\s\x00-\x1f\x7f-\x9f]", value):
            raise ValueError("Expected an HTTPS URL containing {q} without whitespace or control characters")
        return value


class LanguageProfile(StrictModel):
    code: Code
    name: Text
    nativeName: Text
    direction: Literal["ltr", "rtl"]
    wordSegmentation: Literal["whitespace", "segmenter"]
    caseSensitiveDictation: bool
    specialChars: SpecialChars
    fontFamily: Literal["serif-latin", "serif-cjk", "serif-rtl"]
    defaultLevel: Text
    levels: list[Text] = Field(min_length=1)
    captionLangs: list[Annotated[str, Field(pattern=r"^[A-Za-z0-9-]+$")]] = Field(min_length=1)
    whisperLang: Text
    stripArticlePattern: str
    grammarCategories: list[Category] = Field(min_length=1)
    promptHints: str
    readingAid: ReadingAidConfig | None = None
    articleGender: ArticleGenderConfig | None = None
    dictionaries: list[DictionaryLinkDef] | None = None
    diacriticHint: bool = False

    @model_validator(mode="after")
    def consistent(self):
        if self.defaultLevel not in self.levels:
            raise ValueError("defaultLevel must appear in levels")
        if len({c.id for c in self.grammarCategories}) != len(self.grammarCategories):
            raise ValueError("duplicate grammar category")
        return self


def load_profiles(db: Database | None = None) -> dict[str, LanguageProfile]:
    db = db or Database()
    profiles = {}
    for code, fallback in DEFAULTS.items():
        try:
            profile = LanguageProfile.model_validate_json((db.builtins / f"{code}.json").read_bytes())
            if profile.code != code:
                raise ValueError("wrong profile code")
        except (OSError, ValueError):
            profile = LanguageProfile.model_validate(fallback)
        profiles[code] = profile
    for path in sorted(db.custom.glob("*.json")):
        if path.stem in DEFAULTS or path.is_symlink():
            continue
        try:
            profile = LanguageProfile.model_validate_json(path.read_bytes())
            if profile.code == path.stem:
                profiles[profile.code] = profile
        except (OSError, ValueError):
            continue
    return profiles


def save_profile(db, profile):
    if profile.code in DEFAULTS:
        raise ValueError("built-in profile")
    atomic_write(db.custom / f"{profile.code}.json", profile.model_dump_json(indent=2).encode())


def delete_profile(db, code):
    if not re.fullmatch(CODE, code) or code in DEFAULTS:
        raise ValueError("invalid or built-in profile")
    (db.custom / f"{code}.json").unlink(missing_ok=True)


# Embedding the original JSON keeps offline installations independent of the Astro tree.
DEFAULTS = {
    "de": json.loads(r'''{
  "code": "de",
  "name": "German",
  "nativeName": "Deutsch",
  "direction": "ltr",
  "wordSegmentation": "whitespace",
  "caseSensitiveDictation": true,
  "specialChars": {
    "lower": ["ä", "ö", "ü", "ß"],
    "upper": ["Ä", "Ö", "Ü"]
  },
  "fontFamily": "serif-latin",
  "defaultLevel": "B1-B2",
  "levels": ["A1", "A2", "B1", "B1-B2", "B2", "C1"],
  "captionLangs": ["de", "de-DE", "de-AT", "de-CH"],
  "whisperLang": "de",
  "stripArticlePattern": "^(der|die|das)\\s+",
  "grammarCategories": [
    { "id": "verbs_tenses", "label": { "zh": "动词与时态", "en": "Verbs & Tenses" } },
    { "id": "syntax_clauses", "label": { "zh": "句法从句", "en": "Syntax & Clauses" } },
    { "id": "passive_alt", "label": { "zh": "被动与替代", "en": "Passive & Alternatives" } },
    { "id": "subjunctive", "label": { "zh": "虚拟式", "en": "Subjunctive" } },
    { "id": "prepositions_case", "label": { "zh": "介词与格", "en": "Prepositions & Case" } }
  ],
  "articleGender": {
    "maskOnFlashcard": true,
    "articles": [
      { "pattern": "^der\\s+", "code": "M", "label": {"zh": "阳性", "en": "Masc.", "ja": "男性", "fr": "Masc.", "es": "Masc.", "de": "Mask."} },
      { "pattern": "^die\\s+", "code": "F", "label": {"zh": "阴性", "en": "Fem.", "ja": "女性", "fr": "Fém.", "es": "Fem.", "de": "Fem."} },
      { "pattern": "^das\\s+", "code": "N", "label": {"zh": "中性", "en": "Neut.", "ja": "中性", "fr": "Neutre", "es": "Neutro", "de": "Neutr."} }
    ]
  },
  "dictionaries": [
    { "id": "dwds", "label": "DWDS", "urlTemplate": "https://www.dwds.de/wb/{q}" },
    { "id": "duden", "label": "Duden", "urlTemplate": "https://www.duden.de/suchen/dudenonline/{q}" },
    { "id": "wiktionary", "label": "Wiktionary", "urlTemplate": "https://de.wiktionary.org/wiki/{q}" },
    { "id": "forvo", "label": "Forvo", "urlTemplate": "https://forvo.com/search/{q}/de/" }
  ],
  "diacriticHint": false,
  "promptHints": "Use the nominative singular with its definite article for nouns and include the plural in morphology. Give verb infinitives, mark separable prefixes (e.g. an·fangen), and include 3. Sg. Präsens, Präteritum and Perfekt in morphology. Explain case government and verb position in context."
}
'''),
    "en": json.loads(r'''{
  "code": "en",
  "name": "English",
  "nativeName": "English",
  "direction": "ltr",
  "wordSegmentation": "whitespace",
  "caseSensitiveDictation": false,
  "specialChars": { "lower": [], "upper": [] },
  "fontFamily": "serif-latin",
  "defaultLevel": "B2",
  "levels": ["A1", "A2", "B1", "B1-B2", "B2", "C1", "C2"],
  "captionLangs": ["en", "en-US", "en-GB", "en-AU", "en-CA"],
  "whisperLang": "en",
  "stripArticlePattern": "^(the|a|an)\\s+",
  "grammarCategories": [
    { "id": "verbs_tenses", "label": { "zh": "动词与时态", "en": "Verbs & Tenses" } },
    { "id": "clauses_syntax", "label": { "zh": "从句与句法", "en": "Clauses & Syntax" } },
    { "id": "phrasal_collocations", "label": { "zh": "短语动词与搭配", "en": "Phrasal Verbs & Collocations" } },
    { "id": "conditionals_modals", "label": { "zh": "条件句与情态动词", "en": "Conditionals & Modals" } },
    { "id": "prepositions_articles", "label": { "zh": "介词与冠词", "en": "Prepositions & Articles" } }
  ],
  "dictionaries": [
    { "id": "cambridge", "label": "Cambridge", "urlTemplate": "https://dictionary.cambridge.org/dictionary/english/{q}" },
    { "id": "merriam-webster", "label": "Merriam-Webster", "urlTemplate": "https://www.merriam-webster.com/dictionary/{q}" },
    { "id": "forvo", "label": "Forvo", "urlTemplate": "https://forvo.com/search/{q}/en/" }
  ],
  "diacriticHint": false,
  "promptHints": "Use base forms for verbs and singular lemmas for count nouns. Record irregular inflections and countability. Note connected speech and register where relevant. Keep phrasal verbs together and explain aspect, modals and article choices in context."
}
'''),
    "ja": json.loads(r'''{
  "code": "ja",
  "name": "Japanese",
  "nativeName": "日本語",
  "direction": "ltr",
  "wordSegmentation": "segmenter",
  "caseSensitiveDictation": false,
  "specialChars": { "lower": [], "upper": [] },
  "fontFamily": "serif-cjk",
  "defaultLevel": "N3-N2",
  "levels": ["N5", "N4", "N3", "N3-N2", "N2", "N1"],
  "captionLangs": ["ja", "ja-JP"],
  "whisperLang": "ja",
  "stripArticlePattern": "",
  "grammarCategories": [
    { "id": "particles", "label": { "zh": "助词", "en": "Particles" } },
    { "id": "verb_conjugation", "label": { "zh": "动词活用", "en": "Verb Conjugation" } },
    { "id": "keigo_style", "label": { "zh": "敬语与语体", "en": "Honorifics & Register" } },
    { "id": "clause_connectors", "label": { "zh": "从句与连接表达", "en": "Clauses & Connectors" } },
    { "id": "expressions_nuance", "label": { "zh": "表达与语感", "en": "Expressions & Nuance" } }
  ],
  "readingAid": {
    "display": "ruby",
    "label": { "zh": "振假名", "en": "Furigana", "ja": "ふりがな", "fr": "Furigana", "es": "Furigana", "de": "Furigana" }
  },
  "dictionaries": [
    { "id": "jisho", "label": "Jisho", "urlTemplate": "https://jisho.org/search/{q}" },
    { "id": "weblio", "label": "Weblio", "urlTemplate": "https://www.weblio.jp/content/{q}" },
    { "id": "forvo", "label": "Forvo", "urlTemplate": "https://forvo.com/search/{q}/ja/" }
  ],
  "diacriticHint": false,
  "promptHints": "Use dictionary forms for verbs and adjectives and supply kana readings for kanji. Keep surface forms in the original script without inserted spaces. Explain particles, conjugation and politeness in context."
}
'''),
    "fr": json.loads(r'''{
  "code": "fr",
  "name": "French",
  "nativeName": "Français",
  "direction": "ltr",
  "wordSegmentation": "whitespace",
  "caseSensitiveDictation": false,
  "specialChars": {
    "lower": ["é", "è", "ê", "ë", "à", "â", "ç", "î", "ï", "ô", "ù", "û", "œ"],
    "upper": ["É", "È", "Ê", "À", "Ç", "Œ"]
  },
  "fontFamily": "serif-latin",
  "defaultLevel": "B1-B2",
  "levels": ["A1", "A2", "B1", "B1-B2", "B2", "C1"],
  "captionLangs": ["fr", "fr-FR", "fr-CA", "fr-BE", "fr-CH"],
  "whisperLang": "fr",
  "stripArticlePattern": "^((le|la|les)\\s+|l['’]\\s*)",
  "grammarCategories": [
    { "id": "verbs_tenses", "label": { "zh": "动词与时态", "en": "Verbs & Tenses" } },
    { "id": "pronouns_syntax", "label": { "zh": "代词与句法", "en": "Pronouns & Syntax" } },
    { "id": "subjunctive_mood", "label": { "zh": "虚拟式与语气", "en": "Subjunctive & Mood" } },
    { "id": "prepositions_articles", "label": { "zh": "介词与冠词", "en": "Prepositions & Articles" } },
    { "id": "idioms_nuance", "label": { "zh": "惯用语与语感", "en": "Idioms & Nuance" } }
  ],
  "articleGender": {
    "maskOnFlashcard": true,
    "articles": [
      { "pattern": "^(le|un)\\s+", "code": "M", "label": {"zh": "阳性", "en": "Masc.", "ja": "男性", "fr": "Masc.", "es": "Masc.", "de": "Mask."} },
      { "pattern": "^(la|une)\\s+", "code": "F", "label": {"zh": "阴性", "en": "Fem.", "ja": "女性", "fr": "Fém.", "es": "Fem.", "de": "Fem."} },
      { "pattern": "^l['’]\\s*", "code": "M/F", "label": {"zh": "阳性/阴性", "en": "Masc./Fem.", "ja": "男性/女性", "fr": "Masc./Fém.", "es": "Masc./Fem.", "de": "Mask./Fem."} }
    ]
  },
  "dictionaries": [
    { "id": "larousse", "label": "Larousse", "urlTemplate": "https://www.larousse.fr/dictionnaires/francais/{q}" },
    { "id": "wordreference", "label": "WordReference", "urlTemplate": "https://www.wordreference.com/fren/{q}" },
    { "id": "forvo", "label": "Forvo", "urlTemplate": "https://forvo.com/search/{q}/fr/" }
  ],
  "diacriticHint": true,
  "promptHints": "Give nouns with their definite article and indicate gender even after elision. Use infinitives and include reflexive pronouns when appropriate. Note the auxiliary (avoir or être) in morphology. Point out liaison and elision in context. Explain agreement, object pronoun order and mood."
}
'''),
    "es": json.loads(r'''{
  "code": "es",
  "name": "Spanish",
  "nativeName": "Español",
  "direction": "ltr",
  "wordSegmentation": "whitespace",
  "caseSensitiveDictation": false,
  "specialChars": {
    "lower": ["á", "é", "í", "ó", "ú", "ü", "ñ", "¿", "¡"],
    "upper": ["Á", "É", "Í", "Ó", "Ú", "Ü", "Ñ"]
  },
  "fontFamily": "serif-latin",
  "defaultLevel": "B1-B2",
  "levels": ["A1", "A2", "B1", "B1-B2", "B2", "C1"],
  "captionLangs": ["es", "es-ES", "es-MX", "es-419", "es-AR"],
  "whisperLang": "es",
  "stripArticlePattern": "^(el|la|los|las)\\s+",
  "grammarCategories": [
    { "id": "verbs_tenses", "label": { "zh": "动词与时态", "en": "Verbs & Tenses" } },
    { "id": "ser_estar_por_para", "label": { "zh": "ser 与 estar、por 与 para", "en": "Ser vs. Estar & Por vs. Para" } },
    { "id": "subjunctive_mood", "label": { "zh": "虚拟式与语气", "en": "Subjunctive & Mood" } },
    { "id": "pronouns_clauses", "label": { "zh": "代词与从句", "en": "Pronouns & Clauses" } },
    { "id": "prepositions_idioms", "label": { "zh": "介词与惯用语", "en": "Prepositions & Idioms" } }
  ],
  "articleGender": {
    "maskOnFlashcard": true,
    "articles": [
      { "pattern": "^(el|un|los)\\s+", "code": "M", "label": {"zh": "阳性", "en": "Masc.", "ja": "男性", "fr": "Masc.", "es": "Masc.", "de": "Mask."} },
      { "pattern": "^(la|una|las)\\s+", "code": "F", "label": {"zh": "阴性", "en": "Fem.", "ja": "女性", "fr": "Fém.", "es": "Fem.", "de": "Fem."} }
    ]
  },
  "dictionaries": [
    { "id": "rae", "label": "RAE", "urlTemplate": "https://dle.rae.es/{q}" },
    { "id": "wordreference", "label": "WordReference", "urlTemplate": "https://www.wordreference.com/esen/{q}" },
    { "id": "forvo", "label": "Forvo", "urlTemplate": "https://forvo.com/search/{q}/es/" }
  ],
  "diacriticHint": true,
  "promptHints": "Give nouns with their definite article and record gender and irregular plurals. Use infinitives including pronominal -se where relevant. Note irregular stem changes in morphology. Explain subjunctive triggers, clitic placement, ser versus estar and por versus para."
}
'''),
}
