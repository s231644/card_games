import { randomInt } from 'node:crypto'

const suits = ['C', 'D', 'S', 'H']
const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']

export const deck = Object.freeze(suits.flatMap(suit => ranks.map(rank => rank + suit)))
export const suitOf = card => card.at(-1)
export const valueOf = card => ranks.indexOf(card.slice(0, -1)) + 2
export const penalty = card => card === 'QS' ? 13 : Number(suitOf(card) === 'H')
export const sortCards = cards => [...cards].sort((a, b) => deck.indexOf(a) - deck.indexOf(b))

export function shuffledDeck() {
  const cards = [...deck]
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const card = cards[i]
    cards[i] = cards[j]
    cards[j] = card
  }
  return cards
}
