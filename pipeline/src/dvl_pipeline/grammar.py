"""Shared grammar identity checks for analysis chunks and final publication."""
import re

from .models import Analysis, CodexReadingAnalysis, GrammarRule


def _canonical(title: str) -> str:
    return "".join(title.casefold().split()).replace("…", "...")


def register_rules(rules: dict[str, GrammarRule], analysis: Analysis) -> None:
    """Extend a private catalog in source order, rejecting inconsistent IDs and titles."""
    titles = {_canonical(r.title): r.id for r in rules.values()}
    passages = [analysis] if isinstance(analysis, CodexReadingAnalysis) else analysis.segments
    for passage in passages:
        for note in passage.grammarNotes:
            rule_id = note.ruleId
            title = _canonical(note.title)
            if rule_id in rules:
                if _canonical(rules[rule_id].title) != title:
                    raise ValueError(f"{rule_id} is already {rules[rule_id].title!r}")
            elif title in titles:
                raise ValueError(f"use {titles[title]} for {note.title!r}")
            elif not note.newRule or not re.fullmatch(r"G-[0-9]{2,}", rule_id):
                raise ValueError(f"unknown rule {rule_id}, provide G-xx id and newRule metadata")
            else:
                rules[rule_id] = GrammarRule(
                    id=rule_id, title=note.title, occurrences=[], isExample=False,
                    **note.newRule.model_dump())
                titles[title] = rule_id
            rules[rule_id].isExample = False
