// How the computer opponent decides. Pure functions: no database, no clock.
// `rng` is a function returning a number in [0, 1), so tests can make the choices predictable.
//
// The computer only ever sees what a human opponent would: the team on the block, the bids
// everyone can see, its own credits and squad, and how many teams are left. It never looks
// at match results.

const DIFFICULTIES = ['easy', 'normal', 'hard'];

// value  = base price x aggression x (strong-team boost) x random noise
// Easy bids around base price and often sits a team out; Hard rates strong teams higher
// and is happy to spend its whole budget.
const PROFILES = {
  easy:   { aggression: 0.9,  noise: 0.25, sitOutChance: 0.35, strongBoost: 0 },
  normal: { aggression: 1.15, noise: 0.15, sitOutChance: 0.1,  strongBoost: 0.5 },
  hard:   { aggression: 1.35, noise: 0.1,  sitOutChance: 0,    strongBoost: 1 },
};

const AVERAGE_BASE_PRICE = 15;

function profileFor(difficulty) {
  return PROFILES[difficulty] || PROFILES.normal;
}

/**
 * The most the computer is willing to pay for the team on the block, or null to sit it out.
 * Decided once when the team comes up and kept secret; the visible bids stay below it.
 * @param {object} p
 * @param {number} p.basePrice   base price of the team on the block
 * @param {number} p.credits     the computer's credits
 * @param {number} p.openSlots   empty places left in its squad
 * @param {number} p.teamsLeft   unsold teams still to come up, including this one
 */
function decideBid({ basePrice, credits, openSlots, teamsLeft, difficulty, rng = Math.random }) {
  if (openSlots <= 0) return null;
  // Always keep 1 credit for every other empty slot, so it can never spend itself into a corner.
  const maxBid = credits - (openSlots - 1);
  if (maxBid < 1) return null;

  const profile = profileFor(difficulty);
  // When there are no more teams than empty slots, every remaining team is needed.
  const mustBuy = teamsLeft <= openSlots;
  if (!mustBuy && rng() < profile.sitOutChance) return null;

  const strength = Math.pow(basePrice / AVERAGE_BASE_PRICE, profile.strongBoost);
  const noise = 1 + profile.noise * (2 * rng() - 1);
  const value = basePrice * profile.aggression * strength * noise;

  const bid = Math.round(Math.min(value, maxBid));
  return Math.max(1, bid);
}

/**
 * The computer's opening bid when a team comes up: low (about 60% of base price), never above
 * what it's willing to pay. null if it isn't interested.
 */
function openingBid({ basePrice, maxBid }) {
  if (maxBid == null) return null;
  return Math.max(1, Math.min(maxBid, Math.ceil(basePrice * 0.6)));
}

/**
 * The computer's answer when it has been outbid: a small raise, or null to drop out once the
 * price reaches what it's willing to pay. Hard raises by 1 to squeeze you; the others by 1-3.
 */
function counterBid({ highBid, maxBid, difficulty, rng = Math.random }) {
  if (maxBid == null || highBid >= maxBid) return null;
  const step = difficulty === 'hard' ? 1 : 1 + Math.floor(rng() * 3);
  return Math.min(maxBid, highBid + step);
}

/** The free home team. Hard takes the best left, Normal one of the best three, Easy any. */
function pickHomeTeam({ available, difficulty, rng = Math.random }) {
  if (!available.length) return null;
  const byStrength = [...available].sort((a, b) => b.basePrice - a.basePrice);
  if (difficulty === 'hard') return byStrength[0].id;
  const pool = difficulty === 'easy' ? byStrength : byStrength.slice(0, 3);
  return pool[Math.floor(rng() * pool.length)].id;
}

/**
 * When the computer owns both teams in a match it picks the side it plays, the same way a
 * player must. It picks the stronger team (Easy picks at random). It never looks at the result,
 * so picking late can't be used to cheat.
 */
function pickSide({ team1, team2, difficulty, rng = Math.random }) {
  if (difficulty === 'easy') return rng() < 0.5 ? team1.id : team2.id;
  if (team1.basePrice === team2.basePrice) return team1.id;
  return team1.basePrice > team2.basePrice ? team1.id : team2.id;
}

module.exports = { DIFFICULTIES, decideBid, openingBid, counterBid, pickHomeTeam, pickSide };
