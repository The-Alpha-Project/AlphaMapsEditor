#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""A whole v14 WMO file: MVER (14), MOMO (the root), then every MOGP group.

    wmo = read_wmo(data)        -> Wmo(root, groups)

0.5.3 keeps a WMO and all its groups in one file (one per single-file
archive on disk, e.g. World/wmo/.../GoldshireInn.wmo.MPQ). The groups must
match MOHD's group count and sit where MOGI says.
"""

import struct
from dataclasses import dataclass

from libs.wdt.chunks import WdtError, walk_chunks
from libs.wmo.group import WmoGroup, parse_group
from libs.wmo.root import WmoError, WmoRoot, parse_root

WMO_VERSION = 14


@dataclass(frozen=True)
class Wmo:
    root: WmoRoot
    groups: tuple[WmoGroup, ...]


def read_wmo(data: bytes) -> Wmo:
    try:
        chunks = walk_chunks(data, 0, len(data))
    except WdtError as error:
        raise WmoError(f"chunk structure: {error}") from error
    tags = [chunk.tag for chunk in chunks]
    if tags[:2] != ["MVER", "MOMO"] or any(tag != "MOGP" for tag in tags[2:]):
        raise WmoError(f"expected MVER, MOMO, MOGP..., found {tags[:6]}")
    version = struct.unpack_from("<I", data, chunks[0].data_offset)[0]
    if version != WMO_VERSION:
        raise WmoError(f"WMO version {version}, expected {WMO_VERSION}")
    root = parse_root(data, chunks[1])
    groups = chunks[2:]
    if len(groups) != root.group_count or len(root.groups) != root.group_count:
        raise WmoError(
            f"{len(groups)} MOGP chunks and {len(root.groups)} MOGI entries for {root.group_count} groups"
        )
    for info, chunk in zip(root.groups, groups, strict=True):
        if info.offset != chunk.offset:
            raise WmoError(f"MOGI says a group starts at {info.offset}, MOGP is at {chunk.offset}")
    return Wmo(root, tuple(parse_group(data, chunk) for chunk in groups))
