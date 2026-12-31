// Renaming inside a real folder (Chrome and Edge), with a journal so that it can be undone,
// even after the page was closed.

/** An error about one file; `code` is 'exists' or 'failed'. */
class FileError extends Error {
  constructor(code, name) { super(`${name}: ${code}`); this.code = code; this.file = name; }
}

/** Files that Windows and macOS keep for themselves. */
const SYSTEM = /^(\..*|thumbs\.db|desktop\.ini)$/i;

export const canOpenFolder = () => 'showDirectoryPicker' in globalThis;

// --- Journal (IndexedDB can store folder handles) ----------------------------------

const KEEP = 10;

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('batch-rename', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('journal', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function journal(mode, action) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('journal', mode);
      const request = action(transaction.objectStore('journal'));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** Newest first. Each entry: {id, time, folder, root, steps}. */
export async function history() {
  try { return (await journal('readonly', (s) => s.getAll())).reverse(); } catch { return []; }
}

// --- Folder access --------------------------------------------------------------------

export async function readFolder(root, deep) {
  const files = [];
  const walk = async (folder, dir) => {
    for await (const handle of folder.values()) {
      if (SYSTEM.test(handle.name)) continue;
      if (handle.kind === 'file') files.push({ dir, file: await handle.getFile() });
      else if (deep) await walk(handle, dir ? `${dir}/${handle.name}` : handle.name);
    }
  };
  await walk(root, '');
  return files;
}

export async function allowWrite(root) {
  const mode = { mode: 'readwrite' };
  return !root.requestPermission || await root.queryPermission(mode) === 'granted' || await root.requestPermission(mode) === 'granted';
}

async function subfolder(root, dir) {
  let folder = root;
  for (const part of dir ? dir.split('/') : []) folder = await folder.getDirectoryHandle(part);
  return folder;
}

async function exists(folder, name) {
  try { await folder.getFileHandle(name); return true; } catch (error) {
    if (error.name === 'NotFoundError') return false;
    if (error.name === 'TypeMismatchError') return true; // a folder has this name
    throw error;
  }
}

async function renameOne(folder, from, to) {
  if (await exists(folder, to)) throw new FileError('exists', to);
  const source = await folder.getFileHandle(from);
  if (source.move) {
    try { await source.move(to); return; } catch {
      if (!(await exists(folder, from))) throw new FileError('failed', from);
      if (await exists(folder, to)) throw new FileError('exists', to);
    }
  }
  // Browsers without move(): copy, check, and only then remove the original.
  const file = await source.getFile();
  const target = await folder.getFileHandle(to, { create: true });
  try {
    await file.stream().pipeTo(await target.createWritable());
    if ((await target.getFile()).size !== file.size) throw new FileError('failed', to);
  } catch (error) {
    await folder.removeEntry(to).catch(() => {});
    throw error;
  }
  await folder.removeEntry(from);
}

/**
 * Runs the steps in order. The whole plan is written to the journal first, so an
 * interrupted run can still be undone. If a step fails, the ones before it are
 * taken back, so that a folder is never left half renamed.
 * @returns {Promise<{done: number, error: Error|null}>} `done` is what remains done
 */
export async function renameInFolder(root, steps, onProgress) {
  const entry = { id: Date.now(), time: Date.now(), folder: root.name, root, steps };
  await journal('readwrite', (s) => s.put(entry));
  const folders = new Map();
  let done = 0;
  let error = null;
  for (const step of steps) {
    try {
      if (!folders.has(step.dir)) folders.set(step.dir, await subfolder(root, step.dir));
      await renameOne(folders.get(step.dir), step.from, step.to);
    } catch (e) {
      error = e;
      break;
    }
    onProgress(++done);
  }
  entry.steps = steps.slice(0, done);
  await journal('readwrite', (s) => (entry.steps.length ? s.put(entry) : s.delete(entry.id))).catch(() => {});
  if (error && done) done = (await undoRun(entry)).missed;
  for (const old of (await history()).slice(KEEP)) await journal('readwrite', (s) => s.delete(old.id)).catch(() => {});
  return { done, error };
}

/**
 * Takes one run back, last step first. Steps that never ran are ignored. Those that
 * cannot be undone now are counted and stay in the journal, for another try.
 */
export async function undoRun(entry) {
  let done = 0;
  const missed = [];
  for (const step of [...entry.steps].reverse()) {
    try {
      const folder = await subfolder(entry.root, step.dir);
      if (!(await exists(folder, step.to)) && await exists(folder, step.from)) continue;
      await renameOne(folder, step.to, step.from);
      done++;
    } catch { missed.unshift(step); }
  }
  await journal('readwrite', (s) => (missed.length ? s.put({ ...entry, steps: missed }) : s.delete(entry.id)));
  return { done, missed: missed.length };
}

/** Writes copies into a folder. Checks all names first, and never overwrites. */
export async function saveCopies(root, files, onProgress) {
  for (const { dir, name } of files) {
    const folder = await subfolder(root, dir).catch(() => null); // not there yet
    if (folder && await exists(folder, name)) throw new FileError('exists', name);
  }
  let done = 0;
  for (const { dir, name, file } of files) {
    let folder = root;
    for (const part of dir ? dir.split('/') : []) folder = await folder.getDirectoryHandle(part, { create: true });
    const target = await folder.getFileHandle(name, { create: true });
    await file.stream().pipeTo(await target.createWritable());
    onProgress(++done);
  }
  return done;
}
