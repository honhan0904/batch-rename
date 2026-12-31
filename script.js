import {
  allowWrite, canOpenFolder, history as diskHistory, readFolder, renameInFolder, saveCopies, undoRun,
} from './js/disk.js';
import { lang, setLang, t } from './js/i18n.js';
import { buildTable, parseText, readWorkbook } from './js/mapping.js';
import { readMetadata } from './js/metadata.js';
import {
  nameProblem, planRenames, resolveDuplicates, sanitize, splitName, toBash, toCsv, toPowerShell,
} from './js/names.js';
import { applyRules, DEFAULTS, needsMetadata, ruleError } from './js/rules.js';

const $ = (id) => document.getElementById(id);
const icon = (name) => `<svg class="icon" aria-hidden="true"><use href="vendor/icons.svg#${name}"/></svg>`;

/** Creates an element; `props` are set as properties. */
function make(tag, className, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  if (className) el.className = className;
  el.append(...children);
  return el;
}
const iconButton = (name, label, onclick) =>
  make('button', 'icon-button', { type: 'button', innerHTML: icon(name), ariaLabel: label, title: label, onclick });

const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(`batch-rename.${key}`)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`batch-rename.${key}`, JSON.stringify(value)); } catch { /* private mode */ } },
};

// --- State --------------------------------------------------------------------------

/** @type {{id: number, name: string, dir: string, file: File, lastModified: number, size: number, selected: boolean, override?: string, meta?: object}[]} */
let files = [];
let results = new Map(); // file id → {to, changed, problem, unmatched, numbered, sanitized}
let used = {}; // mapping rule id → codes that matched a file
let root = null; // folder handle, when files are renamed in place
let rules = [];
let nextId = 1;
let filter = 'all';
let shown = 300;
let busy = false;

const tables = {}; // mapping rule id → what buildTable() returned
const sources = {}; // mapping rule id → {name, sheets}

/** Options of the wrong type, from damaged storage, fall back to the default. */
const newRule = (type, options = {}) => {
  const base = { on: true, ...DEFAULTS[type] };
  const good = Object.entries(options ?? {}).filter(([k, v]) => k in base && (typeof v === typeof base[k] || (typeof base[k] === 'number' && typeof v === 'string')));
  return { id: nextId++, type, ...base, ...Object.fromEntries(good) };
};
const savedList = (key) => { const value = store.get(key); return Array.isArray(value) ? value : []; };
const savedPresets = () => savedList('presets').filter((p) => typeof p?.name === 'string' && Array.isArray(p.list))
  .map(({ name, list }) => ({ name, list: list.filter((r) => Array.isArray(r) && Object.hasOwn(DEFAULTS, r[0])) }));

// --- Undo for rules and hand edits ------------------------------------------------------

const past = { list: [], at: -1, field: '', time: 0 };
const snapshot = () => JSON.stringify({ rules, edits: files.filter((f) => f.override).map((f) => [f.id, f.override]) });

/** Typing in one field counts as one change until there is a pause. */
function remember(field = '') {
  const now = snapshot();
  if (now === past.list[past.at]) return;
  const same = field && field === past.field && Date.now() - past.time < 1500 && past.at > 0;
  if (!same) past.at++;
  past.list.length = past.at;
  past.list[past.at] = now;
  Object.assign(past, { field, time: Date.now() });
  store.set('rules', rules);
}

function travel(by) {
  const state = past.list[past.at + by];
  if (!state) return;
  past.at += by;
  past.field = '';
  store.set('rules', JSON.parse(state).rules);
  const { rules: before, edits } = JSON.parse(state);
  rules = before;
  const names = new Map(edits);
  for (const f of files) f.override = names.get(f.id);
  for (const rule of rules) refreshTable(rule);
  renderRules();
  update();
}
$('undoBtn').addEventListener('click', () => travel(-1));
$('redoBtn').addEventListener('click', () => travel(1));

/** After any change the user made. */
function changed(field) {
  remember(field);
  update();
}

// --- Adding files ---------------------------------------------------------------------------

const isTable = (file) => /\.(xlsx|xls|xlsm|csv)$/i.test(file.name);

function addFiles(found) {
  if (busy) return;
  // A lone spreadsheet dropped together with, or after, the files is the list itself.
  // One dropped by itself later replaces the list, unless spreadsheets are what is being renamed.
  const spreadsheets = found.filter((f) => isTable(f.file));
  const alone = found.length === 1 && files.length > 0 && !files.some((f) => isTable(f.file));
  const waiting = rules.find((r) => r.type === 'mapping' && r.on && (alone || !sources[r.id]));
  if (waiting && spreadsheets.length === 1) {
    loadTable(waiting, spreadsheets[0].file);
    found = found.filter((f) => f !== spreadsheets[0]);
  }
  if (!found.length) return;
  root = null;
  pushFiles(found);
}

function pushFiles(found) {
  const known = new Set(files.map((f) => `${f.dir}/${f.name}/${f.size}/${f.lastModified}`));
  for (const { file, dir } of found) {
    if (known.has(`${dir}/${file.name}/${file.size}/${file.lastModified}`)) continue;
    files.push({ id: nextId++, name: file.name, dir, file, lastModified: file.lastModified, size: file.size, selected: true });
  }
  sortFiles();
  update();
}

async function openFolder(handle) {
  if (busy) return;
  try {
    const found = await readFolder(handle, true);
    files = [];
    root = handle;
    shown = 300;
    pushFiles(found);
  } catch (error) {
    snackbar(t('failed', { message: error.message }));
  }
}

$('openFolder').hidden = !canOpenFolder();
$('openFolder').addEventListener('click', async (event) => {
  event.preventDefault(); // it sits inside the file picker's label
  let handle;
  try { handle = await showDirectoryPicker({ mode: 'readwrite' }); } catch { return; } // cancelled
  openFolder(handle);
});

async function filesFromDrop(transfer) {
  const items = [...transfer.items].filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const handles = items.map((i) => i.getAsFileSystemHandle?.()); // must be asked for at once
  if (entries.length === 1 && entries[0].isDirectory && handles[0] && canOpenFolder()) {
    const handle = await handles[0].catch(() => null);
    if (handle) { await openFolder(handle); return []; }
  }
  if (!entries.length) return [...transfer.files].map((file) => ({ file, dir: '' }));
  const found = [];
  const walk = async (entry, dir) => {
    if (entry.name.startsWith('.')) return;
    if (entry.isFile) { found.push({ dir, file: await new Promise((ok, no) => entry.file(ok, no)) }); return; }
    const reader = entry.createReader();
    for (;;) { // returns at most 100 entries per call
      const batch = await new Promise((ok, no) => reader.readEntries(ok, no));
      if (!batch.length) return;
      for (const child of batch) await walk(child, dir ? `${dir}/${entry.name}` : entry.name);
    }
  };
  for (const entry of entries) await walk(entry, '');
  return found;
}

$('fileInput').addEventListener('change', (event) => {
  addFiles([...event.target.files].map((file) => ({ file, dir: '' })));
  event.target.value = '';
});
addEventListener('dragover', (event) => {
  event.preventDefault();
  $('dropzone').classList.add('over');
});
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) $('dropzone').classList.remove('over');
});
addEventListener('drop', async (event) => {
  event.preventDefault();
  $('dropzone').classList.remove('over');
  if (!busy) addFiles(await filesFromDrop(event.dataTransfer));
});

$('clearBtn').addEventListener('click', () => {
  files = [];
  root = null;
  filter = 'all';
  shown = 300;
  update();
});

// --- Order ---------------------------------------------------------------------------------------

function sortFiles() {
  const natural = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
  const byName = (a, b) => natural.compare(a.dir, b.dir) || natural.compare(a.name, b.name);
  files.sort({
    added: (a, b) => a.id - b.id,
    name: byName,
    nameDown: (a, b) => byName(b, a),
    old: (a, b) => a.lastModified - b.lastModified || byName(a, b),
    new: (a, b) => b.lastModified - a.lastModified || byName(a, b),
    size: (a, b) => b.size - a.size || byName(a, b),
  }[$('sort').value]);
}
$('sort').addEventListener('change', () => { sortFiles(); store.set('sort', $('sort').value); update(); });

// --- Working out the new names -----------------------------------------------------------------------

function compute() {
  const chosen = files.filter((f) => f.selected);
  const outcome = applyRules(chosen, rules, tables);
  used = outcome.used;
  results = new Map();
  const entries = files.map((f) => ({ id: f.id, dir: f.dir, from: f.name, to: f.name }));
  const byId = new Map(entries.map((e) => [e.id, e]));
  chosen.forEach((f, i) => {
    const entry = byId.get(f.id);
    const wanted = f.override ?? outcome.names[i];
    // A name that no rule touched is fine as it is, whatever it contains.
    entry.to = wanted === f.name ? wanted : sanitize(wanted);
    entry.sanitized = entry.to !== wanted;
    entry.unmatched = outcome.unmatched[i] && !f.override;
    entry.problem = entry.to === f.name ? null : nameProblem(entry.to);
  });
  resolveDuplicates(entries, $('duplicates').value || null);
  for (const e of entries) results.set(e.id, { ...e, changed: e.to !== e.from });
}

let reading = null;
/** Opens files for the facts that rules ask about, then shows the names again. */
async function readMissingMetadata() {
  const tags = needsMetadata(rules);
  const types = rules.some((r) => r.on && r.type === 'extension' && r.to === 'detect');
  if (!tags && !types) return;
  const pixels = rules.some((r) => r.on && r.type === 'template' && /\{[wh]\}/i.test(r.pattern));
  const missing = files.filter((f) => !f.meta || (pixels && !f.meta.pixels));
  if (!missing.length || reading) return;
  reading = (async () => {
    let shownAt = Date.now();
    for (const f of missing) {
      try { f.meta = { ...(await readMetadata(f.file, splitName(f.name)[1], pixels)), pixels }; } catch { f.meta = { pixels }; }
      if (Date.now() - shownAt > 500) { compute(); renderFiles(); shownAt = Date.now(); }
    }
  })();
  await reading;
  reading = null;
  update();
}

function update() {
  compute();
  renderFiles();
  renderTableStats();
  $('undoBtn').disabled = past.at <= 0;
  $('redoBtn').disabled = past.at >= past.list.length - 1;
  readMissingMetadata();
}

// --- File list ---------------------------------------------------------------------------------------------

const FILTERS = {
  all: () => true,
  changed: (r) => r.changed,
  same: (r) => !r.changed,
  unmatched: (r) => r.unmatched,
  bad: (r) => r.problem,
};

function visibleFiles() {
  const query = $('search').value.trim().toLowerCase();
  return files.filter((f) => {
    const r = results.get(f.id);
    return FILTERS[filter](r) && (!query || f.name.toLowerCase().includes(query) || r.to.toLowerCase().includes(query));
  });
}

/** The new name with the part that differs highlighted. */
function highlighted(from, to) {
  if (from === to) return [to];
  const [a, b] = [[...from], [...to]];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const middle = b.slice(start, b.length - end).join('');
  return [b.slice(0, start).join(''), ...(middle ? [make('mark', '', {}, middle)] : []), b.slice(b.length - end).join('')];
}

function fileRow(f) {
  const r = results.get(f.id);
  const notes = [];
  if (r.problem) notes.push(t(`p_${r.problem}`));
  if (r.unmatched) notes.push(t('n_unmatched'));
  if (f.override && f.selected) notes.push(t('n_edited'));
  if (r.numbered) notes.push(t('n_numbered'));
  if (r.sanitized) notes.push(t('n_sanitized'));
  const row = make('div', `row-item${f.selected ? '' : ' off'}${r.problem ? ' bad' : ''}`);
  const check = make('input', '', { type: 'checkbox', checked: f.selected, ariaLabel: t('selectOne', { name: f.name }) });
  check.addEventListener('change', () => { f.selected = check.checked; update(); });
  const edit = make('button', '', { type: 'button', ariaLabel: t('editName', { name: r.to }), disabled: !f.selected || busy }, ...highlighted(f.name, r.to));
  edit.addEventListener('click', () => editName(f, edit));
  row.append(
    check,
    make('div', 'old', {}, ...(f.dir ? [make('small', '', {}, `${f.dir}/`), make('br')] : []), f.name),
    make('div', `new${r.changed ? '' : ' same'}`, {}, edit, ...(notes.length ? [make('div', 'note', {}, notes.join(' · '))] : [])),
    iconButton('close', t('removeFile', { name: f.name }), () => { files = files.filter((other) => other !== f); update(); }),
  );
  return row;
}

function editName(f, button) {
  const { to } = results.get(f.id);
  const input = make('input', '', { type: 'text', value: to, spellcheck: false, ariaLabel: t('editName', { name: to }) });
  let finished = false;
  const finish = (keep) => {
    if (finished) return;
    finished = true;
    const byKey = document.activeElement === input;
    input.replaceWith(button);
    if (byKey) button.focus(); // renderFiles() keeps the focus where it is
    if (keep && input.value !== to) {
      f.override = input.value.trim() || undefined; // empty: back to the rules
      changed();
    } else renderFiles();
  };
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault(); // or Enter would also press the button that gets the focus back
    finish(event.key === 'Enter');
  });
  input.addEventListener('blur', () => finish(true));
  button.replaceWith(input);
  input.focus();
  input.setSelectionRange(0, splitName(to)[0].length);
}

function renderFiles() {
  $('files').hidden = $('actionBar').hidden = !files.length;
  renderMainButton();
  if (!files.length) { $('list').replaceChildren(); return; }
  const all = [...results.values()];
  const changedCount = all.filter((r) => r.changed).length;
  const text = t('summary', { n: files.length, changed: changedCount });
  $('summary').textContent = root ? t('inFolder', { folder: root.name, text }) : text;

  $('filters').replaceChildren(...Object.entries(FILTERS).flatMap(([name, test]) => {
    const n = all.filter(test).length;
    if (!n && name !== 'all' && name !== filter) return [];
    return make('button', 'chip', {
      type: 'button', ariaPressed: filter === name, onclick: () => { filter = name; shown = 300; renderFiles(); },
    }, t(`f_${name}`, { n: n.toLocaleString(lang) }));
  }));

  // Do not pull the field away while a name is being edited.
  if ($('list').contains(document.activeElement) && document.activeElement.type === 'text') return;
  const list = visibleFiles();
  const focused = $('list').contains(document.activeElement)
    ? [...$('list').querySelectorAll('input, button')].indexOf(document.activeElement) : -1;
  $('list').replaceChildren(...list.slice(0, shown).map(fileRow));
  if (focused >= 0) $('list').querySelectorAll('input, button')[focused]?.focus();
  if (!list.length) $('list').append(make('p', 'empty', {}, t('nothingHere')));
  if (list.length > shown) {
    $('list').append(make('div', 'more', {}, make('button', 'text-button', {
      type: 'button', onclick: () => { shown += 300; renderFiles(); },
    }, t('showMore', { n: Math.min(300, list.length - shown) }))));
  }
  const on = list.filter((f) => f.selected).length;
  $('selectAll').checked = on > 0 && on === list.length;
  $('selectAll').indeterminate = on > 0 && on < list.length;
}
$('search').addEventListener('input', () => { shown = 300; renderFiles(); });
$('selectAll').addEventListener('change', () => {
  for (const f of visibleFiles()) f.selected = $('selectAll').checked;
  update();
});

// --- Rules ------------------------------------------------------------------------------------------------------

const ICONS = {
  mapping: 'table_view', replace: 'find_replace', insert: 'text_fields', remove: 'backspace', case: 'match_case',
  number: 'format_list_numbered', template: 'data_object', clean: 'cleaning_services', rearrange: 'reorder',
  pad: 'straighten', list: 'list_alt', extension: 'extension', limit: 'content_cut',
};

const text = (key, label = key) => ({ kind: 'text', key, label });
const number = (key, label = key, min = 1) => ({ kind: 'number', key, label, min });
const toggle = (key, hint) => ({ kind: 'switch', key, label: key, hint });
const select = (key, label, prefix, values) => ({ kind: 'select', key, label, options: values.map((v) => [v, `${prefix}${v}`]) });
const when = (test, field) => ({ ...field, when: test });
const hint = (label) => ({ kind: 'hint', label });

/** The form of each rule. Two fields in an array share a line. */
const FORMS = {
  mapping: [{ kind: 'table' }, toggle('ignoreCase'), toggle('tail', 'tailHint')],
  replace: [text('find'), text('with'), toggle('regex', 'regexHint'), toggle('matchCase'), toggle('first')],
  insert: [text('text'), select('where', 'where', 'w_', ['start', 'end', 'at']), when((r) => r.where === 'at', number('at', 'position'))],
  remove: [
    select('what', 'what', 'rm_', ['range', 'chars', 'digits', 'brackets']),
    when((r) => r.what === 'range', number('at', 'fromChar')), when((r) => r.what === 'range', number('count', 'count', 0)),
    when((r) => r.what === 'range', toggle('fromEnd')), when((r) => r.what === 'chars', text('chars')),
  ],
  case: [select('to', 'style', 'c_', ['lower', 'upper', 'title', 'sentence', 'kebab', 'snake', 'camel'])],
  number: [
    select('where', 'where', 'w_', ['start', 'end', 'replace']), [number('start', 'start', null), number('step', 'step', null)],
    [number('digits'), when((r) => r.where !== 'replace', text('separator'))], toggle('perFolder'),
  ],
  template: [text('pattern'), { kind: 'tokens' }, hint('templateHint')],
  clean: [
    toggle('spaces'), toggle('accents'), toggle('symbols'), select('separator', 'between', 's_', ['keep', 'dash', 'underscore', 'space']),
  ],
  rearrange: [[text('separator', 'splitAt'), text('pattern', 'order')], hint('rearrangeHint')],
  pad: [number('digits')],
  list: [{ kind: 'area', key: 'names', label: 'names' }, hint('listHint')],
  extension: [select('to', 'style', 'e_', ['lower', 'upper', 'detect', 'custom']), when((r) => r.to === 'custom', text('custom', 'customExt')), hint('extHint')],
  limit: [number('length')],
};
const TOKENS = ['{name}', '{n:3}', '{taken}', '{takentime}', '{date}', '{today}', '{camera}', '{w}x{h}', '{folder}', '{ext}', '{artist}', '{title}', '{album}', '{track}'];

function buildField(rule, field, refresh) {
  if (Array.isArray(field)) return make('div', 'pair', {}, ...field.map((f) => buildField(rule, f, refresh)));
  const { kind, key, label } = field;
  const bind = (control, property = 'value') => {
    control[property] = rule[key];
    control.addEventListener(property === 'checked' ? 'change' : 'input', () => {
      rule[key] = control[property];
      refresh();
      changed(`${rule.id}.${key}`);
    });
    return control;
  };
  let el;
  if (kind === 'text' || kind === 'number') {
    const control = make('input', '', { type: kind, placeholder: ' ', autocomplete: 'off', spellcheck: false });
    if (kind === 'number' && field.min !== null) control.min = field.min;
    el = make('label', 'field', {}, bind(control), make('span', '', {}, t(label)));
    if (key === 'pattern' && rule.type === 'template') control.dataset.pattern = '';
  } else if (kind === 'area') {
    el = make('label', 'field', {}, bind(make('textarea', '', { spellcheck: false })), make('span', '', {}, t(label)));
  } else if (kind === 'select') {
    const control = make('select', '', {}, ...field.options.map(([value, name]) => make('option', '', { value }, t(name))));
    el = make('label', 'field', {}, bind(control), make('span', '', {}, t(label)));
  } else if (kind === 'switch') {
    const control = make('input', '', { type: 'checkbox' });
    control.setAttribute('role', 'switch');
    el = make('label', 'switch-row', {}, make('span', '', {}, t(label), ...(field.hint ? [make('small', '', {}, t(field.hint))] : [])), bind(control, 'checked'));
  } else if (kind === 'hint') el = make('p', 'support', {}, t(label));
  else if (kind === 'tokens') {
    el = make('div', 'token-list', {}, ...TOKENS.map((token) => make('button', '', {
      type: 'button',
      onclick: () => {
        const input = el.parentElement.querySelector('[data-pattern]');
        input.setRangeText(token, input.selectionStart, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input'));
        input.focus();
      },
    }, token)));
  } else if (kind === 'table') {
    el = make('div', 'rule-body', { style: 'padding: 0' });
    el.dataset.table = rule.id;
    fillTablePanel(el, rule);
  }
  if (field.when) {
    el.updateVisibility = () => { el.hidden = !field.when(rule); };
    el.updateVisibility();
  }
  return el;
}

function ruleCard(rule, index) {
  const body = make('div', 'rule-body');
  const error = make('p', 'error-text');
  const refresh = () => {
    for (const el of body.querySelectorAll('*')) el.updateVisibility?.();
    error.textContent = ruleError(rule) ?? '';
  };
  body.append(...FORMS[rule.type].map((field) => buildField(rule, field, refresh)), error);
  refresh();
  const power = make('input', '', { type: 'checkbox', checked: rule.on, ariaLabel: t('ruleOn'), title: t('ruleOn') });
  power.setAttribute('role', 'switch');
  power.addEventListener('change', () => { rule.on = power.checked; card.classList.toggle('off', !rule.on); changed(); });
  const move = (by) => {
    rules.splice(index + by, 0, ...rules.splice(index, 1));
    renderRules();
    changed();
  };
  const up = iconButton('arrow_upward', t('moveUp'), () => move(-1));
  const down = iconButton('arrow_downward', t('moveDown'), () => move(1));
  up.disabled = index === 0;
  down.disabled = index === rules.length - 1;
  const heading = make('header', '', { innerHTML: icon(ICONS[rule.type]) });
  heading.append(make('h3', '', {}, t(`r_${rule.type}`)), power);
  const card = make('li', `rule${rule.on ? '' : ' off'}`, {}, heading, body, make('footer', '', {}, up, down,
    iconButton('delete', t('deleteRule'), () => { rules.splice(index, 1); renderRules(); changed(); })));
  return card;
}

function renderRules() {
  $('rules').replaceChildren(...rules.map(ruleCard));
}

function renderRuleMenu() {
  $('ruleMenu').replaceChildren(...Object.keys(DEFAULTS).map((type) => {
    const button = make('button', '', { type: 'button', innerHTML: icon(ICONS[type]) },
      make('span', '', {}, t(`r_${type}`), make('small', '', {}, t(`d_${type}`))));
    button.addEventListener('click', () => {
      $('ruleMenu').hidePopover();
      rules.push(newRule(type));
      renderRules();
      changed();
      const card = $('rules').lastElementChild;
      card.scrollIntoView({ block: 'nearest' });
      card.querySelector('.rule-body input, .rule-body select, .rule-body button, .rule-body textarea')?.focus();
    });
    return button;
  }));
}

// Menus open next to their button, on the side that has room.
for (const [menu, button] of [['ruleMenu', 'addRule'], ['moreMenu', 'moreBtn']]) {
  $(menu).addEventListener('toggle', (event) => {
    if (event.newState !== 'open') return;
    const box = $(button).getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = $(menu);
    const left = Math.max(8, Math.min(box.right - w, innerWidth - w - 8));
    const top = box.top - h - 8 >= 8 ? box.top - h - 8 : Math.min(box.bottom + 8, innerHeight - h - 8);
    Object.assign($(menu).style, { left: `${left}px`, top: `${Math.max(8, top)}px` });
  });
}

// --- Mapping tables -------------------------------------------------------------------------------------------------

const HEADER = /^(mã|ma|code|sku|tên|ten|name|old|new|cũ|mới)(?![\p{L}\p{N}])/iu;

function refreshTable(rule) {
  const sheet = sources[rule.id]?.sheets[rule.sheet];
  if (sheet) tables[rule.id] = buildTable(sheet.rows, Number(rule.from), Number(rule.to));
  else delete tables[rule.id];
}

/** Uses the columns "MÃ SP" and "MÃ CH" where they exist, otherwise the first two. */
function guessColumns(rule) {
  const head = (sources[rule.id].sheets[rule.sheet]?.rows[0] ?? []).map((c) => c.normalize('NFC').toUpperCase());
  const [from, to] = ['MÃ SP', 'MÃ CH'].map((name) => head.indexOf(name));
  Object.assign(rule, from >= 0 && to >= 0 ? { from, to } : { from: 0, to: 1 });
}

function setSource(rule, source) {
  sources[rule.id] = source;
  rule.sheet = Math.max(0, source.sheets.findIndex((s) => s.rows.length));
  guessColumns(rule);
  refreshTable(rule);
  renderRules();
  changed();
}

async function loadTable(rule, file) {
  try {
    setSource(rule, { name: file.name, ...(await readWorkbook(file)) });
    snackbar(t('tableLoaded', { name: file.name }));
  } catch {
    snackbar(t('tableFailed', { name: file.name }));
  }
}

function fillTablePanel(el, rule) {
  const picker = make('input', '', { type: 'file', accept: '.xlsx,.xls,.xlsm,.csv,.tsv,.txt', hidden: true });
  picker.addEventListener('change', () => { if (picker.files[0]) loadTable(rule, picker.files[0]); });
  const choose = make('button', 'tonal-button', { type: 'button', innerHTML: icon('upload_file'), onclick: () => picker.click() }, make('span', '', {}, t('chooseTable')));
  const paste = make('button', 'text-button', { type: 'button', onclick: () => pasteTable(rule) }, t('pasteTable'));
  el.append(make('div', 'buttons', {}, choose, paste, picker));
  const source = sources[rule.id];
  if (!source) { el.append(make('p', 'support', {}, t('noTable'))); return; }

  el.append(make('p', 'stats', {}, source.name));
  const pick = (key, label, options) => {
    const control = make('select', '', {}, ...options.map((name, i) => make('option', '', { value: i }, name)));
    control.value = rule[key];
    control.addEventListener('change', () => {
      rule[key] = Number(control.value);
      if (key === 'sheet') guessColumns(rule);
      refreshTable(rule);
      renderRules();
      changed();
    });
    return make('label', 'field', {}, control, make('span', '', {}, t(label)));
  };
  if (source.sheets.length > 1) el.append(pick('sheet', 'sheet', source.sheets.map((s) => s.name)));
  const { rows, rounded } = source.sheets[rule.sheet];
  const width = Math.max(2, rows.slice(0, 50).reduce((n, row) => Math.max(n, row.length), 0));
  const columns = Array.from({ length: width }, (_, i) => `${i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}: ${(rows[0]?.[i] ?? '').slice(0, 30)}`);
  el.append(make('div', 'pair', {}, pick('from', 'colFrom', columns), pick('to', 'colTo', columns)));
  el.append(make('p', 'stats', { id: `stats-${rule.id}` }));
  const { repeated } = tables[rule.id];
  if (repeated) el.append(make('p', 'error-text', {}, t('tableRepeated', { n: repeated })));
  if (rounded) el.append(make('p', 'error-text', {}, t('tableRounded', { n: rounded })));
  el.append(make('button', 'text-button', {
    type: 'button', id: `unused-${rule.id}`, innerHTML: icon('content_copy'),
    onclick: async () => {
      try { await navigator.clipboard.writeText(unusedCodes(rule).join('\n')); snackbar(t('copied')); } catch (error) {
        snackbar(t('failed', { message: error.message }));
      }
    },
  }, make('span', '', {}, t('copyUnused'))));
}

function tableCodes(rule) {
  const codes = [...(tables[rule.id]?.exact.keys() ?? [])];
  return HEADER.test(codes[0] ?? '') ? codes.slice(1) : codes;
}
const unusedCodes = (rule) => tableCodes(rule).filter((code) => !used[rule.id]?.has(code));

function renderTableStats() {
  for (const rule of rules) {
    const line = $(`stats-${rule.id}`);
    if (!line) continue;
    const rows = tableCodes(rule).length;
    const unused = unusedCodes(rule).length;
    line.textContent = t('tableStats', { rows, hits: rows - unused, unused });
    $(`unused-${rule.id}`).hidden = !unused || !files.length;
  }
}

/** Shows a dialog and resolves to true if its main button was pressed. */
function ask(dialog) {
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true }));
}

async function pasteTable(rule) {
  $('pasteText').value = '';
  if (!(await ask($('pasteDialog'))) || !$('pasteText').value.trim()) return;
  const rows = parseText($('pasteText').value).map((row) => row.map((c) => c.trim())).filter((row) => row.some(Boolean));
  setSource(rule, { name: t('pasted'), sheets: [{ name: '', rows, rounded: 0 }] });
}

// --- Presets -----------------------------------------------------------------------------------------------------------

const PRESETS = {
  presetExcel: ['table_view', [['mapping']]],
  presetNumbers: ['format_list_numbered', [['number', { where: 'end' }]]],
  presetWeb: ['match_case', [['clean', { accents: true, symbols: true }], ['case', { to: 'kebab' }], ['extension', { to: 'lower' }]]],
  presetPhotos: ['data_object', [['template', { pattern: '{taken}_{takentime}' }]]],
};

let lastMapping;
function usePreset(list) {
  // A loaded table moves on to the preset's mapping rule, even with other presets in between.
  const loaded = rules.find((r) => sources[r.id]) ?? lastMapping;
  lastMapping = loaded;
  rules = list.map(([type, options]) => newRule(type, options));
  const mapping = rules.find((r) => r.type === 'mapping');
  if (loaded && mapping) {
    sources[mapping.id] = sources[loaded.id];
    Object.assign(mapping, { sheet: loaded.sheet, from: loaded.from, to: loaded.to });
    refreshTable(mapping);
  }
  renderRules();
  changed();
}

function renderPresets() {
  const chip = (label, iconName, onclick) => make('button', 'chip', { type: 'button', innerHTML: iconName ? icon(iconName) : '', onclick }, make('span', '', {}, label));
  const own = savedPresets().map(({ name, list }) => make('span', 'chip-group', {}, chip(name, '', () => usePreset(list)),
    iconButton('close', t('deletePreset', { name }), () => {
      store.set('presets', savedPresets().filter((p) => p.name !== name));
      renderPresets();
    })));
  $('presets').replaceChildren(
    ...Object.entries(PRESETS).map(([key, [iconName, list]]) => chip(t(key), iconName, () => usePreset(list))),
    ...own,
    chip(t('savePreset'), 'bookmark_add', async () => {
      $('presetName').value = '';
      const saved = await ask($('presetDialog'));
      const name = $('presetName').value.trim();
      if (!saved || !name) return;
      const list = rules.map(({ id, type, on, ...options }) => [type, { ...options, on }]);
      store.set('presets', [...savedPresets().filter((p) => p.name !== name), { name, list }]);
      renderPresets();
    }),
  );
}

// --- Results: rename in place, ZIP, copies, report, scripts --------------------------------------------------------------------

const chosenResults = () => files.filter((f) => f.selected).map((f) => ({ ...results.get(f.id), file: f.file }));
const problemCount = () => [...results.values()].filter((r) => r.problem).length;

function setProgress(done, total) {
  busy = total > 0;
  $('progress').hidden = !busy;
  $('progress').ariaValueNow = busy ? Math.round((done / total) * 100) : 0;
  $('progress').firstElementChild.style.width = busy ? `${(done / total) * 100}%` : '0';
  $('mainBtn').disabled = busy;
  $('moreBtn').disabled = busy;
}

function renderMainButton() {
  const problems = problemCount();
  const changes = [...results.values()].filter((r) => r.changed).length;
  const chosen = files.filter((f) => f.selected).length;
  const label = problems ? t('fixFirst', { n: problems }) : root ? (changes ? t('renameNow', { n: changes }) : t('noChanges')) : t('downloadZip', { n: chosen });
  $('mainBtn').disabled = busy || problems > 0 || (root ? !changes : !chosen);
  $('mainBtn').querySelector('use').setAttribute('href', `vendor/icons.svg#${root ? 'edit' : 'folder_zip'}`);
  $('mainBtn').querySelector('span').textContent = label;
}

function save(blob, name) {
  const a = make('a', '', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function explain(error) {
  if (error.code === 'exists' || error.code === 'failed') return t(`e_${error.code}File`, { name: error.file });
  if (error.name === 'NotReadableError' || error.name === 'NotFoundError') return t('e_unreadable');
  return error.message;
}

/** Runs a long task with the progress bar and reports what went wrong. */
async function run(task) {
  if (busy) return;
  busy = true;
  try { await task(); } catch (error) {
    if (error.name !== 'AbortError') snackbar(t('failed', { message: explain(error) }));
  } finally {
    setProgress(0, 0);
    renderFiles();
  }
}

const downloadZip = () => run(async () => {
  const list = chosenResults();
  if (list.reduce((n, r) => n + r.file.size, 0) > 4e9 || list.length > 65000) { snackbar(t('tooBig')); return; }
  const { Zip, ZipPassThrough } = await import('./vendor/fflate.js');
  const parts = [];
  let pending = [];
  let size = 0;
  let failure = null;
  const flush = () => { parts.push(new Blob(pending)); pending = []; size = 0; }; // the browser may keep these on disk
  const zip = new Zip((error, chunk) => {
    if (error) { failure = error; return; }
    pending.push(chunk);
    size += chunk.length;
    if (size > 32e6) flush();
  });
  let done = 0;
  for (const r of list) {
    const entry = new ZipPassThrough(r.dir ? `${r.dir}/${r.to}` : r.to);
    // ZIP dates only cover 1980 to 2099.
    entry.mtime = Math.min(Math.max(r.file.lastModified, Date.UTC(1980, 0, 2)), Date.UTC(2099, 0, 1));
    zip.add(entry);
    const reader = r.file.stream().getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      entry.push(value);
    }
    entry.push(new Uint8Array(0), true);
    if (failure) throw failure;
    setProgress(++done, list.length);
  }
  zip.end();
  flush();
  save(new Blob(parts, { type: 'application/zip' }), 'renamed_files.zip');
});

const copyToFolder = () => run(async () => {
  const folder = await showDirectoryPicker({ mode: 'readwrite' });
  const list = chosenResults().map((r) => ({ dir: r.dir, name: r.to, file: r.file }));
  const n = await saveCopies(folder, list, (done) => setProgress(done, list.length));
  snackbar(t('copiesSaved', { n, folder: folder.name }));
});

const plannedSteps = () => planRenames([...results.values()].filter((r) => r.changed).map(({ dir, from, to }) => ({ dir, from, to })));

const renameInPlace = async () => {
  const n = [...results.values()].filter((r) => r.changed).length;
  $('confirmTitle').textContent = t('confirmRename', { n, folder: root.name });
  $('confirmText').textContent = t('confirmRenameText');
  $('confirmOk').textContent = t('renameNow', { n });
  if (!(await ask($('confirmDialog')))) return;
  await run(async () => {
    if (!(await allowWrite(root))) { snackbar(t('noPermission')); return; }
    const steps = plannedSteps();
    const { done, error } = await renameInFolder(root, steps, (i) => setProgress(i, steps.length));
    if (!error) {
      // Left on, the rules would change the new names once more.
      for (const rule of rules) rule.on = false;
      renderRules();
    }
    await reopen();
    snackbar(error ? t(done ? 'renameHalf' : 'renameFailed', { n: done, message: explain(error) }) : t('renamed', { n }));
  });
};

/** Reads the open folder again after its files changed. */
async function reopen() {
  if (!root) return;
  const skipped = new Set(files.filter((f) => !f.selected).map((f) => `${f.dir}/${f.name}`));
  const found = await readFolder(root, true);
  files = [];
  pushFiles(found);
  for (const f of files) f.selected = !skipped.has(`${f.dir}/${f.name}`);
  Object.assign(past, { list: [], at: -1 });
  remember();
  update();
}

const undoOnDisk = (entry) => run(async () => {
  if (!(await allowWrite(entry.root))) { snackbar(t('noPermission')); return; }
  const { done, missed } = await undoRun(entry);
  await reopen();
  snackbar(t(missed ? 'undoneMissed' : 'undone', { n: done, missed }));
});

function report() {
  const status = (f, r) => {
    if (!f.selected) return t('st_off');
    if (r.problem) return t(`p_${r.problem}`);
    if (r.unmatched) return t('n_unmatched');
    return t(r.changed ? 'st_renamed' : 'st_same');
  };
  const rows = files.map((f) => { const r = results.get(f.id); return [f.dir, f.name, r.to, status(f, r)]; });
  const unused = rules.filter((r) => r.on && tables[r.id]).flatMap((rule) =>
    unusedCodes(rule).map((code) => ['', code, tables[rule.id].exact.get(code), t('st_unused')]));
  save(new Blob([toCsv([[t('csvFolder'), t('csvOld'), t('csvNew'), t('csvStatus')], ...rows, ...unused])], { type: 'text/csv' }), 'rename_report.csv');
}

$('mainBtn').addEventListener('click', () => (root ? renameInPlace() : downloadZip()));

$('moreBtn').addEventListener('click', renderMoreMenu);
let runs = [];
function renderMoreMenu() {
  const blocked = problemCount() > 0;
  const noSteps = blocked || ![...results.values()].some((r) => r.changed);
  const item = (iconName, label, detail, onclick, disabled = false) => make('button', '', {
    type: 'button', innerHTML: icon(iconName), disabled, style: disabled ? 'opacity: .38' : '',
    onclick: () => { $('moreMenu').hidePopover(); onclick(); },
  }, make('span', '', {}, label, make('small', '', {}, detail)));
  $('moreMenu').replaceChildren(
    ...(root ? [item('folder_zip', t('zipMenu'), t('zipMenuHint'), downloadZip, blocked)] : []),
    ...(canOpenFolder() ? [item('content_copy', t('copiesMenu'), t('copiesMenuHint'), copyToFolder, blocked)] : []),
    item('description', t('csvMenu'), t('csvMenuHint'), report),
    item('terminal', t('psMenu'), t('psMenuHint'), () => save(new Blob([toPowerShell(plannedSteps())]), 'rename.ps1'), noSteps),
    item('terminal', t('shMenu'), t('shMenuHint'), () => save(new Blob([toBash(plannedSteps())]), 'rename.sh'), noSteps),
    ...runs.slice(0, 3).map((entry) => item('history', t('undoMenu', { folder: entry.folder }),
      t('undoMenuHint', { n: entry.steps.length, time: new Date(entry.time).toLocaleString(lang) }), () => undoOnDisk(entry))),
  );
}
$('moreBtn').addEventListener('pointerenter', refreshRuns);
$('moreBtn').addEventListener('focus', refreshRuns);
async function refreshRuns() { runs = await diskHistory(); if ($('moreMenu').matches(':popover-open')) renderMoreMenu(); }

let snackbarTimer;
function snackbar(message) {
  $('snackbar').textContent = message;
  $('snackbar').classList.add('open');
  clearTimeout(snackbarTimer);
  snackbarTimer = setTimeout(() => $('snackbar').classList.remove('open'), 6000);
}

// --- Theme, language, start --------------------------------------------------------------------------------------------------------

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const savedTheme = () => [store.get('theme')].find((v) => v === 'dark' || v === 'light');
const isDark = () => (savedTheme() ?? (systemDark.matches ? 'dark' : 'light')) === 'dark';

function renderTheme() {
  document.documentElement.style.colorScheme = savedTheme() ?? '';
  $('themeBtn').innerHTML = icon(isDark() ? 'light_mode' : 'dark_mode');
  $('themeBtn').ariaLabel = $('themeBtn').title = t(isDark() ? 'themeLight' : 'themeDark');
}

function applyLang(next) {
  setLang(next);
  $('langBtn').innerHTML = `${icon('translate')}<span lang="${lang === 'vi' ? 'en' : 'vi'}">${lang === 'vi' ? 'English' : 'Tiếng Việt'}</span>`;
  $('langBtn').ariaLabel = lang === 'vi' ? 'English' : 'Tiếng Việt';
  renderTheme();
  renderPresets();
  renderRuleMenu();
  renderRules();
  update();
}

$('themeBtn').addEventListener('click', () => { store.set('theme', isDark() ? 'light' : 'dark'); renderTheme(); });
systemDark.addEventListener('change', renderTheme);
$('langBtn').addEventListener('click', () => { applyLang(lang === 'vi' ? 'en' : 'vi'); store.set('lang', lang); });
$('duplicates').addEventListener('change', () => { store.set('duplicates', $('duplicates').value); update(); });
addEventListener('beforeunload', (event) => { if (busy) event.preventDefault(); });

for (const id of ['sort', 'duplicates']) {
  const saved = store.get(id);
  if ([...$(id).options].some((o) => o.value === saved)) $(id).value = saved;
}
const savedRules = savedList('rules').filter((r) => typeof r?.type === 'string' && Object.hasOwn(DEFAULTS, r.type));
rules = (savedRules.length ? savedRules : [{ type: 'mapping' }]).map(({ id, type, ...options }) => newRule(type, options));
remember();
applyLang(store.get('lang') ?? navigator.language.slice(0, 2));
refreshRuns();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
