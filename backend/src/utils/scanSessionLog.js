'use strict';

// Append-only JSONL log of scan requests and client outcomes, persisted next to
// the SQLite database (`<dbDir>/scan-sessions.jsonl`). Rotates at 20 MB.
// Skipped automatically on `/tmp` test DBs (unless SCAN_SESSION_LOG=1) and
// wrapped in try/catch so device mode / read-only filesystems never fail.

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 20 * 1024 * 1024;

function logPath() {
  if (process.env.SCAN_SESSION_LOG === '0') return null;
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', '..', 'database', 'bindarr.db');
  const dir = path.dirname(dbPath);
  if ((dir.startsWith('/tmp') || dir.startsWith('/var/tmp')) && process.env.SCAN_SESSION_LOG !== '1') {
    return null;
  }
  return path.join(dir, 'scan-sessions.jsonl');
}

function append(entry) {
  try {
    const p = logPath();
    if (!p) return;
    try {
      const st = fs.statSync(p);
      if (st.size >= MAX_BYTES) {
        fs.renameSync(p, `${p}.1`);
      }
    } catch {
      // file doesn't exist yet
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n';
    fs.appendFileSync(p, line);
  } catch {
    // non-fatal
  }
}

module.exports = { append, logPath };
