// Runs the real page in Chromium: npx playwright install chromium
// (or set CHROMIUM_PATH to a browser you already have)
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { after, before, test } from 'node:test';
import { utils, write } from '@e965/xlsx';
import { unzipSync } from 'fflate';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
let server;
let browser;
let page;
const problems = [];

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
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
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
  test(`rename in a folder and undo after a reload (${native ? 'move()' : 'copy and delete'})`, async () => {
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

test('works offline', async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForTimeout(500);
  await page.context().setOffline(true);
  await page.reload();
  assert.equal(await page.innerText('h1'), 'Batch Renamer');
  await page.context().setOffline(false);
});

test('no page errors', () => assert.deepEqual(problems, []));
