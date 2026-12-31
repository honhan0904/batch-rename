// Reads "old name → new name" tables from Excel, CSV or pasted text.

/** Splits CSV or tab-separated text. The separator is the one used most in the first line. */
export function parseText(text) {
  const source = text.replace(/^\ufeff/, '');
  const firstLine = source.split(/\r?\n/, 1)[0];
  const count = (c) => firstLine.split(c).length;
  const separator = ['\t', ';', ','].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (source[i + 1] === '"') { value += '"'; i++; } else quoted = false;
    } else if (c === '"' && value === '') quoted = true;
    else if (c === separator) { row.push(value); value = ''; } else if (c === '\n') {
      rows.push([...row, value.replace(/\r$/, '')]);
      row = [];
      value = '';
    } else value += c;
  }
  if (value || row.length) rows.push([...row, value.replace(/\r$/, '')]);
  return rows;
}

function decode(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch {
    return new TextDecoder('windows-1258').decode(buffer);
  }
}

const filled = (rows) => rows.map((row) => row.map((c) => c.trim())).filter((row) => row.some(Boolean));

/**
 * @returns {Promise<{sheets: {name: string, rows: string[][], rounded: number}[]}>}
 *   `rounded` counts numbers too long for Excel, which has already lost their last digits
 */
export async function readWorkbook(file) {
  if (/\.(csv|tsv|txt)$/i.test(file.name)) {
    return { sheets: [{ name: file.name, rows: filled(parseText(decode(await file.arrayBuffer()))), rounded: 0 }] };
  }
  const { read, utils } = await import('../vendor/xlsx.js');
  const book = read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
  const sheets = book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    const rows = [];
    let rounded = 0;
    if (sheet?.['!ref']) {
      const range = utils.decode_range(sheet['!ref']);
      for (let r = range.s.r; r <= range.e.r; r++) {
        const row = [];
        for (let c = 0; c <= Math.min(range.e.c, MAX_COLUMNS - 1); c++) {
          const cell = sheet[utils.encode_cell({ r, c })];
          let text = '';
          if (cell?.t === 'n' && Number.isInteger(cell.v) && !/^0+\d/.test(cell.w ?? '') && (!cell.z || /^(General|0|@)$/i.test(cell.z))) {
            // Excel shows long numbers as 3.03E+19; a code needs all its digits.
            text = Math.abs(cell.v) < 1e21 ? BigInt(cell.v).toString() : String(cell.v);
            if (Math.abs(cell.v) >= 1e15) rounded++;
          } else if (cell && cell.t !== 'e') text = String(cell.w ?? cell.v ?? '');
          row.push(text);
        }
        rows.push(row);
      }
    }
    return { name, rows: filled(rows), rounded };
  });
  return { sheets };
}

/** Codes compare equal despite double or non-breaking spaces, common in Excel. */
export const codeKey = (text) => text.normalize('NFC').replace(/\s+/g, ' ').trim();

const MAX_COLUMNS = 60;

/** Builds the lookup table for two columns. Later rows win, as in the first version of this site. */
export function buildTable(rows, from, to) {
  const exact = new Map();
  const folded = new Map();
  const asFileName = new Map(); // 'AC/01' can only be on disk as 'AC_01' or 'AC-01'
  let repeated = 0;
  for (const row of rows) {
    const key = codeKey(row[from] ?? '');
    const value = (row[to] ?? '').trim();
    if (!key || !value) continue;
    if (exact.has(key) && exact.get(key) !== value) repeated++;
    exact.set(key, value);
    folded.set(key.toLowerCase(), key);
    if (/[\\/:*?"<>|]/.test(key)) for (const c of '_-') asFileName.set(key.replace(/[\\/:*?"<>|]/g, c), key);
  }
  return { exact, folded, asFileName, repeated };
}
