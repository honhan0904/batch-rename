// The rename rules. Each takes a name and returns a new one. No DOM.
import { codeKey } from './mapping.js';
import { splitName } from './names.js';

/** Default options of every rule type. Also what a saved rule may contain. */
export const DEFAULTS = {
  mapping: { sheet: 0, from: 0, to: 1, ignoreCase: true, tail: false },
  replace: { find: '', with: '', regex: false, matchCase: false, first: false },
  insert: { text: '', where: 'start', at: 1 },
  remove: { what: 'range', at: 1, count: 1, fromEnd: false, chars: '' },
  case: { to: 'lower' },
  number: { start: 1, step: 1, digits: 3, where: 'end', separator: '-', perFolder: false },
  template: { pattern: '{name}' },
  clean: { spaces: true, accents: false, separator: 'keep', symbols: false },
  rearrange: { separator: ' - ', pattern: '$2 - $1' },
  pad: { digits: 3 },
  list: { names: '' },
  extension: { to: 'lower', custom: '' },
  limit: { length: 50 },
};

export function removeAccents(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').normalize('NFC');
}

const words = (text) => text
  .replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

const CASES = {
  lower: (s) => s.toLowerCase(),
  upper: (s) => s.toUpperCase(),
  title: (s) => s.toLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}'’])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()),
  sentence: (s) => s.toLowerCase().replace(/\p{L}/u, (c) => c.toUpperCase()),
  kebab: (s) => words(s).join('-').toLowerCase(),
  snake: (s) => words(s).join('_').toLowerCase(),
  camel: (s) => words(s).map((w, i) => (i ? capital(w) : w.toLowerCase())).join(''),
};

const escapeRegex = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const int = (value, min, max, fallback) => {
  const n = Math.trunc(Number(value));
  return value !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const pad2 = (n) => String(n).padStart(2, '0');
const dateParts = (d) => ({ yyyy: d.getFullYear(), yy: pad2(d.getFullYear() % 100), mm: pad2(d.getMonth() + 1), dd: pad2(d.getDate()) });
const formatDate = (d, format = 'yyyy-mm-dd') => {
  const parts = dateParts(d);
  return format.replace(/yyyy|yy|mm|dd/gi, (k) => parts[k.toLowerCase()]);
};
const formatTime = (d) => pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());

/** Tokens that need the file to be opened first. */
export const needsMetadata = (rules) => rules.some((r) => r.on && r.type === 'template'
  && /\{(taken|takentime|camera|w|h|artist|title|album|track)(:|\})/i.test(r.pattern));

function expand(pattern, stem, file, position) {
  const { meta = {} } = file;
  const modified = new Date(file.lastModified);
  // Without a capture date, the modified date is the next best.
  const taken = meta.taken ?? modified;
  return pattern.replace(/\{(\w+)(?::([^{}]*))?\}/g, (all, token, option) => {
    switch (token.toLowerCase()) {
      case 'name': return stem;
      case 'original': return splitName(file.name)[0];
      case 'ext': return splitName(file.name)[1].slice(1);
      case 'folder': return file.dir.split('/').pop();
      case 'n': return String(position + 1).padStart(int(option, 1, 12, 1), '0');
      case 'date': return formatDate(modified, option);
      case 'time': return formatTime(modified);
      case 'taken': return formatDate(taken, option);
      case 'takentime': return formatTime(taken);
      case 'today': return formatDate(new Date(), option);
      case 'camera': case 'w': case 'h': case 'artist': case 'title': case 'album': case 'track':
        return String(meta[token.toLowerCase()] ?? '');
      default: return all;
    }
  });
}

/** What may follow a product code on its second, third… picture: "-2", " (3)", "_04". */
const TAIL = /[ _.-]*\(\d{1,2}\)$|[ _.-]+\d{1,2}$/;

/** Finds the new name for a file in a mapping table. */
export function lookUp(table, file, stem, rule) {
  const find = (text) => {
    const key = codeKey(text);
    if (table.exact.has(key)) return key;
    return (rule.ignoreCase ? table.folded.get(key.toLowerCase()) : undefined) ?? table.asFileName.get(key);
  };
  let key = find(stem) ?? find(file.name);
  let tail = '';
  if (key === undefined && rule.tail) {
    const match = codeKey(stem).match(TAIL);
    if (match) {
      key = find(codeKey(stem).slice(0, match.index));
      if (key !== undefined) [tail] = match;
    }
  }
  return key === undefined ? null : { key, value: table.exact.get(key) + tail };
}

function applyOne(rule, stem, ext, file, context) {
  switch (rule.type) {
    case 'mapping': {
      const table = context.tables?.[rule.id];
      if (!table) break;
      const hit = lookUp(table, file, stem, rule);
      if (!hit) { context.unmatched = true; break; }
      context.used?.add(hit.key);
      // The table may list full file names.
      return [ext && hit.value.toLowerCase().endsWith(ext.toLowerCase()) ? hit.value.slice(0, -ext.length) : hit.value, ext];
    }
    case 'replace': {
      if (!rule.find) break;
      const pattern = new RegExp(rule.regex ? rule.find : escapeRegex(rule.find), `u${rule.first ? '' : 'g'}${rule.matchCase ? '' : 'i'}`);
      return [stem.replace(pattern, rule.regex ? rule.with : () => rule.with), ext];
    }
    case 'insert': {
      if (rule.where === 'start') return [rule.text + stem, ext];
      if (rule.where === 'end') return [stem + rule.text, ext];
      const chars = [...stem];
      chars.splice(int(rule.at, 1, 1e4, 1) - 1, 0, rule.text);
      return [chars.join(''), ext];
    }
    case 'remove': {
      switch (rule.what) {
        case 'digits': return [stem.replace(/\d/g, ''), ext];
        case 'brackets': return [stem.replace(/\s*(\([^()]*\)|\[[^[\]]*\]|\{[^{}]*\})/g, ''), ext];
        case 'chars': return [[...stem].filter((c) => !rule.chars.includes(c)).join(''), ext];
        default: {
          const chars = [...stem];
          const count = int(rule.count, 0, 1e4, 0);
          const at = int(rule.at, 1, 1e4, 1) - 1;
          if (rule.fromEnd) chars.splice(Math.max(0, chars.length - at - count), Math.min(count, Math.max(0, chars.length - at)));
          else chars.splice(at, count);
          return [chars.join(''), ext];
        }
      }
    }
    case 'case': return [CASES[rule.to]?.(stem) ?? stem, ext];
    case 'number': {
      const n = int(rule.start, -1e9, 1e9, 1) + (rule.perFolder ? context.folderPosition : context.position) * int(rule.step, -1e6, 1e6, 1);
      const text = (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(int(rule.digits, 1, 12, 1), '0');
      if (rule.where === 'replace') return [text, ext];
      return [rule.where === 'start' ? text + rule.separator + stem : stem + rule.separator + text, ext];
    }
    case 'template': return rule.pattern.trim() ? [expand(rule.pattern, stem, file, context.position), ext] : [stem, ext];
    case 'clean': {
      let s = stem;
      if (rule.accents) s = removeAccents(s);
      if (rule.symbols) s = s.replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, '');
      if (rule.spaces) s = s.replace(/\s+/g, ' ').trim();
      if (rule.separator !== 'keep') {
        s = s.replace(/[\s_-]+/g, { space: ' ', dash: '-', underscore: '_' }[rule.separator]);
      }
      return [s, ext];
    }
    case 'rearrange': {
      if (!rule.separator || !stem.includes(rule.separator)) break;
      const parts = stem.split(rule.separator);
      return [rule.pattern.replace(/\$(\d)/g, (_, i) => (i === '0' ? stem : parts[i - 1] ?? '')), ext];
    }
    case 'pad': return [stem.replace(/\d+/g, (d) => d.replace(/^0+(?=\d)/, '').padStart(int(rule.digits, 1, 12, 1), '0')), ext];
    case 'list': {
      const line = context.lists?.[rule.id]?.[context.position];
      if (!line) break;
      return [ext && line.toLowerCase().endsWith(ext.toLowerCase()) ? line.slice(0, -ext.length) : line, ext];
    }
    case 'extension': {
      if (rule.to === 'lower') return [stem, ext.toLowerCase()];
      if (rule.to === 'upper') return [stem, ext.toUpperCase()];
      if (rule.to === 'detect') return [stem, file.meta?.realExt ? `.${file.meta.realExt}` : ext];
      const custom = rule.custom.trim().replace(/^\.+/, '');
      return [stem, custom ? `.${custom}` : ext];
    }
    case 'limit': return [[...stem].slice(0, int(rule.length, 1, 255, 255)).join('').trimEnd(), ext];
    default:
  }
  return [stem, ext];
}

/** Error message of a rule that cannot run, or null. */
export function ruleError(rule) {
  if (rule.type !== 'replace' || !rule.regex) return null;
  try { new RegExp(rule.find, 'u'); return null; } catch (error) { return error.message; }
}

/**
 * Runs all rules that are switched on over the files, in list order.
 * @param {{name: string, dir: string, lastModified: number, meta?: object}[]} files
 * @param {object[]} rules
 * @param {Record<string, object>} tables mapping tables by rule id
 * @returns {{names: string[], unmatched: boolean[], used: Record<string, Set<string>>}}
 */
export function applyRules(files, rules, tables = {}) {
  const active = rules.filter((r) => r.on && !ruleError(r));
  const lists = {};
  const used = {};
  for (const r of active) {
    if (r.type === 'list') lists[r.id] = r.names.split(/\r?\n/).map((s) => s.trim());
    if (r.type === 'mapping' && tables[r.id]) used[r.id] = new Set();
  }
  const perFolder = new Map();
  const unmatched = [];
  const names = files.map((file, position) => {
    const folderPosition = perFolder.get(file.dir) ?? 0;
    perFolder.set(file.dir, folderPosition + 1);
    const context = { position, folderPosition, tables, lists, unmatched: false };
    let [stem, ext] = splitName(file.name);
    for (const rule of active) {
      context.used = used[rule.id];
      [stem, ext] = applyOne(rule, stem, ext, file, context);
    }
    unmatched.push(context.unmatched);
    return stem + ext;
  });
  return { names, unmatched, used };
}
