// Client-side copy of the settings. Owns fetching (/api/settings) and saving
// (PUT /api/settings/<key>). Other code reads values with value(key) and
// subscribes with onChange(); the 3D view will use the same class in step 3.

export class LiveSettings {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.version = 0;
    this.settings = new Map();    // key -> setting JSON from the server
    this.listeners = new Set();   // function(changedKeys: string[], settings)
  }

  // A setting's value; an override set on this page (override()) comes first.
  value(key) {
    if (this.overrides !== undefined && this.overrides.has(key)) return this.overrides.get(key);
    const setting = this.settings.get(key);
    return setting === undefined ? undefined : setting.value;
  }

  // This page only, never stored: a value that stands in for the setting's while a mode needs it (the top view's
  // streaming radii and fog, camera/top_view.js); null takes it away.
  override(key, value) {
    if (this.overrides === undefined) this.overrides = new Map();
    if (value === null) this.overrides.delete(key);
    else this.overrides.set(key, value);
  }

  stored(key) {
    const setting = this.settings.get(key);
    return setting === undefined ? undefined : setting.value;
  }

  all() {
    return [...this.settings.values()];
  }

  onChange(listener) {
    this.listeners.add(listener);
  }

  // Called at start and every time the server announces a newer version.
  async reload(announcedVersion) {
    if (announcedVersion !== undefined && announcedVersion <= this.version) return;
    const response = await fetch(this.baseUrl);
    if (!response.ok) throw new Error(`GET ${this.baseUrl}: ${response.status}`);
    const body = await response.json();
    const changedKeys = this.replaceAll(body.settings);
    this.version = body.version;
    for (const listener of this.listeners) listener(changedKeys, this);
  }

  // Returns null on success, or the server's error message.
  async save(key, text) {
    const response = await fetch(`${this.baseUrl}/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: text }),
    });
    if (response.ok) return null;
    const body = await response.json().catch(() => ({}));
    return body.error || `HTTP ${response.status}`;
  }

  replaceAll(list) {
    const changedKeys = [];
    const next = new Map();
    for (const setting of list) {
      const previous = this.settings.get(setting.key);
      if (previous === undefined || previous.value !== setting.value
          || previous.pending_restart !== setting.pending_restart) {
        changedKeys.push(setting.key);
      }
      next.set(setting.key, setting);
    }
    this.settings = next;
    return changedKeys;
  }
}
