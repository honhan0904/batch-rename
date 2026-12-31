// File name helpers: splitting, checking, ordering renames safely, exporting. No DOM.

const COMPOUND = /\.(tar\.(gz|bz2|xz|zst)|min\.(js|css|map)|d\.ts)$/i;

/** 'photo.tar.gz' → ['photo', '.tar.gz']; names such as '.gitignore' have no extension. */
export function splitName(name) {
  const at = name.match(COMPOUND)?.index ?? name.lastIndexOf('.');
  return at > 0 ? [name.slice(0, at), name.slice(at)] : [name, ''];
}

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/** Replaces what Windows does not allow, so that a name works on every system. */
export const sanitize = (name) => name.replace(ILLEGAL, '_').replace(/[. ]+$/, '');

/** A key for "same name": Windows and macOS ignore case and Unicode form. */
export const sameKey = (name) => name.normalize('NFC').toLowerCase();

/** Returns 'empty', 'reserved', 'long' or null. */
export function nameProblem(name) {
  const [stem] = splitName(name);
  if (!stem.trim() || /^\.*$/.test(name)) return 'empty';
  if (RESERVED.test(name)) return 'reserved';
  if (new TextEncoder().encode(name).length > 255) return 'long';
  return null;
}

/**
 * Settles duplicate names within each folder. Entries that keep their name have
 * first claim on it.
 * @param {{dir: string, from: string, to: string}[]} entries changed in place: `to`, `numbered`, `problem`
 * @param {string|null} pattern for example ' (#)', or null to report duplicates instead
 */
export function resolveDuplicates(entries, pattern) {
  const taken = new Map();
  const names = (dir) => taken.get(dir) ?? taken.set(dir, new Set()).get(dir);
  const same = new Set(); // the same name picked from two folders
  const moving = entries.filter((e) => {
    const path = `${e.dir}\n${e.from}`;
    if (e.to !== e.from || same.has(path)) return true;
    same.add(path);
    names(e.dir).add(sameKey(e.to));
    return false;
  });
  // A name that a rename asks for directly beats one made up here.
  const wanted = new Map();
  for (const e of moving) {
    const key = `${e.dir}\n${sameKey(e.to)}`;
    wanted.set(key, (wanted.get(key) ?? 0) + 1);
  }
  for (const e of moving) {
    const used = names(e.dir);
    if (!used.has(sameKey(e.to))) { used.add(sameKey(e.to)); continue; }
    if (pattern === null) { e.problem ??= 'duplicate'; continue; }
    const [stem, ext] = splitName(e.to);
    for (let i = 2; ; i++) {
      const next = stem + pattern.replace('#', i) + ext;
      if (used.has(sameKey(next)) || wanted.has(`${e.dir}\n${sameKey(next)}`)) continue;
      e.to = next;
      e.numbered = true;
      used.add(sameKey(next));
      break;
    }
  }
}

/**
 * Orders renames so that none lands on a name still in use. Swaps, cycles and
 * case-only changes go through a temporary name.
 * @param {{dir: string, from: string, to: string}[]} renames
 */
export function planRenames(renames) {
  const steps = [];
  const byDir = Map.groupBy
    ? Map.groupBy(renames, (r) => r.dir)
    : renames.reduce((m, r) => m.set(r.dir, [...(m.get(r.dir) ?? []), r]), new Map());
  for (const [dir, list] of byDir) {
    const waiting = new Map(list.filter((r) => r.from !== r.to).map((r) => [sameKey(r.from), { ...r }]));
    const ready = [...waiting.keys()];
    let temp = 0;
    const settle = () => {
      while (ready.length) {
        const key = ready.pop();
        const r = waiting.get(key);
        if (!r || waiting.has(sameKey(r.to))) continue;
        steps.push({ dir, from: r.from, to: r.to });
        waiting.delete(key);
        // Whoever wanted the name that just became free can go now.
        for (const next of wants.get(key) ?? []) ready.push(next);
      }
    };
    const wants = new Map();
    for (const [key, r] of waiting) wants.set(sameKey(r.to), [...(wants.get(sameKey(r.to)) ?? []), key]);
    settle();
    while (waiting.size) { // only cycles are left
      const [key, r] = waiting.entries().next().value;
      const name = `.batch-rename-${temp++}.tmp`;
      steps.push({ dir, from: r.from, to: name });
      waiting.delete(key);
      waiting.set(name, { ...r, from: name });
      for (const next of wants.get(key) ?? []) ready.push(next === key ? name : next);
      wants.set(sameKey(r.to), (wants.get(sameKey(r.to)) ?? []).map((k) => (k === key ? name : k)));
      settle();
    }
  }
  return steps;
}

const cell = (value) => {
  const text = String(value);
  // A leading = + - @ would run as a formula when the CSV is opened in Excel.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
/** With a byte order mark, so that Excel reads Vietnamese correctly. */
export const toCsv = (rows) => `\ufeff${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;

const inDir = (dir, name, slash) => (dir ? dir.split('/').join(slash) + slash : '') + name;

export function toPowerShell(steps) {
  const q = (text) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
  return `\ufeff# Run inside the folder that holds the files.\r\n$ErrorActionPreference = 'Stop'\r\nSet-Location -LiteralPath $PSScriptRoot\r\n${
    steps.map((s) => `Rename-Item -LiteralPath ${q(inDir(s.dir, s.from, '\\'))} -NewName ${q(s.to)}`).join('\r\n')}\r\n`;
}

export function toBash(steps) {
  const q = (text) => `'${text.replaceAll("'", "'\\''")}'`;
  return `#!/bin/bash\n# Run inside the folder that holds the files. Never overwrites.\nset -e\ncd -- "$(dirname -- "$0")"\nr() { if [ -e "$2" ]; then echo "Exists: $2" >&2; exit 1; fi; mv -- "$1" "$2"; }\n${
    steps.map((s) => `r ${q(`./${inDir(s.dir, s.from, '/')}`)} ${q(`./${inDir(s.dir, s.to, '/')}`)}`).join('\n')}\n`;
}
