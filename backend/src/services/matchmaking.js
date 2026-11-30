// Matchmaking: pairs players who press "Find an opponent".
//
// The waiting list lives in memory, not in the database: entries only last seconds, a restart
// simply empties it (searching screens re-join on their next check-in), and keeping it out of the
// database means no constant writes to the Turso backup.
//
// First come, first served: a new searcher is paired with whoever has waited longest.
// Only people who are really there get matched: a searching browser checks in every 2 seconds,
// and anyone not seen for STALE_MS is dropped.
//
// Creating the game is passed in (createGame), so this module has no database code and can be
// unit tested on its own with a fake clock.

const STALE_MS = 10000;

function createMatchmaker({ now = () => Date.now(), staleMs = STALE_MS } = {}) {
  const waiting = new Map(); // userId -> { joinedAt, lastSeen }; Map keeps insertion order

  function sweep() {
    const t = now();
    for (const [userId, entry] of waiting) {
      if (t - entry.lastSeen > staleMs) waiting.delete(userId);
    }
  }

  /**
   * Start (or keep) searching.
   * createGame(waitingUserId, newUserId) creates the game in one transaction and returns
   * { sessionId }, or { busyUserId } if one of the two is already in a game.
   * Returns { status: 'searching' } or { status: 'matched', sessionId, opponentId }.
   */
  function join(userId, createGame) {
    sweep();
    const t = now();
    const mine = waiting.get(userId);
    if (mine) {
      mine.lastSeen = t;
    }
    // Oldest first. Skip anyone already in a game (e.g. they started a computer game meanwhile).
    for (const [otherId] of waiting) {
      if (otherId === userId) continue;
      const result = createGame(otherId, userId);
      if (result?.busyUserId === otherId) { waiting.delete(otherId); continue; }
      if (result?.busyUserId) return { status: 'busy' }; // the searcher is the one already playing
      waiting.delete(otherId);
      waiting.delete(userId);
      return { status: 'matched', sessionId: result.sessionId, opponentId: otherId };
    }
    if (!mine) waiting.set(userId, { joinedAt: t, lastSeen: t });
    return { status: 'searching' };
  }

  // The 2-second check-in. Returns null if this user isn't searching.
  function checkIn(userId) {
    sweep();
    const entry = waiting.get(userId);
    if (!entry) return null;
    entry.lastSeen = now();
    return { waitingMs: now() - entry.joinedAt, othersSearching: waiting.size - 1 };
  }

  function leave(userId) {
    waiting.delete(userId);
  }

  function count() {
    sweep();
    return waiting.size;
  }

  return { join, checkIn, leave, count };
}

module.exports = { createMatchmaker, STALE_MS };
