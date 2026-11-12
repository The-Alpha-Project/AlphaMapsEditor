#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""The one exception type libs/mpq raises for malformed or unsupported data."""


class MpqError(Exception):
    """An archive or file inside it cannot be read."""
