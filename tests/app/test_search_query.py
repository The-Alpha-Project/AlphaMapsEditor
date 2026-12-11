#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The search query language (app/search/query.py) and the shared matching (app/search/matching.py)."""

import pytest

from app.search.matching import RegexRefused, compile_regex, tiers
from app.search.query import And, Not, Or, QueryError, Term, is_single_plain, parse, types_of


def term(value: str, type_: str | None = None, kind: str = "word") -> Term:
    return Term(type_, kind, value)


def shape(node: object) -> object:
    """The tree without positions, for comparing."""
    if isinstance(node, Term):
        return (node.type, node.kind, node.value, node.flags)
    if isinstance(node, Not):
        return ("NOT", shape(node.operand))
    if isinstance(node, And):
        return ("AND", *[shape(one) for one in node.operands])
    assert isinstance(node, Or)
    return ("OR", *[shape(one) for one in node.operands])


def test_precedence_not_then_and_then_or() -> None:
    assert shape(parse("a OR b AND NOT c")) == (
        "OR",
        (None, "word", "a", ""),
        ("AND", (None, "word", "b", ""), ("NOT", (None, "word", "c", ""))),
    )


def test_side_by_side_terms_mean_and_and_parentheses_group() -> None:
    assert shape(parse("a b")) == ("AND", (None, "word", "a", ""), (None, "word", "b", ""))
    assert shape(parse("(a OR b) c")) == (
        "AND",
        ("OR", (None, "word", "a", ""), (None, "word", "b", "")),
        (None, "word", "c", ""),
    )
    assert shape(parse("NOT (a OR b)")) == ("NOT", ("OR", (None, "word", "a", ""), (None, "word", "b", "")))


def test_types_aliases_quotes_regex_and_numbers() -> None:
    node = parse('npc: wolf AND NOT young OR o:"Wanted Poster" OR q: /^hog+er$/i OR t: 593')
    assert shape(node) == (
        "OR",
        ("AND", ("npc", "word", "wolf", ""), ("NOT", (None, "word", "young", ""))),
        ("go", "phrase", "Wanted Poster", ""),
        ("quest", "regex", "^hog+er$", "i"),
        ("tel", "number", "593", ""),
    )
    assert shape(parse("npc:wolf")) == ("npc", "word", "wolf", "")
    assert shape(parse(r"/a\/b/")) == (None, "regex", r"a\/b", "")


def test_lowercase_operators_are_words() -> None:
    assert shape(parse("wolf and boar")) == (
        "AND",
        (None, "word", "wolf", ""),
        (None, "word", "and", ""),
        (None, "word", "boar", ""),
    )


@pytest.mark.parametrize(
    ("text", "position", "fragment"),
    [
        ("", 0, "empty"),
        ('"wolf', 0, "not closed"),
        ("/wolf", 0, "not closed"),
        ("/wolf/q", 6, "unknown regex flag"),
        ("(wolf", 0, "not closed"),
        ("wolf)", 4, "without its"),
        ("wolf AND", 8, "ends"),
        ("OR wolf", 0, "both sides"),
        ("npc:", 4, "after npc:"),
        ("()", 0, "empty parentheses"),
    ],
)
def test_errors_say_what_and_where(text: str, position: int, fragment: str) -> None:
    with pytest.raises(QueryError) as caught:
        parse(text)
    assert caught.value.position == position
    assert fragment in caught.value.message


def test_types_of_and_single_plain() -> None:
    assert types_of(parse("npc: wolf AND NOT young")) == {"npc", "go", "tel"}
    assert types_of(parse("npc: wolf OR quest: hogger")) == {"npc", "go"}
    assert is_single_plain(parse("rabbit")) and is_single_plain(parse('"Wanted Poster"'))
    assert not is_single_plain(parse("/rab/")) and not is_single_plain(parse("a b"))


def test_regex_guard() -> None:
    assert compile_regex("^young", "").search("Young Wolf")
    for pattern in ("(a+)+", "(x*)*y", r"(\w+)\1", "a" * 101):
        with pytest.raises(RegexRefused):
            compile_regex(pattern, "")
    with pytest.raises(RegexRefused):
        compile_regex("(unclosed", "")


def test_tiers_exact_prefix_contains_fuzzy() -> None:
    names = ["Rabbit", "Rabbit Den", "Brown Rabbit", "Hogger"]
    assert tiers(names, str, "rabbit", contains=True) == ("exact", ["Rabbit"])
    assert tiers(names, str, "rab", contains=True) == ("prefix", ["Rabbit", "Rabbit Den"])
    assert tiers(names, str, "brown", contains=True) == ("prefix", ["Brown Rabbit"])
    assert tiers(names, str, "den", contains=True) == ("contains", ["Rabbit Den"])
    assert tiers(names, str, "den") == ("none", [])
    assert tiers(names, str, "hoger") == ("fuzzy", ["Hogger"])


def test_owner_sets_not_quests_ignored_and_order() -> None:
    import time

    from app.search.owner import Hit, SearchOwner, _Index, _Named

    def hit(type_: str, id_: int, name: str, map_id: int = 0, ignored: bool = False) -> Hit:
        return Hit(type_, id_, id_, name, "", map_id, 0.0, 0.0, 0.0, ignored)

    hits = {
        ("npc", 1): hit("npc", 1, "Young Wolf"),
        ("npc", 2): hit("npc", 2, "Gray Wolf"),
        ("npc", 3): hit("npc", 3, "Boar", map_id=1),
        ("npc", 4): hit("npc", 4, "Gray Wolf", ignored=True),
        ("go", 5): hit("go", 5, "Wanted Poster"),
        ("tel", 6): hit("tel", 6, "Wolf Den"),
    }
    named = {
        "npc": [
            _Named("npc", 10, "Young Wolf", "", [("npc", 1)]),
            _Named("npc", 11, "Gray Wolf", "", [("npc", 2), ("npc", 4)]),
            _Named("npc", 12, "Boar", "", [("npc", 3)]),
        ],
        "go": [_Named("go", 13, "Wanted Poster", "", [("go", 5)])],
        "quest": [_Named("quest", 176, 'Wanted: "Hogger"', "", [("go", 5), ("npc", 2)])],
        "tel": [_Named("tel", 6, "Wolf Den", "", [("tel", 6)])],
    }
    universe = {type_: {key for key in hits if key[0] == type_} for type_ in ("npc", "go", "tel")}
    index = _Index(hits, named, {"npc": {1: ("npc", 1), 2: ("npc", 2)}, "go": {5: ("go", 5)}}, universe)
    owner = SearchOwner.__new__(SearchOwner)
    owner._cached = (time.monotonic() + 3600, index)
    import threading

    owner._lock = threading.Lock()

    def ids(text: str, **options: object) -> list[tuple[str, int]]:
        return [(one.type, one.id) for one in owner.search(text, 0, **options).hits]  # type: ignore[arg-type]

    assert ids("npc: wolf AND NOT young") == [("npc", 2)]  # the ignored Gray Wolf is left out
    assert ("npc", 4) in ids("npc: wolf AND NOT young", include_ignored=True)
    assert ids("NOT npc: wolf") == [("npc", 3)]  # NOT within the query's types: npc only
    assert set(ids("quest: hogger")) == {("go", 5), ("npc", 2)}  # its givers' and enders' spawns
    assert ids("wolf OR boar")[-1] == ("npc", 3)  # the current map first
    assert ids("npc: 2") == [("npc", 2)]  # a spawn id
    assert ids("wolf den") == [("tel", 6)]  # contains, both words
    assert ids('"wolf den"') == [("tel", 6)]  # one plain phrase: the tiers (exact)
    assert ids("wolf") == [("tel", 6)]  # one plain word: prefix beats contains
    result = owner.search("wolf OR boar", 0, limit=1)  # the list is capped per type
    assert result.counts == {"npc": 3, "tel": 1} and len(result.hits) == 2
