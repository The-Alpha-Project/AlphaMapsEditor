#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The emote dropdowns' plain names and sets (app/spawns/creatures/emotes.py)."""

from typing import Any, cast

from app.lookups.owner import Emote, LookupOwner
from app.spawns.creatures.emotes import emote_choices, plain_name


class _Lookups:
    def emotes(self) -> list[Emote]:
        return [
            Emote(0, None, 0),
            Emote(1, "EmoteTalk", 140),
            Emote(8, "EmoteWork", 0),
            Emote(26, "EmoteStand", 0x2),
            Emote(28, "EmoteWork", 0),
            Emote(56, "Attack1HPierce", 0),
        ]


def _choices(as_state: bool) -> list[list[Any]]:
    return emote_choices(cast(LookupOwner, _Lookups()), as_state)


def test_plain_names_come_from_the_animation() -> None:
    assert plain_name("EmoteTalkExclamation") == "Talk exclamation"
    assert plain_name("Attack2HLoosePierce") == "Attack 2H loose pierce"
    assert plain_name("Attack2HL") == "Attack 2HL"
    assert plain_name("ReadyUnarmed") == "Ready unarmed"
    assert plain_name("UseStandingLoop") == "Use standing loop"


def test_states_leave_out_what_the_client_never_plays_as_a_state() -> None:
    assert _choices(True) == [[56, "Attack 1H pierce"], [1, "Talk"], [8, "Work"], [28, "Work 2"]]


def test_one_off_emotes_include_every_animation() -> None:
    assert [pair[0] for pair in _choices(False)] == [56, 26, 1, 8, 28]
