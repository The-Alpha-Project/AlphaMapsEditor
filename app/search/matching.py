#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The editor's name matching, in one place: the .tel tiers, word searches and guarded regular expressions.
Used by .tel (app/locations/owner.py), the panels' lazy searches (app/references/owner.py,
app/spawns/gameobjects/templates.py) and the map search (app/search/owner.py). No database here: the owners
keep querying their own tables (one way in) and use these rules to match.

    tiers(items, name_of, text, fuzzy=1) -> (tier, matches)
        PyPandariaEmu's .tel order, the first tier that matches wins: "exact" (the whole name,
        case-insensitive), "prefix" (names starting with it), with contains=True "contains", then
        "fuzzy" (difflib, cutoff 0.7, the `fuzzy` closest names); ("none", []) when nothing matches.
        Items keep their given order.
    like_patterns(words) -> [str], like_condition(column, words) -> str, escape_like(word)
        SQL LIKE for "every word somewhere in the name"
    words_match(label, words) -> bool       the same test in Python
    compile_regex(pattern, flags) -> re.Pattern   raises RegexRefused (too long, or a pattern that backtracks
                                            badly: a quantifier on a group that holds one, back-references)
    RegexBudget(seconds).check()            raises RegexRefused once a search has run too long

Python's re has no timeout, so a regex is refused up front when it could backtrack badly, names are short
(under 200 characters), and the search checks a time budget between names.
"""

import difflib
import re
import time
from collections.abc import Callable, Sequence

FUZZY_CUTOFF = 0.7  # PyPandariaEmu's (and its legacy find_teleport's) cutoff
MAX_PATTERN = 100
REGEX_SECONDS = 0.5
_NESTED = re.compile(r"\((?:[^()\\]|\\.)*[*+}](?:[^()\\]|\\.)*\)\s*[*+{?]")
_BACKREFERENCE = re.compile(r"\\[1-9]|\(\?P=")
_FLAGS = {"i": re.IGNORECASE, "m": re.MULTILINE, "s": re.DOTALL, "x": re.VERBOSE}


class RegexRefused(ValueError):
    """A regular expression the search does not run."""


def tiers[T](
    items: Sequence[T], name_of: Callable[[T], str], text: str, fuzzy: int = 1, contains: bool = False
) -> tuple[str, list[T]]:
    wanted = text.strip().casefold()
    if not wanted:
        return "none", []
    names = [name_of(item).casefold() for item in items]
    exact = [item for item, name in zip(items, names, strict=True) if name == wanted]
    if exact:
        return "exact", exact
    prefix = [item for item, name in zip(items, names, strict=True) if name.startswith(wanted)]
    if prefix:
        return "prefix", prefix
    if contains:
        inside = [item for item, name in zip(items, names, strict=True) if wanted in name]
        if inside:
            return "contains", inside
    close = set(difflib.get_close_matches(wanted, list(dict.fromkeys(names)), n=fuzzy, cutoff=FUZZY_CUTOFF))
    found = [item for item, name in zip(items, names, strict=True) if name in close]
    return ("fuzzy", found) if found else ("none", [])


def escape_like(word: str) -> str:
    return word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def like_patterns(words: list[str]) -> list[str]:
    return [f"%{escape_like(word)}%" for word in words]


def like_condition(column: str, words: list[str]) -> str:
    return " AND ".join(f"{column} LIKE %s" for _ in words)


def words_match(label: str, words: list[str]) -> bool:
    lower = label.lower()
    return all(word.lower() in lower for word in words)


def compile_regex(pattern: str, flags: str = "") -> re.Pattern[str]:
    if len(pattern) > MAX_PATTERN:
        raise RegexRefused(f"the regex is longer than {MAX_PATTERN} characters")
    if _NESTED.search(pattern):
        raise RegexRefused("the regex repeats a group that repeats itself (it could run for ever)")
    if _BACKREFERENCE.search(pattern):
        raise RegexRefused("back-references are not allowed")
    value = re.IGNORECASE
    for flag in flags:
        value |= _FLAGS[flag]
    try:
        return re.compile(pattern, value)
    except re.error as error:
        raise RegexRefused(f"invalid regex: {error.msg}") from error


class RegexBudget:
    def __init__(self, seconds: float = REGEX_SECONDS) -> None:
        self.deadline = time.monotonic() + seconds

    def check(self) -> None:
        if time.monotonic() > self.deadline:
            raise RegexRefused("the regex took too long")
