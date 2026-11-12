// Status-page table of all settings, grouped by category. Editing a value
// saves it through LiveSettings; the update then comes back over SSE like any
// other change, so this tab and every other open tab update the same way.

export class SettingsTable {
  constructor(liveSettings, elements) {
    this.live = liveSettings;
    this.groups = elements.groups;
    this.versionLabel = elements.version;
    this.message = elements.message;
    this.rows = new Map();   // key -> <tr>
    liveSettings.onChange((changedKeys) => this.render(changedKeys));
  }

  render(changedKeys) {
    this.versionLabel.textContent = `version ${this.live.version}`;
    const firstRender = this.rows.size === 0;
    if (firstRender) {
      this.build();
      return;
    }
    for (const key of changedKeys) this.refreshRow(key, true);
  }

  build() {
    const byCategory = new Map();
    for (const setting of this.live.all()) {
      if (!byCategory.has(setting.category)) byCategory.set(setting.category, []);
      byCategory.get(setting.category).push(setting);
    }
    const sections = [];
    for (const [category, settings] of byCategory) {
      const heading = document.createElement('h3');
      heading.textContent = category;
      const table = document.createElement('table');
      for (const setting of settings) table.append(this.buildRow(setting));
      sections.push(heading, table);
    }
    this.groups.replaceChildren(...sections);
  }

  buildRow(setting) {
    const row = document.createElement('tr');
    row.innerHTML = '<td class="key"></td><td class="value"></td><td class="flags"></td><td class="desc"></td>';
    row.querySelector('.key').textContent = setting.key;
    row.querySelector('.desc').textContent = setting.description;
    row.querySelector('.value').append(this.buildInput(setting));
    this.rows.set(setting.key, row);
    this.refreshRow(setting.key, false);
    return row;
  }

  buildInput(setting) {
    let input;
    if (setting.type === 'bool') {
      input = document.createElement('input');
      input.type = 'checkbox';
    } else if (setting.allowed.length > 0) {
      input = document.createElement('select');
      for (const option of setting.allowed) input.add(new Option(option, option));
    } else {
      input = document.createElement('input');
      input.type = setting.type === 'string' ? 'text' : 'number';
      if (setting.type === 'float') input.step = 'any';
      if (setting.min !== null) input.min = setting.min;
      if (setting.max !== null) input.max = setting.max;
    }
    input.addEventListener('change', () => this.save(setting.key, input));
    return input;
  }

  refreshRow(key, flash) {
    const row = this.rows.get(key);
    const setting = this.live.settings.get(key);
    if (!row || !setting) return;
    const input = row.querySelector('input, select');
    if (setting.type === 'bool') input.checked = setting.value;
    else input.value = String(setting.value);
    row.classList.remove('invalid');

    const flags = [setting.live ? 'live' : 'restart'];
    if (setting.pending_restart) flags.push('waiting for restart');
    row.querySelector('.flags').textContent = flags.join(' · ');

    if (flash) {
      row.classList.remove('flash');
      void row.offsetWidth;   // restart the CSS animation
      row.classList.add('flash');
    }
  }

  async save(key, input) {
    const text = input.type === 'checkbox' ? String(input.checked) : input.value;
    const error = await this.live.save(key, text);
    const row = this.rows.get(key);
    if (error === null) {
      this.message.textContent = '';
      return;
    }
    row.classList.add('invalid');
    this.message.textContent = `${key}: ${error}`;
  }
}
