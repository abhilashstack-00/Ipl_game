// Copies the whole Turso database (schema and rows) into a fresh local SQLite file.
//
// database.js runs this as a separate, short-lived process at startup (before the server takes
// any requests) and waits for it. Keeping the download in its own process means the native sync
// connection it needs is gone entirely when the game starts; on Windows, closing that connection
// inside the server process crashed it later.
//
// Usage: node restoreFromTurso.js <path of the local file to create>
// Reads TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from the environment. Never prints either.
const Database = require('libsql');
const fs = require('fs');
const path = require('path');

const primaryPath = process.argv[2];
const url = (process.env.TURSO_DATABASE_URL || '').trim();
const authToken = (process.env.TURSO_AUTH_TOKEN || '').trim();

function removeDbFiles(file) {
  for (const suffix of ['', '-wal', '-shm', '-info', '-journal']) fs.rmSync(file + suffix, { force: true });
}

try {
  if (!primaryPath || !url || !authToken) throw new Error('missing target path or Turso settings');

  const downloadPath = path.join(path.dirname(primaryPath), `turso-download-${process.pid}.db`);
  removeDbFiles(downloadPath);
  const replica = new Database(downloadPath, { syncUrl: url, authToken });
  replica.sync();
  const objects = replica.prepare(`
    SELECT type, name, sql FROM sqlite_master
    WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'
    ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END
  `).all();
  const tables = objects.filter(o => o.type === 'table')
    .map(t => ({ name: t.name, rows: replica.prepare(`SELECT * FROM "${t.name}"`).all() }));

  removeDbFiles(primaryPath);
  const local = new Database(primaryPath);
  local.exec('PRAGMA journal_mode = WAL');
  const copy = local.transaction(() => {
    for (const o of objects) local.exec(o.sql);
    for (const t of tables) {
      if (!t.rows.length) continue;
      const cols = Object.keys(t.rows[0]).filter(c => c !== '_metadata');
      const insert = local.prepare(`INSERT INTO "${t.name}" (${cols.map(c => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`);
      for (const row of t.rows) insert.run(...cols.map(c => row[c]));
    }
  });
  copy();
  local.close();

  const rowCount = tables.reduce((n, t) => n + t.rows.length, 0);
  console.log(`[db] Copied ${tables.length} tables (${rowCount} rows) from Turso`);
  // Exit straight away: this process only exists to make the copy. The download file is
  // removed at the next startup (its name includes this process id, so it never clashes).
  process.exit(0);
} catch (err) {
  console.error(`[db] Could not copy the database from Turso: ${err.code || ''} ${String(err.message || err).slice(0, 200)}`);
  process.exit(1);
}
