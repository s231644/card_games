import { createServer } from 'node:http'
import { readFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Auth, sessionCookie } from './auth.js'
import { Store } from './database.js'
import { AppError } from './errors.js'
import { Matches } from './matches.js'
import { OpenRouter } from './openrouter.js'

const mime = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/views.js', ['views.js', 'text/javascript; charset=utf-8']],
  ['/icon.png', ['icon.png', 'image/png']],
])
const resource = name => new URL(`../public/${name}`, import.meta.url)
const csp = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'"
const notFound = () => new AppError(404, 'Страница не найдена.')
const loginRequired = () => new AppError(401, 'Войдите в аккаунт.', 'login_required')

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new AppError(415, 'Ожидался запрос JSON.')
  }
  if (Number(request.headers['content-length']) > 8192) throw new AppError(413, 'Запрос слишком большой.')
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8192) throw new AppError(413, 'Запрос слишком большой.')
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
    return body
  } catch {
    throw new AppError(400, 'Запрос содержит неверный JSON.')
  }
}

function modelProfile(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (name.length < 2 || name.length > 32) throw new AppError(400, 'Имя ИИ должно содержать 2–32 символа.')
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.:+-]{1,100}$/i.test(model)) {
    throw new AppError(400, 'Укажите идентификатор модели в формате поставщик/модель.')
  }
  return { name, model }
}

export function createApp({ path = ':memory:', provider = new OpenRouter() } = {}) {
  const store = new Store(path)
  const auth = new Auth(store)
  const matches = new Matches(store, provider)

  async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost')
    const method = request.method
    const route = url.pathname
    if (route === '/health' && method === 'GET') return json(response, 200, { ok: true })
    if ((method === 'GET' || method === 'HEAD') && mime.has(route)) {
      const [file, type] = mime.get(route)
      const data = await readFile(resource(file))
      response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Content-Length': data.length })
      response.end(method === 'HEAD' ? undefined : data)
      return
    }
    if (!route.startsWith('/api/')) throw notFound()
    if (method === 'POST' && request.headers['sec-fetch-site'] === 'cross-site') {
      throw new AppError(403, 'Откройте игру перед отправкой запроса.')
    }

    const session = auth.session(request)
    if (method === 'POST' && (route === '/api/register' || route === '/api/login')) {
      const token = await auth.enter(await readJson(request), route === '/api/register', request.socket.remoteAddress)
      if (session) auth.leave(session)
      response.setHeader('Set-Cookie', sessionCookie(request, token))
      return json(response, 200, { ok: true })
    }
    if (route === '/api/session' && method === 'GET') {
      if (!session) return json(response, 200, { account: null })
      const id = store.activeId(session.id) ?? store.lastId(session.id)
      const row = id ? store.getMatch(session.id, id) : null
      return json(response, 200, {
        account: { id: session.id, name: session.name }, connected: Boolean(auth.key(session)),
        profiles: store.profiles(session.id), game: row?.status === 'abandoned' || !row ? null : matches.view(row),
      })
    }
    if (!session) throw loginRequired()
    const owner = session.id

    if (method === 'POST' && route === '/api/logout') {
      auth.leave(session)
      response.setHeader('Set-Cookie', sessionCookie(request, '', 0))
      return json(response, 200, { ok: true })
    }
    if (route === '/api/openrouter/key' && method === 'POST') {
      const { key } = await readJson(request)
      if (key === null) auth.disconnect(session)
      else await auth.connect(session, typeof key === 'string' ? key.trim() : key, provider)
      return json(response, 200, { connected: Boolean(auth.key(session)) })
    }
    if (route === '/api/openrouter/models' && method === 'GET') return json(response, 200, await provider.models())

    if (method === 'POST' && route === '/api/profiles') {
      const { name, model } = modelProfile(await readJson(request))
      const profile = store.addProfile(owner, name, 'openrouter', model)
      return json(response, 201, profile)
    }
    if (method === 'GET' && route === '/api/history') {
      const profile = url.searchParams.get('profile')
      const offset = Number(url.searchParams.get('offset') ?? 0)
      if (!Number.isSafeInteger(offset) || offset < 0) throw new AppError(400, 'Неверная страница истории.')
      if (profile !== null && !store.profiles(owner).some(item => item.id === profile)) throw notFound()
      return json(response, 200, store.history(owner, profile, offset))
    }
    if (method === 'POST' && route === '/api/matches') {
      return json(response, 201, matches.start(owner, await readJson(request), auth.key(session)))
    }
    const path = route.match(/^\/api\/matches\/([a-f0-9-]{36})(?:\/(play|advance|continue|abandon))?$/)
    if (path) {
      const [, id, action] = path
      if (method === 'GET' && !action) return json(response, 200, matches.detail(store.getMatch(owner, id)))
      if (method === 'POST' && action) {
        const body = await readJson(request)
        if (action === 'advance') {
          const result = await matches.requestAdvance(owner, id, body, auth.key(session))
          return json(response, result.pending ? 202 : 200, result)
        }
        const row = matches.active(owner, id, body.version)
        if (action === 'play') return json(response, 200, matches.play(row, body.cards))
        if (action === 'continue') return json(response, 200, matches.continue(row))
        matches.abandon(row)
        return json(response, 200, { ok: true })
      }
    }
    throw notFound()
  }

  const server = createServer((request, response) => {
    response.setHeader('Content-Security-Policy', csp)
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'same-origin')
    handle(request, response).catch(error => {
      if (error instanceof AppError) {
        return json(response, error.status, { error: error.message, code: error.code })
      }
      console.error('Request failed:', error.name, error.code ?? '')
      json(response, 500, { error: 'Не удалось обработать запрос.' })
    })
  })
  server.once('close', () => store.db.close())
  return server
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = resolve(process.env.BLACK_LADY_DB ?? 'data/black-lady.sqlite')
  const port = Number(process.env.PORT ?? 3000)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  createApp({ path }).listen(port, process.env.HOST ?? '0.0.0.0', () => {
    console.log(`Black Lady слушает порт ${port}`)
  })
}
