// JSON file helpers: tolerant read, atomic write (temp file in the same folder, then rename).
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';

export function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`cannot parse ${path}: ${e.message} (fix or delete the file)`);
  }
}

export function writeJsonAtomic(path, data, { pretty = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const text = pretty ? JSON.stringify(data, null, 1) : JSON.stringify(data);
  writeFileSync(tmp, text + '\n', 'utf8');
  try {
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    // Windows can refuse to replace a file another process has open; fall back to a plain write.
    if (e.code !== 'EPERM' && e.code !== 'EACCES' && e.code !== 'EBUSY') throw e;
    writeFileSync(path, text + '\n', 'utf8');
  }
  return text.length;
}
