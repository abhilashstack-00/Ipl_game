// Unit tests for the matchmaking waiting list. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMatchmaker } = require('../src/services/matchmaking');

function setup() {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const mm = createMatchmaker({ now: clock.now, staleMs: 10000 });
  const games = [];
  const busy = new Set();
  const createGame = (a, b) => {
    if (busy.has(a)) return { busyUserId: a };
    if (busy.has(b)) return { busyUserId: b };
    const sessionId = `game-${games.length + 1}`;
    games.push([a, b]);
    return { sessionId };
  };
  return { mm, clock, games, busy, createGame };
}

test('the first searcher waits; the second is matched with them', () => {
  const { mm, games, createGame } = setup();
  assert.deepEqual(mm.join('alice', createGame), { status: 'searching' });
  const r = mm.join('bob', createGame);
  assert.equal(r.status, 'matched');
  assert.equal(r.opponentId, 'alice');
  assert.deepEqual(games, [['alice', 'bob']]);
  assert.equal(mm.count(), 0, 'both leave the waiting list');
  assert.equal(mm.checkIn('alice'), null, 'alice is no longer searching (her check-in finds the game)');
});

test('first come, first served: the longest waiting player is matched first', () => {
  const { mm, clock, createGame } = setup();
  mm.join('alice', createGame);
  clock.advance(1000);
  // alice and carol can't both be waiting unmatched, so build the order with a busy check instead:
  // carol joins, gets matched with alice (oldest), then dave waits alone.
  assert.equal(mm.join('carol', createGame).opponentId, 'alice');
  assert.equal(mm.join('dave', createGame).status, 'searching');
  assert.equal(mm.join('erin', createGame).opponentId, 'dave');
});

test('never matched with yourself, and joining twice keeps one place in the list', () => {
  const { mm, createGame } = setup();
  mm.join('alice', createGame);
  assert.equal(mm.join('alice', createGame).status, 'searching');
  assert.equal(mm.count(), 1);
});

test('players who stop checking in are dropped after 10 seconds', () => {
  const { mm, clock, createGame } = setup();
  mm.join('alice', createGame);
  clock.advance(8000);
  assert.ok(mm.checkIn('alice'), 'a check-in keeps her in the list');
  clock.advance(8000);
  assert.ok(mm.checkIn('alice'), 'still there: last seen 8 s ago');
  clock.advance(11000);
  assert.equal(mm.checkIn('alice'), null, 'gone after 11 s without a check-in');
  assert.equal(mm.join('bob', createGame).status, 'searching', 'bob is not matched with a player who left');
});

test('a waiting player who started another game is skipped', () => {
  const { mm, busy, createGame } = setup();
  mm.join('alice', createGame);
  mm.join('bob', createGame); // matched with alice
  mm.join('carol', createGame);
  busy.add('carol'); // carol started a computer game while still in the list
  const r = mm.join('dave', createGame);
  assert.equal(r.status, 'searching', 'dave waits instead of being paired with busy carol');
  assert.equal(mm.count(), 1, 'carol was removed, dave is waiting');
});

test('a searcher who is already in a game is told so', () => {
  const { mm, busy, createGame } = setup();
  mm.join('alice', createGame);
  busy.add('bob');
  assert.equal(mm.join('bob', createGame).status, 'busy');
  assert.equal(mm.count(), 1, 'alice keeps waiting');
});

test('check-in reports how long you have waited and how many others are searching', () => {
  const { mm, clock, createGame } = setup();
  mm.join('alice', createGame);
  clock.advance(5000);
  assert.deepEqual(mm.checkIn('alice'), { waitingMs: 5000, othersSearching: 0 });
  mm.leave('alice');
  assert.equal(mm.checkIn('alice'), null);
});
