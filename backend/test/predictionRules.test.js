// Unit tests for matchday predictions. Run with `npm test` in backend/.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/services/predictionRules');

const p = (matchId, date, teamId) => ({ matchId, date, teamId });
const win = (winner) => ({ winner });

test('predictions close when the match day starts (00:00 UTC)', () => {
  assert.ok(rules.isOpen({ date: '2027-04-02' }, '2027-04-01'));
  assert.ok(!rules.isOpen({ date: '2027-04-02' }, '2027-04-02'));
  assert.ok(!rules.isOpen({ date: '2027-04-02' }, '2027-04-03'));
  assert.ok(!rules.isOpen({}, '2027-04-01'));
});

test('+1 for a correct pick, nothing for a wrong one', () => {
  const r = rules.scorePredictions([p('a', '2027-04-01', 'csk'), p('b', '2027-04-02', 'mi')], new Map([['a', win('csk')], ['b', win('rcb')]]));
  assert.deepEqual([r.total, r.correct, r.wrong, r.streak], [1, 1, 1, 0]);
  assert.equal(r.perMatch.get('a').status, 'correct');
  assert.equal(r.perMatch.get('b').status, 'wrong');
});

test('every 5 correct in a row adds +2, and a wrong pick ends the streak', () => {
  const preds = [];
  const outcomes = new Map();
  for (let i = 1; i <= 11; i += 1) {
    const id = `m${String(i).padStart(2, '0')}`;
    preds.push(p(id, `2027-04-${String(i).padStart(2, '0')}`, 'csk'));
    outcomes.set(id, win(i === 6 ? 'mi' : 'csk')); // the 6th is wrong
  }
  const r = rules.scorePredictions(preds, outcomes);
  // 1-5 correct: 5 + 2 bonus. 6 wrong. 7-11 correct: 5 + 2 bonus.
  assert.equal(r.total, 14);
  assert.equal(r.perMatch.get('m05').points, 3);
  assert.equal(r.perMatch.get('m11').points, 3);
  assert.deepEqual([r.streak, r.best, r.correct, r.wrong], [5, 5, 10, 1]);
});

test('no result and pending matches leave the streak alone; order is by date, not arrival', () => {
  const preds = [
    p('e', '2027-04-05', 'csk'), p('a', '2027-04-01', 'csk'), p('c', '2027-04-03', 'csk'),
    p('b', '2027-04-02', 'csk'), p('d', '2027-04-04', 'csk'), p('f', '2027-04-06', 'csk'), p('g', '2027-04-07', 'csk'),
  ];
  const outcomes = new Map([['a', win('csk')], ['b', win('csk')], ['c', { isDraw: true }], ['d', win('csk')], ['e', win('csk')], ['g', win('csk')]]);
  const r = rules.scorePredictions(preds, outcomes);
  // a b d e g correct (c no result, f pending): the 5th in a row is g.
  assert.equal(r.perMatch.get('c').status, 'no-result');
  assert.equal(r.perMatch.get('f').status, 'pending');
  assert.equal(r.perMatch.get('g').points, 3);
  assert.equal(r.total, 7);
});

test('two matches on one day count in match id order', () => {
  const preds = [p('x2', '2027-04-04', 'mi'), p('x1', '2027-04-04', 'csk')];
  const r = rules.scorePredictions(preds, new Map([['x1', win('rr')], ['x2', win('mi')]]));
  assert.equal(r.perMatch.get('x1').status, 'wrong');
  assert.equal(r.perMatch.get('x2').streak, 1);
});
