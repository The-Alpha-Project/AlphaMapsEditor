#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The search query language (the minimap's search and .find), parsed into a tree. No database here.

    parse(text) -> Node            raises QueryError(message, position) for an invalid query
    types_of(node) -> set[str]     the object types a query names (for NOT)
    is_single_plain(node) -> bool  one word, "phrase" or number alone: matched with the .tel tiers

Language:
    term      <thing> (every type) or <type>: <thing>; types npc, go, quest, tel (aliases n, o, q, t);
              "npc:wolf" without the space works too
    thing     a word, a "quoted phrase", a /regex/ (case-insensitive; flags i, m, s, x after the closing
              slash), or a number (an id)
    operators AND, OR, NOT in capitals, and parentheses; NOT binds tightest, then AND, then OR; terms side
              by side without an operator mean AND

Grammar:
    or   := and ("OR" and)*
    and  := not (["AND"] not)*
    not  := "NOT" not | primary
    primary := "(" or ")" | term
"""

from dataclasses import dataclass

TYPES = {
    "npc": "npc",
    "n": "npc",
    "go": "go",
    "o": "go",
    "quest": "quest",
    "q": "quest",
    "tel": "tel",
    "t": "tel",
}
OPERATORS = {"AND", "OR", "NOT"}
REGEX_FLAGS = set("imsx")
MAX_QUERY = 500  # characters


class QueryError(ValueError):
    def __init__(self, message: str, position: int) -> None:
        super().__init__(f"{message} (at {position + 1})")
        self.message = message
        self.position = position  # 0-based index into the query


@dataclass(frozen=True)
class Term:
    type: str | None  # "npc", "go", "quest", "tel", or None: every type
    kind: str  # "word", "phrase", "regex" or "number"
    value: str
    flags: str = ""
    position: int = 0


@dataclass(frozen=True)
class Not:
    operand: Node


@dataclass(frozen=True)
class And:
    operands: tuple[Node, ...]


@dataclass(frozen=True)
class Or:
    operands: tuple[Node, ...]


type Node = Term | Not | And | Or


@dataclass(frozen=True)
class _Token:
    kind: str  # "(", ")", "op", "type", "word", "phrase", "regex", "end"
    value: str
    position: int
    flags: str = ""


def _tokens(text: str) -> list[_Token]:
    found: list[_Token] = []
    i = 0
    while i < len(text):
        char = text[i]
        if char.isspace():
            i += 1
            continue
        if char in "()":
            tokens, i = [_Token(char, char, i)], i + 1
        elif char == '"':
            tokens, i = _phrase(text, i)
        elif char == "/":
            tokens, i = _regex(text, i)
        else:
            tokens, i = _word(text, i)
        found.extend(tokens)
    found.append(_Token("end", "", len(text)))
    return found


def _phrase(text: str, i: int) -> tuple[list[_Token], int]:
    end = text.find('"', i + 1)
    if end < 0:
        raise QueryError('a "quoted phrase" is not closed', i)
    if end == i + 1:
        raise QueryError('an empty "" phrase', i)
    return [_Token("phrase", text[i + 1 : end], i)], end + 1


def _regex(text: str, i: int) -> tuple[list[_Token], int]:
    j = i + 1
    while j < len(text) and text[j] != "/":
        j += 2 if text[j] == "\\" else 1
    if j >= len(text):
        raise QueryError("a /regex/ is not closed", i)
    pattern = text[i + 1 : j]
    if not pattern:
        raise QueryError("an empty // regex", i)
    k = j + 1
    while k < len(text) and text[k].isalpha():
        if text[k] not in REGEX_FLAGS:
            raise QueryError(f"unknown regex flag '{text[k]}' (use i, m, s or x)", k)
        k += 1
    return [_Token("regex", pattern, i, text[j + 1 : k])], k


def _word(text: str, i: int) -> tuple[list[_Token], int]:
    j = i
    while j < len(text) and not text[j].isspace() and text[j] not in '()"':
        j += 1
    word = text[i:j]
    head, colon, rest = word.partition(":")
    if colon and head.lower() in TYPES:
        tokens = [_Token("type", TYPES[head.lower()], i)]
        if rest:
            tokens.append(_Token("word", rest, i + len(head) + 1))
        return tokens, j
    if word in OPERATORS:
        return [_Token("op", word, i)], j
    return [_Token("word", word, i)], j


class _Parser:
    def __init__(self, text: str) -> None:
        self.tokens = _tokens(text)
        self.index = 0

    def peek(self) -> _Token:
        return self.tokens[self.index]

    def take(self) -> _Token:
        token = self.tokens[self.index]
        self.index += 1
        return token

    def parse(self) -> Node:
        if self.peek().kind == "end":
            raise QueryError("the query is empty", 0)
        node = self.or_()
        token = self.peek()
        if token.kind == ")":
            raise QueryError("a ')' without its '('", token.position)
        if token.kind != "end":
            raise QueryError(f"unexpected '{token.value}'", token.position)
        return node

    def or_(self) -> Node:
        operands = [self.and_()]
        while self.peek().kind == "op" and self.peek().value == "OR":
            self.take()
            operands.append(self.and_())
        return operands[0] if len(operands) == 1 else Or(tuple(operands))

    def and_(self) -> Node:
        operands = [self.not_()]
        while True:
            token = self.peek()
            if token.kind == "op" and token.value == "AND":
                self.take()
                operands.append(self.not_())
            elif token.kind in ("(", "type", "word", "phrase", "regex") or (
                token.kind == "op" and token.value == "NOT"
            ):
                operands.append(self.not_())  # side by side: AND
            else:
                break
        return operands[0] if len(operands) == 1 else And(tuple(operands))

    def not_(self) -> Node:
        token = self.peek()
        if token.kind == "op" and token.value == "NOT":
            self.take()
            return Not(self.not_())
        return self.primary()

    def primary(self) -> Node:
        token = self.take()
        if token.kind == "(":
            if self.peek().kind == ")":
                raise QueryError("empty parentheses", token.position)
            node = self.or_()
            closing = self.take()
            if closing.kind != ")":
                raise QueryError("a '(' is not closed", token.position)
            return node
        type_ = None
        if token.kind == "type":
            type_ = token.value
            token = self.take()
            if token.kind not in ("word", "phrase", "regex"):
                raise QueryError(f'expected a word, "phrase" or /regex/ after {type_}:', token.position)
        if token.kind == "word":
            kind = "number" if token.value.isdigit() else "word"
            return Term(type_, kind, token.value, position=token.position)
        if token.kind in ("phrase", "regex"):
            return Term(type_, token.kind, token.value, token.flags, token.position)
        if token.kind == "end":
            raise QueryError("the query ends where a term should follow", token.position)
        if token.kind == "op":
            raise QueryError(f"{token.value} needs a term on both sides", token.position)
        raise QueryError(f"unexpected '{token.value}'", token.position)


def parse(text: str) -> Node:
    if len(text) > MAX_QUERY:
        raise QueryError(f"the query is longer than {MAX_QUERY} characters", MAX_QUERY)
    return _Parser(text).parse()


def types_of(node: Node) -> set[str]:
    if isinstance(node, Term):
        if node.type is None:
            return {"npc", "go", "tel"}
        return {"npc", "go"} if node.type == "quest" else {node.type}
    if isinstance(node, Not):
        return types_of(node.operand)
    found: set[str] = set()
    for operand in node.operands:
        found |= types_of(operand)
    return found


def is_single_plain(node: Node) -> bool:
    return isinstance(node, Term) and node.kind in ("word", "phrase", "number")
