// Renders /api/status: one card per check, plus the overall mode.

const CHECKS = [
  ['mariadb', 'MariaDB'],
  ['settings_database', 'Inställningsdatabas'],
  ['alpha_world', 'alpha-core: värld'],
  ['alpha_dbc', 'alpha-core: DBC'],
  ['cache', 'Cache'],
];

const MODES = {
  starting: ['startar', 'waiting'],
  waiting_for_mariadb: ['väntar på MariaDB', 'waiting'],
  settings_error: ['fel i inställningsdatabasen', 'error'],
  waiting_for_alpha_core: ['väntar på alpha-core', 'waiting'],
  needs_extract: ['cache saknas – kör make extract', 'waiting'],
  ready: ['redo', 'ready'],
};

export class StatusPanel {
  constructor(url, elements) {
    this.url = url;
    this.cards = elements.cards;
    this.mode = elements.mode;
    this.checked = elements.checked;
    this.version = 0;
  }

  async reload(announcedVersion) {
    if (announcedVersion !== undefined && announcedVersion <= this.version) return;
    const response = await fetch(this.url);
    if (!response.ok) throw new Error(`GET ${this.url}: ${response.status}`);
    const status = await response.json();
    this.version = status.version;
    this.render(status);
  }

  render(status) {
    const [modeText, modeClass] = MODES[status.mode] || [status.mode, 'waiting'];
    this.mode.textContent = modeText;
    this.mode.className = `mode mode-${modeClass}`;

    this.cards.replaceChildren(...CHECKS.map(([key, title]) => this.card(title, status[key])));
    const time = status.checked_at ? new Date(status.checked_at * 1000).toLocaleTimeString('sv-SE') : '–';
    this.checked.textContent = `Statusversion ${status.version} · ändrades ${time} · kontrolleras löpande`;
  }

  card(title, check) {
    const card = document.createElement('div');
    card.className = `card ${check.state}`;
    const heading = document.createElement('h4');
    heading.textContent = title;
    const message = document.createElement('p');
    message.textContent = check.message;
    card.append(heading, message);
    return card;
  }
}
