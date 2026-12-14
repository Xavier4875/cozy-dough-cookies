// Which menu items staff have marked sold out, kept in a small file so the switches stay set
// through a restart or a redeploy. On the live server the file's folder (data/) is mounted
// from the machine's own disk (deploy/docker-compose.yml): without that mount, rebuilding the
// container would start the list empty again.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_FILE = fileURLToPath(new URL('../data/sold-out.json', import.meta.url));
const soldOutFile = () => process.env.SOLD_OUT_FILE || DEFAULT_FILE;

// The saved product ids. None if nothing has been saved yet, or if the file can't be read:
// a damaged file must not stop the shop from starting.
export function loadSoldOutIds() {
  try {
    const ids = JSON.parse(readFileSync(soldOutFile(), 'utf8'));
    if (!Array.isArray(ids)) throw new Error('the file does not hold a list');
    return ids;
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read the sold-out list:', err);
    return [];
  }
}

// Written beside the real file and then renamed over it, so a crash part-way through can't
// leave half a list behind.
export function saveSoldOutIds(ids) {
  const file = soldOutFile();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(ids));
  renameSync(`${file}.tmp`, file);
}
