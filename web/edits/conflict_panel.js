// The conflicts of a save, or of a draft restored after a reload (step 4.3), in a standard panel: per field the
// value the page was shown, the database's value now, and the draft's; "Keep theirs" drops the draft's value,
// "Overwrite" makes the next save write it over theirs (only on this click). The panel closes when none are left.
//
//   new ConflictPanel({ changes, panels })

const PANEL_ID = 'edit-conflicts';

export class ConflictPanel {
  constructor({ changes, panels }) {
    Object.assign(this, { changes, panels });
    changes.onChange(() => this.show());
  }

  show() {
    const conflicts = this.changes.conflicts;
    if (conflicts.length === 0) {
      if (this.panels.get(PANEL_ID) !== undefined) this.panels.close(PANEL_ID);
      return;
    }
    const panel = this.panels.get(PANEL_ID)
      || this.panels.open(PANEL_ID, { title: 'Conflicts: not saved' });
    panel.setTitle(`Conflicts: ${conflicts.length} not saved`);
    panel.show([
      {
        title: 'Changed by someone else since loaded',
        rows: conflicts.map((conflict) => [
          `${labelOf(conflict.owner)} ${conflict.key} ${conflict.field}`,
          {
            text: conflict.reason === 'gone' ? `the row is gone (yours: ${text(conflict.mine)})`
              : `yours ${text(conflict.mine)} · theirs ${text(conflict.current)} (loaded ${text(conflict.loaded)})`,
            actions: [
              { label: 'Keep theirs', title: 'Drop your value; the saved one stands',
                run: () => this.changes.resolve(conflict, 'theirs') },
              ...(conflict.reason === 'gone' ? [] : [{ label: 'Overwrite', title: 'Save your value over theirs',
                run: () => this.changes.resolve(conflict, 'mine') }]),
            ],
          },
        ]),
      },
      { title: 'Nothing was written', rows: [], empty: 'Resolve each field, then save again.' },
    ]);
  }
}

function labelOf(owner) {
  return { gameobject: 'GO', gameobject_template: 'Template', gameobject_quests: 'Quests of entry' }[owner] || owner;
}

function text(value) {
  if (Array.isArray(value)) return `[${value.join(', ')}]`;
  return typeof value === 'number' ? String(Math.round(value * 10000) / 10000) : String(value);
}
