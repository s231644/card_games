import { AppError } from '../errors.js'
import { deck, penalty, shuffledDeck, sortCards, suitOf, valueOf } from './cards.js'

const seats = [0, 1, 2, 3]
const passingOffsets = [1, 3, 2, 0]
const passingNames = { 0: 'hold', 1: 'left', 2: 'across', 3: 'right' }
const invalidMove = message => new AppError(422, message, 'illegal_action')

export const blackLady = Object.freeze({
  id: 'black-lady',
  version: 1,
  players: 4,
  target: 100,
})

export function scoreHand(points) {
  const moon = points.indexOf(26)
  return { moon, points: moon === -1 ? [...points] : points.map((_, seat) => seat === moon ? 0 : 26) }
}

export class BlackLady {
  constructor(state) {
    this.state = state
  }

  static start(draw = shuffledDeck) {
    const match = new BlackLady({ config: blackLady, scores: [0, 0, 0, 0], rounds: [] })
    match.deal(draw)
    return match
  }

  deal(draw) {
    const cards = draw()
    if (cards.length !== deck.length || new Set(cards).size !== deck.length || cards.some(card => !deck.includes(card))) {
      throw new Error('Invalid deck')
    }
    const round = this.state.rounds.length + 1
    const hands = seats.map(seat => sortCards(cards.slice(seat * 13, seat * 13 + 13)))
    const offset = passingOffsets[(round - 1) % passingOffsets.length]
    Object.assign(this.state, {
      round, hands, dealt: hands.map(hand => [...hand]), offset,
      phase: offset ? 'pass' : 'play',
      turn: offset ? null : hands.findIndex(hand => hand.includes('2C')),
      passes: [null, null, null, null],
      received: [[], [], [], []],
      heartsBroken: false,
      trick: [],
      tricks: [],
      captured: [0, 0, 0, 0],
    })
  }

  nextActor() {
    const { phase, passes, turn } = this.state
    if (phase === 'pass') return passes.indexOf(null)
    return phase === 'play' ? turn : null
  }

  legalCards(seat) {
    const { phase, passes, hands, trick, tricks, heartsBroken } = this.state
    const hand = hands[seat]
    if (phase === 'pass') return passes[seat] === null ? [...hand] : []
    if (phase !== 'play' || this.state.turn !== seat) return []
    if (trick.length === 0 && tricks.length === 0) return ['2C']
    if (trick.length === 0) {
      const nonHearts = hand.filter(card => suitOf(card) !== 'H')
      return !heartsBroken && nonHearts.length > 0 ? nonHearts : [...hand]
    }
    const following = hand.filter(card => suitOf(card) === suitOf(trick[0].card))
    if (following.length) return following
    const nonPenaltyCards = hand.filter(card => penalty(card) === 0)
    return tricks.length === 0 && nonPenaltyCards.length ? nonPenaltyCards : [...hand]
  }

  act(seat, cards) {
    const { phase } = this.state
    const size = phase === 'pass' ? 3 : 1
    const legal = this.legalCards(seat)
    if (legal.length === 0) throw invalidMove('Сейчас у этого игрока нет хода.')
    if (!Array.isArray(cards) || cards.length !== size || new Set(cards).size !== size) {
      throw invalidMove(phase === 'pass' ? 'Выберите ровно три разные карты.' : 'Выберите одну карту.')
    }
    if (cards.some(card => !legal.includes(card))) {
      const outsideHand = cards.some(card => !this.state.hands[seat].includes(card))
      throw invalidMove(outsideHand ? 'Выберите карты из своей руки.' : this.playHint(seat))
    }
    if (phase === 'pass') this.pass(seat, cards)
    else this.play(seat, cards[0])
  }

  pass(seat, cards) {
    const state = this.state
    state.passes[seat] = [...cards]
    if (state.passes.includes(null)) return
    state.hands = seats.map(to => {
      const incoming = state.passes[(to + 4 - state.offset) % 4]
      state.received[to] = [...incoming]
      return sortCards(state.hands[to].filter(card => !state.passes[to].includes(card)).concat(incoming))
    })
    state.turn = state.hands.findIndex(hand => hand.includes('2C'))
    state.phase = 'play'
  }

  play(seat, card) {
    const state = this.state
    state.hands[seat] = state.hands[seat].filter(held => held !== card)
    state.trick.push({ seat, card })
    state.heartsBroken ||= suitOf(card) === 'H'
    if (state.trick.length < 4) {
      state.turn = (seat + 1) % 4
      return
    }
    const lead = suitOf(state.trick[0].card)
    const winning = state.trick.reduce((best, play) =>
      suitOf(play.card) === lead && valueOf(play.card) > valueOf(best.card) ? play : best)
    const points = state.trick.reduce((total, play) => total + penalty(play.card), 0)
    state.tricks.push({ plays: state.trick, winner: winning.seat, points })
    state.captured[winning.seat] += points
    state.trick = []
    state.turn = winning.seat
    if (state.tricks.length === 13) this.finishRound()
  }

  finishRound() {
    const state = this.state
    const { points, moon } = scoreHand(state.captured)
    state.scores = state.scores.map((score, seat) => score + points[seat])
    state.rounds.push({
      number: state.round, points, moon, scores: [...state.scores],
      dealt: state.dealt, passes: state.passes, tricks: state.tricks,
    })
    state.phase = state.scores.some(score => score >= state.config.target) ? 'finished' : 'round-end'
    state.turn = null
  }

  continue(draw = shuffledDeck) {
    if (this.state.phase !== 'round-end') throw invalidMove('Следующая раздача пока недоступна.')
    this.deal(draw)
  }

  playHint(seat) {
    const { phase, trick, tricks, offset, heartsBroken, hands } = this.state
    if (phase === 'pass') {
      const directions = { 1: 'слева', 3: 'справа', 2: 'напротив' }
      return `Выберите три карты для игрока ${directions[offset]}.`
    }
    if (phase !== 'play') return ''
    if (trick.length === 0 && tricks.length === 0) return 'Первую взятку открывает двойка треф.'
    if (trick.length) {
      const suit = suitOf(trick[0].card)
      const names = { C: 'трефы', D: 'бубны', S: 'пики', H: 'червы' }
      if (hands[seat].some(card => suitOf(card) === suit)) return `Играйте в масть: ${names[suit]}.`
      if (tricks.length === 0 && hands[seat].some(card => penalty(card) === 0)) {
        return 'В первую взятку сбросьте карту без штрафных очков.'
      }
    } else if (!heartsBroken && hands[seat].some(card => suitOf(card) !== 'H')) {
      return 'Начните взятку с треф, бубен или пик. Червы ещё не открыты.'
    }
    return 'Сыграйте любую карту из руки.'
  }

  observe(seat) {
    const { phase, round, offset, turn, hands, passes, received, heartsBroken, trick, tricks, captured, scores, rounds } = this.state
    return {
      phase, round, passDirection: passingNames[offset], turn, actor: this.nextActor(),
      hand: [...hands[seat]], handSizes: hands.map(hand => hand.length),
      legal: this.legalCards(seat), passed: passes[seat], received: [...received[seat]],
      heartsBroken, trick, tricks, captured, scores,
      rounds: rounds.map(({ number, points, moon, scores }) => ({ number, points, moon, scores })),
      hint: this.playHint(seat),
    }
  }
}
