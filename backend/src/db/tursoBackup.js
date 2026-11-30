// Background backup of every committed write to Turso.
//
// The game always runs on a local SQLite file, so requests never wait on the network. Each write
// that commits locally is queued here and sent to Turso in the same order: a transaction's writes
// go as one batch, which Turso applies all-or-nothing. On startup the server first copies the
// whole Turso database into a fresh local file (see restoreFromTurso in database.js).
//
// If the server crashes, writes still in the queue (normally a second or less of play) are lost.
// On a normal shutdown (Render sends SIGTERM) server.js waits for the queue to empty first.

const { createClient } = require('@libsql/client');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A SQLite error means Turso refused the statement itself (e.g. a constraint). Retrying would
// fail forever and block every later write, so that batch is skipped and reported instead.
// Anything else (network, timeout, Turso unavailable) is retried until it gets through.
const isStatementError = (err) => typeof err?.code === 'string' && err.code.startsWith('SQLITE_');

function createTursoBackup({ url, authToken }) {
  const client = createClient({ url, authToken });
  const queue = []; // items: { statements: [{ sql, args }] } or { script: 'sql; sql;' }
  let sending = false;
  const status = { sent: 0, skipped: 0, lastSentAt: null, lastError: null, lastErrorAt: null };

  async function sendNext(item) {
    if (item.script) await client.executeMultiple(item.script);
    else await client.batch(item.statements, 'write');
  }

  async function pump() {
    if (sending) return;
    sending = true;
    let delay = 1000;
    try {
      while (queue.length) {
        try {
          await sendNext(queue[0]);
          queue.shift();
          status.sent += 1;
          status.lastSentAt = Date.now();
          delay = 1000;
        } catch (err) {
          status.lastError = `${err.code || 'ERROR'}: ${String(err.message || err).slice(0, 200)}`;
          status.lastErrorAt = Date.now();
          if (isStatementError(err)) {
            queue.shift();
            status.skipped += 1;
            console.error(`[backup] Turso refused a write and it was skipped (${status.lastError}). The Turso copy may now differ from the server.`);
          } else {
            console.error(`[backup] Turso unreachable, retrying in ${Math.round(delay / 1000)} s (${status.lastError})`);
            await sleep(delay);
            delay = Math.min(delay * 2, 30000);
          }
        }
      }
    } finally {
      sending = false;
    }
  }

  return {
    // A committed transaction's statements, or a single write.
    enqueueStatements(statements) {
      if (!statements.length) return;
      queue.push({ statements });
      pump();
    },
    // Schema changes from exec() (CREATE TABLE IF NOT EXISTS, ALTER TABLE ...).
    enqueueScript(script) {
      queue.push({ script });
      pump();
    },
    // Waits until everything queued has been sent, or the timeout passes. Returns true if empty.
    async drain(timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      pump();
      while (queue.length && Date.now() < deadline) await sleep(100);
      return queue.length === 0;
    },
    status() {
      return { pending: queue.length, ...status };
    },
  };
}

module.exports = { createTursoBackup };
