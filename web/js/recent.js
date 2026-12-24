// Recent exports, remembered in this browser so the dashboard can list them (the files themselves are downloads).
const KEY = 'rcut.exports';
const MAX = 12;

export function loadExports(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => x && typeof x.file === 'string').slice(0, MAX) : [];
  } catch { return []; }
}

export function recordExport(entry, storage = globalThis.localStorage) {
  const item = { file: String(entry.file).slice(0, 160), project: String(entry.project || '').slice(0, 120), projectId: String(entry.projectId || ''),
    kind: entry.kind || 'video', size: Number(entry.size) || 0, at: entry.at || Date.now() };
  try { storage.setItem(KEY, JSON.stringify([item, ...loadExports(storage)].slice(0, MAX))); } catch { /* storage off: no list */ }
  return item;
}
