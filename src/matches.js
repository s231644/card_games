import { AppError } from './errors.js'
import { BlackLady } from './game/black-lady.js'
import { chooseCards } from './game/bot.js'

export class Matches {
  constructor(store, provider) {
    this.store = store
    this.provider = provider
    this.pending = new Set()
    this.jobs = new Map()
  }

  start(owner, body, key) {
    const { mode, opponents } = body
    const profiles = this.store.profiles(owner)
    const human = profiles.find(profile => profile.kind === 'human')
    const available = profiles.filter(profile => profile.kind === mode)
    if (!['local', 'openrouter'].includes(mode)) throw new AppError(400, 'Выберите режим игры.')
    if (mode === 'openrouter' && !key) throw new AppError(409, 'Подключите ключ OpenRouter.', 'no_key')
    if (!Array.isArray(opponents) || opponents.length !== 3 || new Set(opponents).size !== 3) {
      throw new AppError(400, 'Выберите трёх разных соперников.')
    }
    const players = [human, ...opponents.map(id => available.find(profile => profile.id === id))]
    if (players.some(player => !player)) throw new AppError(400, 'Выберите профили для этого режима.')
    const seats = players.map(({ id, name, kind, model }) => ({ id, name, kind, model }))
    return this.view(this.store.addMatch(owner, mode, seats, BlackLady.start().state))
  }

  view(row) {
    return {
      id: row.id, mode: row.mode, status: row.status, version: row.version, seats: row.seats,
      substitutes: row.substitutes, updated: row.updated,
      ...new BlackLady(row.state).observe(0),
      results: this.store.results(row.id),
    }
  }

  active(owner, id, version) {
    const row = this.store.getMatch(owner, id)
    if (row.version !== version || row.status !== 'active') {
      throw new AppError(409, 'Стол обновился. Попробуйте ещё раз.', 'stale_game')
    }
    return row
  }

  save(row, engine, substitute = false) {
    const status = engine.state.phase === 'finished' ? 'finished' : 'active'
    return this.view(this.store.saveMatch(row, engine.state, row.substitutes + Number(substitute), status))
  }

  play(row, cards) {
    const engine = new BlackLady(row.state)
    engine.act(0, cards)
    return this.save(row, engine)
  }

  continue(row) {
    const engine = new BlackLady(row.state)
    engine.continue()
    return this.save(row, engine)
  }

  requestAdvance(owner, id, { version, poll, fallback }, key) {
    const row = this.store.getMatch(owner, id)
    const job = this.jobs.get(owner)
    const same = job?.id === id && job.version === version
    if (same && job.pending) return { pending: true }
    if (poll === true) {
      if (row.version > version) return this.view(row)
      if (same && job.error) throw job.error
      throw new AppError(409, 'Ожидание хода прервалось. Повторите ход.', 'interrupted_move')
    }
    if (row.status !== 'active' || row.version !== version) {
      throw new AppError(409, 'Стол обновился. Попробуйте ещё раз.', 'stale_game')
    }
    if (row.mode === 'local' || fallback === true) return this.advance(row, key, fallback === true)

    const next = { id, version, pending: true }
    this.jobs.set(owner, next)
    void this.advance(row, key, false).then(
      () => { if (this.jobs.get(owner) === next) this.jobs.delete(owner) },
      error => {
        next.pending = false
        next.error = error instanceof AppError ? error : new AppError(500, 'Сервер не смог сохранить ход. Повторите попытку.')
        const expiry = setTimeout(() => {
          if (this.jobs.get(owner) === next) this.jobs.delete(owner)
        }, 120_000)
        expiry.unref()
      },
    )
    return { pending: true }
  }

  async advance(row, key, fallback) {
    const engine = new BlackLady(row.state)
    const actor = engine.nextActor()
    if (actor === null || actor === 0) throw new AppError(422, 'Сейчас соперникам не нужно делать ход.')
    if (this.pending.has(row.id)) throw new AppError(409, 'Соперник уже выбирает карты.', 'pending_move')

    const player = row.seats[actor]
    const position = engine.observe(actor)
    const forced = position.phase === 'play' && position.legal.length === 1
    const live = player.kind === 'openrouter' && !fallback && !forced
    if (live && !key) throw new AppError(409, 'Подключите ключ OpenRouter, чтобы продолжить.', 'no_key')
    this.pending.add(row.id)
    try {
      const cards = live
        ? await this.provider.choose(key, player.model, actor, position)
        : forced ? position.legal : chooseCards(position, player.model)
      try {
        engine.act(actor, cards)
      } catch (error) {
        if (!live || error.code !== 'illegal_action') throw error
        throw new AppError(424, 'Модель выбрала недопустимый ход.', 'provider_error')
      }
      return this.save(row, engine, player.kind === 'openrouter' && fallback && !forced)
    } finally {
      this.pending.delete(row.id)
    }
  }

  abandon(row) {
    this.store.saveMatch(row, row.state, row.substitutes, 'abandoned')
  }

  detail(row) {
    if (row.status === 'active') throw new AppError(409, 'Партия ещё идёт.')
    const { scores, rounds } = new BlackLady(row.state).observe(0)
    return {
      id: row.id, seats: row.seats, mode: row.mode, status: row.status, updated: row.updated,
      substitutes: row.substitutes, scores, rounds,
      results: this.store.results(row.id),
    }
  }
}
