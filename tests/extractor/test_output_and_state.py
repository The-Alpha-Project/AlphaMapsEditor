#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""extractor/output.py (pre-compression) and extractor/state.py (incremental runs)."""

import gzip
from pathlib import Path

import brotli
import pytest

from extractor.output import remove_served, write_served
from extractor.state import StateError, StepState, content_digest, source_fingerprint


def test_served_text_gets_gz_and_br(tmp_path: Path) -> None:
    path = tmp_path / "sub" / "manifest.json"
    data = b'{"complete": true}' * 20
    write_served(path, data)
    assert path.read_bytes() == data
    assert gzip.decompress((tmp_path / "sub" / "manifest.json.gz").read_bytes()) == data
    assert brotli.decompress((tmp_path / "sub" / "manifest.json.br").read_bytes()) == data
    assert [p.name for p in (tmp_path / "sub").iterdir() if p.name.endswith(".tmp")] == []
    remove_served(path)
    assert list((tmp_path / "sub").iterdir()) == []


def test_png_is_not_precompressed(tmp_path: Path) -> None:
    write_served(tmp_path / "a.png", b"\x89PNG fake")
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a.png"]


def test_state_round_trip_and_invalidation(tmp_path: Path) -> None:
    state_file = tmp_path / ".state.json"
    (tmp_path / "x.png").write_bytes(b"png")
    state = StepState.load(state_file, "textures", 1, {"png_compress_level": 6})
    assert not state.is_current(tmp_path, "x.png", "texture.MPQ:1:2")
    state.record("x.png", "texture.MPQ:1:2")
    state.save(state_file)

    again = StepState.load(state_file, "textures", 1, {"png_compress_level": 6})
    assert again.is_current(tmp_path, "x.png", "texture.MPQ:1:2")
    assert not again.is_current(tmp_path, "x.png", "texture.MPQ:1:3")  # archive changed
    assert not StepState.load(state_file, "textures", 2, {"png_compress_level": 6}).outputs
    assert not StepState.load(state_file, "textures", 1, {"png_compress_level": 1}).outputs
    (tmp_path / "x.png").unlink()
    assert not again.is_current(tmp_path, "x.png", "texture.MPQ:1:2")  # output deleted


def test_unreadable_state_is_an_error(tmp_path: Path) -> None:
    state_file = tmp_path / ".state.json"
    state_file.write_text("{not json")
    with pytest.raises(StateError, match="delete it"):
        StepState.load(state_file, "textures", 1, {})


def test_source_fingerprint_names_size_and_mtime(tmp_path: Path) -> None:
    source = tmp_path / "texture.MPQ"
    source.write_bytes(b"12345")
    name, size, _mtime = source_fingerprint(source).split(":")
    assert (name, size) == ("texture.MPQ", "5")


def test_known_skips_follow_the_source_hash(tmp_path: Path) -> None:
    path = tmp_path / ".state.json"
    state = StepState.load(path, "textures", 1, {})
    state.record_skip("a.blp", content_digest(b"empty"), "no mip level 0")
    state.record_skip("gone.blp", content_digest(b"x"), "broken")
    state.forget_skips({"a.blp"})
    state.save(path)

    again = StepState.load(path, "textures", 1, {})
    assert again.known_skip("a.blp", content_digest(b"empty")) == "no mip level 0"
    assert again.known_skip("a.blp", content_digest(b"fixed")) is None  # new bytes: try again
    assert again.known_skip("gone.blp", content_digest(b"x")) is None
