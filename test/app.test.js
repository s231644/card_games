import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../src/server.js'
import { OpenRouter } from '../src/openrouter.js'

async function serve(options) {
  const server = createApp(options).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  let closing
  return { base, close: () => closing ??= new Promise(resolve => server.close(resolve)) }
}

function client(base, initialCookie = '') {
  let cookie = initialCookie
  async function request(path, body) {
    const headers = { Cookie: cookie }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const response = await fetch(base + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body),
    })
    if (response.headers.has('set-cookie')) {
      assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/)
      cookie = response.headers.get('set-cookie').split(';')[0]
    }
    return { status: response.status, data: await response.json() }
  }
  async function advance(path, body) {
    let result = await request(path, body)
    while (result.status === 202) {
      await new Promise(resolve => setTimeout(resolve, 2))
      result = await request(path, { version: body.version, poll: true })
    }
    return result
  }
  return {
    request, advance, cookie: () => cookie,
    async ok(path, body) {
      const { status, data } = await (path.endsWith('/advance') ? advance(path, body) : request(path, body))
      assert.ok(status < 400, JSON.stringify(data))
      return data
    },
  }
}

async function finish(client, game) {
  let transitions = 0
  while (game.status === 'active') {
    assert.ok(++transitions < 1000, 'A game has at most 16 rounds')
    const route = 'matches/' + game.id + '/'
    if (game.phase === 'round-end') game = await client.ok(route + 'continue', { version: game.version })
    else if (game.actor === 0) {
      const cards = game.legal.slice(0, game.phase === 'pass' ? 3 : 1)
      game = await client.ok(route + 'play', { version: game.version, cards })
    } else game = await client.ok(route + 'advance', { version: game.version })
  }
  return game
}

test('accounts, private tables, a full local match, history and persisted Elo', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'black-lady-test-'))
  const path = join(dir, 'game.sqlite')
  const app = await serve({ path })
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const alice = client(app.base)
  const name = { name: 'Алиса', password: 'test-pass-only' }
  assert.equal((await fetch(app.base + '/')).status, 200)
  assert.equal((await fetch(app.base + '/app.js')).status, 200)
  assert.equal((await fetch(app.base + '/icon.png')).status, 200)
  assert.equal((await alice.request('history')).status, 401)
  await alice.ok('register', name)
  const { profiles } = await alice.ok('session')
  assert.equal(profiles.length, 4)
  const opponents = profiles.filter(p => p.kind === 'local').map(p => p.id)
  const game = await alice.ok('matches', { mode: 'local', opponents })
  assert.equal(game.hand.length, 13)
  assert.equal('hands' in game, false)
  const route = 'matches/' + game.id + '/'

  const bob = client(app.base)
  await bob.ok('register', { ...name, name: 'Боб' })
  assert.equal((await bob.request(route + 'play', { version: game.version, cards: game.legal.slice(0, 3) })).status, 404)
  assert.equal((await bob.request('history?profile=' + profiles[0].id)).status, 404)
  assert.equal((await alice.request('matches', { mode: 'local', opponents })).status, 409)
  assert.equal((await alice.request(route + 'play', { version: game.version, cards: ['2C', '2C', '2C'] })).status, 422)
  assert.equal((await alice.ok('session')).game.version, game.version)

  const outcome = await finish(alice, game)
  assert.equal(outcome.status, 'finished')
  assert.ok(Math.max(...outcome.scores) >= 100)
  assert.equal(outcome.results.length, 4)
  assert.equal(Math.abs(outcome.results.reduce((sum, result) => sum + result.delta, 0)), 0)
  assert.equal((await alice.request(route + 'play', { version: outcome.version, cards: ['2C'] })).status, 409)
  assert.equal((await alice.ok('history?profile=' + opponents[0])).matches[0].id, game.id)
  assert.equal((await alice.ok('matches/' + game.id)).rounds.length, outcome.rounds.length)

  await app.close()
  const resumed = await serve({ path })
  t.after(resumed.close)
  const returning = client(resumed.base, alice.cookie())
  const snapshot = await returning.ok('session')
  assert.equal(snapshot.account.name, name.name)
  assert.equal(snapshot.game.id, game.id)
  assert.equal(snapshot.profiles[0].stats.local.games, 1)
  assert.equal(snapshot.profiles[0].stats.local.rating, 1200 + outcome.results[0].delta)
  assert.equal((await returning.ok('history')).matches.length, 1)
  await returning.ok('logout', {})
  assert.equal((await returning.ok('session')).account, null)
  assert.equal((await returning.request('login', { ...name, password: 'invalid-123' })).status, 401)
  await returning.ok('login', name)
  assert.equal((await returning.ok('session')).game.id, game.id)
})

test('OpenRouter routing, legal decisions, error recovery and an unrated substitution', async t => {
  const key = 'sk-or-integration-test'
  const seen = new Set()
  let illegal = true
  let calls = 0
  let release
  const waitForModel = new Promise(resolve => { release = resolve })
  const provider = new OpenRouter(async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + key)
    if (url.endsWith('/key')) return Response.json({ data: {} })
    assert.ok(url.endsWith('/chat/completions'))
    const body = JSON.parse(options.body)
    calls++
    seen.add(body.model)
    const position = JSON.parse(body.messages[1].content)
    assert.equal('hands' in position, false)
    assert.equal('dealt' in position, false)
    if (position.phase === 'pass') assert.deepEqual(position.received, [])
    assert.ok(position.legal.every(card => position.hand.includes(card)))
    const cards = position.legal.slice(0, position.phase === 'pass' ? 3 : 1)
    if (illegal) {
      await waitForModel
      return Response.json({ choices: [{ message: { content: '{"cards":["XX"]}' } }] })
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify({ cards }) } }] })
  })
  const app = await serve({ provider })
  t.after(app.close)
  const player = client(app.base)
  await player.ok('register', { name: 'Тестер', password: 'test-pass-only' })
  const profiles = []
  for (const slug of ['a', 'b', 'c']) profiles.push(await player.ok('profiles', { name: 'Бот ' + slug, model: 'test/' + slug }))
  const table = { mode: 'openrouter', opponents: profiles.map(p => p.id) }
  assert.equal((await player.request('matches', table)).data.code, 'no_key')
  assert.equal((await player.ok('openrouter/key', { key })).connected, true)
  const session = await player.ok('session')
  assert.doesNotMatch(JSON.stringify(session), new RegExp(key))
  let game = await player.ok('matches', table)
  const route = 'matches/' + game.id + '/'
  game = await player.ok(route + 'play', { version: game.version, cards: game.legal.slice(0, 3) })
  const move = { version: game.version }
  try {
    assert.equal((await player.request(route + 'advance', move)).status, 202)
    assert.equal((await player.request(route + 'advance', move)).status, 202)
    assert.equal((await player.request(route + 'advance', { ...move, poll: true })).status, 202)
    assert.equal(calls, 1)
  } finally {
    release()
  }
  const failure = await player.request(route + 'advance', { ...move, poll: true })
  assert.equal(failure.status, 424)
  assert.equal(failure.data.code, 'provider_error')
  assert.equal((await player.ok('session')).game.version, game.version)
  illegal = false
  game = await player.ok(route + 'advance', { version: game.version, fallback: true })
  assert.equal(game.substitutes, 1)
  game = await finish(player, game)
  assert.deepEqual([...seen].sort(), ['test/a', 'test/b', 'test/c'])
  assert.ok(game.results.every(result => result.delta === null))
  const human = (await player.ok('session')).profiles[0]
  assert.deepEqual(human.stats.openrouter, { games: 1, wins: Number(game.results[0].won), rated: 0, rating: 1200 })
  assert.equal((await player.ok('openrouter/key', { key: null })).connected, false)
})
