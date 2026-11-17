#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The waypoint path owners (app/spawns/creatures/paths.py): node checks, rounding, the SQL patch."""

import pytest

from app.spawns.creatures.paths import CreaturePaths, CreatureTemplatePaths, PathRefused


class _Settings:
    def get_value(self, key: str) -> str:
        del key
        return "alpha_world_test"


def test_nodes_are_checked_and_rounded() -> None:
    owner = CreaturePaths(_Settings())  # type: ignore[arg-type]
    given = [[1, -9496.123456, 72.8, 56.5, 0, 3000, 0, 0], [-1, 1.0, 2.0, 3.0, 100.0, 0, 7.5, 8032001]]
    nodes = owner.edit_value("points", given)
    assert nodes[0] == [1, -9496.1235, 72.8, 56.5, 0.0, 3000, 0.0, 0]
    assert nodes[1] == [-1, 1.0, 2.0, 3.0, 100.0, 0, 7.5, 8032001]
    assert owner.edit_value("points", []) == []
    for bad in (
        [[1, 1, 2, 3, 0, -5, 0, 0]],  # a negative wait
        [[1, 1, 2]],  # too short
        [[1.5, 1, 2, 3, 0, 0, 0, 0]],  # point not whole
        [[1, float("nan"), 2, 3, 0, 0, 0, 0]],
        [[1, 1, 2, 3, 0, 0, -1, 0]],  # a negative wander distance
        [[1, 1e6, 2, 3, 0, 0, 0, 0]],  # outside the world
        "not a list",
    ):
        with pytest.raises(PathRefused):
            owner.edit_value("points", bad)
    with pytest.raises(PathRefused):
        owner.edit_value("orientation", [])


def test_patch_replaces_the_rows_numbered_anew() -> None:
    owner = CreatureTemplatePaths(None, _Settings())  # type: ignore[arg-type]
    lines = owner.patch_statements(
        [
            {
                "database": "alpha_world_test",
                "table": "creature_movement_template",
                "key": {"entry": 797},
                "column": "points",
                "was": [[1, 0, 0, 0, 0, 0, 0, 0]],
                "value": [[5, 1.5, 2, 3, 0, 1000, 0, 0], [-1, 4, 5, 6, 0, 0, 0, 0]],
            }
        ]
    )
    assert lines[0] == "DELETE FROM `alpha_world_test`.`creature_movement_template` WHERE `entry` = 797;"
    assert "(797, 1, 1.5, 2, 3, 0, 1000, 0, 0), (797, 2, 4, 5, 6, 0, 0, 0, 0)" in lines[1]
    assert owner.affects(797, {}) == {"creature_path": {"entries": [797]}}
