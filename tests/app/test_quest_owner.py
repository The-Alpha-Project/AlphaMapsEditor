#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The quest owner (app/quests/owner.py): only visibility and rewards are edited, each by its field."""

import pytest

from app.edits.field_owner import FieldEditRefused
from app.quests.owner import QuestTemplates
from app.quests.types import QUEST


class _Settings:
    def get_value(self, key: str) -> str:
        del key
        return "alpha_world_test"


def _owner() -> QuestTemplates:
    return QuestTemplates(None, _Settings(), None)  # type: ignore[arg-type]


def test_visibility_and_rewards_are_checked() -> None:
    owner = _owner()
    assert owner.edit_value("MinLevel", 5) == 5
    assert owner.edit_value("PrevQuestId", -33) == -33  # in the log
    assert owner.edit_value("RewOrReqMoney", -500) == -500  # a fee
    assert owner.edit_value("RequiredRaces", 1 | 4 | 64) == 69
    assert owner.edit_value("Method", 0) == 0
    for column, bad in (("MinLevel", 300), ("Method", 3), ("RewXP", -1), ("RewItemCount1", 70000)):
        with pytest.raises(FieldEditRefused):
            owner.edit_value(column, bad)


def test_titles_texts_and_objectives_are_not_edited() -> None:
    owner = _owner()
    for column in ("Title", "Details", "Objectives", "ReqItemId1", "ZoneOrSort", "entry"):
        with pytest.raises(FieldEditRefused):
            owner.edit_value(column, 1)
    assert {f.column for f in QUEST} >= {"MinLevel", "QuestLevel", "PrevQuestId", "RewOrReqMoney", "RewXP"}
    assert owner.affects(783, {}) == {"quest": {"entries": [783]}}
