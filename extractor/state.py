#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What a step produced last time, so the next run can skip unchanged work.

    state = StepState.load(path, step, version, params)   empty if anything differs
    state.is_current(output, source_fingerprint) -> bool
    state.record(output, source_fingerprint)
    state.prune(output_dir, wanted)         delete outputs no longer wanted
    state.known_skip(source, digest) -> reason | None
    state.record_skip(source, digest, reason)
    state.save(path)

An output is current when it exists on disk and was made from a source
with the same fingerprint, by the same step version and parameters. A
source fingerprint is cheap and conservative: the size and modification
time of the archive (or loose file) the source came from. If an archive
changes, everything from it is redone.

A source that cannot be used (an empty texture) is remembered with the
sha256 of its bytes and the reason. As long as the hash matches, later
runs report it as skipped again without retrying it.

The state file is written at the end of a run. If a run is interrupted,
the files it wrote are not in the state and are simply made again.
"""

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from extractor.output import remove_served, write_atomic

STATE_FILE = ".state.json"


def source_fingerprint(path: Path) -> str:
    stat = path.stat()
    return f"{path.name}:{stat.st_size}:{stat.st_mtime_ns}"


def content_digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass
class StepState:
    step: str
    version: int
    params: dict[str, Any]
    outputs: dict[str, str] = field(default_factory=dict)  # relative output path -> fingerprint
    skipped: dict[str, dict[str, str]] = field(default_factory=dict)  # source -> {"sha256", "reason"}

    @classmethod
    def load(cls, path: Path, step: str, version: int, params: dict[str, Any]) -> StepState:
        fresh = cls(step=step, version=version, params=params)
        if not path.is_file():
            return fresh
        try:
            stored = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise StateError(f"cannot read {path}: {error}; delete it to start over") from error
        same = (
            isinstance(stored, dict)
            and stored.get("step") == step
            and stored.get("version") == version
            and stored.get("params") == params
            and isinstance(stored.get("outputs"), dict)
        )
        if same:
            fresh.outputs = {str(key): str(value) for key, value in stored["outputs"].items()}
            fresh.skipped = _read_skipped(stored.get("skipped", {}))
        return fresh

    def is_current(self, output_dir: Path, relative: str, fingerprint: str) -> bool:
        return self.outputs.get(relative) == fingerprint and (output_dir / relative).is_file()

    def record(self, relative: str, fingerprint: str) -> None:
        self.outputs[relative] = fingerprint

    def known_skip(self, source: str, digest: str) -> str | None:
        """The reason a source was skipped before, if its bytes are unchanged."""
        entry = self.skipped.get(source)
        if entry is None or entry["sha256"] != digest:
            return None
        return entry["reason"]

    def record_skip(self, source: str, digest: str, reason: str) -> None:
        self.skipped[source] = {"sha256": digest, "reason": reason}

    def forget_skips(self, sources: set[str]) -> None:
        """Keep only skips for sources that still exist."""
        self.skipped = {source: entry for source, entry in self.skipped.items() if source in sources}

    def prune(self, output_dir: Path, wanted: set[str]) -> None:
        """Delete recorded outputs that are no longer wanted (their source is gone)."""
        for relative in sorted(set(self.outputs) - wanted):
            remove_served(output_dir / relative)
            del self.outputs[relative]

    def save(self, path: Path) -> None:
        document = {
            "step": self.step,
            "version": self.version,
            "params": self.params,
            "outputs": self.outputs,
            "skipped": self.skipped,
        }
        write_atomic(path, json.dumps(document, indent=0, sort_keys=True).encode("utf-8"))


def _read_skipped(stored: object) -> dict[str, dict[str, str]]:
    if not isinstance(stored, dict):
        raise StateError("state file: 'skipped' is not an object; delete it to start over")
    skipped = {}
    for source, entry in stored.items():
        if not isinstance(entry, dict) or set(entry) != {"sha256", "reason"}:
            raise StateError(f"state file: bad skip entry for {source}; delete it to start over")
        skipped[str(source)] = {"sha256": str(entry["sha256"]), "reason": str(entry["reason"])}
    return skipped


class StateError(Exception):
    """A state file exists but cannot be read."""
