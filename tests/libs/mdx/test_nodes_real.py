#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Animated nodes of the 0.5.3 client's models: bones, helpers, attachments and emitters."""

from libs.mdx.model import read_mdx
from libs.mdx.nodes import read_nodes
from libs.mdx.tracks import still_sequence
from libs.mpq.game_data import GameData

HUMAN = "Character\\Human\\Male\\HumanMale.mdx"


def test_every_node_reads_to_its_end(game_data: GameData) -> None:
    counts: dict[str, int] = {}
    without_stand = 0
    for name in sorted(item for item in game_data.names() if item.lower().endswith(".mdx")):
        model = read_mdx(game_data.read(name))
        nodes = read_nodes(model)
        for node in nodes:
            counts[node.kind] = counts.get(node.kind, 0) + 1
        still = still_sequence(model)
        if (
            any(node.kind == "bone" for node in nodes)
            and still is not None
            and not still.name.lower().startswith("stand")
        ):
            without_stand += 1
    assert counts == {"bone": 18515, "helper": 3413, "attachment": 3203, "emitter": 2546}
    assert without_stand == 103  # posed at frame 0 of their first sequence instead


def test_human_head_attachment_hangs_under_bones(game_data: GameData) -> None:
    nodes = read_nodes(read_mdx(game_data.read(HUMAN)))
    by_id = {node.object_id: node for node in nodes}
    attachments = [node for node in nodes if node.kind == "attachment"]
    assert attachments and all(node.attachment_id >= 0 for node in attachments)
    head = next(node for node in attachments if node.attachment_id == 11)
    assert by_id[head.parent].kind in ("bone", "helper")
    assert any(node.rotation is not None for node in nodes if node.kind == "bone")
