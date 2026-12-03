export function ratingDeltas(scores, ratings) {
  const deltas = ratings.map(() => 0)
  for (let a = 0; a < scores.length; a++) {
    for (let b = a + 1; b < scores.length; b++) {
      const actual = scores[a] === scores[b] ? 0.5 : Number(scores[a] < scores[b])
      const expected = 1 / (1 + 10 ** ((ratings[b] - ratings[a]) / 400))
      const change = Math.round((24 / (scores.length - 1)) * (actual - expected) * 100) / 100
      deltas[a] += change
      deltas[b] -= change
    }
  }
  return deltas.map(delta => Number(delta.toFixed(2)))
}
