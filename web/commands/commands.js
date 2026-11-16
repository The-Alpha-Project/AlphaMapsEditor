// The one owner of chat commands: parsing a typed line and dispatching it.
// Commands register here (teleport_commands.js and later ones, such as .go or
// NPC commands) and answer with output lines; the CommandBox only shows them.
//
//   commands.register('tel', { usage, help, run: async (args, raw) => lines })
//   await commands.run('.tel goldshire')   -> [{text, kind: 'info' | 'error'}]
//
// A line is ".<name> <arguments>"; the name is case-insensitive, arguments
// are split on whitespace (`raw` keeps the text after the name as typed). A line without the dot goes to the
// fallback when one is set (commands.setFallback(run): the search, search/search_commands.js).
// .help lists every command, then the sections added with addHelp() (the keys).

export function info(text) {
  return { text, kind: 'info' };
}

export function error(text) {
  return { text, kind: 'error' };
}

export class Commands {
  constructor() {
    this.commands = new Map();   // name -> {usage, help, run}
    this.helpSections = [];      // functions returning lines, read when .help runs
    this.register('help', {
      usage: '.help',
      help: 'list the commands and keys',
      run: async () => [
        info('Commands:'),
        ...[...this.commands.values()].map((command) => info(`  ${command.usage} - ${command.help}`)),
        ...this.helpSections.flatMap((section) => section().map(info)),
      ],
    });
  }

  // section(): lines of text added after the commands in .help.
  addHelp(section) {
    this.helpSections.push(section);
  }

  setFallback(run) {
    this.fallback = run;
  }

  register(name, command) {
    console.assert(!this.commands.has(name), 'command registered twice', name);
    this.commands.set(name.toLowerCase(), command);
  }

  async run(line) {
    const text = line.trim();
    if (text === '') return [];
    if (!text.startsWith('.')) {
      if (this.fallback) return this.fallback(text);
      return [error('Commands start with a dot, e.g. .tel goldshire. Type .help for a list.')];
    }
    const match = /^\.(\S+)\s*(.*)$/s.exec(text);
    const name = match[1].toLowerCase();
    const raw = match[2];
    const command = this.commands.get(name);
    if (command === undefined) return [error(`Unknown command '.${name}'. Type .help for a list.`)];
    try {
      return await command.run(raw === '' ? [] : raw.split(/\s+/), raw);
    } catch (failure) {
      return [error(`.${name} failed: ${failure.message || failure}`)];
    }
  }
}
