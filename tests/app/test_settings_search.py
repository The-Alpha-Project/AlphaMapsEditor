#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The Status and settings filter through the search owner (edit UI step 4): name, label, description and
group, in the search language without types."""

from dataclasses import dataclass

import pytest

from app.search.owner import QueryError, SearchOwner, setting_label


@dataclass
class _Setting:
    key: str
    category: str
    description: str


class _Settings:
    def list_settings(self) -> list[_Setting]:
        return [
            _Setting("render.play_key", "Render", "The key that starts and stops play"),
            _Setting("edit.step_yards", "Editing", "How far a position field steps"),
            _Setting("minimap.toggle_key", "Minimap", "Shows or hides the minimap"),
        ]


def _owner() -> SearchOwner:
    owner = SearchOwner.__new__(SearchOwner)
    owner._settings = _Settings()  # type: ignore[assignment]
    return owner


def test_settings_match_by_name_label_description_and_group() -> None:
    owner = _owner()
    assert owner.settings("") == ["render.play_key", "edit.step_yards", "minimap.toggle_key"]
    assert owner.settings("play key") == ["render.play_key"]  # the label, words side by side
    assert owner.settings("editing") == ["edit.step_yards"]  # the group
    assert owner.settings("hides") == ["minimap.toggle_key"]  # the description
    assert owner.settings("key NOT minimap") == ["render.play_key"]
    assert owner.settings("/^edit\\./") == ["edit.step_yards"]
    assert setting_label("render.play_key") == "play key"


def test_settings_have_no_types() -> None:
    with pytest.raises(QueryError, match="no types"):
        _owner().settings("npc:wolf")
