import { AppError } from './errors.js'

const url = 'https://openrouter.ai/api/v1'
const system = [
  'You are playing four-player Black Lady (American Hearts). Your goal is the lowest total score.',
  'Clubs, diamonds, spades and hearts are C, D, S and H. Cards use rank then suit (2C, 10H, QS).',
  'Heart cards are worth 1 penalty each. QS is worth 13. Taking all 26 gives each opponent 26 instead.',
  'A trick is won by the highest card of its lead suit. When passing, choose three distinct cards.',
  'Pick only from legal. Do not explain the decision. Reply with one JSON object such as {"cards":["2C"]}.',
].join(' ')

export class OpenRouter {
  constructor(request = fetch) {
    this.request = request
    this.catalog = null
  }

  async call(path, key, payload) {
    let response
    try {
      response = await this.request(url + path, {
        method: payload ? 'POST' : 'GET',
        headers: {
          ...(key && { Authorization: `Bearer ${key}` }),
          ...(payload && { 'Content-Type': 'application/json', 'X-Title': 'Black Lady' }),
        },
        body: payload && JSON.stringify(payload),
        signal: AbortSignal.timeout(payload ? 55_000 : 10_000),
        redirect: 'error',
      })
    } catch (error) {
      const message = error.name === 'TimeoutError'
        ? 'OpenRouter не успел ответить.'
        : 'Связь с OpenRouter прервалась.'
      throw new AppError(424, message, 'provider_error')
    }
    if (!response.ok) {
      const message = {
        401: 'OpenRouter отклонил ключ. Проверьте подключение.',
        402: 'OpenRouter сообщает о недостаточном балансе.',
        403: 'OpenRouter ограничил доступ для этого ключа или модели.',
        404: 'OpenRouter не нашёл доступного провайдера для этой модели.',
        429: 'Достигнут лимит OpenRouter. Повторите ход позже.',
      }[response.status] ?? 'OpenRouter временно не выполнил запрос.'
      throw new AppError(424, message, 'provider_error')
    }
    try {
      return await response.json()
    } catch {
      throw new AppError(424, 'Не удалось прочитать ответ OpenRouter.', 'provider_error')
    }
  }

  async verifyKey(key) {
    await this.call('/key', key)
  }

  async models() {
    if (this.catalog?.until > Date.now()) return this.catalog.models
    const result = await this.call('/models?output_modalities=text')
    if (!Array.isArray(result.data)) throw new AppError(424, 'Каталог OpenRouter недоступен.', 'provider_error')
    const models = result.data.filter(model => typeof model.id === 'string').map(model => ({
      id: model.id,
      name: model.name ?? model.id,
    })).sort((a, b) => a.name.localeCompare(b.name))
    this.catalog = { until: Date.now() + 600_000, models }
    return models
  }

  async choose(key, model, seat, view) {
    const position = {
      seat, phase: view.phase, round: view.round,
      direction: view.passDirection, hand: view.hand, legal: view.legal,
      passed: view.passed, received: view.received, handSizes: view.handSizes,
      heartsBroken: view.heartsBroken, currentTrick: view.trick,
      completedTricks: view.tricks, captured: view.captured, totalScores: view.scores,
    }
    const response = await this.call('/chat/completions', key, {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(position) },
      ],
      max_tokens: 2048,
      reasoning: { effort: 'low', exclude: true },
      temperature: 0,
      stream: false,
    })
    const choice = response?.choices?.[0]
    const content = choice?.message?.content
    if (choice?.finish_reason === 'length' && (typeof content !== 'string' || !content.trim())) {
      throw new AppError(424, 'Модель исчерпала лимит ответа до выбора карт. Повторите ход.', 'provider_error')
    }
    try {
      const json = content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')
      const { cards } = JSON.parse(json)
      if (!Array.isArray(cards) || cards.some(card => typeof card !== 'string')) throw new Error()
      return cards.map(card => card.trim().toUpperCase())
    } catch {
      throw new AppError(424, 'Модель вернула ответ без читаемого списка карт.', 'provider_error')
    }
  }
}
