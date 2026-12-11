# Edit interface: design proposal (step 4, Part A)

Branch `step4-edit-ui`, 2026-12-10. This is a proposal only. Nothing is built yet.

Pictures:
- Today: `build/bench/out/editui/01_npc_dughan*.png`, `02_go_chest.png`. Made on the test stack by `build/bench/editui_today.py`.
- Mockups: `build/bench/out/editui/mock/m1_npc.png`, `m2_quest.png`, `m3_go_menu.png`, `m4_path.png`. These are static HTML drawn over a real Goldshire screenshot with the page's own CSS. `build/bench/editui_mock.py` renders them in Waterfox.

In the mockups, the guard, its path and the quest reward items are invented examples. The rest is real data.

## 1. What exists today, and where it falls short

**What works and stays:**
- The dock of panels: several open at once, collapse, and Esc in layers.
- The change set: undo, redo, Save, the draft in localStorage, conflicts and SQL patches.
- Live preview while typing.
- The play lock.
- The carried stack (Ctrl+left-click, Ctrl+right-click, `.pickup`, `.place`).
- Placement with a preview on the surface.
- Copy (Ctrl+D) and Delete with its reference check, for game objects.
- Path nodes: O, click, N and drawing, and dragging on the map.
- The keymap with its cheat sheet (?).
- The command box and search.
- F (focus) and T (top view).

**Inconsistent**

1. **Selecting differs by kind.** Spawns are selected with a right-click and path nodes with a left-click. On the full-screen map a left-click selects nodes and a left-drag moves anything. In 3D nothing can be dragged.
2. **Moving has three unrelated ways:**
   - type x, y, z;
   - the carried stack (Ctrl+left-click, then Ctrl+right-click, or `.pickup` and `.place`);
   - drag, but only on the full-screen map.
3. **NPCs and game objects differ.**
   - Only game objects can be added, copied or deleted. NPC step C is not built, and the keymap's "Delete" and "Copy" say "game object".
   - The game object panel has one "Respawn 60 s" row. The NPC panel has "Respawn minimum" and "Respawn maximum".
   - One label says "Display id" and the other "Display".
   - Copy and Delete sit in the game object's Identity section only.
4. **Path nodes are second-class.**
   - They have no panel.
   - Their stop (wait time) and facing cannot be set.
   - They cannot be deleted or duplicated.
   - The NPC panel still says "Read only; editing paths comes in its own step", although nodes can be edited.
   - The movement type is a dropdown in Spawn, far from the path.
5. **Turning can only be typed.** You enter degrees, and nothing lets you point at what the object should face.
6. **A newly placed spawn is not selected.** To set its respawn you have to find it and right-click it.

**Hidden**

7. Ctrl+click picking up, Ctrl+right-click putting down, N and O are found only through ? or `.help`. There is no context menu.
8. **The NPC panel is huge.** Marshal Dughan's has 10 sections, 104 rows and is 3 508 px tall. His quests come last, after the 70 rows of the template. The template section is as prominent as the spawn's own values.
9. **The toolbar does not show modes.** It does not say whether play is on, whether paths are shown, or that the top view is active.

**Too technical**

10. **Labels are column names.** Examples:
    - "Entry 1-4", "Spawn flags", "Visibility mod", "Anim progress", "Stand state";
    - "Static flags", "Type flags", "Dynamic flags", "Inhabits";
    - "No creature_addon row: alpha-core's defaults";
    - "Equipment 240 (the template's set)", "Template 240 – affects 1 spawn";
    - "Lock (data0)", "Loot template (data1)".
11. **Units are machine units.**
    - Orientation is shown in radians first ("4.5902 rad (263°)").
    - Respawn is in plain seconds ("375 seconds").
    - Gold is in copper.
    - The game object's quaternion and its model path are shown at the top level.
12. **IDs come first.** The entry and spawn id rows sit above what the thing is and does.

## 2. Task stories

Counts are clicks and keystrokes once the camera is near the object; typed text counts one per character. "Today" is the shortest way the current build allows. Part B will measure both in Waterfox.

### S1 – "Move the innkeeper two yards to the left and turn him to face the door."

| | Steps | Count |
| --- | --- | --- |
| Today | Ctrl+click picks him up and Ctrl+right-click puts him down near the spot (exact 2 yd means typing x, y after working out the direction by hand). Then right-click him, click Orientation, guess the angle ("180"), Enter, look, and probably guess again. Then Ctrl+S. | 4 clicks + 5 keys (and guessing) |
| Proposed | Click him. Press Alt+← twice (1 yd each, relative to the view). Press R and click the door: he turns to face the point. Ctrl+S. | 2 clicks + 4 keys |

### S2 – "Add a chest by the barn and make it respawn every 5 minutes."

| | Steps | Count |
| --- | --- | --- |
| Today | Click Add, type "chest", click the result, click on the ground. Right-click the new chest and click Respawn. Type 300 and 300 (minimum and maximum), Enter, Ctrl+S. | 5 clicks + 15 keys |
| Proposed | Right-click the ground and choose "Add a game object here…" (or press Shift+A and click). Type "chest" and press Enter: it is placed, selected and its panel opens with Respawn time ready. Type "5m", Enter, Ctrl+S. | 2 clicks + 10 keys |

### S3 – "Give a guard a patrol of four points with a short stop at the gate."

| | Steps | Count |
| --- | --- | --- |
| Today | Press O, right-click the guard, press N: the path starts at the guard. Shift+click, Shift+click, click. Ctrl+S. **The stop cannot be set** (no field for the wait time), so it needs SQL. | 4 clicks + 3 keys, and not possible |
| Proposed | Click the guard and press N (or click "Walks a path"). Click three points; Enter ends the drawing. Click the gate point: its panel opens with "Stop here" ready. Type 3, Enter, Ctrl+S. Paths show for the NPC being edited without O. | 5 clicks + 5 keys |

### S4 – "Remove a misplaced barrel."

| | Steps | Count |
| --- | --- | --- |
| Today | Right-click it, press Delete, click Delete in the dialog, Ctrl+S. (Not possible for an NPC today.) | 2 clicks + 2 keys |
| Proposed | Click it, press Delete, press Enter in the dialog (Delete is the default button), Ctrl+S. The same works for NPCs and path nodes. | 1 click + 3 keys |

### S5 – "Let Marshal Dughan start quest X, shown from level 5 after quest Y, rewarding 5 silver and an item."

| | Steps | Count |
| --- | --- | --- |
| Today | Right-click Dughan and scroll about 3 000 px (about 15 wheel notches) to Quests. Click Starts, type X, click the result, Enter. **Level, previous quest and rewards cannot be set**, so they need SQL. Ctrl+S and confirm. | 4 clicks + about 12 keys + scrolling, and not possible |
| Proposed | Click Dughan. Under Quests (near the top) click "Add a quest…", type X and press Enter: it is added as started here and its quest settings open. Set "From level" to 5. Set "After quest" by typing Y and pressing Enter. Set money: 5 in the silver box. Click "+ item", type the item and press Enter. Ctrl+S, and Enter to confirm the shared quest. | about 6 clicks + 27 keys (mostly the search words) |

## 3. The interface

### 3.1 One selection, the same gestures everywhere

The same gestures apply to NPCs, game objects and path nodes, in 3D, in the top view and on the full-screen map. Every gesture is a keymap action with its own setting, as today.

| Gesture | Does | Change from today |
| --- | --- | --- |
| Left-click | Select. Its panel opens or gets focus, with its outline. A click on nothing clears the selection; panels stay open. | Today right-click selects spawns and left-click selects nodes. |
| Left-drag on a spawn or node | Moves it over the ground, floors and doodads, as placement does. One undo step. | Today this is only possible on the map. |
| Right-drag | Look around. | Unchanged. |
| Right-click (no drag) | Context menu for what is under the pointer: a spawn, a node or the ground (3.4). | Today it inspects. On the map it teleports today; that moves into the menu. |
| R | Turn to face the pointer; a click sets it, Shift snaps to 15°. The yellow knob on the ground ring can also be dragged. | New. |
| [ and ] | Turn 15° (Shift: 90°, Ctrl: 1°). | New. |
| Alt+arrows | Nudge 1 yard relative to the view (Shift: 10, Ctrl: 0.1, as number fields step). Alt+PageUp and Alt+PageDown move it up and down. | New. |
| Delete | Delete the selection. Spawns ask first (as today); a node is open question Q3. | Today: game objects only. |
| Ctrl+D | Duplicate an NPC or game object, or insert a copy of a node after it. | Today: game objects only. |
| N | New path point after the selected one, or start a path for the selected NPC. Each click drops a point; Enter or Esc ends. | Today Shift+click is needed to go on. |
| A, Shift+A | Add an NPC, or a game object, at the pointer (search, then Enter). | Today only Add for game objects. |
| Ctrl+click, Ctrl+right-click | Pick up and put down (the carried stack, for moving far). | Unchanged; also in the menu. |
| F, T, O, P, Esc, Ctrl+Z, Ctrl+Y, Ctrl+S | As today. | Go is merged into F (Focus). |

### 3.2 The panel: one layout for every kind (mockups m1, m3, m4)

Every panel follows the same order:

1. **Title bar.** The name, then the kind and id in grey ("NPC · spawn 80334").
2. **Summary line and actions.** The summary says what it is ("Level 25 · Human, Stormwind · Quest giver"). The actions are Focus (F), Duplicate, Pick up and Delete…, the same for every kind.
3. **Place.** The zone name, then the position in yards on one row (1 decimal shown, full precision when edited). Then "Facing 263° (towards the east)".
4. **Behaviour.** What this kind does:
   - **NPC:** Respawn time; Movement as one choice of *Stands still* / *Wanders* (radius in yards) / *Walks a path* (a summary and Edit); Pose (standing, sitting, kneeling…, and the emote it keeps doing).
   - **Game object:** Respawn time; Starts closed or open.
   - **Node:** Stop here (seconds); While stopped, faces (only used when it stops, as alpha-core does); then a summary of the path: points, length, loops back to 1, one round about N s, and who walks it.
5. **Quests** (NPC and game object). Quest cards with "Starts" or "Ends", the quest level and the "from level", and "Add a quest…". A click on a card unfolds its quest settings (3.3).
6. **Looks** (NPC). Model, scale, what it holds, its mount. Each row says whether it comes from the NPC type or from this spawn only; an edit here applies to this spawn only (the addon) by default.
7. **▸ More for this spawn.** Everything else about the spawn, in plain words: health and mana, the other NPCs it may spawn as, visibility, turned off (ignored), spawn flags, exact rotation, animation progress, the `.tel` line.
8. **▸ NPC type / Game object type.** An amber frame, folded, that says: "Changes here affect every spawn of this NPC: N spawns." When unfolded, the few common fields come first:
   - NPC: name, level, faction, what it does (quest giver, vendor, trainer);
   - game object: its type-specific fields, such as loot and lock for a chest.

   Then "▸ More" holds combat, resistances, spells, loot and flags.
9. **Problems.** Data issues, in plain sentences, only when there are any.

Keys and IDs stay in the title bar and in More, with their Copy buttons.

**Plain labels** (excerpt; the full table will go into `types.py` and `go_sections.js`):

| Database | Shown as |
| --- | --- |
| spawntimesecsmin/max | Respawn time: "5 min", or "5–6 min" when they differ |
| movement_type, wander_distance | Movement: Stands still / Wanders (radius) / Walks a path |
| stand_state, emote_state | Pose; Keeps doing |
| spawn_entry2-4 | May also spawn as |
| ignored | Turned off (alpha-core skips it) |
| spawn_state | Starts closed / open |
| orientation | Facing, in degrees and a compass word |
| waittime (ms) | Stop here (seconds) |
| node orientation | While stopped, faces… |
| npc_flags | What it does |
| creature_addon / template set | "this spawn only" / "from the NPC type" |

**Units, both shown and typed:**
- **Time.** "90", "90 s", "5 min", "5m", "1 h 30 min" and "1:30" are all accepted.
- **Angles.** Degrees, or a compass word ("east").
- **Money.** Gold, silver and copper boxes, or "1g 5s" typed into one.
- **Distances.** Yards.

**Errors and warnings** are plain sentences that say what to do, for example:
- "The shortest respawn (10 min) is longer than the longest (5 min). Make them equal, or raise the longest."
- "Quest 'Further Concerns' needs 'The Fargodeep Mine' first, but that quest is turned off, so nobody will ever see this one. Pick another quest or turn it on."

**Confirmations.** Everything else is undo. Only these ask:
- deleting a spawn (as today, with Enter for Delete);
- saving rows that many spawns, or a whole quest, use. As today, but in words: "This changes the NPC type Marshal Dughan (1 spawn) and the quest The Jasperlode Mine (started and ended by Marshal Dughan). Save?"

### 3.3 The quest section (mockup m2)

A quest's settings unfold under its card, inside a violet frame. The frame says: "Quest settings are the quest's own. They apply everywhere it is used: started by …, ended by …. Saving asks first." The violet frame is for the quest; amber is for the NPC type and game object type.

- **Shown to players:**
  - From level, with a hint: grey "!" from level −4.
  - Quest level, with a hint: trivial above level +7.
  - After quest, with "done" or "in the log".
  - Races and Classes, as chips; "All" is 0.
  - Repeatable.
  - ▸ More: skill needed, condition, only one of a group, unlocks or next in chain, time limit, and the quest's state (normal, turned off, completes at once).
- **Rewards:**
  - Money in gold, silver and copper, with a "fee" box for a negative amount.
  - Experience, with a hint: reduced from quest level +6.
  - Always gets: up to 4 items with counts.
  - Chooses one of: up to 6 items.
  - ▸ More: reputation (alpha-core gives it; the 0.5.3 client does not show it) and a spell cast at hand-in.
- **Add a quest…** searches by name or id and asks once: Starts here / Ends here / Both. Removing a quest from the NPC is the card's ×, with undo.

### 3.4 Toolbar and context menu (mockups m1, m3)

**Toolbar:**
- Status and settings
- Add ▾ (NPC / Game object)
- Undo, Redo, and "Save · N changes" (amber while anything is unsaved)
- Paths (O), Top view (T) and Play (P), each lit while on. While playing, a thin bar says "Playing: editing is off. P stops."
- Carrying: shows the name, or the count, of what is carried.
- ? opens the cheat sheet.

**Context menus.** Every menu item shows its key, so the menu also teaches the keys.

| Under the pointer | Menu items |
| --- | --- |
| A spawn | Focus · Turn to face… · Duplicate · Pick up · Give a path… / Edit path (NPC) · Add a quest… · Copy id and .tel line · Delete… |
| A node | Stop here… · Insert after · Pick up · Duplicate · Delete |
| The ground | Add an NPC here… · Add a game object here… · Put down \<carried\> · Fly the camera here · Copy .tel line |

### 3.5 What goes away or merges

- Right-click inspect becomes left-click select.
- The Go button merges into Focus (F).
- The "Spawn: Copy Delete…" row and the Teleport row move to the action bar, More and the context menu.
- The model path moves to Looks or More.
- The read-only "Formation" and "Waypoint path" notes become the Movement row. Formations stay read only for now.
- Nothing else is removed: the change set, save, stack, placement, search, keymap, play lock, live preview, F and T are reused as they are.

## 4. alpha-core's quest fields for visibility and rewards

Source: alpha-core `QuestManager.check_quest_requirements`, `update_dialog_display_status`, `ActiveQuest.reward_*`, `Formulas.quest_xp_reward` and `send_quest_query_response`.

Counts are of the 1 197 quests not ignored (1 657 of 2 854 are ignored, and alpha-core does not load those). `quest_template` and the four starter and ender tables are InnoDB, so they fit the existing save. alpha-core reads quests once at start-up, so a saved change shows after alpha-core restarts.

**Visibility**

| Column | Plain label | What alpha-core does | Used | Proposal |
| --- | --- | --- | --- | --- |
| MinLevel | From level | Not offered below it. Grey "!" from MinLevel−4. | 1 184 | Edit, on top |
| QuestLevel | Quest level | Yellow "!" up to QuestLevel+7, hidden-trivial above. XP falls off from +6. | 1 187 | Edit, on top |
| PrevQuestId | After quest (done / in the log) | >0 must be rewarded; <0 must be in the log | 740 | Edit, on top |
| RequiredRaces | Races | Bit mask, 0 = all | 725 | Edit, on top (chips) |
| RequiredClasses | Classes | Bit mask, 0 = all | 13 | Edit, on top (chips) |
| SpecialFlags & 1 | Repeatable | Can be taken again after the reward | 38 | Edit, on top |
| RequiredSkill, RequiredSkillValue | Skill needed | Skill at least that value | 5 | More |
| RequiredCondition | Condition | `conditions` entry must hold | 7 | More (search) |
| ExclusiveGroup | Only one of a group | >0: one of the group blocks the rest; <0: all of the group first | 42 | More |
| NextQuestId | Unlocks | Gives the other quest its prerequisite | 48 | More |
| NextQuestInChain | Next in chain | Offered right after the reward; hides this quest once the next is taken | 560 | More |
| Method | Quest state | 2 normal, 1 turned off, 0 completes at once | 40 at 0 | More |
| LimitTime | Time limit | Fails when the time runs out | 13 | More |
| QuestFlags 0x2, 0x8 | Party accept, Can be shared | Read; the other bits are unused | 856 | More |
| MaxLevel | – | Not read by alpha-core | 0 | Hidden |
| RequiredMin/MaxRep*, RepObjective* | – | Ignored (1.12 data; 0.5.3 has no such fields) | 0 | Hidden |

**Rewards**

| Column | Plain label | What alpha-core does | Used | Proposal |
| --- | --- | --- | --- | --- |
| RewOrReqMoney | Money (g s c); negative = fee | Paid at hand-in; a fee is charged | 308 (0 fees) | Edit, on top |
| RewXP | Experience | Full up to quest level +5, then 80/60/40/20 %, then 10 % | 1 147 | Edit, on top |
| RewItemId1-4, RewItemCount1-4 | Always gets | Given at hand-in | 212 | Edit, on top |
| RewChoiceItemId1-6, Count1-6 | Chooses one of | The player picks one | 168 | Edit, on top |
| RewRepFaction1-5, RewRepValue1-5 | Reputation | Applied, but not shown by the 0.5.3 client | 51 | More |
| RewSpellCast | Spell cast at hand-in | The quest giver casts it on the player | 27 | More |
| RewSpell, RewMail* | – | Not read by alpha-core | 1, 1 | Hidden |

**Out of scope (quest design):** title, texts, objectives (`Req*`), start items (`Src*`), map point, emotes, scripts, `ZoneOrSort`, `Type`, `SuggestedPlayers`.

## 5. Questions for the user

1. **Mouse.** Left-click selects and right-click opens the context menu (recommended; this is what most editors do). The alternative is to keep right-click for inspect and put the menu on Shift+right-click.
2. **Respawn.** Show one "Respawn time" with "5–6 min" when the minimum and maximum differ, and split it on demand. Or always two boxes?
3. **Deleting a path node.** Undo only, or ask like spawns?
4. **Parts that wait.** NPC add, copy and delete is NPC step C, and quest editing needs a new `quest_template` owner. Build them inside this design pass, or as their own steps first?

## 6. Proposed order for Part B (a stop after each)

1. Selection and gestures: left-click select, drag in 3D, R, [ ], Alt+arrows, the context menu, and the toolbar's mode states.
2. The panel layout and plain labels for NPCs and game objects (More, the type frame, units and parsing).
3. NPC add, copy and delete (NPC step C) through the same gestures.
4. Path nodes: node panel, stop and facing, delete and duplicate, Enter to end drawing.
5. The quest section: the quest owner, visibility and rewards, and the confirmation text.

Each step ends with the five stories run end to end in Waterfox on the test stack, with their counts.
