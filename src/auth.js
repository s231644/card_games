import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { AppError } from './errors.js'

const derive = promisify(scrypt)
export const sessionDuration = 30 * 24 * 60 * 60
const tokenHash = token => createHash('sha256').update(token).digest('hex')
const dummyHash = '0'.repeat(32) + ':' + '0'.repeat(128)
const namePattern = /^[\p{L}\p{N}][\p{L}\p{N}_-]{1,23}$/u

function credentials(body) {
  const name = typeof body.name === 'string' ? body.name.trim().normalize('NFKC') : ''
  const { password } = body
  if (!namePattern.test(name)) throw new AppError(400, 'Имя должно содержать 2–24 буквы или цифры. Можно использовать дефис и подчёркивание.')
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new AppError(400, 'Пароль должен содержать от 8 до 128 символов.')
  }
  return { name, login: name.toLowerCase(), password }
}

export class Auth {
  constructor(store) {
    this.store = store
    this.keys = new Map()
    this.attempts = new Map()
  }

  async enter(body, signup, rateKey) {
    const now = Date.now()
    for (const [key, limit] of this.attempts) if (limit.until <= now) this.attempts.delete(key)
    const attempt = this.attempts.get(rateKey) ?? { count: 0, until: now + 60_000 }
    if (attempt.count >= 12) throw new AppError(429, 'Слишком много попыток входа. Повторите через минуту.')
    attempt.count++
    this.attempts.set(rateKey, attempt)

    const { name, login, password } = credentials(body)
    let user = this.store.userByLogin(login)
    if (signup) {
      if (user) throw new AppError(409, 'Это имя уже занято. Выберите другое или войдите.')
      const salt = randomBytes(16).toString('hex')
      const hash = await derive(password, salt, 64)
      user = this.store.addUser(name, login, `${salt}:${hash.toString('hex')}`)
    } else {
      const [salt, encoded] = (user?.password ?? dummyHash).split(':')
      const hash = await derive(password, salt, 64)
      if (!timingSafeEqual(hash, Buffer.from(encoded, 'hex')) || !user) {
        throw new AppError(401, 'Проверьте имя и пароль.')
      }
    }
    const token = randomBytes(32).toString('base64url')
    this.store.addSession(tokenHash(token), user.id, now + sessionDuration * 1000)
    return token
  }

  session(request) {
    const cookie = (request.headers.cookie ?? '').match(/(?:^|;\s*)black_lady=([A-Za-z0-9_-]{43})(?:;|$)/)
    if (!cookie) return null
    const hash = tokenHash(cookie[1])
    const user = this.store.sessionUser(hash)
    return user ? { hash, ...user } : null
  }

  async connect(session, key, provider) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/.test(key)) {
      throw new AppError(400, 'Вставьте действующий ключ OpenRouter.')
    }
    await provider.verifyKey(key)
    if (!this.store.sessionUser(session.hash)) throw new AppError(401, 'Войдите в аккаунт.')
    const now = Date.now()
    for (const [hash, entry] of this.keys) if (entry.until <= now) this.keys.delete(hash)
    this.keys.set(session.hash, { key, until: session.expires })
  }

  key(session) {
    const entry = this.keys.get(session.hash)
    return entry?.until > Date.now() ? entry.key : null
  }

  disconnect(session) {
    this.keys.delete(session.hash)
  }

  leave(session) {
    this.disconnect(session)
    this.store.deleteSession(session.hash)
  }
}

export function sessionCookie(request, token, duration = sessionDuration) {
  const secure = request.socket.encrypted || request.headers['x-forwarded-proto'] === 'https'
  return `black_lady=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${duration}${secure ? '; Secure' : ''}`
}
