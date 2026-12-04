// Guest accounts: "Try as guest" on the login page, no sign-up needed.
//
// A guest is a normal users row with role = 'guest', a random username (guest_xxxxxx),
// no usable password and an expiry time (users.expires_at). After it expires:
//   - verifyTokenAndLoadUser refuses its token, so it can't do anything any more;
//   - the cleanup below takes it out of its unfinished games, the same way "Leave game" does,
//     so an opponent is never stuck waiting for a guest who can't come back.
// Guests can never log in with a password and can never become admins
// (promoteConfiguredAdmins only promotes role 'player').

const crypto = require('crypto');

const ALLOW_TEST_HELPER = (process.env.ALLOW_TEST_HELPER || '').trim().toLowerCase() === 'true';
// Tests can shorten the lifetime with TEST_GUEST_SECONDS, but only when the test helper is on.
const TEST_GUEST_SECONDS = Number.parseInt(process.env.TEST_GUEST_SECONDS || '', 10);
const TEST_TIMING = ALLOW_TEST_HELPER && TEST_GUEST_SECONDS >= 1 && TEST_GUEST_SECONDS <= 600;

const GUEST_LIFETIME_SECONDS = TEST_TIMING ? TEST_GUEST_SECONDS : 24 * 60 * 60;
const CLEANUP_EVERY_MS = TEST_TIMING ? 1000 : 10 * 60 * 1000;

// Names the server hands out itself. Nobody can register one, in any letter case.
const RESERVED_PREFIXES = ['guest_', 'cpu_'];
function isReservedUsername(username) {
  const lower = String(username).toLowerCase();
  return RESERVED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Creates a guest and returns its row. Retries if the random name is already taken.
function createGuest(db, newId) {
  const expiresAt = nowSeconds() + GUEST_LIFETIME_SECONDS;
  const insert = db.prepare(`
    INSERT INTO users (id, username, password_hash, role, expires_at) VALUES (?, ?, '!', 'guest', ?)
  `);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const username = `guest_${crypto.randomBytes(3).toString('hex')}`;
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) continue;
    const id = newId();
    insert.run(id, username, expiresAt);
    return db.prepare('SELECT id, username, role, expires_at FROM users WHERE id = ?').get(id);
  }
  throw new Error('Could not pick a free guest name');
}

// Takes expired guests out of their unfinished games and removes expired guests that never played.
// leaveSession(userId) is the same transaction "Leave game" uses; it handles one game per call.
function cleanupExpiredGuests({ db, leaveSession, io }) {
  const now = nowSeconds();
  const stuck = db.prepare(`
    SELECT DISTINCT u.id, u.username FROM users u
    JOIN session_players sp ON sp.user_id = u.id
    JOIN game_sessions gs ON gs.id = sp.session_id
    WHERE u.role = 'guest' AND u.expires_at <= ? AND gs.status != 'finished' AND sp.left_at IS NULL
  `).all(now);

  let gamesLeft = 0;
  for (const guest of stuck) {
    for (let i = 0; i < 20; i += 1) {
      const result = leaveSession(guest.id);
      if (!result) break;
      gamesLeft += 1;
      // Tell the other player, after the write has committed (same events as "Leave game").
      const room = `session:${result.sessionId}`;
      if (!io) continue;
      if (result.ended) {
        io.to(room).emit('state-update', { event: 'session-ended' });
        io.in(room).socketsLeave(room);
      } else {
        io.to(room).emit('state-update', { event: 'player-left', username: guest.username });
      }
    }
  }

  // Season picks and predictions are only a try-out for guests: they go when the guest expires.
  const expiredGuests = "SELECT id FROM users WHERE role = 'guest' AND expires_at <= ?";
  db.prepare(`DELETE FROM season_match_points WHERE user_id IN (${expiredGuests})`).run(now);
  db.prepare(`DELETE FROM season_pick_versions WHERE user_id IN (${expiredGuests})`).run(now);
  db.prepare(`DELETE FROM predictions WHERE user_id IN (${expiredGuests})`).run(now);

  // A guest with no games has nothing worth keeping. Guests who played stay as rows,
  // so their name still shows in an opponent's game; their token no longer works.
  const removed = db.prepare(`
    DELETE FROM users WHERE role = 'guest' AND expires_at <= ?
      AND NOT EXISTS (SELECT 1 FROM session_players sp WHERE sp.user_id = users.id)
      AND NOT EXISTS (SELECT 1 FROM game_sessions gs WHERE gs.creator_id = users.id)
  `).run(now).changes;

  return { gamesLeft, removed };
}

// Runs the cleanup at startup and then every 10 minutes. unref(): it never keeps the process alive.
function startGuestCleanup(options) {
  const run = () => {
    try {
      const { gamesLeft, removed } = cleanupExpiredGuests(options);
      if (gamesLeft || removed) console.log(`[guests] Expired guests: left ${gamesLeft} game(s), removed ${removed} account(s)`);
    } catch (err) {
      console.error('[guests] Cleanup failed:', err.message);
    }
  };
  run();
  const timer = setInterval(run, CLEANUP_EVERY_MS);
  timer.unref();
  return timer;
}

module.exports = {
  GUEST_LIFETIME_SECONDS,
  isReservedUsername,
  createGuest,
  cleanupExpiredGuests,
  startGuestCleanup,
};
