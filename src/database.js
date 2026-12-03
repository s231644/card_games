import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { AppError } from './errors.js'
import { ratingDeltas } from './game/rating.js'

const schemas = `
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    login TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('human', 'local', 'openrouter')),
    model TEXT,
    created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS profile_owner ON profiles(owner, kind, created);
  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES users(id),
    mode TEXT NOT NULL CHECK(mode IN ('local', 'openrouter')),
    status TEXT NOT NULL CHECK(status IN ('active', 'finished', 'abandoned')),
    seats TEXT NOT NULL,
    state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    substitutes INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_active_match ON matches(owner) WHERE status = 'active';
  CREATE INDEX IF NOT EXISTS match_owner_status ON matches(owner, status, updated DESC);
  CREATE TABLE IF NOT EXISTS ratings (
    profile TEXT NOT NULL REFERENCES profiles(id),
    mode TEXT NOT NULL,
    value REAL NOT NULL,
    PRIMARY KEY(profile, mode)
  );
  CREATE TABLE IF NOT EXISTS results (
    match TEXT NOT NULL REFERENCES matches(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    seat INTEGER NOT NULL,
    score INTEGER NOT NULL,
    won INTEGER NOT NULL,
    delta REAL,
    PRIMARY KEY(match, seat)
  );
  CREATE INDEX IF NOT EXISTS results_by_profile ON results(profile, match);
`

const defaultBots = [
  { name: 'Вега', model: 'cautious' },
  { name: 'Орион', model: 'bold' },
  { name: 'Лира', model: 'balanced' },
]
const stale = () => new AppError(409, 'Стол обновился. Попробуйте ещё раз.', 'stale_game')

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path)
    this.db.exec(schemas)
  }

  transaction(write) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  userByLogin(login) {
    return this.db.prepare('SELECT * FROM users WHERE login = ?').get(login)
  }

  addUser(name, login, password) {
    return this.transaction(() => {
      if (this.userByLogin(login)) throw new AppError(409, 'Это имя уже занято.')
      const id = randomUUID()
      this.db.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run(id, name, login, password)
      this.addProfile(id, name, 'human', null)
      for (const bot of defaultBots) this.addProfile(id, bot.name, 'local', bot.model)
      return { id, name }
    })
  }

  addSession(hash, owner, expires) {
    this.db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash, owner, expires)
  }

  sessionUser(hash) {
    return this.db.prepare(`
      SELECT users.id, users.name, sessions.expires FROM sessions
      JOIN users ON users.id = sessions.owner WHERE hash = ? AND expires > ?
    `).get(hash, Date.now())
  }

  deleteSession(hash) {
    this.db.prepare('DELETE FROM sessions WHERE hash = ?').run(hash)
  }

  addProfile(owner, name, kind, model) {
    const id = randomUUID()
    this.db.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?, ?)').run(id, owner, name, kind, model, Date.now())
    return { id, name, kind, model }
  }

  profiles(owner) {
    const profiles = this.db.prepare(`
      SELECT id, name, kind, model FROM profiles WHERE owner = ?
      ORDER BY created, rowid
    `).all(owner)
    const stats = this.db.prepare(`
      SELECT p.id, m.mode, count(*) as games, sum(r.won) as wins,
        sum(r.delta IS NOT NULL) as rated
      FROM results r JOIN profiles p ON p.id = r.profile JOIN matches m ON m.id = r.match
      WHERE p.owner = ? GROUP BY p.id, m.mode
    `).all(owner)
    const data = new Map(profiles.map(p => [p.id, { ...p, stats: {} }]))
    for (const { id, mode, games, wins, rated } of stats) {
      data.get(id).stats[mode] = { games, wins, rated, rating: this.rating(id, mode) }
    }
    return [...data.values()]
  }

  rating(profile, mode) {
    return this.db.prepare('SELECT value FROM ratings WHERE profile = ? AND mode = ?').get(profile, mode)?.value ?? 1200
  }

  getMatch(owner, id) {
    const row = this.db.prepare('SELECT * FROM matches WHERE id = ? AND owner = ?').get(id, owner)
    if (!row) throw new AppError(404, 'Партия не найдена.')
    return { ...row, state: JSON.parse(row.state), seats: JSON.parse(row.seats) }
  }

  activeId(owner) {
    return this.db.prepare("SELECT id FROM matches WHERE owner = ? AND status = 'active'").get(owner)?.id ?? null
  }

  lastId(owner) {
    return this.db.prepare('SELECT id FROM matches WHERE owner = ? ORDER BY updated DESC, rowid DESC LIMIT 1').get(owner)?.id ?? null
  }

  addMatch(owner, mode, seats, state) {
    return this.transaction(() => {
      if (this.activeId(owner)) throw new AppError(409, 'За столом уже есть незавершённая партия.')
      const id = randomUUID()
      const now = Date.now()
      this.db.prepare(`
        INSERT INTO matches (id, owner, mode, status, seats, state, created, updated)
        VALUES (?, ?, ?, 'active', ?, ?, ?, ?)
      `).run(id, owner, mode, JSON.stringify(seats), JSON.stringify(state), now, now)
      return this.getMatch(owner, id)
    })
  }

  saveMatch(row, state, substitutes = row.substitutes, status = 'active') {
    return this.transaction(() => {
      const result = this.db.prepare(`
        UPDATE matches SET state = ?, status = ?, version = version + 1, substitutes = ?, updated = ?
        WHERE id = ? AND owner = ? AND status = 'active' AND version = ?
      `).run(JSON.stringify(state), status, substitutes, Date.now(), row.id, row.owner, row.version)
      if (!result.changes) throw stale()
      if (status === 'finished') this.finish(row, state.scores, substitutes === 0)
      return this.getMatch(row.owner, row.id)
    })
  }

  finish(row, scores, rated) {
    const ratings = row.seats.map(seat => this.rating(seat.id, row.mode))
    const deltas = rated ? ratingDeltas(scores, ratings) : scores.map(() => null)
    const best = Math.min(...scores)
    const insert = this.db.prepare('INSERT INTO results VALUES (?, ?, ?, ?, ?, ?)')
    const update = this.db.prepare(`
      INSERT INTO ratings VALUES (?, ?, ?)
      ON CONFLICT(profile, mode) DO UPDATE SET value = excluded.value
    `)
    for (const [seat, player] of row.seats.entries()) {
      const delta = deltas[seat]
      insert.run(row.id, player.id, seat, scores[seat], Number(scores[seat] === best), delta)
      if (rated) update.run(player.id, row.mode, ratings[seat] + delta)
    }
  }

  results(id) {
    return this.db.prepare('SELECT seat, score, won, delta FROM results WHERE match = ? ORDER BY seat').all(id)
  }

  history(owner, profile, offset) {
    const rows = this.db.prepare(`
      SELECT id, status, mode, substitutes, seats, created, updated,
        json_extract(state, '$.scores') AS scores,
        json_array_length(state, '$.rounds') AS rounds
      FROM matches m WHERE owner = ? AND status <> 'active'
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(m.seats) WHERE json_extract(value, '$.id') = ?))
      ORDER BY updated DESC, id LIMIT 21 OFFSET ?
    `).all(owner, profile, profile, offset)
    return {
      more: rows.length > 20,
      matches: rows.slice(0, 20).map(row => ({
        ...row, seats: JSON.parse(row.seats), scores: JSON.parse(row.scores),
        results: this.results(row.id),
      })),
    }
  }
}
