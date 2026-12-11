// The quest section of an NPC's or a game object's panel (the edit UI pass, step 5; docs/EDIT_UI_PROPOSAL.md 3.3):
// one card per quest its type starts or ends, and under a card its quest's own settings in a violet frame.
// Quests are not designed here: no titles, texts, objectives or new quests. A quest is only linked to the type (as
// its starter, ender or both) and its visibility and rewards set.
//
//   questSections({ links, linkOwner, entry, typeName, edit, quests, open, toggle, ask }) -> [section]
//     links      the type's quests as loaded: {starts: [{quest, title, ignored}], ends: [...]}
//     name       the type's own name (what starts or ends a quest once the draft is saved)
//     linkOwner  'creature_quests' or 'gameobject_quests' (key: the type's entry; fields starts, ends: lists)
//     edit       the panel's editor (inspector/spawn_inspector.js editorBase): field, set, search, label
//     quests     the quest documents (quests/quest_store.js); open: the set of quests unfolded in this panel;
//     toggle(quest) unfolds or folds one; ask(question) -> Promise<answer> (panels/dialog.js)
//   questLinks({ links, linkOwner, entry, edit }) -> {starts, ends, all, pending}   the type's quests as the draft
//     has them (all: each quest once, sorted; pending: a link changed and not saved): the Quests tab's count and dot
//
// The cards: "Starts", "Ends" or "Starts and ends", the title, its quest level and from level; Settings unfolds its
// quest, x takes it off this type (one undo step). "Add a quest…" searches by title or id, asks once: Starts here,
// Ends here or Both, and unfolds the new card's settings. The settings are the quest's own (owner 'quest_template',
// app/quests/owner.py): the frame says so and names everything that starts and ends it; Save asks first, and the
// changes show after alpha-core restarts (it reads quests at start).

import { fieldRow } from '../inspector/npc_sections.js';
import { formatMoney } from '../panels/units.js';
import { LINK_KINDS, withDraftLink } from './quest_store.js';

const QUEST_OWNER = 'quest_template';
const ROLES = { starts: 'Starts', ends: 'Ends', both: 'Starts and ends' };

export function questLinks({ links, linkOwner, entry, edit }) {
  const lists = {};
  for (const column of ['starts', 'ends']) {
    const base = links[column].map((link) => link.quest).sort((a, b) => a - b);
    lists[column] = edit === null ? { value: base, pending: false } : edit.field(linkOwner, entry, column, base);
  }
  return { ...lists, all: [...new Set([...lists.starts.value, ...lists.ends.value])].sort((a, b) => a - b),
    pending: lists.starts.pending || lists.ends.pending };
}

export function questSections({ links, linkOwner, entry, typeName, name, edit, quests, open, toggle, ask }) {
  const lists = questLinks({ links, linkOwner, entry, edit });
  const titles = new Map([...links.starts, ...links.ends].map((link) => [link.quest, link.title]));
  const titleOf = (quest) => quests.get(quest)?.title || titles.get(quest) || (edit?.label('quest', quest)) || `Quest ${quest}`;
  // this type's own links as the draft has them, for the settings' "started by ..., ended by ..."
  if (name) quests.typeNames.set(`${LINK_KINDS[linkOwner]}|${entry}`, name);
  const own = (quest, column) => ({ kind: LINK_KINDS[linkOwner], entry, name,
    has: lists[column].value.includes(quest) });
  const all = lists.all;
  const setLists = (starts, ends, label) => edit.set(linkOwner, entry, {
    ...(sameList(starts, lists.starts.value) ? {} : { starts: [...starts].sort((a, b) => a - b) }),
    ...(sameList(ends, lists.ends.value) ? {} : { ends: [...ends].sort((a, b) => a - b) }) }, label);
  const rows = all.map((quest) => {
    const starts = lists.starts.value.includes(quest);
    const ends = lists.ends.value.includes(quest);
    const role = starts && ends ? ROLES.both : starts ? ROLES.starts : ROLES.ends;
    const doc = quests.get(quest);
    const levels = doc === null ? '' : ` · level ${doc.values.QuestLevel}, from ${doc.values.MinLevel}`;
    const actions = [{ label: open.has(quest) ? 'Hide settings' : 'Settings', title: 'Its visibility and rewards',
      run: () => toggle(quest) }];
    if (edit !== null) {
      actions.push({ label: '×', title: `Take it off this ${typeName} (Ctrl+Z undoes)`, run: () => setLists(
        lists.starts.value.filter((q) => q !== quest), lists.ends.value.filter((q) => q !== quest),
        `quest ${quest} taken off`) });
    }
    return [role, { text: `${titleOf(quest)}${levels}${doc?.ignored ? ' (turned off)' : ''}`, id: quest, actions,
      pending: lists.starts.pending || lists.ends.pending }];
  });
  if (edit !== null) {
    rows.push(['', { text: 'Add a quest…', muted: true, title: 'Search a quest by title or id', edit: {
      kind: 'search', placeholder: 'Quest title or id', search: (text) => edit.search('quest', text),
      commit: async (item) => {
        const answer = await ask({ title: `Add "${item.label}"`, message: `This ${typeName} …`,
          buttons: [{ label: 'Starts it here', value: 'starts', kind: 'primary' }, { label: 'Ends it here', value: 'ends' },
            { label: 'Both', value: 'both' }, { label: 'Cancel', value: 'cancel', kind: 'cancel' }] });
        if (answer === 'cancel' || answer === undefined) return;
        const quest = item.value;
        const starts = answer === 'ends' ? lists.starts.value : [...new Set([...lists.starts.value, quest])];
        const ends = answer === 'starts' ? lists.ends.value : [...new Set([...lists.ends.value, quest])];
        setLists(starts, ends, `quest ${quest} added`);
        if (!open.has(quest)) toggle(quest);
      } } }]);
  }
  const sections = [{ title: 'Quests', aside: `${lists.starts.value.length} started · ${lists.ends.value.length} ended`,
    note: `Of the ${typeName}: every spawn of it starts and ends these; saving asks first.`, rows,
    empty: 'none' }];
  for (const quest of all) if (open.has(quest)) sections.push(...settingsSections(quest, { edit, quests, titleOf, own }));
  return sections;
}

// One quest's own settings: what players are shown it by, and its rewards (violet: the quest's, not this type's).
function settingsSections(quest, { edit, quests, titleOf, own }) {
  const doc = quests.get(quest);
  if (doc === null) return [{ title: `Quest: ${titleOf(quest)}`, tone: 'quest', rows: [], empty: 'Loading…' }];
  const editing = edit === null ? null : { edit, owner: QUEST_OWNER, key: quest };
  const value = (column) => (edit === null ? doc.values[column] : edit.field(QUEST_OWNER, quest, column, doc.values[column]).value);
  const row = (field, options = {}) => fieldRow(field, doc.values, doc.labels, editing, options);
  const byColumn = new Map(Object.values(doc.fields).flat().map((field) => [field.column, field]));
  const names = (list) => (list.length === 0 ? 'nothing' : list.map((giver) => `${giver.name || giver.entry}${giver.kind === 'go'
    ? ' (game object)' : ''}`).join(', '));
  const starters = withDraftLink(doc.starters, own(quest, 'starts'));
  const enders = withDraftLink(doc.enders, own(quest, 'ends'));
  const note = `Quest settings are the quest's own. They apply everywhere it is used: started by ${names(starters)}, `
    + `ended by ${names(enders)}. Saving asks first; they show after alpha-core restarts.`;

  // shown to players
  const prev = value('PrevQuestId');
  const shown = [
    row(byColumn.get('MinLevel')),
    row(byColumn.get('QuestLevel')),
    row({ ...byColumn.get('PrevQuestId'), min: 0, zero: 'none' }, { label: 'After quest' }),
  ];
  if (prev < 0) shown[2] = afterQuestRow(quest, prev, { edit, doc, byColumn });
  if (prev !== 0 && edit !== null) {
    shown.push(['', { choice: { value: prev > 0 ? 'done' : 'log', options: [{ value: 'done', label: 'done' },
      { value: 'log', label: 'in the log' }],
    commit: (to) => edit.set(QUEST_OWNER, quest, { PrevQuestId: to === 'done' ? Math.abs(prev) : -Math.abs(prev) },
      'after quest') } }]);
  }
  shown.push(withAll(row(byColumn.get('RequiredRaces')), value('RequiredRaces'), 'every race'));
  shown.push(withAll(row(byColumn.get('RequiredClasses')), value('RequiredClasses'), 'every class'));
  const special = value('SpecialFlags');
  shown.push(['Repeatable', edit === null ? (special & 1 ? 'yes' : 'no') : {
    text: special & 1 ? 'yes' : 'no', title: 'Taken again after the reward (SpecialFlags 1)',
    pending: edit.field(QUEST_OWNER, quest, 'SpecialFlags', doc.values.SpecialFlags).pending,
    edit: { kind: 'checkbox', value: Boolean(special & 1), label: 'Repeatable',
      commit: (on) => edit.set(QUEST_OWNER, quest, { SpecialFlags: on ? special | 1 : special & ~1 }, 'repeatable') } }]);
  const shownSection = { title: `Quest: ${doc.title} · shown to players`, tone: 'quest', note, rows: shown,
    more: { id: `quest-${quest}-shown`, label: 'More', hint: 'skill, condition, group, chain, time limit, state',
      rows: doc.fields.shown_more.map((field) => row(field)) } };

  // rewards
  const money = value('RewOrReqMoney');
  const rewards = [moneyRow(quest, money, { edit, doc })];
  if (money !== 0 && edit !== null) {
    rewards.push(['', { choice: { value: money < 0 ? 'fee' : 'reward', options: [
      { value: 'reward', label: 'player gets it' }, { value: 'fee', label: 'player pays it' }],
    commit: (to) => edit.set(QUEST_OWNER, quest, { RewOrReqMoney: to === 'fee' ? -Math.abs(money) : Math.abs(money) },
      'money') } }]);
  }
  rewards.push(row(byColumn.get('RewXP')));
  rewards.push(...itemRows('Always gets', 'RewItemId', 'RewItemCount', 4, { row, value, byColumn, edit, quest }));
  rewards.push(...itemRows('Chooses one of', 'RewChoiceItemId', 'RewChoiceItemCount', 6,
    { row, value, byColumn, edit, quest }));
  const rewardSection = { title: `Quest: ${doc.title} · rewards`, tone: 'quest', rows: rewards,
    more: { id: `quest-${quest}-rewards`, label: 'More', hint: 'reputation (not shown by the 0.5.3 client), a spell',
      rows: doc.fields.rewards_more.map((field) => row(field)) } };
  return [shownSection, rewardSection];
}

// "After quest" with a quest that must be in the log (a negative id): the search shows the quest, the sign kept.
function afterQuestRow(quest, prev, { edit, doc, byColumn }) {
  const [label, cell] = fieldRow({ ...byColumn.get('PrevQuestId'), min: 0 }, { PrevQuestId: -prev },
    { quest: { [String(-prev)]: doc.labels.quest?.[String(-prev)] ?? `Quest ${-prev}` } },
    edit === null ? null : { edit, owner: QUEST_OWNER, key: quest });
  if (edit === null || cell.edit === undefined) return [label, cell];
  return [label, { ...cell, edit: { ...cell.edit, commit: (item) => edit.set(QUEST_OWNER, quest,
    { PrevQuestId: -Math.abs(item.value) }, 'after quest') } }];
}

// Money in gold, silver and copper boxes; negative is a fee (the choice under it).
function moneyRow(quest, money, { edit, doc }) {
  const amount = Math.abs(money);
  const text = money === 0 ? 'none' : money < 0 ? `a fee of ${formatMoney(amount)}` : formatMoney(amount);
  if (edit === null) return ['Money', text];
  const parts = [Math.floor(amount / 10000), Math.floor((amount % 10000) / 100), amount % 100];
  return ['Money', { text, title: 'Paid at hand-in (RewOrReqMoney, in copper)',
    pending: edit.field(QUEST_OWNER, quest, 'RewOrReqMoney', doc.values.RewOrReqMoney).pending,
    edit: { kind: 'numbers', values: parts, labels: ['gold', 'silver', 'copper'], step: 1, min: 0,
      commit: ([gold, silver, copper]) => {
        const total = Math.round(gold) * 10000 + Math.round(silver) * 100 + Math.round(copper);
        edit.set(QUEST_OWNER, quest, { RewOrReqMoney: money < 0 ? -total : total }, 'money');
      } } }];
}

// Item rewards: a row per item given (the item, and how many), then "+ item" for the next free slot.
function itemRows(label, idColumn, countColumn, slots, { row, value, byColumn, edit, quest }) {
  const out = [];
  let free = null;
  for (let i = 1; i <= slots; i += 1) {
    const item = value(`${idColumn}${i}`);
    if (item === 0) { if (free === null) free = i; continue; }
    out.push(row(byColumn.get(`${idColumn}${i}`), { label: out.length === 0 ? label : '' }));
    out.push(row(byColumn.get(`${countColumn}${i}`), { label: '  how many' }));
  }
  if (out.length === 0) out.push([label, 'nothing']);
  if (free !== null && edit !== null) {
    out.push(['', { text: '+ item', muted: true, title: 'Search an item by name or id', edit: { kind: 'search',
      placeholder: 'Item name or id', search: (text) => edit.search('item', text),
      commit: (item) => edit.set(QUEST_OWNER, quest, { [`${idColumn}${free}`]: item.value,
        [`${countColumn}${free}`]: Math.max(1, value(`${countColumn}${free}`)) }, 'item reward') } }]);
  }
  return out;
}

// Races and classes: none ticked shows as "every race".
function withAll([label, cell], bits, all) {
  if (bits !== 0) return [label, cell];
  return [label, typeof cell === 'string' ? all : { ...cell, text: all }];
}

function sameList(a, b) {
  return a.length === b.length && [...a].sort().every((value, i) => value === [...b].sort()[i]);
}
