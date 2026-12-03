import { accountButton, escape, historyList, playersView, profileView, resultView, tableView } from './views.js'

const main = document.querySelector('#main')
const accountSlot = document.querySelector('#account')
const dialog = document.querySelector('#dialog')
const announcer = document.querySelector('#announcer')
const state = {
  account: null, game: null, profiles: [], connected: false, busy: false,
  selected: new Set(), blocked: null, notice: '', mode: 'local', ratingMode: 'local',
  history: null, historyKey: null,
}
let timer
let modelOptions

async function api(path, body) {
  let response
  try {
    response = await fetch('/api/' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
  } catch {
    throw new Error('Связь с сервером прервалась. Попробуйте ещё раз.')
  }
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) {
    const error = new Error(result?.error ?? (response.ok ? 'Сервер вернул неожиданный ответ.' :
      `Соединение с игровым сервером прервалось (HTTP ${response.status}). Попробуйте ещё раз.`))
    error.code = result?.code
    throw error
  }
  return result
}

function page() {
  const [name, id] = location.hash.slice(1).split('/')
  return { name: ['players', 'history'].includes(name) ? name : 'table', id }
}

function navigate(name) {
  if (location.hash !== '#' + name) location.hash = name
  else updatePage()
}

function render() {
  const { name, id } = page()
  const focus = document.activeElement?.dataset.focus
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav === name) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  })
  accountSlot.innerHTML = accountButton(state.account)

  if (name === 'table') main.innerHTML = tableView(state)
  else if (!state.account) {
    main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">Black Lady</p><h1>${name === 'history' ? 'История' : 'Игроки'}</h1></div></div>
      <section class="panel empty-state"><span aria-hidden="true">♠</span><p>Войдите, чтобы открыть кабинет и сыгранные партии.</p>
      <button type="button" class="button primary" data-action="auth">Войти</button></section>`
  } else if (name === 'players' && id) {
    const profile = state.profiles.find(item => item.id === id)
    main.innerHTML = profile ? profileView(profile, state.historyKey === id ? state.history : null)
      : '<div class="page-heading"><h1>Игрок не найден</h1><a href="#players" class="button secondary">Все игроки</a></div>'
  } else if (name === 'players') main.innerHTML = playersView(state)
  else main.innerHTML = `<div class="page-heading"><div><p class="eyebrow">Ваши партии</p><h1>История</h1>
    <p class="subtitle">Итоги, очки по раздачам и изменения рейтинга</p></div><a href="#table" class="button secondary">К столу</a></div>
    ${historyList(state.historyKey === '*' ? state.history : null, null, 'Сыгранные партии')}`
  if (focus && !dialog.open) {
    const button = [...main.querySelectorAll('[data-focus]')].find(element => element.dataset.focus === focus)
    button?.focus({ preventScroll: true })
  }
  schedule()
}

async function loadSession() {
  const data = await api('session')
  const changedAccount = data.account?.id !== state.account?.id
  state.account = data.account
  state.profiles = data.profiles ?? []
  state.connected = Boolean(data.connected)
  if (changedAccount || state.game?.id !== data.game?.id || state.game?.version !== data.game?.version) {
    state.selected.clear()
    state.blocked = null
  }
  state.game = data.game ?? null
  if (changedAccount) {
    state.history = null
    state.historyKey = null
    state.mode = data.game?.mode ?? 'local'
    state.ratingMode = state.profiles.some(p => p.kind === 'openrouter') ? 'openrouter' : 'local'
  }
}

async function loadHistory(more = false) {
  const { name, id } = page()
  const key = name === 'history' ? '*' : name === 'players' && id
  if (!state.account || !key || (key !== '*' && !state.profiles.some(p => p.id === key))) return
  if (!more && state.historyKey === key && state.history) return
  if (!more) state.history = null
  state.historyKey = key
  const owner = state.account.id
  const previous = state.history?.matches ?? []
  const query = new URLSearchParams({ offset: more ? previous.length : 0 })
  if (key !== '*') query.set('profile', key)
  try {
    const data = await api('history?' + query)
    if (state.historyKey !== key || state.account?.id !== owner) return
    state.history = { matches: more ? previous.concat(data.matches) : data.matches, more: data.more }
  } catch (error) {
    if (state.historyKey !== key || state.account?.id !== owner) return
    state.history = { error: error.message }
  }
  render()
}

function updatePage() {
  render()
  void loadHistory()
}

function showDialog(type, content) {
  dialog.dataset.type = type
  dialog.innerHTML = `<button type="button" class="dialog-close" data-action="close" aria-label="Закрыть">×</button>${content}`
  if (!dialog.open) dialog.showModal()
  clearTimeout(timer)
}

function formError(form, message) {
  form.querySelector('[data-error]').textContent = message
}
const errorSlot = '<p class="form-error" role="alert" data-error></p>'

function authDialog(mode = 'login', next = '') {
  const signup = mode === 'register'
  showDialog('auth', `<h2 id="dialog-title">${signup ? 'Создать аккаунт' : 'Войти в Black Lady'}</h2>
    <p class="modal-subtitle">Аккаунт сохраняет раздачу, историю и рейтинг.</p>
    <div class="segments modal-segments">
      <button type="button" data-action="auth-mode" data-id="login" data-next="${next}" aria-pressed="${!signup}">Вход</button>
      <button type="button" data-action="auth-mode" data-id="register" data-next="${next}" aria-pressed="${signup}">Регистрация</button>
    </div>
    <form data-form="${mode}" data-next="${next}">
      <label>Имя игрока<input name="name" required minlength="2" maxlength="24" autocomplete="username" placeholder="Например, Алекс"></label>
      <label>Пароль<input name="password" required type="password" minlength="8" maxlength="128"
        autocomplete="${signup ? 'new-password' : 'current-password'}" placeholder="От 8 символов"></label>
      ${errorSlot}<div class="modal-footer"><button type="submit" class="button primary wide">${signup ? 'Создать аккаунт' : 'Войти'}</button></div>
    </form>`)
}

function settingsDialog() {
  if (!state.account) return authDialog('register', 'settings')
  const profiles = state.profiles.filter(p => p.kind === 'openrouter')
  showDialog('settings', `<h2 id="dialog-title">Соперники OpenRouter</h2>
    <p class="modal-subtitle">Добавьте три профиля и выберите их при создании партии.</p>
    <section class="modal-section">
      <h3>Ключ API</h3>
      <p>Ключ хранится до выхода из аккаунта или перезапуска сервера.</p>
      ${state.connected ? `<div class="key-row"><span class="connection connected">Подключён</span>
        <button type="button" class="button secondary" data-action="disconnect">Отключить</button></div>`
        : `<form data-form="key" autocomplete="off">
          <label><span class="sr-only">Ключ OpenRouter</span><input name="key" required type="password" autocomplete="off" placeholder="sk-or-…" maxlength="256"></label>
          ${errorSlot}<button type="submit" class="button secondary">Подключить</button>
          <a class="text-link" href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">Получить ключ</a>
        </form>`}
    </section>
    <section class="modal-section">
      <h3>Профили моделей <small>${profiles.length}</small></h3>
      ${profiles.length ? `<ul class="model-list">${profiles.map(p => `<li><strong>${escape(p.name)}</strong><span>${escape(p.model)}</span></li>`).join('')}</ul>` : ''}
      <form data-form="model">
        <div class="form-columns">
          <label>Имя за столом<input name="name" required minlength="2" maxlength="32" placeholder="Например, Вега"></label>
          <label>Идентификатор модели<input name="model" list="model-catalog" required maxlength="128" autocomplete="off" placeholder="поставщик/модель"></label>
        </div>
        <datalist id="model-catalog"></datalist>${errorSlot}
        <div class="button-group"><button type="submit" class="button secondary">Добавить профиль</button>
          <button type="button" class="button quiet" data-action="catalog">Загрузить каталог</button></div>
      </form>
    </section>
    <div class="modal-footer"><button type="button" class="button primary" data-action="settings-done">${state.game?.status === 'active' ? 'К столу' : 'Выбрать соперников'}</button></div>`)
  populateCatalog()
}

function populateCatalog() {
  const list = document.querySelector('#model-catalog')
  if (list && modelOptions) {
    list.replaceChildren(...modelOptions.map(model => {
      const option = document.createElement('option')
      option.value = model.id
      option.label = model.name
      return option
    }))
  }
}

function newGameDialog() {
  if (!state.account) return authDialog('register', 'new')
  if (state.game?.status === 'active') {
    return showDialog('new', `<h2 id="dialog-title">Партия уже идёт</h2>
      <p class="modal-subtitle">Раздача ${state.game.round} сохранена. Можно продолжить с текущего хода.</p>
      <div class="modal-footer button-group"><button type="button" class="button secondary" data-action="abandon-confirm">Прервать партию</button>
      <button type="button" class="button primary" data-action="to-table">Продолжить игру</button></div>`)
  }
  const live = state.mode === 'openrouter'
  const profiles = state.profiles.filter(p => p.kind === state.mode)
  const defaultIds = state.game?.mode === state.mode ? state.game.seats.slice(1).map(p => p.id) : profiles.map(p => p.id)
  showDialog('new', `<h2 id="dialog-title">Новая партия</h2>
    <p class="modal-subtitle">Black Lady · Игра на четверых до 100 очков</p>
    <div class="segments modal-segments">
      <button type="button" data-action="mode" data-id="local" aria-pressed="${!live}">Тренировка</button>
      <button type="button" data-action="mode" data-id="openrouter" aria-pressed="${live}">OpenRouter</button>
    </div>
    <form data-form="new">
      ${live ? `<p class="form-note">Ходы моделей расходуют лимит вашего ключа OpenRouter.</p>
        ${['Слева', 'Напротив', 'Справа'].map((label, i) => `<label>${label}<select name="opponent" required>
          <option value="">Выберите профиль</option>${profiles.map(p => `<option value="${p.id}" ${defaultIds[i] === p.id ? 'selected' : ''}>${escape(p.name)} · ${escape(p.model)}</option>`).join('')}
        </select></label>`).join('')}
        ${!state.connected || profiles.length < 3 ? '<p class="notice">Подключите ключ и добавьте три профиля.</p>' : ''}
        <button type="button" class="button secondary" data-action="settings">Настроить OpenRouter</button>` :
        '<p class="form-note">Вега, Орион и Лира сыграют как локальные боты. Результат попадёт в тренировочный рейтинг.</p>'}
      ${errorSlot}<div class="modal-footer"><button type="submit" class="button primary wide" ${live && (!state.connected || profiles.length < 3) ? 'disabled' : ''}>Начать партию</button></div>
    </form>`)
}

function rulesDialog() {
  showDialog('rules', `<h2 id="dialog-title">Правила Black Lady</h2>
    <p class="modal-subtitle">Американские Hearts · 4 игрока · колода из 52 карт</p>
    <ol class="rules">
      <li><strong>Передача.</strong> Все выбирают по три карты. Направление меняется по раздачам: налево, направо, напротив, без передачи.</li>
      <li><strong>Взятка.</strong> Первую открывает 2♣. Играйте в масть, если можете. Взятку берёт старшая карта той масти, с которой начали. Взявший ходит следующим.</li>
      <li><strong>Ограничения.</strong> В первую взятку сбрасывайте карту без штрафа, если она есть. С червей можно начать, когда кто-то уже сыграл черву или у вас на руке только червы.</li>
      <li><strong>Очки.</strong> Каждая черва даёт 1 штрафное очко, Q♠ даёт 13. Если один игрок забрал все 26, он получает 0, а каждый из соперников — 26.</li>
      <li><strong>Итог.</strong> Когда у кого-либо 100 очков или больше, выигрывает участник с наименьшим счётом. При равном минимуме первое место общее.</li>
    </ol>
    <a class="text-link" href="https://www.pagat.com/reverse/hearts.html" target="_blank" rel="noopener noreferrer">Правила на Pagat</a>`)
}

function schedule() {
  clearTimeout(timer)
  const { game } = state
  if (page().name !== 'table' || dialog.open || document.hidden || state.busy || state.blocked ||
      game?.status !== 'active' || game.actor === null || game.actor === 0) return
  const delay = game.phase === 'play' && game.trick.length === 0 && game.tricks.length ? 900 : 450
  timer = setTimeout(() => void move('advance'), delay)
}

async function move(action, payload = {}) {
  if (state.busy || !state.game) return
  const { id, version } = state.game
  const owner = state.account.id
  state.busy = true
  state.notice = ''
  render()
  try {
    const path = `matches/${id}/${action}`
    let result = await api(path, { ...payload, version })
    while (result.pending && state.account?.id === owner) {
      await new Promise(resolve => setTimeout(resolve, 750))
      if (state.account?.id !== owner) return
      result = await api(path, { version, poll: true })
    }
    if (state.account?.id !== owner) return
    state.blocked = null
    state.selected.clear()
    if (action === 'abandon') {
      state.game = null
      state.history = null
      newGameDialog()
    } else {
      state.game = result
      if (result.status === 'finished') {
        state.history = null
        await loadSession()
      }
    }
  } catch (error) {
    if (state.account?.id !== owner) return
    if (error.code === 'stale_game' || error.code === 'login_required') {
      try { await loadSession() } catch { /* Keep the current position for retry. */ }
      if (state.account?.id !== owner || state.game?.version !== version) return
    }
    if (action === 'advance' && state.game?.actor > 0) state.blocked = error
    else state.notice = error.message
  } finally {
    state.busy = false
    updatePage()
  }
}

function chooseCard(id) {
  const { game, selected } = state
  if (state.busy || game?.actor !== 0) return
  if (!game.legal.includes(id)) {
    state.notice = game.hint
    render()
    return
  }
  if (game.phase === 'play') return void move('play', { cards: [id] })
  if (selected.has(id)) selected.delete(id)
  else if (selected.size < 3) selected.add(id)
  else {
    state.notice = 'Снимите выбор с одной карты, чтобы заменить её.'
    render()
    return
  }
  state.notice = ''
  announcer.textContent = `Выбрано карт: ${selected.size} из 3.`
  render()
}

async function resultDialog(id) {
  showDialog('result', '<h2 id="dialog-title">Результат партии</h2><p>Загружаем итог…</p>')
  try {
    const result = await api('matches/' + id)
    if (dialog.open && dialog.dataset.type === 'result') showDialog('result', resultView(result))
  } catch (error) {
    if (dialog.open && dialog.dataset.type === 'result') {
      showDialog('result', `<h2 id="dialog-title">Результат партии</h2><p role="alert">${escape(error.message)}</p>`)
    }
  }
}

function confirmDialog(kind) {
  const fallback = kind === 'fallback'
  showDialog(kind, `<h2 id="dialog-title">${fallback ? 'Заменить ход ботом?' : 'Прервать партию?'}</h2>
    <p class="modal-subtitle">${fallback ? 'Локальный бот сделает этот ход. Итог сохранится в истории без изменения рейтинга.' :
      'Текущая партия попадёт в историю без результата и больше не откроется за столом.'}</p>
    <div class="modal-footer button-group"><button type="button" class="button secondary" data-action="close">Отменить</button>
      <button type="button" class="button primary" data-action="${fallback ? 'fallback-yes' : 'abandon-yes'}">${fallback ? 'Сделать ход' : 'Прервать'}</button></div>`)
}

async function perform(button) {
  const { action, id, next } = button.dataset
  switch (action) {
    case 'auth': return authDialog()
    case 'auth-mode': return authDialog(id, next)
    case 'new': return newGameDialog()
    case 'rules': return rulesDialog()
    case 'settings': return settingsDialog()
    case 'account': return navigate('players/' + state.profiles.find(p => p.kind === 'human').id)
    case 'close': return dialog.close()
    case 'to-table':
      dialog.close()
      return navigate('table')
    case 'mode':
      state.mode = id
      return newGameDialog()
    case 'settings-done':
      state.mode = 'openrouter'
      if (state.game?.status === 'active') {
        dialog.close()
        return navigate('table')
      }
      return newGameDialog()
    case 'rating':
      state.ratingMode = id
      return render()
    case 'card': return chooseCard(id)
    case 'pass': return move('play', { cards: [...state.selected] })
    case 'continue': return move('continue')
    case 'retry':
      state.blocked = null
      return render()
    case 'fallback':
    case 'abandon-confirm': return confirmDialog(action)
    case 'fallback-yes':
      dialog.close()
      return move('advance', { fallback: true })
    case 'abandon-yes':
      dialog.close()
      return move('abandon')
    case 'match': return resultDialog(id ?? state.game.id)
    case 'more':
      button.disabled = true
      return loadHistory(true)
    case 'disconnect':
      await api('openrouter/key', { key: null })
      state.connected = false
      render()
      return settingsDialog()
    case 'catalog':
      button.disabled = true
      try {
        modelOptions = await api('openrouter/models')
        populateCatalog()
        button.textContent = 'Каталог загружен'
      } catch (error) {
        button.disabled = false
        if (button.form) formError(button.form, error.message + ' Можно ввести ID модели вручную.')
      }
      return
    case 'logout':
      await api('logout', {})
      await loadSession()
      state.notice = ''
      return navigate('table')
  }
}

document.addEventListener('click', event => {
  if (event.target === dialog) return dialog.close()
  const button = event.target.closest('[data-action]')
  if (!button || button.disabled) return
  Promise.resolve(perform(button)).catch(error => {
    state.notice = error.message
    announcer.textContent = error.message
    render()
  })
})

document.addEventListener('submit', async event => {
  const form = event.target
  const { form: action, next } = form.dataset
  if (!action) return
  event.preventDefault()
  const submit = form.querySelector('[type=submit]')
  if (submit.disabled) return
  submit.disabled = true
  formError(form, '')
  const fields = new FormData(form)
  try {
    if (action === 'login' || action === 'register') {
      await api(action, { name: fields.get('name'), password: fields.get('password') })
      await loadSession()
      state.notice = ''
      updatePage()
      if (next === 'new') newGameDialog()
      else if (next === 'settings') settingsDialog()
      else dialog.close()
    } else if (action === 'key') {
      form.elements.key.value = ''
      const data = await api('openrouter/key', { key: fields.get('key') })
      state.connected = data.connected
      state.blocked = null
      render()
      if (dialog.open && dialog.dataset.type === 'settings') settingsDialog()
    } else if (action === 'model') {
      const data = await api('profiles', { name: fields.get('name'), model: fields.get('model') })
      state.profiles.push({ ...data, stats: {} })
      state.ratingMode = 'openrouter'
      render()
      if (dialog.open && dialog.dataset.type === 'settings') settingsDialog()
    } else if (action === 'new') {
      const opponents = state.mode === 'openrouter' ? fields.getAll('opponent')
        : state.profiles.filter(profile => profile.kind === 'local').map(profile => profile.id)
      state.game = await api('matches', { mode: state.mode, opponents })
      state.selected.clear()
      state.blocked = null
      state.notice = ''
      if (dialog.open) dialog.close()
      navigate('table')
    }
  } catch (error) {
    formError(form, error.message)
  } finally {
    submit.disabled = false
  }
})

dialog.addEventListener('close', schedule)
document.addEventListener('visibilitychange', schedule)
window.addEventListener('hashchange', updatePage)
render()
try {
  await loadSession()
} catch (error) {
  state.notice = error.message
}
updatePage()
