#!/usr/bin/env python3.15
# -*- coding: utf-8 -*-
"""What the Wowhead bookmarklet hands over (web/wowhead/bookmarklet.js), checked and turned into the page
text app/wowhead/parse.py reads. The editor fetches nothing: the user's own browser is on the Wowhead page,
the bookmarklet reads that page's map data there and opens our receiving page (web/wowhead/receive.html)
with it in the address's fragment, which posts it here.

The payload (JSON):
    {v: 1, url: the page's address, title: document.title, name: the page's heading or null,
     mapper: the page's g_mapperData (an object) or null, scripts: [inline script texts that name
     the map data, a waypoint or a patrol], at most MAX_SCRIPTS_CHARACTERS together}

    page_text(payload) -> str     ValueError with the reason when it is no Wowhead Classic NPC/object page
"""

import html
import json
import re

VERSION = 1
MAX_SCRIPTS_CHARACTERS = 2_000_000
_CLASSIC_PAGE = re.compile(r"^https://(?:www\.)?wowhead\.com/classic/(npc|object)=(\d+)")


def page_text(payload: object) -> str:
    """The text parse() reads: the address (kind and entry), a <title> (the name), the map data, scripts."""
    if not isinstance(payload, dict) or payload.get("v") != VERSION:
        raise ValueError(
            "This came from another version of the bookmarklet: drag the new one from Status and settings."
        )
    url = payload.get("url")
    page = _CLASSIC_PAGE.match(url) if isinstance(url, str) else None
    if page is None:
        raise ValueError("Only Wowhead Classic NPC and object pages (wowhead.com/classic/npc=… or object=…).")
    scripts = payload.get("scripts") or []
    if not isinstance(scripts, list) or not all(isinstance(text, str) for text in scripts):
        raise ValueError("The page's scripts did not come through.")
    if sum(len(text) for text in scripts) > MAX_SCRIPTS_CHARACTERS:
        raise ValueError("That is more than a page.")
    mapper = payload.get("mapper")
    if mapper is not None and not isinstance(mapper, dict):
        raise ValueError("The page's map data is not what a Wowhead page has.")
    kind = "NPC" if page.group(1) == "npc" else "Object"
    name = payload.get("name")
    title = payload.get("title")
    heading = f"{name.strip()} - {kind}" if isinstance(name, str) and name.strip() else ""
    heading = heading or (title if isinstance(title, str) else "")
    lines = [page.group(0), f"<title>{html.escape(heading)}</title>"]
    if mapper is not None:
        lines.append(f"g_mapperData = {json.dumps(mapper)};")
    return "\n".join([*lines, *scripts])
