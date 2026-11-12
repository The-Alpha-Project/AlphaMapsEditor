#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-

import pytest

from app.settings.values import SettingValueError, ValueRules, format_value, parse_value


def rules(
    value_type: str, low: float | None = None, high: float | None = None, allowed: tuple[str, ...] = ()
) -> ValueRules:
    return ValueRules(value_type=value_type, min_value=low, max_value=high, allowed_values=allowed)


def test_int_within_range() -> None:
    assert parse_value(rules("int", 1, 9), "5") == 5


def test_int_outside_range_is_rejected() -> None:
    with pytest.raises(SettingValueError, match="above the maximum"):
        parse_value(rules("int", 1, 9), "10")


def test_int_rejects_fraction() -> None:
    with pytest.raises(SettingValueError, match="expected int"):
        parse_value(rules("int"), "1.5")


def test_float() -> None:
    assert parse_value(rules("float", -20000, 20000), "-9464.1") == pytest.approx(-9464.1)


def test_bool_is_strict() -> None:
    assert parse_value(rules("bool"), "true") is True
    assert parse_value(rules("bool"), "FALSE") is False
    with pytest.raises(SettingValueError):
        parse_value(rules("bool"), "yes")


def test_string_allowed_values() -> None:
    marker_or_model = rules("string", allowed=("marker", "model"))
    assert parse_value(marker_or_model, "marker") == "marker"
    with pytest.raises(SettingValueError, match="not one of"):
        parse_value(marker_or_model, "hidden")


def test_format_round_trips() -> None:
    assert format_value(True) == "true"
    assert format_value(220.0) == "220"
    assert format_value(-9464.1) == "-9464.1"
    assert format_value(4) == "4"
