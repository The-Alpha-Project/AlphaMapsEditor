// The Wowhead bookmarklet (2026-12-11): the user's own browser is on a Wowhead Classic NPC or object page; one
// click on the bookmark reads that page's map data there and opens our receiving page (wowhead/receive.html) in a
// new tab with it in the address's fragment. The editor never fetches from Wowhead (ZAM's terms allow its pages
// only through a generally available web browser).
//
// Why a new tab with the data in the fragment: a bookmarklet runs inside Wowhead's page, so the page's Content
// Security Policy would stop a fetch() or a form to our address (connect-src, form-action), but no CSP stops a
// new tab (window.open is a navigation), Firefox exempts bookmarklets themselves from the page's CSP (since 69),
// and the fragment never leaves the browser (not sent to Wowhead or to our server; receive.html reads it). The
// receiving page posts it to /api/wowhead/bookmarklet and passes the result to an open editor tab (a
// BroadcastChannel: same origin, so no CSP applies). window.postMessage to an already open editor tab would need
// a reference to that tab, which a Wowhead page does not have.
//
// When a pop-up blocker stops the new tab, the Wowhead tab itself goes to the receiving page (via=same in the
// fragment), which goes back to the Wowhead page when it is done.
//
// The payload: app/wowhead/bookmarklet.py. Its URL stays under MAX_URL (Firefox's longest address is 1 MB):
// the scripts are left out first, then the bookmarklet says it is too large (Paste from Wowhead… still works).
//
//   pageScript(receiveUrl)            runs on the Wowhead page (self-contained: it is the bookmark's text)
//   bookmarkletHref(receiveUrl)       'javascript:…' for the link the user drags to the bookmarks bar
//   receiveUrl(location)              this editor's receiving page
//   fillBookmarkletSection(element)   the "Wowhead bookmarklet" section in Status and settings
//   summary(doc)                      what a reference holds, in one line

export const MAX_URL = 900000;
export const CHANNEL = 'alphamapsedit-wowhead';   // receive.html -> the open editor tabs, and their answer

// "Stormwind Guard: 12 positions, 1 path"
export function summary(doc) {
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return `${doc.name || `${doc.kind === 'npc' ? 'NPC' : 'Object'} ${doc.entry}`}: `
    + `${plural(doc.points.length, 'position')}, ${plural(doc.paths.length, 'path')}`;
}


/* global g_mapperData */
export function pageScript(receive) {
  const say = (text) => window.alert(`AlphaMapsEdit: ${text}`);
  const where = /^\/classic\/(npc|object)=(\d+)/.exec(window.location.pathname);
  if (!/(^|\.)wowhead\.com$/.test(window.location.hostname) || where === null) {
    say('open a Wowhead Classic NPC or object page first (wowhead.com/classic/npc=… or /classic/object=…).');
    return;
  }
  let mapper = null;
  try {
    mapper = typeof g_mapperData === 'object' && g_mapperData !== null ? JSON.parse(JSON.stringify(g_mapperData)) : null;
  } catch (failure) {
    mapper = null;
  }
  const scripts = [];
  for (const script of document.scripts) {
    const text = script.src ? '' : script.textContent || '';
    if ((mapper === null && /g_mapperData/.test(text)) || /waypoint|patrol/i.test(text)) scripts.push(text);
  }
  const heading = document.querySelector('h1');
  const payload = { v: 1, url: `https://www.wowhead.com${window.location.pathname}`, title: document.title,
    name: heading ? heading.textContent.trim() : null, mapper, scripts };
  const address = (via = 'tab') => `${receive}#via=${via}&wowhead=${encodeURIComponent(JSON.stringify(payload))}`;
  let url = address();
  if (url.length > 900000) {   // MAX_URL: the bookmark is this function's text alone, it cannot refer to it
    payload.scripts = [];
    url = address();
  }
  if (url.length > 900000) {
    say('this page has too much map data for a bookmark. Use Paste from Wowhead… in the editor.');
    return;
  }
  if (window.open(url, '_blank') === null) {   // a pop-up blocker: this tab goes there, and comes back by itself
    window.location.assign(address('same'));
  }
}

export function receiveUrl(location = window.location) {
  return `${location.origin}/wowhead/receive.html`;
}

export function bookmarkletHref(receive) {
  return `javascript:${encodeURIComponent(`void (${pageScript.toString()})(${JSON.stringify(receive)})`)}`;
}

export function fillBookmarkletSection(element) {
  element.replaceChildren();
  const heading = document.createElement('h2');
  heading.id = 'bookmarklet-heading';
  heading.textContent = 'Wowhead bookmarklet';
  const link = document.createElement('a');
  link.className = 'bookmarklet-link';
  link.href = bookmarkletHref(receiveUrl());
  link.textContent = 'AlphaMapsEdit: Wowhead';
  link.title = 'Drag this to your bookmarks bar';
  link.addEventListener('click', (event) => {
    event.preventDefault();   // it only works on a Wowhead page
  });
  const lines = document.createElement('p');
  lines.className = 'muted';
  lines.append('Drag the link to your bookmarks bar. ');
  lines.append('On a Wowhead Classic NPC or object page, click the bookmark: a new tab shows what it read and the '
    + 'editor shows it as the Wowhead reference (Paste from Wowhead… in the NPC panel still works).');
  element.append(heading, link, lines);
}
