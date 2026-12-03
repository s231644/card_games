import { penalty, suitOf, valueOf } from './cards.js'

export function chooseCards(view, style = 'balanced') {
  if (view.phase === 'pass') {
    const risk = card => {
      if (card === '2C') return -10
      if (card === 'QS') return 30
      if (suitOf(card) === 'S' && valueOf(card) >= 13) return 22 + valueOf(card)
      return valueOf(card) + (suitOf(card) === 'H' ? 3 : 0)
    }
    return [...view.legal].sort((a, b) => risk(b) - risk(a)).slice(0, 3)
  }
  const lowToHigh = [...view.legal].sort((a, b) => valueOf(a) - valueOf(b))
  if (!view.trick.length) return [lowToHigh[0]]
  const suit = suitOf(view.trick[0].card)
  if (suitOf(lowToHigh[0]) !== suit) {
    const dangerous = card => penalty(card) * 15 + valueOf(card)
    return [[...lowToHigh].sort((a, b) => dangerous(b) - dangerous(a))[0]]
  }
  const highest = Math.max(...view.trick.filter(play => suitOf(play.card) === suit).map(play => valueOf(play.card)))
  const under = lowToHigh.filter(card => valueOf(card) < highest)
  const emptyTrick = view.trick.every(play => penalty(play.card) === 0)
  if (view.trick.length === 3 && emptyTrick && style !== 'cautious') {
    return [lowToHigh.filter(card => penalty(card) === 0).at(-1) ?? under.at(-1) ?? lowToHigh[0]]
  }
  return [(style === 'bold' ? under.at(-1) : under[0]) ?? lowToHigh[0]]
}
