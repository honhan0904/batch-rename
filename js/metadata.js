// Reads the few facts that templates use: capture date, camera, size in pixels, music tags.

const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

const SIGNATURES = [
  ['jpg', 0, '\xff\xd8\xff'], ['png', 0, '\x89PNG'], ['gif', 0, 'GIF8'], ['webp', 8, 'WEBP'], ['bmp', 0, 'BM'],
  ['pdf', 0, '%PDF'], ['mp3', 0, 'ID3'], ['flac', 0, 'fLaC'], ['avif', 4, 'ftypavif'],
  ['heic', 4, 'ftypheic'], ['heic', 4, 'ftypheix'], ['tif', 0, 'II*\0'], ['tif', 0, 'MM\0*'],
];
const SAME = { jpeg: 'jpg', jfif: 'jpg', heif: 'heic', tiff: 'tif', dib: 'bmp' };

/** The extension the content calls for, or null if the present one is right or unknown. */
export function realExtension(b, ext) {
  const found = SIGNATURES.find(([, at, text]) => ascii(b, at, text.length) === text)?.[0];
  const now = ext.replace(/^\./, '').toLowerCase();
  return found && found !== (SAME[now] ?? now) ? found : null;
}

function readTiff(b, start, info) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const le = ascii(b, start, 2) === 'II';
  const u16 = (o) => view.getUint16(o, le);
  const u32 = (o) => view.getUint32(o, le);
  const text = (e) => {
    const n = u32(e + 4);
    return ascii(b, n > 4 ? start + u32(e + 8) : e + 8, n).replace(/\0[^]*$/, '').trim();
  };
  const dateOf = (value) => {
    const m = value.match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
    return m && Number(m[1]) ? new Date(m[1], m[2] - 1, m[3], m[4], m[5], m[6]) : null;
  };
  let changed = null;
  const directory = (at) => {
    for (let i = 0, n = u16(at); i < n; i++) {
      const e = at + 2 + i * 12;
      const tag = u16(e);
      if (tag === 0x0110) info.camera = text(e);
      else if (tag === 0x0132) changed = dateOf(text(e));
      else if (tag === 0x9003) info.taken = dateOf(text(e)) ?? info.taken;
      else if (tag === 0x8769) directory(start + u32(e + 8));
    }
  };
  directory(start + u32(start + 4));
  info.taken ??= changed ?? undefined;
}

function readJpeg(b, info) {
  for (let o = 2; o + 4 < b.length && b[o] === 0xff;) {
    const marker = b[o + 1];
    if (marker === 0xda) return;
    if (marker === 0xe1 && ascii(b, o + 4, 4) === 'Exif') readTiff(b, o + 10, info);
    o += 2 + ((b[o + 2] << 8) | b[o + 3]);
  }
}

function readId3(b, info) {
  const version = b[3];
  const size7 = (o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
  const size8 = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const names = { TPE1: 'artist', TIT2: 'title', TALB: 'album', TRCK: 'track' };
  const end = Math.min(b.length, 10 + size7(6));
  for (let o = 10; version >= 3 && o + 10 < end && b[o];) {
    const size = version === 4 ? size7(o + 4) : size8(o + 4);
    const key = names[ascii(b, o, 4)];
    if (key && size > 1) {
      const encoding = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][b[o + 10]] ?? 'utf-8';
      const value = new TextDecoder(encoding).decode(b.subarray(o + 11, Math.min(b.length, o + 10 + size)));
      info[key] = value.replace(/\0[^]*$/, '').trim();
      if (key === 'track') info.track = info.track.split('/')[0].padStart(2, '0');
    }
    o += 10 + size;
  }
}

/** @param {boolean} pixels also find width and height, which means decoding the image */
export async function readMetadata(file, ext, pixels) {
  const info = {};
  const b = new Uint8Array(await file.slice(0, 262144).arrayBuffer());
  info.realExt = realExtension(b, ext);
  try {
    if (b[0] === 0xff && b[1] === 0xd8) readJpeg(b, info);
    else if (ascii(b, 0, 3) === 'ID3') readId3(b, info);
  } catch { /* damaged tags: keep what was read */ }
  if (pixels && (file.type.startsWith('image/') || info.realExt)) {
    try {
      const bitmap = await createImageBitmap(file);
      [info.w, info.h] = [bitmap.width, bitmap.height];
      bitmap.close();
    } catch { /* not an image this browser can open */ }
  }
  return info;
}
