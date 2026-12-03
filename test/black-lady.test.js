import test from 'node:test'
import assert from 'node:assert/strict'
import { BlackLady, scoreHand } from '../src/game/black-lady.js'
import { deck } from '../src/game/cards.js'
import { chooseCards } from '../src/game/bot.js'
import { ratingDeltas } from '../src/game/rating.js'
import { tableView } from '../public/views.js'

test('dealing and the closed exchange conserve the deck and protect other hands', () => {
  const match = BlackLady.start(() => deck)
  const before = structuredClone(match.state.hands)
  const give = before.map(hand => hand.slice(0, 3))
  const view = match.observe(1)
  match.act(0, give[0])
  assert.deepEqual(match.state.hands, before)
  assert.deepEqual(match.observe(1).hand, view.hand)
  assert.equal(match.observe(1).passed, null)
  assert.equal('hands' in match.observe(1), false)
  assert.deepEqual(match.observe(1).received, [])

  for (const seat of [1, 2, 3]) match.act(seat, give[seat])
  assert.equal(match.state.phase, 'play')
  assert.equal(match.state.turn, 1)
  assert.deepEqual(match.state.hands.map(hand => hand.length), [13, 13, 13, 13])
  assert.deepEqual(match.observe(1).legal, ['2C'])
  assert.deepEqual(match.observe(1).received, give[0])
  assert.equal(new Set(match.state.hands.flat()).size, 52)
})

test('follows suit, reserves penalties on trick one, and opens hearts only by playing a heart', () => {
  const match = BlackLady.start(() => deck)
  const { state } = match
  Object.assign(state, { phase: 'play', turn: 0, hands: [['2C', 'AS'], ['3C', 'QS'], ['AD', 'QS', 'AH'], ['2H']] })
  assert.throws(() => match.act(0, ['AS']), /двойка треф/)
  assert.equal(state.trick.length, 0)
  match.act(0, ['2C'])
  assert.throws(() => match.act(1, ['QS']), /в масть/)
  match.act(1, ['3C'])
  assert.deepEqual(match.legalCards(2), ['AD'])
  match.act(2, ['AD'])
  assert.deepEqual(match.legalCards(3), ['2H'])
  match.act(3, ['2H'])
  assert.equal(state.heartsBroken, true)
  assert.equal(state.turn, 1)
  assert.equal(state.tricks[0].points, 1)
})

test('queen of spades scores 13 and leaves hearts closed for the next lead', () => {
  const match = BlackLady.start(() => deck)
  Object.assign(match.state, {
    phase: 'play', turn: 3, hands: [[], ['KH', 'AH', '7D'], [], ['QS']],
    trick: [{ seat: 0, card: '2D' }, { seat: 1, card: 'KD' }, { seat: 2, card: '4D' }],
    tricks: [{ winner: 0, points: 0 }],
  })
  match.act(3, ['QS'])
  assert.equal(match.state.heartsBroken, false)
  assert.equal(match.state.turn, 1)
  assert.deepEqual(match.legalCards(1), ['7D'])
  assert.equal(match.state.captured[1], 13)
  assert.deepEqual(scoreHand([0, 26, 0, 0]), { moon: 1, points: [26, 0, 26, 26] })
})

test('plays rounds using the pass cycle and removes each card from play exactly once', () => {
  const match = BlackLady.start()
  const directions = ['left', 'right', 'across', 'hold']
  for (const direction of directions) {
    assert.equal(match.observe(0).passDirection, direction)
    while (match.nextActor() !== null) {
      const actor = match.nextActor()
      match.act(actor, chooseCards(match.observe(actor)))
    }
    const played = match.state.tricks.flatMap(trick => trick.plays.map(play => play.card))
    assert.equal(new Set(played).size, 52)
    assert.equal(match.state.captured.reduce((a, b) => a + b), 26)
    if (match.state.phase === 'round-end') match.continue()
  }
})

test('relative scores produce pairwise Elo deltas and a tie stays even', () => {
  assert.deepEqual(ratingDeltas([0, 50, 100, 90], [1200, 1200, 1200, 1200]), [12, 4, -12, -4])
  assert.deepEqual(ratingDeltas([10, 10, 100, 90], [1200, 1200, 1200, 1200]), [8, 8, -12, -4])
})

test('table renders an example hand and escapes account names', () => {
  const html = tableView({ account: { name: '<b>Игрок</b>' }, selected: new Set() })
  assert.match(html, /Black Lady/)
  assert.match(html, /&lt;b&gt;Игрок&lt;\/b&gt;/)
  assert.doesNotMatch(html, /<b>Игрок<\/b>/)
})
