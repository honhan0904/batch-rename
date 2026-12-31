// Runs the real page in Chromium: npx playwright install chromium
// (or set CHROMIUM_PATH to a browser you already have)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { after, before, test } from 'node:test';
import { utils, write } from '@e965/xlsx';
import { unzipSync } from 'fflate';
import * as playwright from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
let server;
let browser;
let page;
const problems = [];
const engine = process.env.BROWSER || 'chromium';
const chromiumOnly = { skip: engine !== 'chromium' && 'needs the folder API of Chrome and Edge' };

const text = (value) => ({ mimeType: 'text/plain', buffer: Buffer.from(value) });

before(async () => {
  server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
    try {
      const body = await readFile(join(root, path === '/' ? 'index.html' : path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? (path === '/' ? 'text/html' : 'application/octet-stream') }).end(body);
    } catch { res.writeHead(404).end(); }
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  // BROWSER=firefox or webkit runs the same tests there; see the skips below.
  browser = await playwright[engine].launch({ executablePath: process.env.CHROMIUM_PATH });
  page = await browser.newPage({ locale: 'en-US' });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`http://localhost:${server.address().port}/`);
});
after(async () => { await browser?.close(); server?.close(); });

// Not innerText: rows that content-visibility has not painted yet would read as empty.
const newNames = () => page.locator('.row-item .new button').allTextContents();
const add = (...names) => page.setInputFiles('#fileInput', names.map((name) => ({ name, ...text(name) })));
const preset = (name) => page.locator('#presets .chip', { hasText: name }).click();

async function download(click) {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: file.suggestedFilename(), data: await readFile(await file.path()) };
}

test('Excel list: rename and download as ZIP, as the first version did', async () => {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ['MÃ SP', 'MÃ CH'], ['MFC - MS LUX521 MTQ', '30300352200102551095'], ['ACT01', '3030'], ['ABSENT', '1'],
  ]), 'Sheet1');
  await page.setInputFiles('#fileInput', [
    { name: 'codes.xlsx', mimeType: '', buffer: write(book, { type: 'buffer' }) },
    { name: 'MFC - MS LUX521 MTQ.jpg', ...text('one') }, { name: 'ACT01.PNG', ...text('two') }, { name: 'other.jpg', ...text('three') },
  ]);
  await page.waitForSelector('.stats[id]');
  assert.deepEqual(await newNames(), ['30300352200102551095.jpg', '3030.PNG', 'other.jpg']);
  assert.match(await page.innerText('.stats[id]'), /3 codes, 2 used, 1 without/);
  const zip = unzipSync((await download(() => page.click('#mainBtn'))).data);
  assert.deepEqual(Object.fromEntries(Object.entries(zip).map(([k, v]) => [k, Buffer.from(v).toString()])),
    { '30300352200102551095.jpg': 'one', '3030.PNG': 'two', 'other.jpg': 'three' });
  await page.click('#moreBtn');
  const csv = (await download(() => page.locator('#moreMenu button', { hasText: 'Report' }).click())).data.toString();
  assert.match(csv, /ABSENT,1,Code without a file/);
});

test('presets, hand edits, undo and redo', async () => {
  await page.click('#clearBtn');
  await add('Ảnh Đà Lạt 1.JPG', 'Anh da lat 1.jpg');
  await preset('For websites');
  assert.deepEqual(await newNames(), ['anh-da-lat-1 (2).jpg', 'anh-da-lat-1.jpg'].reverse());
  await page.locator('.new button').first().click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('mine?.jpg');
  await page.keyboard.press('Enter');
  assert.equal((await newNames())[0], 'mine_.jpg');
  await page.click('#undoBtn');
  assert.equal((await newNames())[0], 'anh-da-lat-1.jpg');
  await page.click('#redoBtn');
  assert.equal((await newNames())[0], 'mine_.jpg');
});

test('every rule can be added and shows its form', async () => {
  const count = await page.locator('#ruleMenu button').count();
  for (let i = 0; i < count; i++) {
    await page.click('#addRule');
    await page.locator('#ruleMenu button').nth(i).click();
  }
  assert.equal(await page.locator('.rule').count(), count + 3);
});

test('problems block the main button', async () => {
  await page.click('#clearBtn');
  await add('a.jpg', 'b.jpg');
  await preset('Numbered');
  await page.locator('.rule select').selectOption('replace');
  await page.locator('.rule input[type=number]').nth(1).fill('0');
  await page.selectOption('#duplicates', '');
  assert.equal(await page.isDisabled('#mainBtn'), true);
  await page.selectOption('#duplicates', ' (#)');
  assert.equal(await page.isDisabled('#mainBtn'), false);
});

for (const native of [true, false]) {
  test(`rename in a folder and undo after a reload (${native ? 'move()' : 'copy and delete'})`, chromiumOnly, async () => {
    // The browser's private file system stands in for a real folder.
    const prepare = async ([fresh, keepMove]) => {
      const top = await navigator.storage.getDirectory();
      if (fresh) {
        await top.removeEntry('work', { recursive: true }).catch(() => {});
        const work = await top.getDirectoryHandle('work', { create: true });
        const sub = await work.getDirectoryHandle('sub', { create: true });
        for (const [dir, name] of [[work, '1.txt'], [work, '2.txt'], [work, 'a.TXT'], [sub, 'b.txt']]) {
          const stream = await (await dir.getFileHandle(name, { create: true })).createWritable();
          await stream.write(name);
          await stream.close();
        }
      }
      if (!keepMove) delete FileSystemHandle.prototype.move;
      if (!keepMove) delete FileSystemFileHandle.prototype.move;
      window.showDirectoryPicker = async () => top.getDirectoryHandle('work');
      window.contents = async () => {
        const out = {};
        const walk = async (dir, path) => {
          for await (const h of dir.values()) {
            if (h.kind === 'file') out[path + h.name] = await (await h.getFile()).text(); else await walk(h, `${path}${h.name}/`);
          }
        };
        await walk(await top.getDirectoryHandle('work'), '');
        return out;
      };
    };
    await page.reload();
    await page.evaluate(prepare, [true, native]);
    const before = await page.evaluate(() => contents());
    await page.click('#openFolder');
    await page.waitForSelector('.row-item');
    await preset('Numbered');
    await page.locator('.rule select').selectOption('replace');
    await page.locator('.rule input[type=number]').nth(2).fill('1');
    await page.locator('.rule input[type=number]').nth(0).fill('2'); // 1 → 2, 2 → 3
    await page.selectOption('#sort', 'name');
    await page.click('#mainBtn');
    await page.click('#confirmOk');
    await page.waitForFunction(() => /renamed/.test(document.getElementById('snackbar').textContent));
    assert.deepEqual(await page.evaluate(() => contents()), { '2.txt': '1.txt', '3.txt': '2.txt', '4.TXT': 'a.TXT', 'sub/5.txt': 'b.txt' });
    assert.match(await page.innerText('#summary'), /4 files, 0 to rename/);

    await page.reload();
    await page.evaluate(prepare, [false, native]);
    await add('x.txt');
    await page.hover('#moreBtn');
    await page.click('#moreBtn');
    await page.locator('#moreMenu button', { hasText: 'Undo renaming' }).first().click();
    await page.waitForFunction(() => /undone/.test(document.getElementById('snackbar').textContent));
    assert.deepEqual(await page.evaluate(() => contents()), before);
  });
}

test('works offline', { skip: engine === 'webkit' && 'Playwright cannot take WebKit offline with a service worker' }, async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForTimeout(500);
  await page.context().setOffline(true);
  await page.reload();
  assert.equal(await page.innerText('h1'), 'Batch Renamer');
  await page.context().setOffline(false);
});

const reset = async () => {
  await page.reload();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
};
const csv = (value, name = 'codes.csv') => ({ name, mimeType: 'text/csv', buffer: Buffer.from(value) });
const file = (name, body = name) => ({ name, ...text(body) });

test('awkward lists: spaces, slashes, bad files, replacing the list', async () => {
  await reset();
  await page.setInputFiles('#fileInput', [file('MS  101 T.jpg'), file('AC-01.jpg'), file('GỖ 1.jpg'.normalize('NFD')), file('x.jpg')]);
  await page.setInputFiles('#fileInput', csv('MÃ SP;MÃ CH\nMS\u00a0101  T;1\nAC/01;2/3\ngỗ 1;4\n'));
  await page.waitForSelector('.stats[id]');
  assert.deepEqual(await newNames(), ['1.jpg', '2_3.jpg', '4.jpg', 'x.jpg']);
  await page.setInputFiles('#fileInput', csv('x,9\n', 'new.csv'));
  await page.waitForFunction(() => /new\.csv/.test(document.getElementById('rules').textContent));
  assert.equal((await newNames())[3], '9.jpg');
  for (const bad of [csv(''), { name: 'broken.xlsx', mimeType: '', buffer: Buffer.from('PK\x03\x04 not a workbook') }]) {
    await page.locator('.rule input[type=file]').setInputFiles(bad);
    await page.waitForTimeout(300);
  }
  assert.equal(await page.locator('.row-item').count(), 4);
});

test('same name twice, empty file, no extension: nothing is lost in the ZIP', async () => {
  await reset();
  await page.setInputFiles('#fileInput', [file('a.jpg', 'one'), file('a.jpg', 'three'), file('empty.txt', ''), file('README'), file('.env')]);
  const zip = unzipSync((await download(() => page.click('#mainBtn'))).data);
  assert.deepEqual(Object.fromEntries(Object.entries(zip).map(([k, v]) => [k, Buffer.from(v).toString()])),
    { 'a.jpg': 'one', 'a (2).jpg': 'three', 'empty.txt': '', README: 'README', '.env': '.env' });
});

test('names are text, never HTML', async () => {
  await reset();
  await add('<img src=x onerror=window.hacked=1>.jpg');
  await page.setInputFiles('#fileInput', csv('<b>c</b>,<i>d</i>\n', '<u>t.csv'));
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.hacked), undefined);
  assert.equal(await page.locator('#list img, #rules b, #rules u').count(), 0);
});

test('odd values in every field of every rule never break the page', async () => {
  await reset();
  await add('Ảnh 01 (2) - Đà Lạt.JPG', 'b.tar.gz', '😀.png', 'noext');
  const count = await page.locator('#ruleMenu button').count();
  for (let i = 0; i < count; i++) { await page.click('#addRule'); await page.locator('#ruleMenu button').nth(i).click(); }
  await page.evaluate(async () => {
    const values = ['', ' ', '-5', '0', '99999999999', '1.5', '(', '[', '$1', '\\', '{n:0}{date:}{taken}{w}{', '/:*?', '😀', 'ế'];
    for (const value of values) {
      for (const el of document.querySelectorAll('#rules input:not([type=file]), #rules textarea')) {
        if (el.type === 'checkbox') el.click();
        else { el.value = value; el.dispatchEvent(new Event('input')); }
      }
      for (const el of document.querySelectorAll('#rules select')) {
        el.selectedIndex = (el.selectedIndex + 1) % el.options.length;
        el.dispatchEvent(new Event('input'));
        el.dispatchEvent(new Event('change'));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });
  assert.equal(await page.locator('.row-item').count(), 4);
  await page.evaluate(() => { while (!document.getElementById('undoBtn').disabled) document.getElementById('undoBtn').click(); });
  assert.equal(await page.locator('.rule').count(), 1);
});

test('saved settings that are damaged do not stop the page', async () => {
  for (const value of ['{', 'null', '5', '[{"type":"gone"}]', '[{"type":"case","to":9}]', '[null,{"type":"constructor"},{"type":"list","names":null}]', '[{"name":"x","list":[["gone"],["case",null]]}]', '{"a":1}']) {
    await page.evaluate((v) => { for (const k of ['rules', 'presets', 'theme', 'lang', 'sort', 'duplicates']) localStorage.setItem(`batch-rename.${k}`, v); }, value);
    await page.reload();
    assert.ok(await page.locator('.rule').count() >= 1, value);
    assert.ok(await page.locator('#presets .chip').count() >= 5, value);
  }
  await reset();
});

test('10,000 files stay usable', async () => {
  const time = await page.evaluate(async () => {
    const transfer = new DataTransfer();
    for (let i = 0; i < 10000; i++) transfer.items.add(new File(['x'], `IMG ${i}.jpg`));
    const input = document.getElementById('fileInput');
    input.files = transfer.files;
    const start = performance.now();
    input.dispatchEvent(new Event('change'));
    [...document.querySelectorAll('#presets .chip')][1].click();
    return performance.now() - start;
  });
  assert.ok(time < 3000, `${time} ms`);
  assert.match(await page.innerText('#summary'), /10000 files, 10000 to rename/);
  await page.click('#clearBtn');
});

test('a file that cannot be renamed: everything goes back', chromiumOnly, async () => {
  await reset();
  await page.evaluate(async () => {
    const top = await navigator.storage.getDirectory();
    await top.removeEntry('fail', { recursive: true }).catch(() => {});
    window.work = await top.getDirectoryHandle('fail', { create: true });
    for (const name of ['1.txt', '2.txt', '3.txt', 'Thumbs.db', 'desktop.ini', '.hidden']) await work.getFileHandle(name, { create: true });
    window.showDirectoryPicker = async () => work;
    window.list = async () => { const out = []; for await (const k of work.keys()) out.push(k); return out.sort(); };
    // The second file is "open in another program".
    let calls = 0;
    const { move } = FileSystemFileHandle.prototype;
    window.lock = () => {
      FileSystemFileHandle.prototype.move = function (name) { if (++calls === 2) return Promise.reject(new Error('locked')); return move.call(this, name); };
      const { createWritable } = FileSystemFileHandle.prototype;
      FileSystemFileHandle.prototype.createWritable = () => Promise.reject(new Error('locked'));
      window.unlock = () => { Object.assign(FileSystemFileHandle.prototype, { move, createWritable }); };
    };
  });
  const before = await page.evaluate(() => list());
  await page.click('#openFolder');
  await page.waitForSelector('.row-item');
  assert.equal(await page.locator('.row-item').count(), 3);
  await preset('Numbered');
  await page.evaluate(() => lock());
  await page.click('#mainBtn');
  await page.click('#confirmOk');
  await page.waitForFunction(() => /Nothing was renamed/.test(document.getElementById('snackbar').textContent));
  assert.deepEqual(await page.evaluate(() => list()), before);
  // Copies: refused as a whole when one name is taken.
  await page.evaluate(() => unlock());
  await page.click('#undoBtn', { timeout: 500 }).catch(() => {});
  await page.locator('.rule header input').first().uncheck();
  await page.click('#moreBtn');
  await page.locator('#moreMenu button', { hasText: 'Save copies' }).click();
  await page.waitForFunction(() => /already exists/.test(document.getElementById('snackbar').textContent));
  assert.deepEqual(await page.evaluate(() => list()), before);
});

test('no page errors', () => assert.deepEqual(problems, []));
