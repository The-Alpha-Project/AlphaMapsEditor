#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The emotes an NPC can play, as plain names for dropdowns (Emotes.dbc, through the lookup cache).

    emote_choices(lookups, as_state) -> [[id, name]]   sorted by name

as_state: the ones the 0.5.3 client plays as a lasting state ("Keeps doing", creature_addon.emote_state): an
animation and not EmoteFlags 0x2 (Unit_C.cpp PlayEmoteAnimation). Otherwise every emote with an animation (a
one-off emote, as a waypoint script's EMOTE command plays it). Emotes.dbc has no names; the name is the
animation's (EmoteTalk -> Talk, Attack1HPierce -> Attack 1H pierce). Emotes sharing an animation are told
apart by a number after the name; the stored id stays visible in grey or on hover. No database.
"""

import re

from app.lookups.owner import LookupOwner

NEVER_AS_STATE = 0x2


def plain_name(animation: str) -> str:
    words = re.findall(r"\d+[A-Z]*(?=[A-Z][a-z]|$|\d)|[A-Z][a-z]+|[A-Z]+(?=[A-Z][a-z]|$)", animation)
    if words and words[0] == "Emote" and len(words) > 1:
        words = words[1:]
    if not words:
        return animation
    shown = [word if any(ch.isdigit() for ch in word) else word.lower() for word in words]
    text = " ".join(shown)
    return text[0].upper() + text[1:]


def emote_choices(lookups: LookupOwner, as_state: bool) -> list[list[object]]:
    found = []
    for emote in lookups.emotes():
        if emote.animation is None or (as_state and emote.flags & NEVER_AS_STATE):
            continue
        found.append((emote.emote_id, plain_name(emote.animation)))
    seen: dict[str, int] = {}
    named = []
    for emote_id, name in sorted(found):
        seen[name] = seen.get(name, 0) + 1
        named.append([emote_id, name if seen[name] == 1 else f"{name} {seen[name]}"])
    return sorted(named, key=lambda pair: (str(pair[1]).lower(), pair[0]))
