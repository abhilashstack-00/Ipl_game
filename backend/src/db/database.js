// The database driver is libsql: SQLite with the same synchronous API as better-sqlite3.
//
// The game always runs on a local SQLite file, so no request ever waits on the network.
// - Without Turso settings (local play and all tests): backend/data/ipl_game.db.
// - With TURSO_DATABASE_URL + TURSO_AUTH_TOKEN (Render): on startup the whole Turso database
//   is copied into a fresh local file (data/turso-primary.db); after that every committed write
//   is also sent to Turso in the background (tursoBackup.js). Render's disk is wiped on restart,
//   but the next startup simply copies everything back from Turso.
//
// An earlier version read and wrote through Turso directly ("embedded replica" mode). Every write,
// and every read inside a transaction, waited on the network and blocked the whole server, so one
// slow request froze the game for everyone. Don't go back to that.
const Database = require('libsql');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { createTursoBackup } = require('./tursoBackup');

const DATA_DIR = path.join(__dirname, '../../data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const TURSO_URL = (process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
if (TURSO_URL && !TURSO_TOKEN) {
  throw new Error('TURSO_DATABASE_URL is set but TURSO_AUTH_TOKEN is missing. Set both, or neither for a local database.');
}
const usingTurso = !!TURSO_URL;

const DB_PATH = path.join(DATA_DIR, usingTurso ? 'turso-primary.db' : 'ipl_game.db');

// With Turso: copy the whole Turso database into a fresh local file before anything else, in a
// separate short-lived process (restoreFromTurso.js). If that fails, the server doesn't start,
// rather than starting empty and then backing that empty state up over the real data.
if (usingTurso) {
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (f.startsWith('turso-download-')) {
      try { fs.rmSync(path.join(DATA_DIR, f), { force: true }); } catch { /* still locked: try next time */ }
    }
  }
  const result = spawnSync(process.execPath, [path.join(__dirname, 'restoreFromTurso.js'), DB_PATH], {
    env: process.env,
    stdio: 'inherit',
    timeout: 120000,
  });
  if (result.status !== 0) {
    throw new Error('Could not copy the database from Turso at startup (see the [db] line above). Not starting with an empty database.');
  }
}

const db = new Database(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
// Wait for locks instead of failing immediately if another connection (e.g. setup.js) writes.
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA foreign_keys = ON');

const backup = usingTurso ? createTursoBackup({ url: TURSO_URL, authToken: TURSO_TOKEN }) : null;
if (backup) console.log('[db] Using a local copy, backed up to Turso in the background');

// --- Capturing writes for the backup -------------------------------------------------------------
// Writes made inside a transaction are held until it commits, then sent as one batch; if the
// transaction throws (and rolls back), they are dropped. Writes outside a transaction go one by one.
let txWrites = null;
const toArg = (v) => (v === undefined ? null : v);
function captureWrite(sql, args) {
  if (!backup) return;
  const statement = { sql, args: args.map(toArg) };
  if (txWrites) txWrites.push(statement);
  else backup.enqueueStatements([statement]);
}
// Only statements that change data or schema are copied. In particular libsql's own transaction()
// runs exec('BEGIN') / exec('COMMIT') through this same function, and those must never be sent:
// the transaction's writes already go as one all-or-nothing batch.
const COPIED_SCRIPT = /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|REPLACE)\b/i;
function captureScript(sql) {
  if (!backup || !COPIED_SCRIPT.test(sql)) return;
  if (txWrites) txWrites.push({ script: sql });
  else backup.enqueueScript(sql);
}
// Sends a committed transaction's writes in order: consecutive statements as one batch.
function flushTransaction(writes) {
  let batch = [];
  for (const w of writes) {
    if (w.script) {
      backup.enqueueStatements(batch);
      batch = [];
      backup.enqueueScript(w.script);
    } else {
      batch.push(w);
    }
  }
  backup.enqueueStatements(batch);
}

// Running totals, so slow requests can report how many database calls they made and how long
// those took (server.js logs them).
const stats = { calls: 0, ms: 0 };
function timed(fn) {
  const started = process.hrtime.bigint();
  try {
    return fn();
  } finally {
    stats.calls += 1;
    stats.ms += Number(process.hrtime.bigint() - started) / 1e6;
  }
}

// libsql adds a `_metadata` field to rows returned by get(); strip it so it never reaches clients.
const stripMetadata = (row) => {
  if (row && typeof row === 'object') delete row._metadata;
  return row;
};
const rawPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const statement = rawPrepare(sql);
  const rawGet = statement.get.bind(statement);
  const rawRun = statement.run.bind(statement);
  const rawAll = statement.all.bind(statement);
  statement.get = (...args) => timed(() => stripMetadata(rawGet(...args)));
  statement.all = (...args) => timed(() => rawAll(...args));
  statement.run = (...args) => {
    const result = timed(() => rawRun(...args));
    captureWrite(sql, args); // only after the write succeeded locally
    return result;
  };
  return statement;
};

const rawExec = db.exec.bind(db);
db.exec = (sql) => {
  const result = rawExec(sql);
  captureScript(sql);
  return result;
};

// better-sqlite3 allowed a transaction inside another (as a savepoint); libsql refuses.
// The game code nests them (e.g. the auction sync runs inside the bid transaction), so a
// transaction started while one is already open simply runs as part of the outer one.
// An error anywhere still rolls back the whole outer transaction, which is what the code expects.
const rawTransaction = db.transaction.bind(db);
db.transaction = (fn) => {
  const runInTransaction = rawTransaction(fn);
  return function transactional(...args) {
    if (db.inTransaction) return fn.apply(this, args);
    txWrites = [];
    try {
      const result = runInTransaction.apply(this, args);
      const writes = txWrites;
      txWrites = null;
      if (backup) flushTransaction(writes);
      return result;
    } catch (err) {
      txWrites = null; // rolled back locally, so nothing to send
      throw err;
    }
  };
};

db.stats = stats;
db.backup = backup;
db.usingTurso = usingTurso;

function init() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      credits INTEGER DEFAULT 100,
      points INTEGER DEFAULT 0,
      wins INTEGER DEFAULT 0,
      losses INTEGER DEFAULT 0,
      draws INTEGER DEFAULT 0,
      matches_played INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT (strftime('%s','now'))
    );

    CREATE TABLE IF NOT EXISTS game_sessions (
      id TEXT PRIMARY KEY,
      status TEXT DEFAULT 'auction',
      invite_code TEXT UNIQUE,
      created_at INTEGER DEFAULT (strftime('%s','now')),
      started_at INTEGER,
      creator_id TEXT,
      FOREIGN KEY(creator_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS session_players (
      session_id TEXT,
      user_id TEXT,
      credits INTEGER DEFAULT 100,
      joined_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY(session_id, user_id),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS team_ownerships (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      user_id TEXT,
      team_id TEXT,
      price_paid INTEGER DEFAULT 0,
      is_home_team INTEGER DEFAULT 0,
      acquired_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS bids (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      team_id TEXT,
      user_id TEXT,
      amount INTEGER,
      created_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS match_results (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      match_id TEXT,
      winner_team TEXT,
      loser_team TEXT,
      winner_user_id TEXT,
      loser_user_id TEXT,
      points_to_winner INTEGER,
      points_to_loser INTEGER,
      is_draw INTEGER DEFAULT 0,
      processed_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS home_team_selections (
      session_id TEXT,
      user_id TEXT,
      team_id TEXT,
      PRIMARY KEY(session_id, user_id),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS auction_state (
      session_id TEXT PRIMARY KEY,
      current_team_index INTEGER DEFAULT 0,
      active_team_id TEXT,
      round_ends_at INTEGER,
      status TEXT DEFAULT 'pending',
      updated_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS match_choices (
      session_id TEXT NOT NULL,
      match_id TEXT NOT NULL,
      chosen_team_id TEXT NOT NULL,
      chosen_user_id TEXT NOT NULL,
      opponent_user_id TEXT NOT NULL,
      created_at INTEGER DEFAULT (strftime('%s','now')),
      updated_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (session_id, match_id),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );
  `);

  // Migration for existing DBs created before session-level credits were introduced.
  const sessionPlayerCols = db.prepare('PRAGMA table_info(session_players)').all();
  const hasCreditsCol = sessionPlayerCols.some(c => c.name === 'credits');
  if (!hasCreditsCol) {
    db.exec('ALTER TABLE session_players ADD COLUMN credits INTEGER DEFAULT 100');
  }

  // Migration for DBs created before same-owner match choice support.
  db.exec(`
    CREATE TABLE IF NOT EXISTS match_choices (
      session_id TEXT NOT NULL,
      match_id TEXT NOT NULL,
      chosen_team_id TEXT NOT NULL,
      chosen_user_id TEXT NOT NULL,
      opponent_user_id TEXT NOT NULL,
      created_at INTEGER DEFAULT (strftime('%s','now')),
      updated_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (session_id, match_id),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    )
  `);

  db.prepare('UPDATE session_players SET credits = 100 WHERE credits IS NULL').run();

  // Teams handed out at base price when the other squad filled up first (see concludeAuctionIfSquadFull).
  const ownershipCols = db.prepare('PRAGMA table_info(team_ownerships)').all();
  if (!ownershipCols.some(c => c.name === 'auto_assigned')) {
    db.exec('ALTER TABLE team_ownerships ADD COLUMN auto_assigned INTEGER NOT NULL DEFAULT 0');
  }

  // Server-side roles. Never set from client input; promote with `node setup.js --admin <username>`.
  const userCols = db.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some(c => c.name === 'role')) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'");
  }

  // Adds a column if an older database doesn't have it yet.
  const addColumn = (table, column, definition) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };

  // Games against the computer: its difficulty ('easy' | 'normal' | 'hard'); NULL for two-player games.
  // The computer itself is a users row with role = 'bot' that can never log in.
  addColumn('game_sessions', 'bot_difficulty', 'TEXT');

  // Each game keeps its own score. (users.points etc. were shared across every game a player played.)
  for (const col of ['points', 'wins', 'losses', 'draws', 'matches_played']) {
    addColumn('session_players', col, 'INTEGER NOT NULL DEFAULT 0');
  }
  // Set when a player leaves a season in progress. Their teams stay in play for the other player.
  addColumn('session_players', 'left_at', 'INTEGER');

  // 1 = the first pass through the teams, 2 = the last-chance pass for teams nobody bid on.
  addColumn('auction_state', 'pass', 'INTEGER NOT NULL DEFAULT 1');
  // The most the computer will pay for the team on the block. Server-only, never sent to clients.
  addColumn('auction_state', 'bot_max', 'INTEGER');
  // Guest accounts (role 'guest') stop working at this time (unix seconds). NULL for everyone else.
  addColumn('users', 'expires_at', 'INTEGER');

  // Official results entered by an admin when the live provider has none. Global, not per session.
  db.exec(`
    CREATE TABLE IF NOT EXISTS official_results (
      match_id TEXT PRIMARY KEY,
      winner_team TEXT,
      is_draw INTEGER NOT NULL DEFAULT 0,
      set_by TEXT NOT NULL,
      set_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(set_by) REFERENCES users(id)
    )
  `);

  // Which points rules a game uses (services/scoring.js). Games created before Phase 5 stay on 1,
  // so their scores never change; new games are created with the current version.
  addColumn('game_sessions', 'rules_version', 'INTEGER NOT NULL DEFAULT 1');

  db.exec(`
    -- Extra points in a game on top of match points: 'toss' and 'home-win' (ref = match id) and
    -- 'home-playoffs' (ref = team id). The primary key makes each bonus payable once per game.
    CREATE TABLE IF NOT EXISTS session_bonuses (
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      user_id TEXT NOT NULL,
      points INTEGER NOT NULL,
      created_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (session_id, kind, ref),
      FOREIGN KEY(session_id) REFERENCES game_sessions(id)
    );

    -- Who won each toss, saved the first time a trusted source reports it (the live feed's
    -- status only says so while the match is on). Global, not per game. Never overwritten.
    CREATE TABLE IF NOT EXISTS match_tosses (
      match_id TEXT PRIMARY KEY,
      toss_winner TEXT NOT NULL,
      source TEXT NOT NULL,
      set_by TEXT,
      seen_at INTEGER DEFAULT (strftime('%s','now'))
    );

    -- A match's stage entered by an admin when neither the schedule nor the feed names it.
    CREATE TABLE IF NOT EXISTS official_match_info (
      match_id TEXT PRIMARY KEY,
      stage TEXT NOT NULL,
      set_by TEXT NOT NULL,
      set_at INTEGER DEFAULT (strftime('%s','now')),
      FOREIGN KEY(set_by) REFERENCES users(id)
    );
  `);

  // Which IPL season a game belongs to ('2026'). A game only sees and scores that season's
  // matches, so a game left running never picks up next season's fixtures. Every game before
  // this column existed was a 2026 game.
  addColumn('game_sessions', 'season', 'TEXT');
  db.prepare("UPDATE game_sessions SET season = '2026' WHERE season IS NULL").run();

  // Season picks (services/seasonRules.js). A leaderboard name the player chooses, so login names
  // are never shown, and whether they want to be listed at all (off until they opt in).
  addColumn('users', 'display_name', 'TEXT');
  addColumn('users', 'show_on_leaderboard', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    -- Every saved squad. A squad counts from its effective_from date (the day after it was saved)
    -- until a newer one takes effect, so old matches are always scored with the squad of the day.
    -- Saving twice in one day replaces that day's row.
    CREATE TABLE IF NOT EXISTS season_pick_versions (
      user_id TEXT NOT NULL,
      season TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      teams TEXT NOT NULL,
      captain TEXT NOT NULL,
      saved_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (user_id, season, effective_from),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );

    -- Matches already scored for the season, once for the result and once for the toss (kind
    -- 'result' | 'toss'), since a toss can be entered after the result. The primary key makes
    -- each one happen once. entries = squads in force that day.
    CREATE TABLE IF NOT EXISTS season_scored_matches (
      season TEXT NOT NULL,
      match_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      entries INTEGER NOT NULL,
      scored_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (season, match_id, kind)
    );

    -- What each squad earned from each scored match; parts says why (JSON).
    CREATE TABLE IF NOT EXISTS season_match_points (
      season TEXT NOT NULL,
      user_id TEXT NOT NULL,
      match_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      points INTEGER NOT NULL,
      parts TEXT NOT NULL,
      PRIMARY KEY (season, user_id, match_id, kind),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS ix_season_match_points_user ON season_match_points(season, user_id);

    -- Matchday predictions (services/predictionRules.js): one pick per player and match, open
    -- until 00:00 UTC on match day. Points are worked out from these and the trusted results.
    CREATE TABLE IF NOT EXISTS predictions (
      user_id TEXT NOT NULL,
      season TEXT NOT NULL,
      match_id TEXT NOT NULL,
      team_id TEXT NOT NULL,
      saved_at INTEGER DEFAULT (strftime('%s','now')),
      PRIMARY KEY (user_id, match_id),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS ix_predictions_season ON predictions(season, user_id);
  `);

  // Database-level guarantees so a duplicate write fails even if an application check is missed.
  const uniqueIndexes = [
    ['ux_match_results_session_match', 'match_results(session_id, match_id)'],
    ['ux_team_ownerships_session_team', 'team_ownerships(session_id, team_id)'],
    // Leaderboard names are unique whatever the letter case.
    ['ux_users_display_name', 'users(display_name COLLATE NOCASE)'],
  ];
  for (const [name, target] of uniqueIndexes) {
    try {
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${name} ON ${target}`);
    } catch (err) {
      console.error(`[db] Could not create unique index ${name}; existing rows contain duplicates. Clean them up and restart.`, err.message);
    }
  }
}

init();
module.exports = db;
