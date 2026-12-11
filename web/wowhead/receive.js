// The Wowhead bookmarklet's receiving page (wowhead/bookmarklet.js says why it is a page of its own): reads the
// payload from the address's fragment, takes the fragment away (a reload does not send it again), posts it to
// /api/wowhead/bookmarklet, says what was read ("Stormwind Guard: 12 positions, 1 path") and passes it to the open
// editor tabs (CHANNEL). When an editor tab answers, this tab closes by itself after CLOSE_MS (or, when it came
// in place of the Wowhead page because a pop-up blocker stopped the new tab, goes back to it); when none does,
// "Open the editor" opens one at the first position. "Save for tests" downloads what the bookmarklet sent.

import { CHANNEL, summary } from './bookmarklet.js';

const ANSWER_MS = 800;
const CLOSE_MS = 2500;

const what = document.querySelector('#what');
const detail = document.querySelector('#detail');
const actions = document.querySelector('#actions');

function button(label, run) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = label;
  element.addEventListener('click', run);
  actions.append(element);
  return element;
}

function saveForTests(raw, payload) {
  const page = /(npc|object)=(\d+)/.exec(payload?.url ?? '');
  const name = page === null ? 'wowhead_payload.json' : `wowhead_${page[1]}_${page[2]}.json`;
  button('Save for tests', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }).title = `What the bookmarklet sent, as ${name} (for build/fixtures/)`;
}

// Where the editor should open: the first position on the first zone's map.
async function editorAddress(doc) {
  const map = doc.zones[0]?.map;
  if (map === undefined) return '/';
  const response = await fetch(`/api/wowhead/${doc.kind}/${doc.entry}?map=${map}`);
  const local = response.ok ? await response.json() : null;
  const first = local?.paths[0]?.[0] ?? local?.points[0];
  return first === undefined ? `/#map=${map}` : `/#map=${map}&x=${first[0].toFixed(1)}&y=${first[1].toFixed(1)}`;
}

const fragment = new URLSearchParams(window.location.hash.slice(1));
const sameTab = fragment.get('via') === 'same';   // the Wowhead page is one step back in this tab

function backButton() {
  if (sameTab) button('Back to Wowhead', () => window.history.back());
}

function handOver(doc) {
  const channel = new BroadcastChannel(CHANNEL);
  let answered = false;
  channel.onmessage = (event) => {
    if (event.data?.type !== 'shown' || answered) return;
    answered = true;
    detail.textContent = sameTab ? 'Shown in the open editor tab. Back to the Wowhead page in a moment.'
      : 'Shown in the open editor tab. This tab closes by itself.';
    const timer = setTimeout(() => (sameTab ? window.history.back() : window.close()), CLOSE_MS);
    button(sameTab ? 'Stay here' : 'Keep this tab open', () => {
      clearTimeout(timer);
      detail.textContent = 'Shown in the open editor tab.';
    });
  };
  channel.postMessage({ type: 'imported', doc });
  setTimeout(async () => {
    if (answered) return;
    detail.textContent = 'No editor tab is open: open one to see it there.';
    const link = document.createElement('a');
    link.className = 'button';
    link.textContent = 'Open the editor';
    link.href = await editorAddress(doc);
    actions.prepend(link);
  }, ANSWER_MS);
}

async function receive() {
  const raw = fragment.get('wowhead') ?? '';   // decoded already
  window.history.replaceState(null, '', window.location.pathname);
  if (!raw) {
    what.textContent = 'Nothing came with this page.';
    detail.textContent = 'Click the bookmark on a Wowhead Classic NPC or object page.';
    return;
  }
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = null;
  }
  try {
    const response = await fetch('/api/wowhead/bookmarklet', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: raw });
    const doc = await response.json();
    if (!response.ok) throw new Error(doc.error || `HTTP ${response.status}`);
    what.textContent = summary(doc);
    document.title = `AlphaMapsEdit: ${summary(doc)}`;
    detail.textContent = '';
    handOver(doc);
  } catch (failure) {
    what.textContent = 'It could not be read.';
    what.className = 'error';
    detail.textContent = `${failure.message} Paste from Wowhead… in the NPC panel still works.`;
  }
  saveForTests(raw, payload);
  backButton();
}

receive();
