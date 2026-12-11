// The one owner of every key and mouse binding on the page (step 4, UI part 1): which key or gesture does what,
// where, editable in the settings, with conflict detection and a cheat sheet ("?", input/cheat_sheet.js).
//
//   import { keymap } from '../input/keymap.js'
//   keymap.useSettings(settings)          once (main.js): bindings are read live from their settings
//   keymap.on(id, handler) -> off()       a key action's handler: handler(event) -> true when it took the key (the
//                                         keymap's one keydown listener calls them in the order they registered;
//                                         the first true wins and the key is consumed); off() takes it away again
//   keymap.matches(id, event)             a key event against an action's binding (owners that keep their own
//                                         listener for layering: Esc in the panel manager, keys inside an input)
//   keymap.mouse(id, event, gesture)      a pointer or wheel event against an action's mouse binding; gesture
//                                         'click', 'drag' or 'wheel'
//   keymap.held(id)                       whether a held key's binding is down now (the camera's movement keys)
//   keymap.chordHeld(id)                  whether a key action's binding, modifiers and key, is held now
//   keymap.keyIs(id, event)               the key alone, whatever modifiers are held (a number field's step keys,
//                                         whose size Shift and Ctrl change)
//   keymap.modifier(id, event)            whether a modifier action's key (Shift, Ctrl or Alt) is held in the event
//   keymap.binding(id) -> text            as set ("Ctrl+Z"), for help texts
//   keymap.trigger(id) -> boolean         the action run as by its key (the toolbar's mode buttons)
//   keymap.actions() -> [action]          {id, area, label, scope, binding, setting, kind}, in definition order
//   keymap.conflicts() -> [[a, b]]        two actions with the same binding where both apply
//   keymap.typing(event) -> boolean       a key typed into an input, a text area, a dropdown or editable text: no
//                                         key action fires then (the command box and the search box are inputs)
//
// A binding is a text: modifiers (Ctrl, Alt, Shift) and a key or a mouse gesture, joined with "+":
//   keys     a character as typed ("m"; "M" is Shift+m, "?" is Shift+/), or a named key (Enter, Escape, Delete,
//            Space, ArrowUp, ArrowDown, F1...); with Ctrl or Alt, letters match either case and Shift counts
//   held     a letter or Space or Shift, matched by the physical key (whatever the keyboard layout), as the camera
//            moved before
//   digits   "1-9": any digit key 1 to 9 (the camera's speed levels)
//   mouse    LeftClick, RightClick, MiddleClick, LeftDrag, RightDrag, MiddleDrag, Wheel; modifiers must match
//            exactly ("Ctrl+LeftClick" is not a plain LeftClick)
// Scopes say where an action applies, for the conflict check: 'global' (everywhere, outside inputs), '3d', 'map'
// (the full-screen map), 'placing' (the placement mode), 'drawing' (a new path node follows the pointer),
// 'map item' (on a node or dot of the full-screen map), 'minimap' (over the small map), 'field' (a number field being edited), 'command box'.
// Two actions conflict when their bindings are the same and their scopes meet (global meets every scope; a
// held key meets the key actions of 3d). The page warns once per new conflict (onConflict), and the cheat
// sheet marks them.

// the top view is the 3D view seen straight down: its scope meets the 3D view's and the held keys'
const VIEW_3D = new Set(['3d', 'held', 'top']);
// A modal scope's key (while placing or drawing) is asked first and shadows a global key bound the same (Enter ends
// drawing; otherwise it opens the command box): the two do not conflict.
const MODAL = new Set(['placing', 'drawing']);
const SCOPES_MEET = (a, b) => (a === b || a === 'global' || b === 'global' || (VIEW_3D.has(a) && VIEW_3D.has(b)))
  && !(MODAL.has(a) && b === 'global') && !(MODAL.has(b) && a === 'global');
const NAMED = new Set(['Enter', 'Escape', 'Delete', 'Backspace', 'Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
  'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert']);
const BUTTONS = { Left: 0, Middle: 1, Right: 2 };
// the physical keys of the punctuation step keys may use (US positions; the same keys on a Swedish layout)
const PUNCTUATION = { ',': 'Comma', '.': 'Period', '-': 'Minus', ';': 'Semicolon', '/': 'Slash' };

// The page's actions: [id, area, label, scope, default binding, setting, kind]; kind 'key' (dispatched), 'held',
// 'mouse', 'modifier' (a modifier that changes another action: number-field steps), 'step' (dispatched like a key,
// but Shift and Ctrl are free: they size the step, as field.coarse and field.fine do in a number field; a
// character is matched by its physical key, so "," is the same key with Shift held and on any layout).
const ACTIONS = [
  ['help.keys', 'General', 'Cheat sheet: every key and mouse binding', 'global', '?', 'keys.help_keys', 'key'],
  ['command.open', 'General', 'Open the command box (a line without a dot searches)', 'global', 'Enter', 'keys.command_open', 'key'],
  ['escape', 'General', 'Close or cancel, one layer at a time (an edit, a dialog, placing, a panel, the map)', 'global', 'Escape', 'keys.escape', 'key'],
  ['panel.next_tab', 'General', 'The focused panel\'s next tab (Overview, Quests, Path, Group)', 'global', 'Alt+.', 'keys.panel_next_tab', 'key'],
  ['panel.prev_tab', 'General', 'The focused panel\'s previous tab', 'global', 'Alt+,', 'keys.panel_prev_tab', 'key'],
  ['edit.undo', 'Editing', 'Undo', 'global', 'Ctrl+Z', 'keys.edit_undo', 'key'],
  ['edit.redo', 'Editing', 'Redo', 'global', 'Ctrl+Y', 'keys.edit_redo', 'key'],
  ['edit.redo_alt', 'Editing', 'Redo (alternative)', 'global', 'Ctrl+Shift+Z', 'keys.edit_redo_alt', 'key'],
  ['edit.save', 'Editing', 'Save', 'global', 'Ctrl+S', 'keys.edit_save', 'key'],
  ['spawn.copy', 'Editing', 'Duplicate the selection (an NPC or game object: placement; a path point: a copy after it)', 'global', 'Ctrl+D', 'keys.spawn_copy', 'key'],
  ['spawn.delete', 'Editing', 'Delete the selection (an NPC or game object asks first; a path point: Ctrl+Z undoes)', 'global', 'Delete', 'keys.spawn_delete', 'key'],
  ['select', 'Editing', 'Select the NPC, game object or path node under the pointer (its panel opens); on nothing: none', '3d', 'LeftClick', 'keys.select', 'mouse'],
  ['context.menu', 'Editing', 'The menu of what is under the pointer (a spawn, a path node, the ground or the map)', 'global', 'RightClick', 'keys.context_menu', 'mouse'],
  ['drag.move', 'Editing', 'Drag the selected spawn or path node over the ground and floors', '3d', 'LeftDrag', 'keys.drag_move', 'mouse'],
  ['turn.face', 'Editing', 'Turn the selection to face the pointer (a click sets it, Shift snaps to 15 degrees)', '3d', 'r', 'keys.turn_face', 'key'],
  ['turn.left', 'Editing', 'Turn the selection left 15 degrees (Shift: 90, Ctrl: 1)', '3d', ',', 'keys.turn_left', 'step'],
  ['turn.right', 'Editing', 'Turn the selection right 15 degrees (Shift: 90, Ctrl: 1)', '3d', '.', 'keys.turn_right', 'step'],
  ['nudge.left', 'Editing', 'Nudge the selection 1 yard left on the screen (Shift: 10, Ctrl: 0.1)', '3d', 'Alt+ArrowLeft', 'keys.nudge_left', 'step'],
  ['nudge.right', 'Editing', 'Nudge the selection 1 yard right on the screen', '3d', 'Alt+ArrowRight', 'keys.nudge_right', 'step'],
  ['nudge.forward', 'Editing', 'Nudge the selection 1 yard away from the camera (the top view: north)', '3d', 'Alt+ArrowUp', 'keys.nudge_forward', 'step'],
  ['nudge.back', 'Editing', 'Nudge the selection 1 yard towards the camera', '3d', 'Alt+ArrowDown', 'keys.nudge_back', 'step'],
  ['nudge.up', 'Editing', 'Nudge the selection 1 yard up', '3d', 'Alt+PageUp', 'keys.nudge_up', 'step'],
  ['nudge.down', 'Editing', 'Nudge the selection 1 yard down', '3d', 'Alt+PageDown', 'keys.nudge_down', 'step'],
  ['stack.pickup', 'Editing', 'Pick up the spawn or path node under the pointer (the carried stack)', 'global', 'Ctrl+LeftClick', 'keys.stack_pickup', 'mouse'],
  ['stack.place', 'Editing', 'Put the last one picked up down at the pointer', 'global', 'Ctrl+RightClick', 'keys.stack_place', 'mouse'],
  ['place.drop', 'Placing', 'Place (the placement mode, .place)', 'placing', 'LeftClick', 'keys.place_drop', 'mouse'],
  ['place.drop_more', 'Placing', 'Place and go on (the next one)', 'placing', 'Shift+LeftClick', 'keys.place_drop_more', 'mouse'],
  ['path.new_node', 'Paths', 'New node after the selected one (or start the focused NPC\'s path)', 'global', 'n', 'keys.path_new_node', 'key'],
  ['path.drop', 'Paths', 'Drop the new point (drawing goes on until Enter or Esc)', 'drawing', 'LeftClick', 'keys.path_drop', 'mouse'],
  ['path.drop_more', 'Paths', 'Drop the new point (the same as a click: drawing goes on)', 'drawing', 'Shift+LeftClick', 'keys.path_drop_more', 'mouse'],
  ['path.end', 'Paths', 'End drawing (every click drops a point until then)', 'drawing', 'Enter', 'keys.path_end', 'key'],
  ['view.paths', 'View', 'Show or hide NPC paths, wander circles and formations', 'global', 'o', 'render.paths_key', 'key'],
  ['view.play', 'View', 'Play or stop all motion (stopping resets to the data)', 'global', 'p', 'render.play_key', 'key'],
  ['view.play_one', 'View', 'Play only the selected NPC (its walk, stops and emotes; the rest stands still), or stop', 'global', 'P', 'keys.play_one', 'key'],
  ['view.stats', 'View', 'Stats box', 'global', 'i', 'render.stats_toggle_key', 'key'],
  ['view.map', 'View', 'Full-screen map', 'global', 'm', 'minimap.toggle_key', 'key'],
  ['view.minimap', 'View', 'Hide or show the small minimap', 'global', 'M', 'minimap.hide_key', 'key'],
  ['view.top', 'Top view', 'Top view: straight down, on the selection or the camera (again: back)', 'global', 't', 'keys.view_top', 'key'],
  ['view.top_cut', 'Top view', 'Move the height cut (nothing above it is drawn)', 'top', 'Shift+Wheel', 'keys.view_top_cut', 'mouse'],
  ['view.top_cut_reset', 'Top view', 'Height cut back to just above the floor', 'top', 'Home', 'keys.view_top_cut_reset', 'key'],
  ['view.top_rotate_left', 'Top view', 'Turn the top view left about its centre (camera.top_rotate_step_deg a press)', 'top', 'Shift+Q', 'keys.view_top_rotate_left', 'key'],
  ['view.top_rotate_right', 'Top view', 'Turn the top view right about its centre', 'top', 'Shift+E', 'keys.view_top_rotate_right', 'key'],
  ['view.top_pan', 'Top view', 'Pan: drag the ground along', 'top', 'MiddleDrag', 'keys.view_top_pan', 'mouse'],
  ['camera.forward', 'Camera', 'Forward', 'held', 'w', 'keys.camera_forward', 'held'],
  ['camera.back', 'Camera', 'Back', 'held', 's', 'keys.camera_back', 'held'],
  ['camera.left', 'Camera', 'Left', 'held', 'a', 'keys.camera_left', 'held'],
  ['camera.right', 'Camera', 'Right', 'held', 'd', 'keys.camera_right', 'held'],
  ['camera.up', 'Camera', 'Up', 'held', 'q', 'camera.up_key', 'held'],
  ['camera.up_alt', 'Camera', 'Up (alternative)', 'held', 'Space', 'keys.camera_up_alt', 'held'],
  ['camera.down', 'Camera', 'Down', 'held', 'e', 'camera.down_key', 'held'],
  ['camera.down_alt', 'Camera', 'Down (alternative)', 'held', 'c', 'keys.camera_down_alt', 'held'],
  ['camera.sprint', 'Camera', 'Faster while held', 'held', 'Shift', 'keys.camera_sprint', 'held'],
  ['camera.speed', 'Camera', 'Speed level', '3d', '1-9', 'keys.camera_speed', 'key'],
  ['camera.look', 'Camera', 'Look around', '3d', 'RightDrag', 'keys.camera_look', 'mouse'],
  ['camera.zoom', 'Camera', 'Zoom: the camera towards the pointer (after F: towards the selection); the top view: in and out', '3d', 'Wheel', 'keys.camera_zoom', 'mouse'],
  ['camera.focus', 'Camera', 'Focus: the camera in front of the selection, looking at it', 'global', 'f', 'keys.camera_focus', 'key'],
  ['map.go', 'Map', 'Go there (full-screen map; the small map: always)', 'map', 'LeftClick', 'keys.map_go', 'mouse'],
  ['minimap.zoom', 'Map', 'Zoom the small map in and out, about the camera (kept per browser)', 'minimap', 'Wheel', 'keys.minimap_zoom', 'mouse'],
  ['map.drag', 'Map', 'Move the selected path node, NPC or game object (full-screen map)', 'map item', 'LeftDrag', 'keys.map_drag', 'mouse'],
  ['map.select', 'Map', 'Select a path node, an NPC or a game object (full-screen map)', 'map item', 'LeftClick', 'keys.map_select', 'mouse'],
  ['field.step_up', 'Fields', 'Step a number up (also the wheel over a field being edited)', 'field', 'ArrowUp', 'keys.field_step_up', 'key'],
  ['field.step_down', 'Fields', 'Step a number down', 'field', 'ArrowDown', 'keys.field_step_down', 'key'],
  ['field.coarse', 'Fields', 'Hold for steps x10', 'field', 'Shift', 'keys.field_coarse', 'modifier'],
  ['field.fine', 'Fields', 'Hold for steps /10', 'field', 'Ctrl', 'keys.field_fine', 'modifier'],
  ['command.history_back', 'Command box', 'The line sent before', 'command box', 'ArrowUp', 'keys.command_history_back', 'key'],
  ['command.history_on', 'Command box', 'The line sent after', 'command box', 'ArrowDown', 'keys.command_history_on', 'key'],
];

class Keymap {
  constructor() {
    this.settings = null;
    this.handlers = new Map();   // id -> [handler]
    this.down = new Set();       // KeyboardEvent.code of the keys held now
    this.list = ACTIONS.map(([id, area, label, scope, fallback, setting, kind]) => ({ id, area, label, scope, fallback,
      setting, kind }));
    this.byId = new Map(this.list.map((action) => [action.id, action]));
    this.warned = new Set();
    this.onConflict = () => {};
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', (event) => this.dispatch(event));
      window.addEventListener('keyup', (event) => this.down.delete(event.code));
      window.addEventListener('blur', () => this.down.clear());
    }
  }

  useSettings(settings) {
    this.settings = settings;
    settings.onChange(() => this.checkConflicts());
    this.checkConflicts();
  }

  binding(id) {
    const action = this.byId.get(id);
    if (action === undefined) throw new Error(`no key action ${id}`);
    const set = this.settings === null ? undefined : this.settings.value(action.setting);
    return set === undefined || set === null || String(set).trim() === '' ? action.fallback : String(set).trim();
  }

  actions() {
    return this.list.map((action) => ({ ...action, binding: this.binding(action.id) }));
  }

  on(id, handler) {
    if (!this.byId.has(id)) throw new Error(`no key action ${id}`);
    if (!this.handlers.has(id)) this.handlers.set(id, []);
    this.handlers.get(id).push(handler);
    return () => {
      const list = this.handlers.get(id);
      const at = list.indexOf(handler);
      if (at >= 0) list.splice(at, 1);
    };
  }

  // The action run as if its key were pressed (a toolbar button: one way in): its handlers in order, the first
  // that takes it wins. -> whether one took it.
  trigger(id, event = null) {
    for (const handler of this.handlers.get(id) || []) if (handler(event) === true) return true;
    return false;
  }

  typing(event) {
    const target = event.target;
    if (!target || !target.tagName) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true;
  }

  dispatch(event) {
    this.down.add(event.code);
    if (this.typing(event) || event.defaultPrevented) return;
    for (const action of this.ordered()) {
      if ((action.kind !== 'key' && action.kind !== 'step') || !this.handlers.has(action.id)
        || !this.matches(action.id, event)) continue;
      for (const handler of this.handlers.get(action.id)) {
        if (handler(event) === true) {
          event.preventDefault();
          return;
        }
      }
    }
  }

  // The actions in the order keys are matched: the modal scopes' first (MODAL).
  ordered() {
    if (this.order === undefined) {
      this.order = [...this.list.filter((a) => MODAL.has(a.scope)), ...this.list.filter((a) => !MODAL.has(a.scope))];
    }
    return this.order;
  }

  matches(id, event) {
    const wanted = parse(this.binding(id));
    return this.byId.get(id).kind === 'step' ? stepMatches(wanted, event) : keyMatches(wanted, event);
  }

  mouse(id, event, gesture) {
    const wanted = parse(this.binding(id));
    if (wanted.mouse === null) return false;
    if (wanted.ctrl !== (event.ctrlKey || event.metaKey) || wanted.alt !== event.altKey || wanted.shift !== event.shiftKey) {
      return false;
    }
    if (wanted.mouse === 'Wheel') return gesture === 'wheel';
    const [button, kind] = [wanted.mouse.replace(/(Click|Drag)$/, ''), wanted.mouse.endsWith('Drag') ? 'drag' : 'click'];
    return gesture === kind && event.button === BUTTONS[button];
  }

  keyIs(id, event) {
    const wanted = parse(this.binding(id)).key;
    const key = event.key === ' ' ? 'Space' : event.key;
    return wanted !== null && (key === wanted || (wanted.length === 1 && key.toLowerCase() === wanted.toLowerCase()));
  }

  modifier(id, event) {
    const key = parse(this.binding(id)).key;
    if (key === 'Shift') return event.shiftKey;
    if (key === 'Ctrl') return event.ctrlKey || event.metaKey;
    if (key === 'Alt') return event.altKey;
    return false;
  }

  // Whether a key action's whole binding is held now (its modifiers and its key, by the physical key): a held key
  // such as q then belongs to Shift+Q (camera/fly_camera.js: the top view's turn keys and its cut keys).
  chordHeld(id) {
    const wanted = parse(this.binding(id));
    if (wanted.key === null || wanted.mouse !== null) return false;
    const has = (left, right) => this.down.has(left) || this.down.has(right);
    return wanted.shift === has('ShiftLeft', 'ShiftRight') && wanted.ctrl === has('ControlLeft', 'ControlRight')
      && wanted.alt === has('AltLeft', 'AltRight') && this.down.has(physicalCode(wanted.key));
  }

  held(id) {
    const wanted = parse(this.binding(id));
    if (wanted.key === 'Shift') return this.down.has('ShiftLeft') || this.down.has('ShiftRight');
    return wanted.key !== null && this.down.has(physicalCode(wanted.key));
  }

  // The physical keys of the held actions (the camera stops a key's default, e.g. Space scrolling the page).
  heldCodes() {
    return new Set(this.list.filter((action) => action.kind === 'held').map((action) => {
      const key = parse(this.binding(action.id)).key;
      return key === 'Shift' ? 'ShiftLeft' : physicalCode(key);
    }));
  }

  conflicts() {
    const found = [];
    const all = this.actions();
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        const a = all[i];
        const b = all[j];
        if (a.kind === 'modifier' || b.kind === 'modifier') continue;
        if (normalise(a.binding) === normalise(b.binding) && SCOPES_MEET(a.scope, b.scope)
          && (a.kind === 'mouse') === (b.kind === 'mouse')) found.push([a, b]);
      }
    }
    return found;
  }

  checkConflicts() {
    for (const [a, b] of this.conflicts()) {
      const key = `${a.id}|${b.id}|${a.binding}`;
      if (this.warned.has(key)) continue;
      this.warned.add(key);
      this.onConflict(a, b);
    }
  }
}

// "Ctrl+Shift+Z" -> {ctrl, alt, shift, key, mouse, digits}
export function parse(text) {
  const parts = String(text).split('+');
  const last = parts.length > 1 && parts.at(-1) === '' ? '+' : parts.at(-1);   // "Ctrl++" is Ctrl and "+"
  const modifiers = new Set(parts.slice(0, parts.length > 1 && parts.at(-1) === '' ? -2 : -1).map((m) => m.toLowerCase()));
  const found = { ctrl: modifiers.has('ctrl'), alt: modifiers.has('alt'), shift: modifiers.has('shift'), key: null,
    mouse: null, digits: false };
  if (/^(Left|Right|Middle)(Click|Drag)$|^Wheel$/.test(last)) found.mouse = last;
  else if (last === '1-9') found.digits = true;
  else if (['Ctrl', 'Alt', 'Shift'].includes(last) && parts.length === 1) found.key = last;
  else found.key = last;
  return found;
}

function keyMatches(wanted, event) {
  if (wanted.mouse !== null) return false;
  const ctrl = event.ctrlKey || event.metaKey;
  if (wanted.digits) return !ctrl && !event.altKey && /^Digit[1-9]$/.test(event.code);
  if (wanted.ctrl !== ctrl || wanted.alt !== event.altKey) return false;
  const key = event.key === ' ' ? 'Space' : event.key;
  if (NAMED.has(wanted.key) || /^F\d+$/.test(wanted.key)) return key === wanted.key && wanted.shift === event.shiftKey;
  if (wanted.ctrl || wanted.alt) return key.toLowerCase() === wanted.key.toLowerCase() && wanted.shift === event.shiftKey;
  // "Shift+Q": a letter with Shift written out, either case as typed (Caps Lock)
  if (wanted.shift && /^[a-z]$/i.test(wanted.key)) return event.shiftKey && key.toLowerCase() === wanted.key.toLowerCase();
  return key === wanted.key;   // a character as typed: Shift is in it ("M", "?")
}

// A step key: Alt as bound, Shift and Ctrl free; a character by its physical key, a named key by its name.
function stepMatches(wanted, event) {
  if (wanted.mouse !== null || wanted.digits || wanted.key === null || wanted.alt !== event.altKey) return false;
  if (NAMED.has(wanted.key)) return event.key === wanted.key;
  const code = physicalCode(wanted.key);
  return code !== wanted.key ? event.code === code : event.key === wanted.key;
}

function physicalCode(key) {
  if (key === null) return null;
  if (key === 'Space') return 'Space';
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return PUNCTUATION[key] ?? key;
}

function normalise(text) {
  const found = parse(text);
  return `${found.ctrl}|${found.alt}|${found.shift}|${found.mouse ?? ''}|${found.digits}|${found.key ?? ''}`;
}

export const keymap = new Keymap();
if (typeof window !== 'undefined') window.alphaMapsKeymap = keymap;
