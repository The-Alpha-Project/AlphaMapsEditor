#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What every extractor step reports back to extractor/main.py."""

from dataclasses import dataclass, field


@dataclass(frozen=True, slots=True)
class SkippedSource:
    name: str
    reason: str


@dataclass
class StepResult:
    step: str
    version: int
    path: str  # output directory relative to cache/, e.g. "textures/v1"
    written: int = 0
    unchanged: int = 0
    output_bytes: int = 0
    skipped: list[SkippedSource] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)  # done anyway, but worth a look
    seconds: float = 0.0

    def manifest_entry(self) -> dict[str, object]:
        return {
            "version": self.version,
            "path": self.path,
            "files": self.written + self.unchanged,
            "skipped": [{"name": item.name, "reason": item.reason} for item in self.skipped],
            "warnings": self.warnings,
        }
