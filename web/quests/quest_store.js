// Quests as the panels show them (the edit UI pass, step 5): each quest's visibility and reward settings, its
// title and what starts and ends it (GET /api/quests/<entry>, app/quests/owner.py), fetched once and again after
// a save that touched it.
//
//   const quests = new QuestStore()
//   quests.get(entry) -> document | null     null: asked for (onChange when it comes) or no such quest
//   quests.valueOf(entry, column) -> value | undefined   the saved value (the change set's base)
//   quests.refresh(entries)                   fetched again (a save named them: affected.quest.entries)
//   quests.onChange(listener)                 a document came
//   quests.typeNames                          'npc|entry' -> name, kept by the quest sections

export class QuestStore {
  constructor() {
    this.docs = new Map();      // entry -> document | null (missing) | 'loading'
    this.listeners = [];
    this.typeNames = new Map();   // 'npc|entry' or 'go|entry' -> its name, as the panels showed it (for the save's question)
  }

  get(entry) {
    const found = this.docs.get(entry);
    if (found === undefined) { this.fetch(entry); return null; }
    return found === 'loading' ? null : found;
  }

  valueOf(entry, column) {
    const found = this.get(entry);
    return found === null ? undefined : found.values[column];
  }

  refresh(entries) {
    for (const entry of entries) if (this.docs.has(entry)) this.fetch(entry);
  }

  onChange(listener) {
    this.listeners.push(listener);
  }

  fetch(entry) {
    if (!this.docs.has(entry)) this.docs.set(entry, 'loading');
    fetch(`/api/quests/${entry}`).then((response) => (response.ok ? response.json() : null)).then((doc) => {
      this.docs.set(entry, doc);
      for (const listener of this.listeners) listener(entry);
    }).catch(() => { this.docs.delete(entry); });
  }
}

// What starts or ends a quest once the draft is saved: `list` (a document's starters or enders) with one type's
// link as the draft has it (kind 'npc' or 'go', its entry, whether its list holds the quest, its name if known).
export function withDraftLink(list, { kind, entry, has, name }) {
  const others = list.filter((giver) => !(giver.kind === kind && giver.entry === entry));
  if (!has) return others;
  const saved = list.find((giver) => giver.kind === kind && giver.entry === entry);
  return [...others, saved ?? { kind, entry, name: name ?? `${kind === 'go' ? 'game object' : 'NPC'} type ${entry}` }];
}

export const LINK_KINDS = { creature_quests: 'npc', gameobject_quests: 'go' };
