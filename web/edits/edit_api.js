// The page's way to the app's edit routes (app/edits/routes.py). Plain fetches; the change set and the edit sync
// call these, nothing else.
//
//   saveChanges(pending, client) -> {saved: {batch, rows, affected}} | {conflicts}   throws on a refused save
//   checkChanges(pending) -> [conflict]
//   fetchBatch(id) -> {id, saved_at, client, affected, changes}
//   patchUrl(id, reverse) -> string
//   searchTemplates(text) -> [{entry, name, type, type_name, display, size, display_doc}]
//   searchReferences(kind, text) -> [{id, label}]          (app/references: quests, spells, locks, ...)
//   fetchDisplay(id) -> {model, wmo, effect_only, invisible}   a game object display as the tile document has it

export async function saveChanges(pending, client) {
  const response = await fetch('/api/edits', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client, changes: pending }),
  });
  const body = await response.json();
  if (response.status === 409) return { conflicts: body.conflicts };
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return { saved: body };
}

export async function checkChanges(pending) {
  const response = await fetch('/api/edits/check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes: pending }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body.conflicts;
}

export async function fetchBatch(id) {
  const response = await fetch(`/api/edits/${id}`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

export function patchUrl(id, reverse = false) {
  return `/api/edits/${id}/patch.sql${reverse ? '?reverse=1' : ''}`;
}

export async function searchTemplates(text) {
  const response = await fetch(`/api/gameobject-templates?search=${encodeURIComponent(text)}&limit=15`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

export async function searchReferences(kind, text) {
  const response = await fetch(`/api/references/${kind}?search=${encodeURIComponent(text)}&limit=15`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}

export async function fetchDisplay(id) {
  const response = await fetch(`/api/gameobject-displays/${id}`);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}
