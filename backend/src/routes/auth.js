const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const db = require('../db/database');
const { signToken } = require('../middleware/auth');
const { isConfiguredAdmin } = require('../services/adminBootstrap');
const { createRateLimiter, clientIp } = require('../middleware/rateLimit');
const { GUEST_LIFETIME_SECONDS, createGuest, isReservedUsername } = require('../services/guests');

const router = express.Router();

// Rate limits slow down password guessing and mass sign-ups.
// Only failed logins count, so a player who logs in normally is never held up.
// The per-account limit is keyed on IP *and* username: someone elsewhere can't lock
// you out of your account by typing wrong passwords for it.
const FIFTEEN_MIN = 15 * 60 * 1000;
const failed = (status) => status !== 200;
const loginUsername = (req) => (typeof req.body?.username === 'string' ? req.body.username.slice(0, 64).toLowerCase() : '');

const loginPerIp = createRateLimiter({
  windowMs: FIFTEEN_MIN, max: 50, key: clientIp, countWhen: failed,
  message: 'Too many failed logins from your network.',
});
const loginPerAccount = createRateLimiter({
  windowMs: FIFTEEN_MIN, max: 10, key: (req) => `${clientIp(req)}|${loginUsername(req)}`, countWhen: failed,
  message: 'Too many failed logins for this account.',
});
// Only accounts actually created count, so typos and taken names don't use up the limit.
const registerPerIp = createRateLimiter({
  windowMs: 60 * 60 * 1000, max: 20, key: clientIp, countWhen: (status) => status === 200,
  message: 'Too many new accounts from your network.',
});

// Guest accounts: fewer than sign-ups, since each one is a click with nothing to fill in.
const guestPerIp = createRateLimiter({
  windowMs: 60 * 60 * 1000, max: 10, key: clientIp, countWhen: (status) => status === 200,
  message: 'Too many guest accounts from your network.',
});

const USERNAME_RE = /^[A-Za-z0-9_]{3,24}$/;
const MAX_PASSWORD_BYTES = 72; // bcrypt ignores bytes beyond 72

function onlyFields(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  return Object.keys(body).every((k) => allowed.includes(k));
}

// POST /api/auth/register
router.post('/register', registerPerIp, async (req, res) => {
  try {
    if (!onlyFields(req.body, ['username', 'password'])) return res.status(400).json({ error: 'Unexpected fields in request' });
    const { username, password } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string') return res.status(400).json({ error: 'Username and password required' });
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-24 letters, numbers or underscores' });
    if (isReservedUsername(username)) return res.status(400).json({ error: 'Usernames starting with guest_ or cpu_ are reserved. Pick another.' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) return res.status(400).json({ error: 'Password is too long' });

    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) return res.status(409).json({ error: 'Username already taken' });

    const hash = await bcrypt.hash(password, 10);
    const id = uuidv4();
    // The role comes from the server's ADMIN_USERNAMES env var, never from the request.
    const role = isConfiguredAdmin(username) ? 'admin' : 'player';
    db.prepare(`
      INSERT INTO users (id, username, password_hash, role, credits, points, wins, losses, draws, matches_played)
      VALUES (?, ?, ?, ?, 100, 0, 0, 0, 0, 0)
    `).run(id, username, hash, role);

    const user = db.prepare('SELECT id, username, role, credits, points, wins, losses, draws, matches_played FROM users WHERE id = ?').get(id);
    const token = signToken({ id: user.id, username: user.username });
    res.json({ token, user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/login
router.post('/login', loginPerIp, loginPerAccount, async (req, res) => {
  try {
    if (!onlyFields(req.body, ['username', 'password'])) return res.status(400).json({ error: 'Unexpected fields in request' });
    const { username, password } = req.body;
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    if (username.length > 64 || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    // Computer opponents and guests have no usable password and can never log in with one.
    if (!user || user.role === 'bot' || user.role === 'guest') return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const { password_hash, ...safeUser } = user;
    const token = signToken({ id: user.id, username: user.username });
    res.json({ token, user: safeUser });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/auth/guest - a temporary account with a random name, no password, gone after 24 hours.
router.post('/guest', guestPerIp, (req, res) => {
  try {
    if (!onlyFields(req.body ?? {}, [])) return res.status(400).json({ error: 'Unexpected fields in request' });
    const user = createGuest(db, uuidv4);
    const token = signToken({ id: user.id, username: user.username }, GUEST_LIFETIME_SECONDS);
    res.json({ token, user });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/auth/me
router.get('/me', require('../middleware/auth').authMiddleware, (req, res) => {
  const user = db.prepare('SELECT id, username, role, expires_at, credits, points, wins, losses, draws, matches_played FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user });
});

module.exports = router;
