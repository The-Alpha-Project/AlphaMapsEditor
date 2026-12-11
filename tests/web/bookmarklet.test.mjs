// The Wowhead bookmarklet's page script (web/wowhead/bookmarklet.js) in Node, on a stand-in for a Wowhead page:
// make test-web. The real thing runs in the user's browser on Wowhead; nothing is fetched here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookmarkletHref, pageScript, summary } from '../../web/wowhead/bookmarklet.js';

const RECEIVE = 'http://127.0.0.1:8056/wowhead/receive.html';

function page({ path = '/classic/npc=1976/stormwind-city-patroller', host = 'www.wowhead.com', mapper, scripts = [],
  popups = true }) {
  const opened = [];
  const alerts = [];
  const assigned = [];
  globalThis.window = {
    location: { pathname: path, hostname: host, origin: `https://${host}`, assign: (url) => assigned.push(url) },
    open: (url, target) => { opened.push({ url, target }); return popups ? {} : null; },
    alert: (text) => alerts.push(text),
  };
  globalThis.document = { title: 'Stormwind City Patroller - NPC - World of Warcraft Classic',
    scripts: scripts.map((text) => ({ src: '', textContent: text })),
    querySelector: () => ({ textContent: ' Stormwind City Patroller ' }) };
  if (mapper === undefined) delete globalThis.g_mapperData; else globalThis.g_mapperData = mapper;
  return { opened, alerts, assigned };
}

const fragmentOf = (url) => new URLSearchParams(new URL(url).hash.slice(1));
const payloadOf = (url) => JSON.parse(fragmentOf(url).get('wowhead'));

test('on an NPC page it opens the receiving page with the map data in the fragment', () => {
  const mapper = { 1519: [{ count: 1, coords: [[60.1, 70.2]] }] };
  const { opened, alerts } = page({ mapper, scripts: ['var g_mapperData = {};', 'var waypoints = [];', 'other()'] });
  pageScript(RECEIVE);
  assert.deepEqual(alerts, []);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].target, '_blank');
  assert.ok(opened[0].url.startsWith(`${RECEIVE}#via=tab&wowhead=`));
  const payload = payloadOf(opened[0].url);
  assert.equal(payload.v, 1);
  assert.equal(payload.url, 'https://www.wowhead.com/classic/npc=1976/stormwind-city-patroller');
  assert.equal(payload.name, 'Stormwind City Patroller');
  assert.deepEqual(payload.mapper, mapper);
  assert.deepEqual(payload.scripts, ['var waypoints = [];']);   // the map data's own script only without g_mapperData
});

test('without g_mapperData it sends the scripts that name it', () => {
  const { opened } = page({ scripts: ['var g_mapperData = {"12":{}};', 'other()'] });
  pageScript(RECEIVE);
  const payload = payloadOf(opened[0].url);
  assert.equal(payload.mapper, null);
  assert.deepEqual(payload.scripts, ['var g_mapperData = {"12":{}};']);
});

test('elsewhere it only says where to use it', () => {
  for (const where of [{ path: '/npc=1976' }, { host: 'example.com' }, { path: '/classic/item=2589' }]) {
    const { opened, alerts } = page(where);
    pageScript(RECEIVE);
    assert.equal(opened.length, 0);
    assert.match(alerts[0], /Wowhead Classic NPC or object page/);
  }
});

test('too much map data: the scripts go first, then it says so', () => {
  const big = 'waypoint '.repeat(120000);
  const { opened } = page({ mapper: { 12: [{ coords: [[1, 2]] }] }, scripts: [big] });
  pageScript(RECEIVE);
  assert.deepEqual(payloadOf(opened[0].url).scripts, []);
  const huge = { 12: [{ coords: Array.from({ length: 60000 }, (_, i) => [i % 100, 50.5]) }] };
  const second = page({ mapper: huge });
  pageScript(RECEIVE);
  assert.equal(second.opened.length, 0);
  assert.match(second.alerts[0], /too much map data/);
});

test('a blocked tab: this tab goes to the receiving page instead', () => {
  const { alerts, assigned } = page({ mapper: { 12: [] }, popups: false });
  pageScript(RECEIVE);
  assert.deepEqual(alerts, []);
  assert.equal(assigned.length, 1);
  assert.equal(fragmentOf(assigned[0]).get('via'), 'same');
  assert.deepEqual(payloadOf(assigned[0]).mapper, { 12: [] });
});

test('the bookmark is the page script and the receiving address, and nothing else', () => {
  const href = bookmarkletHref(RECEIVE);
  assert.ok(href.startsWith('javascript:'));
  const code = decodeURIComponent(href.slice('javascript:'.length));
  assert.ok(code.startsWith('void (function pageScript(receive)'));
  assert.ok(code.endsWith(`)(${JSON.stringify(RECEIVE)})`));
  const { opened } = page({ mapper: {} });
  new Function(code)();   // as the browser runs a bookmark: the function's text alone
  assert.equal(opened.length, 1);
});

test('summary', () => {
  assert.equal(summary({ name: 'Stormwind Guard', kind: 'npc', entry: 68, points: Array(12), paths: [[]] }),
    'Stormwind Guard: 12 positions, 1 path');
  assert.equal(summary({ name: null, kind: 'object', entry: 1617, points: [[]], paths: [] }),
    'Object 1617: 1 position, 0 paths');
});
