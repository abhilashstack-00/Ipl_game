#!/usr/bin/env node
/**
 * Setup script — seeds two demo users for testing.
 * Run: node setup.js
 */
const path = require('path')
const fs = require('fs')

// Ensure data dir
const dataDir = path.join(__dirname, 'backend/data')
fs.mkdirSync(dataDir, { recursive: true })

const Database = require(path.join(__dirname, 'backend/node_modules/libsql'))
const bcrypt = require(path.join(__dirname, 'backend/node_modules/bcryptjs'))
const { v4: uuidv4 } = require(path.join(__dirname, 'backend/node_modules/uuid'))

// This script only edits the local database file. With Turso configured, the server uses the
// Turso database instead, so changes made here would not show up: use ADMIN_USERNAMES there.
require(path.join(__dirname, 'backend/node_modules/dotenv')).config({ path: path.join(__dirname, 'backend/.env') })
if ((process.env.TURSO_DATABASE_URL || '').trim()) {
  console.error('  ✗ backend/.env sets TURSO_DATABASE_URL, so the server uses Turso, not the local file this script edits.')
  console.error('    Remove the Turso settings from backend/.env to use setup.js, or use ADMIN_USERNAMES for admins.')
  process.exit(1)
}

const DB_PATH = path.join(dataDir, 'ipl_game.db')
const db = new Database(DB_PATH)

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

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
`)

// Roles live only in the database and are never accepted from the client.
const userCols = db.prepare('PRAGMA table_info(users)').all()
if (!userCols.some(c => c.name === 'role')) {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'")
}

// Usage: node setup.js --admin <username>     (promote)
//        node setup.js --revoke-admin <username>
const adminFlag = process.argv.indexOf('--admin')
const revokeFlag = process.argv.indexOf('--revoke-admin')
if (adminFlag !== -1 || revokeFlag !== -1) {
  const promote = adminFlag !== -1
  const target = process.argv[(promote ? adminFlag : revokeFlag) + 1]
  if (!target) {
    console.error('Usage: node setup.js --admin <username>')
    process.exit(1)
  }
  // Computer opponents (role 'bot') are never promoted or changed.
  const changed = db.prepare("UPDATE users SET role = ? WHERE username = ? AND role != 'bot'").run(promote ? 'admin' : 'player', target).changes
  console.log(changed ? `  ✓ ${target} is now ${promote ? 'an admin' : 'a player'}` : `  ✗ No user named "${target}"`)
  db.close()
  process.exit(changed ? 0 : 1)
}

const seedUsers = [
  { username: 'Player1', password: 'ipl2025' },
  { username: 'Player2', password: 'ipl2025' },
]

console.log('\n🏏 IPL Strategy Game — Setup\n')

for (const u of seedUsers) {
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(u.username)
  if (existing) {
    console.log(`  ✓ User "${u.username}" already exists`)
    continue
  }
  const hash = bcrypt.hashSync(u.password, 10)
  const id = uuidv4()
  db.prepare('INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)').run(id, u.username, hash)
  console.log(`  ✓ Created user: ${u.username} / ${u.password}`)
}

console.log(`
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Demo accounts ready!
  Username: Player1  Password: ipl2025
  Username: Player2  Password: ipl2025
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

  Next steps:
  1. cd ipl-game
  2. npm run install:all
  3. npm run dev
  4. Open http://localhost:5173

`)
db.close()
