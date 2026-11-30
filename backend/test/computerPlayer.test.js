// Unit tests for the computer opponent's decisions. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideBid, openingBid, counterBid, pickHomeTeam, pickSide, DIFFICULTIES } = require('../src/services/computerPlayer');
const { IPL_TEAMS } = require('../src/db/iplData');

// A seeded random number generator, so every run makes the same "random" choices.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const team = (id) => IPL_TEAMS.find((t) => t.id === id);

test('bids are whole numbers and never exceed what it can afford', () => {
  for (const difficulty of DIFFICULTIES) {
    const rng = seeded(7);
    for (let i = 0; i < 2000; i++) {
      const credits = Math.floor(rng() * 101);
      const openSlots = 1 + Math.floor(rng() * 4);
      const basePrice = 11 + Math.floor(rng() * 8);
      const bid = decideBid({ basePrice, credits, openSlots, teamsLeft: 8, difficulty, rng });
      if (bid === null) continue;
      assert.ok(Number.isInteger(bid) && bid >= 1, `bid ${bid} is a positive whole number`);
      assert.ok(bid <= credits - (openSlots - 1), `bid ${bid} keeps 1 credit per other empty slot (credits ${credits}, slots ${openSlots})`);
    }
  }
});

test('never bids with a full squad or no spare credits', () => {
  assert.equal(decideBid({ basePrice: 18, credits: 100, openSlots: 0, teamsLeft: 5, difficulty: 'hard' }), null);
  assert.equal(decideBid({ basePrice: 18, credits: 2, openSlots: 3, teamsLeft: 5, difficulty: 'hard' }), null);
});

test('always bids when every remaining team is needed', () => {
  const rng = () => 0; // would sit out on Easy if it could
  assert.ok(decideBid({ basePrice: 11, credits: 10, openSlots: 3, teamsLeft: 3, difficulty: 'easy', rng }) >= 1);
});

test('harder levels bid more, and Hard values strong teams higher', () => {
  const avg = (difficulty, basePrice) => {
    const rng = seeded(42);
    let sum = 0; let n = 0;
    for (let i = 0; i < 3000; i++) {
      const bid = decideBid({ basePrice, credits: 100, openSlots: 4, teamsLeft: 8, difficulty, rng });
      if (bid !== null) { sum += bid; n++; }
    }
    return sum / n;
  };
  assert.ok(avg('easy', 15) < avg('normal', 15));
  assert.ok(avg('normal', 15) < avg('hard', 15));
  const hardPremium = avg('hard', 18) / avg('hard', 11);
  const easyPremium = avg('easy', 18) / avg('easy', 11);
  assert.ok(hardPremium > easyPremium, 'Hard pays proportionally more for strong teams');
});

test('a whole auction on Hard stays within budget', () => {
  const rng = seeded(3);
  let credits = 100;
  let openSlots = 4; // home team already owned
  const lots = IPL_TEAMS.slice(1);
  lots.forEach((t, i) => {
    const bid = decideBid({ basePrice: t.basePrice, credits, openSlots, teamsLeft: lots.length - i, difficulty: 'hard', rng });
    if (bid !== null && openSlots > 0) { credits -= bid; openSlots -= 1; }
  });
  assert.ok(credits >= 0, `credits left ${credits}`);
});

test('opening bid is low and never above what it will pay', () => {
  assert.equal(openingBid({ basePrice: 18, maxBid: 30 }), 11);
  assert.equal(openingBid({ basePrice: 18, maxBid: 6 }), 6);
  assert.equal(openingBid({ basePrice: 11, maxBid: null }), null);
});

test('counter bids raise a little and stop at what it will pay', () => {
  for (const difficulty of DIFFICULTIES) {
    const rng = seeded(9);
    for (let high = 1; high < 40; high++) {
      const bid = counterBid({ highBid: high, maxBid: 25, difficulty, rng });
      if (high >= 25) assert.equal(bid, null, `drops out at ${high}`);
      else {
        assert.ok(bid > high && bid <= 25, `raises ${high} to ${bid}`);
        assert.ok(bid - high <= 3);
      }
    }
  }
  assert.equal(counterBid({ highBid: 10, maxBid: 20, difficulty: 'hard' }), 11, 'Hard raises by exactly 1');
  assert.equal(counterBid({ highBid: 10, maxBid: null, difficulty: 'hard' }), null);
});

test('home team: Hard takes the strongest, others pick from the list given', () => {
  const available = ['rcb', 'lsg', 'csk', 'gt'].map(team);
  assert.equal(pickHomeTeam({ available, difficulty: 'hard' }), 'csk');
  const normal = pickHomeTeam({ available, difficulty: 'normal', rng: seeded(1) });
  assert.ok(['csk', 'rcb', 'gt'].includes(normal), 'Normal picks one of the best three');
  assert.ok(available.some((t) => t.id === pickHomeTeam({ available, difficulty: 'easy', rng: seeded(2) })));
  assert.equal(pickHomeTeam({ available: [], difficulty: 'hard' }), null);
});

test('side choice: the stronger team, or random on Easy', () => {
  assert.equal(pickSide({ team1: team('lsg'), team2: team('mi'), difficulty: 'normal' }), 'mi');
  assert.equal(pickSide({ team1: team('csk'), team2: team('mi'), difficulty: 'hard' }), 'csk');
  assert.equal(pickSide({ team1: team('lsg'), team2: team('mi'), difficulty: 'easy', rng: () => 0.1 }), 'lsg');
});
