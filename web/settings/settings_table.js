// Status-page table of all settings, grouped by category. Editing a value
// saves it through LiveSettings; the update then comes back over SSE like any
// other change, so this tab and every other open tab update the same way.
// The filter box (edit UI step 4) shows only the settings the search owner finds for what is typed (GET
// /api/search/settings: name, label, description and group, the search language without types), as you type;
// a group with none left is hidden; an invalid query says why and shows everything.

const FILTER_DELAY_MS = 150;

export class SettingsTable {
  constructor(liveSettings, elements) {
    this.live = liveSettings;
    this.groups = elements.groups;
    this.versionLabel = elements.version;
    this.message = elements.message;
    this.rows = new Map();   // key -> <tr>
    this.search = elements.search ?? null;
    this.searchMessage = elements.searchMessage ?? null;
    this.request = 0;
    this.timer = null;
    if (this.search !== null) {
      this.search.addEventListener('input', () => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.filter(), FILTER_DELAY_MS);
      });
    }
    liveSettings.onChange((changedKeys) => this.render(changedKeys));
  }

  // Only the settings the query finds; every one for an empty query or an invalid one (which says why).
  async filter() {
    const request = ++this.request;
    const text = this.search.value;
    let keys = null;
    let said = '';
    if (text.trim() !== '') {
      try {
        const response = await fetch(`/api/search/settings?q=${encodeURIComponent(text)}`);
        const body = await response.json();
        if (response.ok) keys = new Set(body.keys);
        else said = `${body.error} (at ${body.position + 1}): showing every setting.`;
      } catch (error) {
        said = `The search did not answer (${error.message}).`;
      }
    }
    if (request !== this.request) return;   // a newer query is on its way
    for (const [key, row] of this.rows) row.hidden = keys !== null && !keys.has(key);
    for (const table of this.groups.querySelectorAll('table')) {
      const shown = [...table.rows].some((row) => !row.hidden);
      table.hidden = !shown;
      table.previousElementSibling.hidden = !shown;   // its heading
    }
    if (keys !== null && keys.size === 0) said = 'No setting matches.';
    if (this.searchMessage !== null) this.searchMessage.textContent = said;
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
    if (this.search !== null && this.search.value.trim() !== '') this.filter();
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
