import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { utils, write } from '@e965/xlsx';
import { buildTable, parseText, readWorkbook } from '../js/mapping.js';
import { realExtension, readMetadata } from '../js/metadata.js';
import { nameProblem, planRenames, resolveDuplicates, sameKey, sanitize, splitName, toBash, toCsv, toPowerShell } from '../js/names.js';
import { applyRules, DEFAULTS, removeAccents, ruleError } from '../js/rules.js';

const file = (name, extra = {}) => ({ name, dir: '', lastModified: new Date(2026, 0, 2, 3, 4, 5).getTime(), ...extra });
const rule = (type, options) => ({ id: 1, type, on: true, ...DEFAULTS[type], ...options });
const names = (list, ...rules) => applyRules(list.map((f) => (typeof f === 'string' ? file(f) : f)), rules).names;

test('splitName', () => {
  assert.deepEqual(splitName('a.b.jpg'), ['a.b', '.jpg']);
  assert.deepEqual(splitName('x.tar.gz'), ['x', '.tar.gz']);
  assert.deepEqual(splitName('.gitignore'), ['.gitignore', '']);
});

test('each rule', () => {
  const one = (type, options, from = 'Ảnh Đà Lạt 7.JPG') => names([from], rule(type, options))[0];
  assert.equal(one('replace', { find: 'đà', with: 'X' }), 'Ảnh X Lạt 7.JPG');
  assert.equal(one('replace', { find: '(\\d)', with: '[$1]', regex: true }), 'Ảnh Đà Lạt [7].JPG');
  assert.equal(one('replace', { find: '.', with: '$&' }, 'a.b.txt'), 'a$&b.txt');
  assert.equal(one('replace', { find: '(', regex: true }), 'Ảnh Đà Lạt 7.JPG');
  assert.ok(ruleError(rule('replace', { find: '(', regex: true })));
  assert.equal(one('insert', { text: 'z', where: 'at', at: 2 }), 'Ảznh Đà Lạt 7.JPG');
  assert.equal(one('remove', { what: 'range', at: 1, count: 2, fromEnd: true }), 'Ảnh Đà Lạt.JPG');
  assert.equal(one('remove', { what: 'brackets' }, 'a (1) [x].png'), 'a.png');
  assert.equal(one('case', { to: 'title' }, "ẢNH ĐÀ lạt.JPG"), 'Ảnh Đà Lạt.JPG');
  assert.equal(one('case', { to: 'kebab' }, 'myPhoto  One_2.jpg'), 'my-photo-one-2.jpg');
  assert.equal(one('clean', { accents: true, separator: 'dash' }), 'Anh-Da-Lat-7.JPG');
  assert.equal(one('rearrange', {}, 'Artist - Song.mp3'), 'Song - Artist.mp3');
  assert.equal(one('pad', { digits: 3 }, 'a7 b0012.jpg'), 'a007 b012.jpg');
  assert.equal(one('extension', { to: 'lower' }), 'Ảnh Đà Lạt 7.jpg');
  assert.equal(one('limit', { length: 4 }), 'Ảnh.JPG');
  assert.equal(one('template', { pattern: '{date:ddmmyy}_{n:3}_{name}{unknown}' }, 'a.jpg'), '020126_001_a{unknown}.jpg');
  assert.equal(removeAccents('Đường'), 'Duong');
});

test('numbers and lists follow the order; numbers can restart per folder', () => {
  const list = [file('a.jpg', { dir: 'x' }), file('b.jpg', { dir: 'x' }), file('c.jpg', { dir: 'y' })];
  assert.deepEqual(names(list, rule('number', { where: 'replace', start: 5, step: 5, digits: 2, perFolder: true })), ['05.jpg', '10.jpg', '05.jpg']);
  assert.deepEqual(names(list, rule('list', { names: 'one\ntwo.jpg\n' })), ['one.jpg', 'two.jpg', 'c.jpg']);
});

test('mapping: exact, any case, extra pictures, missing codes', () => {
  const tables = { 1: buildTable([['MÃ SP', 'MÃ CH'], ['MS 101', '30300352200102551095'], ['ms 102 ', 'B.jpg']], 0, 1) };
  const run = (options) => applyRules(['MS 101.jpg', 'MS 102.jpg', 'MS 101-2.jpg', 'MS 101 T.jpg'].map((n) => file(n)), [rule('mapping', options)], tables);
  const plain = run({});
  assert.deepEqual(plain.names, ['30300352200102551095.jpg', 'B.jpg', 'MS 101-2.jpg', 'MS 101 T.jpg']);
  assert.deepEqual(plain.unmatched, [false, false, true, true]);
  assert.deepEqual([...plain.used[1]], ['MS 101', 'ms 102']);
  assert.equal(run({ tail: true }).names[2], '30300352200102551095-2.jpg');
  assert.equal(run({ tail: true }).names[3], 'MS 101 T.jpg');
  assert.equal(run({ ignoreCase: false }).names[1], 'MS 102.jpg');
});

for (const bookType of ['xlsx', 'biff8']) {
  test(`workbook: ${bookType} keeps long codes and leading zeros`, async () => {
    const sheet = utils.aoa_to_sheet([['MÃ SP', 'MÃ CH'], ['Gỗ 1', '30300352200102551095'], ['B', 8934567890123], ['C', 30300352200102551095], ['', '']]);
    sheet.A6 = { t: 'n', v: 7, z: '0000' };
    sheet.B6 = { t: 's', v: 'x' };
    sheet['!ref'] = 'A1:B6';
    const book = utils.book_new();
    utils.book_append_sheet(book, sheet, 'S');
    const { sheets } = await readWorkbook(new File([write(book, { type: 'array', bookType })], 'a.xls'));
    assert.deepEqual(sheets[0].rows.slice(0, 3), [['MÃ SP', 'MÃ CH'], ['Gỗ 1', '30300352200102551095'], ['B', '8934567890123']]);
    assert.equal(sheets[0].rows[4][0], '0007');
    assert.equal(sheets[0].rounded, 1);
  });
}

test('text tables', () => {
  assert.deepEqual(parseText('\ufeffa;"b;""c"""\r\nd;e'), [['a', 'b;"c"'], ['d', 'e']]);
  assert.deepEqual(parseText('a, b\tc\n'), [['a, b', 'c']]);
});

test('checks on names', () => {
  assert.equal(sanitize('AC/1:2?. '), 'AC_1_2_');
  assert.equal(nameProblem('CON.txt'), 'reserved');
  assert.equal(nameProblem('ả'.repeat(100) + '.jpg'), 'long');
  assert.equal(nameProblem(' .jpg'), 'empty');
  assert.equal(nameProblem('ok.jpg'), null);
});

test('duplicates: numbered or reported, unchanged files first', () => {
  const make = () => ['a>x.jpg', 'x.jpg>x.jpg', 'b>X.JPG', 'c>x (3).jpg'].map((s) => { const [from, to] = s.split('>'); return { dir: '', from, to }; });
  const numbered = make();
  resolveDuplicates(numbered, ' (#)');
  assert.deepEqual(numbered.map((e) => e.to), ['x (2).jpg', 'x.jpg', 'X (4).JPG', 'x (3).jpg']);
  const strict = make();
  resolveDuplicates(strict, null);
  assert.deepEqual(strict.map((e) => e.problem), ['duplicate', undefined, 'duplicate', undefined]);
});

test('planRenames never lands on a used name, for 3000 random cases', () => {
  let seed = 1;
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 3000; round++) {
    const from = Array.from({ length: 1 + random(8) }, (_, i) => `f${i}`);
    const pool = [...from, 'g1', 'g2', 'g3'].sort(() => random(3) - 1);
    const renames = from.map((f, i) => ({ dir: 'd', from: f, to: random(4) ? pool[i] : pool[i].toUpperCase() }));
    const disk = new Map(from.map((f) => [sameKey(f), { shown: f, was: f }]));
    for (const s of planRenames(renames)) {
      const entry = disk.get(sameKey(s.from));
      assert.ok(entry && entry.shown === s.from, JSON.stringify([renames, s]));
      disk.delete(sameKey(s.from));
      assert.ok(!disk.has(sameKey(s.to)) && sameKey(s.from) !== sameKey(s.to), JSON.stringify([renames, s]));
      disk.set(sameKey(s.to), { shown: s.to, was: entry.was });
    }
    assert.deepEqual(new Map([...disk.values()].map((e) => [e.was, e.shown])), new Map(renames.map((r) => [r.from, r.to]).sort((a, b) => [...disk.values()].findIndex((e) => e.was === a[0]) - [...disk.values()].findIndex((e) => e.was === b[0]))));
  }
});

test('the Bash script really renames, with awkward names and a swap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rename-'));
  const list = [["it's $HOME.txt", 'b.txt'], ['b.txt', "it's $HOME.txt"], ['-n.txt', '`x`.txt']];
  for (const [name] of list) writeFileSync(join(dir, name), name);
  writeFileSync(join(dir, 'rename.sh'), toBash(planRenames(list.map(([from, to]) => ({ dir: '', from, to })))));
  execFileSync('bash', [join(dir, 'rename.sh')]);
  for (const [from, to] of list) assert.equal(readFileSync(join(dir, to), 'utf8'), from);
  assert.equal(readdirSync(dir).length, 4);
});

test('PowerShell quoting and CSV safety', () => {
  assert.match(toPowerShell([{ dir: 'a/b', from: "it's.txt", to: 'x’y.txt' }]), /-LiteralPath 'a\\b\\it''s\.txt' -NewName 'x’’y\.txt'/);
  assert.equal(toCsv([['=1+1', 'a"b']]), '\ufeff\'=1+1,"a""b"\r\n');
});

test('metadata: capture date, camera, tags, real type', async () => {
  const text = (s) => [...Buffer.from(s, 'latin1')];
  const tiff = [...text('MM\0*\0\0\0\x08'), 0, 2, 1, 0x10, 0, 2, 0, 0, 0, 4, ...text('X1\0\0'), 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38, 0, 0, 0, 0,
    0, 1, 0x90, 3, 0, 2, 0, 0, 0, 20, 0, 0, 0, 56, 0, 0, 0, 0, ...text('2025:06:07 08:09:10\0')];
  const jpeg = [0xff, 0xd8, 0xff, 0xe1, 0, tiff.length + 8, ...text('Exif\0\0'), ...tiff, 0xff, 0xda];
  const info = await readMetadata(new File([Uint8Array.from(jpeg)], 'a.png'), '.png', false);
  assert.equal(info.camera, 'X1');
  assert.deepEqual(info.taken, new Date(2025, 5, 7, 8, 9, 10));
  assert.equal(info.realExt, 'jpg');
  assert.equal(realExtension(Uint8Array.from(jpeg), '.JPEG'), null);
  const tag = [...text('TIT2'), 0, 0, 0, 6, 0, 0, 3, ...text('Hello')];
  const mp3 = await readMetadata(new File([Uint8Array.from([...text('ID3'), 3, 0, 0, 0, 0, 0, tag.length + 1, ...tag, 0])], 'a.mp3'), '.mp3', false);
  assert.equal(mp3.title, 'Hello');
});
