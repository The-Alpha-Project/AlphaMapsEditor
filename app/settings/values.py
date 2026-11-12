#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""Parse and validate setting values. Settings are stored as text in the database."""

from dataclasses import dataclass

type SettingValue = int | float | bool | str

VALUE_TYPES = ("int", "float", "bool", "string")
BOOL_TEXT = {"true": True, "false": False}
MAX_TEXT_LENGTH = 255


class SettingValueError(ValueError):
    """A value does not match the setting's type or limits."""


@dataclass(frozen=True)
class ValueRules:
    value_type: str
    min_value: float | None
    max_value: float | None
    allowed_values: tuple[str, ...]


def parse_value(rules: ValueRules, text: str) -> SettingValue:
    """Turn stored text into a typed value, checking the rules. Raises SettingValueError."""
    assert rules.value_type in VALUE_TYPES, f"unknown value_type {rules.value_type!r}"
    if len(text) > MAX_TEXT_LENGTH:
        raise SettingValueError(f"longer than {MAX_TEXT_LENGTH} characters")

    if rules.value_type == "bool":
        return _parse_bool(text)
    if rules.value_type == "string":
        return _check_allowed(rules, text)
    number = _parse_number(rules.value_type, text)
    _check_range(rules, number)
    return number


def format_value(value: SettingValue) -> str:
    """Typed value back to the text that is stored."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        return f"{value:.10g}"  # 220.0 -> "220", -9464.1 -> "-9464.1"
    return str(value)


def _parse_bool(text: str) -> bool:
    lowered = text.strip().lower()
    if lowered not in BOOL_TEXT:
        raise SettingValueError(f"expected true or false, got {text!r}")
    return BOOL_TEXT[lowered]


def _parse_number(value_type: str, text: str) -> int | float:
    try:
        if value_type == "int":
            return int(text.strip())
        return float(text.strip())
    except ValueError as error:
        raise SettingValueError(f"expected {value_type}, got {text!r}") from error


def _check_range(rules: ValueRules, number: int | float) -> None:
    if rules.min_value is not None and number < rules.min_value:
        raise SettingValueError(f"{number} is below the minimum {rules.min_value:g}")
    if rules.max_value is not None and number > rules.max_value:
        raise SettingValueError(f"{number} is above the maximum {rules.max_value:g}")


def _check_allowed(rules: ValueRules, text: str) -> str:
    if rules.allowed_values and text not in rules.allowed_values:
        raise SettingValueError(f"{text!r} is not one of {', '.join(rules.allowed_values)}")
    return text
