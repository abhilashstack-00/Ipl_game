require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');

const authRoutes = require('./routes/auth');
const gameRoutes = require('./routes/game');
const seasonRoutes = require('./routes/season');

const app = express();
const server = http.createServer(app);

const db = require('./db/database');
const { verifyTokenAndLoadUser } = require('./middleware/auth');
const { promoteConfiguredAdmins } = require('./services/adminBootstrap');
const { startGuestCleanup } = require('./services/guests');

// Re-apply admins listed in ADMIN_USERNAMES (needed on hosts where the DB can be wiped).
promoteConfiguredAdmins(db);

const DEFAULT_ORIGINS = [
  'https://abhilashstack-00.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];
const allowedOrigins = new Set([
  ...DEFAULT_ORIGINS,
  ...(process.env.FRONTEND_URLS || '').split(',').map(u => u.trim()).filter(Boolean),
]);

const corsOptions = {
  origin: function(origin, callback) {
    // Requests without an Origin header (curl, server-to-server) carry no browser credentials;
    // every API route still requires a valid JWT.
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(null, false);
  },
  methods: ['GET', 'POST'],
  // Auth uses a Bearer header, not cookies, so credentialed CORS is unnecessary.
  credentials: false,
  // The site (GitHub Pages) and the API (Render) are on different domains, and the Authorization
  // header makes the browser ask permission (an OPTIONS "preflight") before each request. Let it
  // remember the answer for 2 hours (Chrome's maximum) instead of asking again every time, which
  // halves the lobby's requests. This only skips the repeat question: the origin check above and
  // the JWT check on every route still run on every request.
  maxAge: 7200,
};

const io = new Server(server, {
  cors: corsOptions,
});

// Rate limits are per client IP. Behind a proxy (Render), req.socket is the proxy, so Express
// must read the client IP from X-Forwarded-For. Trust exactly as many proxy hops as there are:
// too few and every player shares one IP (and one limit); too many and a client can fake its IP.
// Render sets RENDER=true; elsewhere no proxy is assumed. TRUST_PROXY_HOPS overrides both.
const hopsRaw = (process.env.TRUST_PROXY_HOPS || '').trim();
const trustProxyHops = /^\d+$/.test(hopsRaw) ? Number(hopsRaw) : (process.env.RENDER === 'true' ? 1 : 0);
app.set('trust proxy', trustProxyHops);

// Logs requests slower than SLOW_REQUEST_MS (default 500 ms), so the hosting logs show whether
// the database is fast enough. Only the method, the path with ids removed, the status and the
// time are logged: no bodies, tokens, usernames or ids.
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) > 0 ? Number(process.env.SLOW_REQUEST_MS) : 500;
app.use((req, res, next) => {
  const started = process.hrtime.bigint();
  const before = { ...db.stats };
  res.on('finish', () => {
    const ms = Number((process.hrtime.bigint() - started) / 1000000n);
    if (ms < SLOW_REQUEST_MS) return;
    // originalUrl keeps the full path (routers shorten req.path); drop the query string and ids.
    const route = (req.originalUrl || req.url).split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id');
    const calls = db.stats.calls - before.calls;
    const dbMs = Math.round(db.stats.ms - before.ms);
    const pending = db.backup ? `, ${db.backup.status().pending} writes waiting for Turso` : '';
    console.warn(`[slow] ${req.method} ${route} ${res.statusCode} ${ms} ms (db: ${calls} calls, ${dbMs} ms${pending})`);
  });
  next();
});

// Middleware
app.use(cors(corsOptions));
app.use(express.json());

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/game', gameRoutes);
app.use('/api/season', seasonRoutes);

// Health check
app.get('/api/health', (req, res) => res.json({ status: 'ok', timestamp: new Date().toISOString() }));

// Socket.io - Real-time game updates
// Clients may only (1) authenticate and (2) ask to subscribe to their own session's room.
// All game events are emitted by the server from route handlers after the DB write commits.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

io.use((socket, next) => {
  const user = verifyTokenAndLoadUser(socket.handshake.auth?.token);
  if (!user) return next(new Error('unauthorized'));
  socket.data.user = { id: user.id, username: user.username };
  next();
});

io.on('connection', (socket) => {
  const { id: userId, username } = socket.data.user;
  console.log(`[Socket] Connected: ${socket.id} (${username})`);
  // A private channel for this account, joined by the server from the verified JWT (never on a
  // client's request). Used for messages meant for one player, like "match-found".
  socket.join(`user:${userId}`);

  socket.on('join-session', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const sessionId = payload?.sessionId;
    // Any userId/username in the payload is ignored; identity comes from the verified JWT.
    if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) {
      socket.emit('join-error', { error: 'Invalid session' });
      return reply({ ok: false, error: 'Invalid session' });
    }
    const member = db.prepare(`
      SELECT 1 FROM session_players sp JOIN game_sessions gs ON gs.id = sp.session_id
      WHERE sp.session_id = ? AND sp.user_id = ? AND gs.status != 'finished' AND sp.left_at IS NULL
    `).get(sessionId, userId);
    if (!member) {
      socket.emit('join-error', { error: 'Not a member of this session' });
      return reply({ ok: false, error: 'Not a member of this session' });
    }

    // One session room per socket.
    if (socket.data.sessionId && socket.data.sessionId !== sessionId) {
      socket.leave(`session:${socket.data.sessionId}`);
    }
    socket.join(`session:${sessionId}`);
    socket.data.sessionId = sessionId;
    console.log(`[Socket] ${username} joined session ${sessionId}`);
    socket.to(`session:${sessionId}`).emit('player-joined', { userId, username });
    reply({ ok: true });
  });

  socket.on('leave-session', () => {
    if (socket.data.sessionId) {
      socket.leave(`session:${socket.data.sessionId}`);
      socket.data.sessionId = null;
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.sessionId) {
      socket.to(`session:${socket.data.sessionId}`).emit('player-disconnected', { username });
    }
    console.log(`[Socket] Disconnected: ${socket.id}`);
  });
});

// Make io accessible to routes
app.set('io', io);

// Expired guest accounts leave their unfinished games (startup, then every 10 minutes).
startGuestCleanup({ db, leaveSession: gameRoutes.leaveSessionTx, io });

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════╗
║   IPL Strategy Game - Backend        ║
║   Server running on port ${PORT}        ║
║   http://localhost:${PORT}              ║
╚══════════════════════════════════════╝
  `);
});

// On a normal shutdown (Render sends SIGTERM before a restart or redeploy), stop taking requests
// and finish sending queued writes to Turso, so nothing played in the last moments is lost.
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received, shutting down`);
  server.close();
  if (db.backup) {
    const done = await db.backup.drain(20000);
    console.log(done ? '[backup] All writes sent to Turso' : `[backup] Gave up waiting: ${db.backup.status().pending} writes not sent`);
  }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
