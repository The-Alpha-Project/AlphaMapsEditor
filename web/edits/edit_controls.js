// Undo, Redo and Save for the change set (edits/change_set.js): their toolbar buttons and the "n unsaved
// changes" count (toolbar/toolbar.js), their keys, and the warning before leaving the page with unsaved changes.
//
//   wireEditControls(changes, toolbar, { report, save })
//       report(text, kind)  where a message goes (the command box)
//       save() -> Promise<result>   the save (edits/edit_sync.js); result {saved} or {conflicts}
//   After a save the toolbar offers the batch's SQL patch and reverse patch (showSaved).
//
// Keys: Ctrl+Z undo, Ctrl+Y or Ctrl+Shift+Z redo, Ctrl+S save (Cmd on a Mac). None fires while typing in the
// command box or any form field; there the browser's own keys apply. Ctrl+S never opens the browser's
// "save page" dialog over the 3D view. Buttons are disabled while there is nothing to undo, redo or save.

import { keymap } from '../input/keymap.js';

export function wireEditControls(changes, toolbar, { report = () => {}, save: saveAll = () => changes.save() } = {}) {
  const undo = () => changes.undo();
  const redo = () => changes.redo();
  const save = () => {
    if (!changes.canSave) return;
    saveAll().then(
      (result) => {
        if (result.cancelled) {
          report('Not saved: the template change was not confirmed. The draft is kept.', 'error');
        } else if (result.conflicts !== undefined) {
          report(`Not saved: ${result.conflicts.length} field(s) changed by someone else (see the Conflicts panel).`,
            'error');
        } else {
          const fields = Object.values(result.saved.rows).reduce((sum, rows) => sum + Object.values(rows)
            .reduce((n, columns) => n + Object.keys(columns).length, 0), 0);
          report(`Saved batch ${result.saved.batch}: ${fields} field(s).`);
        }
      },
      (error) => report(`Not saved: ${error.message || error}`, 'error'),
    );
  };
  toolbar.addSeparator();
  toolbar.addButton({ id: 'undo', label: 'Undo', title: 'Undo (Ctrl+Z)', run: undo, enabled: () => changes.canUndo });
  toolbar.addButton({ id: 'redo', label: 'Redo', title: 'Redo (Ctrl+Y, Ctrl+Shift+Z)', run: redo,
    enabled: () => changes.canRedo });
  toolbar.addButton({ id: 'save', label: 'Save', title: 'Save to alpha-core (Ctrl+S)', run: save,
    enabled: () => changes.canSave });
  toolbar.addStatus({ id: 'unsaved', text: () => (changes.saving ? 'Saving…' : unsavedText(changes.count)) });
  toolbar.addLink({ id: 'patch', label: 'SQL patch', title: 'The last saved batch as SQL' });
  toolbar.addLink({ id: 'reverse', label: 'reverse', title: 'SQL that undoes the last saved batch' });
  changes.onChange(() => {
    toolbar.refresh();
    const undoButton = toolbar.button('undo');
    const redoButton = toolbar.button('redo');
    const keys = (id) => keymap.binding(id);
    undoButton.title = `${changes.undoLabel === null ? 'Undo' : `Undo ${changes.undoLabel}`} (${keys('edit.undo')})`;
    redoButton.title = `${changes.redoLabel === null ? 'Redo' : `Redo ${changes.redoLabel}`} (${keys('edit.redo')}, `
      + `${keys('edit.redo_alt')})`;
  });

  // Ctrl+Z, Ctrl+Y (Ctrl+Shift+Z), Ctrl+S: the keymap's bindings (input/keymap.js)
  keymap.on('edit.undo', () => { undo(); return true; });
  keymap.on('edit.redo', () => { redo(); return true; });
  keymap.on('edit.redo_alt', () => { redo(); return true; });
  keymap.on('edit.save', () => { save(); return true; });

  window.addEventListener('beforeunload', (event) => {
    if (changes.count === 0) return;
    event.preventDefault();
    event.returnValue = '';   // older browsers show their own "leave page?" question only with this set
  });
}

function unsavedText(count) {
  if (count === 0) return 'No unsaved changes';
  return count === 1 ? '1 unsaved change' : `${count} unsaved changes`;
}

// The last saved batch's patches in the toolbar.
export function showSaved(toolbar, saved, patchUrl) {
  toolbar.setLink('patch', { href: patchUrl(saved.batch), label: `Patch #${saved.batch}`,
    title: `Batch ${saved.batch} as SQL (UPDATEs by primary key, old values in comments)` });
  toolbar.setLink('reverse', { href: patchUrl(saved.batch, true), label: 'reverse',
    title: `SQL that undoes batch ${saved.batch}` });
}
