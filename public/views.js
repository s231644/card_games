const suits = {
  C: { icon: '♣', name: 'треф' }, D: { icon: '♦', name: 'бубен' },
  S: { icon: '♠', name: 'пик' }, H: { icon: '♥', name: 'червей' },
}
const suitNames = ['♠', '♣', '♦', '♥']
const guestSeats = [
  { name: 'Вы', kind: 'human' }, { name: 'Вега', kind: 'local' },
  { name: 'Орион', kind: 'local' }, { name: 'Лира', kind: 'local' },
]
const demoHand = ['2C', '7C', 'JC', '4D', '8D', 'KD', '5S', 'QS', 'AS', '3H', '9H', 'JH', 'AH']
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })
const labels = { local: 'Тренировка', openrouter: 'OpenRouter' }
const kinds = { human: 'Человек', local: 'Локальный бот', openrouter: 'OpenRouter' }
export const escape = text => String(text ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const isRed = id => id.endsWith('H') || id.endsWith('D')
export const formatDate = ms => dateFormat.format(ms)
export const modeLabel = mode => labels[mode]
export const profileKind = ({ kind, model }) => kind === 'openrouter' ? model : kinds[kind]
export const signed = amount => `${amount > 0 ? '+' : ''}${Number(amount.toFixed(2))}`
export const emptyStats = { rating: 1200, games: 0, wins: 0, rated: 0 }

function playerAvatar(player, seat) {
  return `<span class="avatar seat-${seat}" aria-hidden="true">${player.kind === 'human' ? '♠' : suitNames[seat]}</span>`
}

function card(id, options = {}) {
  const { interactive = false, legal = false, selected = false, small = false, incoming = false } = options
  const suit = suits[id.at(-1)]
  const rank = id.slice(0, -1)
  const name = `${rank} ${suit.name}`
  const classes = `card${isRed(id) ? ' red' : ''}${small ? ' small' : ''}${selected ? ' selected' : ''}${incoming ? ' incoming' : ''}`
  const face = `<span class="corner" aria-hidden="true"><b>${rank}</b><span>${suit.icon}</span></span>
    <span class="pip" aria-hidden="true">${suit.icon}</span>
    <span class="corner inverted" aria-hidden="true"><b>${rank}</b><span>${suit.icon}</span></span>`
  if (interactive) {
    return `<button type="button" class="${classes}" data-action="card" data-id="${id}" data-focus="card-${id}"
      aria-label="${name}${incoming ? ', из обмена' : ''}" aria-disabled="${!legal}" ${options.picking ? `aria-pressed="${selected}"` : ''}>${face}</button>`
  }
  return `<div class="${classes}" role="img" aria-label="${name}">${face}</div>`
}

function seatBadge(player, seat, actor, count) {
  return `<div class="table-seat at-${seat}${actor === seat ? ' acting' : ''}">
    ${playerAvatar(player, seat)}
    <div class="seat-label"><strong title="${escape(player.name)}">${escape(player.name)}</strong>
      <small>${seat === 0 ? 'Ваше место' : `${count} карт`}</small></div>
    ${seat && count ? '<div class="card-backs" aria-hidden="true"><i></i><i></i><i></i></div>' : ''}
  </div>`
}

function tableCenter(game, seats) {
  if (!game) {
    return `<div class="felt-title"><span aria-hidden="true">♠</span><strong>Black Lady</strong><small>Выберите соперников</small></div>`
  }
  if (game.phase === 'pass') {
    const label = { left: 'налево', right: 'направо', across: 'напротив' }[game.passDirection]
    return `<div class="felt-title exchange"><span aria-hidden="true">♢</span><strong>Обмен картами</strong><small>Три карты ${label}</small></div>`
  }
  const last = game.tricks.at(-1)
  const isLast = game.trick.length === 0 && Boolean(last)
  const plays = isLast ? last.plays : game.trick
  if (!plays.length) {
    return `<div class="felt-title"><span aria-hidden="true">♣</span><strong>Первая взятка</strong><small>Открывает 2♣</small></div>`
  }
  return `<div class="trick-area${isLast ? ' completed' : ''}" aria-label="${isLast ? 'Последняя взятка' : 'Карты на столе'}">
    ${plays.map(({ seat, card: id }) => `<div class="trick-card from-${seat}${isLast && last.winner === seat ? ' won' : ''}">
      ${card(id, { small: true })}<span>${seat === 0 ? 'Вы' : escape(seats[seat].name)}</span></div>`).join('')}
    ${isLast ? `<div class="trick-caption">Взятка у ${last.winner === 0 ? 'вас' : escape(seats[last.winner].name)}${last.points ? ` · +${last.points}` : ''}</div>` : ''}
  </div>`
}

function tableAction(state) {
  const { game, account, busy, selected, blocked, connected } = state
  const button = (action, label) => `<button type="button" class="button primary" data-action="${action}" data-focus="${action}">${label}</button>`
  if (!game) return {
    title: account ? 'Место за столом готово' : 'Сыграйте свою первую партию',
    note: account ? 'Выберите локальных ботов или модели OpenRouter.' : 'Создайте аккаунт, чтобы сохранить результат.',
    action: button('new', account ? 'Начать партию' : 'Войти за стол'),
  }
  if (blocked) return {
    title: 'Ход ИИ приостановлен', note: blocked.message,
    action: `<div class="button-group">
      ${blocked.code === 'no_key' || !connected ? button('settings', 'Подключить ключ') : button('retry', 'Повторить')}
      <button type="button" class="button secondary" data-action="fallback">Заменить ход ботом</button></div>`,
  }
  if (game.status === 'finished') {
    const winners = game.results.filter(result => result.won).map(result => game.seats[result.seat].name)
    return {
      title: winners.length > 1 ? 'Ничья за первое место' : game.results[0]?.won ? 'Вы выиграли партию' : `Победа · ${winners[0]}`,
      note: game.substitutes ? 'Партия завершена без изменения рейтинга.' : 'Результат и изменение рейтинга сохранены.',
      action: button('match', 'Посмотреть итог'),
    }
  }
  if (game.phase === 'round-end') {
    const last = game.rounds.at(-1)
    return {
      title: last.moon === -1 ? `Раздача ${game.round} завершена` : `Все 26 штрафных очков · ${game.seats[last.moon].name}`,
      note: `Ваш счёт за раздачу: +${last.points[0]}.`,
      action: button('continue', 'Следующая раздача'),
    }
  }
  if (game.actor !== 0) return {
    title: game.phase === 'pass' ? 'Соперники выбирают карты' : `Ходит ${game.seats[game.actor].name}`,
    note: game.mode === 'openrouter' ? 'Модель получает доступную ей позицию.' : 'После хода соперника стол обновится.',
    action: '',
  }
  if (game.phase === 'pass') return {
    title: 'Передача карт', note: game.hint,
    action: `<button type="button" class="button primary" data-action="pass" data-focus="pass"
      ${selected.size !== 3 || busy ? 'disabled' : ''}>Передать <span>${selected.size}/3</span></button>`,
  }
  return { title: 'Ваш ход', note: game.hint, action: '' }
}

export function tableView(state) {
  const { game, account, selected, busy, connected } = state
  const seats = game?.seats ?? guestSeats.map((player, i) => i === 0 && account ? { ...player, name: account.name } : player)
  const action = tableAction(state)
  const hand = game?.hand ?? demoHand
  const phase = game?.phase
  const playable = game?.actor === 0 && !busy
  const handHtml = hand.map(id => card(id, {
    interactive: playable, legal: playable && game.legal.includes(id), selected: selected.has(id),
    picking: phase === 'pass', incoming: game?.received.includes(id),
  })).join('')
  const trickNumber = Math.min(13, (game?.tricks.length ?? 0) + 1)
  return `<div class="page-heading">
    <div><p class="eyebrow"><span aria-hidden="true">♥</span> Игра на взятки</p>
      <h1>Black Lady<span class="title-suit" aria-hidden="true">♠</span></h1>
      <p class="subtitle">Четыре игрока · Одна колода · До 100 очков</p></div>
    <div class="button-group heading-actions">
      <button type="button" class="button secondary" data-action="rules">Правила</button>
      <button type="button" class="button primary" data-action="new"><span aria-hidden="true">＋</span> Новая партия</button>
    </div>
  </div>
  <div class="table-layout">
    <section class="panel game-panel" aria-label="Игровой стол">
      <div class="game-bar"><div class="round-label">
        <span class="round-icon" aria-hidden="true">♠</span><strong>${game ? `Раздача ${game.round}` : 'Игровой стол'}</strong>
        ${game && phase !== 'pass' ? `<span class="divider"></span><span>Взятка ${trickNumber} из 13</span>` : ''}
      </div>
      <span class="mode-pill${game?.mode === 'openrouter' ? ' live' : ''}">${game ? modeLabel(game.mode) : 'Стол ожидания'}</span></div>
      <div class="board-wrap">
        <div class="felt">
          ${seats.map((player, index) => seatBadge(player, index, game?.actor, game?.handSizes[index] ?? 13)).join('')}
          ${tableCenter(game, seats)}
        </div>
      </div>
      ${hand.length ? `<div class="hand-row" aria-label="${game ? 'Ваша рука' : 'Пример руки'}">${handHtml}</div>` : ''}
      <div class="table-action${state.blocked ? ' paused' : ''}">
        <div class="turn-text" aria-live="polite"><strong>${escape(action.title)}</strong><p>${escape(state.notice || action.note)}</p></div>
        ${action.action}
      </div>
    </section>
    <aside class="sidebar">
      <section class="panel standings" aria-label="Счёт">
        <div class="panel-heading"><div><h2>Счёт партии</h2><p>Меньше очков — лучше</p></div><span class="little-label">ОЧКИ</span></div>
        <div class="score-rows">${seats.map((player, index) => `<div class="score-row">
          ${playerAvatar(player, index)}<div class="score-name">
            <strong title="${escape(player.name)}">${escape(player.name)}${index === 0 && account ? ' <small>Вы</small>' : ''}</strong>
            <span title="${escape(profileKind(player))}">${escape(profileKind(player))}</span></div>
          <strong class="score-number">${game ? game.scores[index] : '–'}</strong></div>`).join('')}</div>
        <div class="score-footer"><span class="red-text">♥</span> 1 очко <span class="divider"></span> <span>Q♠</span> 13 очков</div>
      </section>
      <section class="panel connector">
        <div class="panel-heading"><div class="connector-mark" aria-hidden="true">✦</div>
          <span class="connection${connected ? ' connected' : ''}">${connected ? 'Подключён' : 'Отключён'}</span>
        </div>
        <h2>OpenRouter</h2><p>${connected ? 'Выберите модели для трёх мест за столом.' : 'Подключите ключ, чтобы сыграть против трёх моделей.'}</p>
        <button type="button" class="button secondary wide" data-action="settings">${connected ? 'Управление моделями' : 'Настроить подключение'}</button>
      </section>
      ${game && phase !== 'pass' && game.status === 'active' ? `<p class="hearts-status"><span class="${game.heartsBroken ? 'red-text' : ''}" aria-hidden="true">♥</span>
        Червы ${game.heartsBroken ? 'открыты' : 'пока закрыты'}</p>` : ''}
      ${game?.substitutes && game.status === 'active' ? '<p class="hearts-status">Партия без рейтинга после замены хода</p>' : ''}
    </aside>
  </div>`
}

export function accountButton(account) {
  return account
    ? `<button type="button" class="button account-button" data-action="account"><span class="account-initial" aria-hidden="true">${escape([...account.name][0].toUpperCase())}</span><span>${escape(account.name)}</span></button>`
    : '<button type="button" class="button secondary account-button" data-action="auth">Войти</button>'
}

function statsFor(profile, mode) {
  return profile.stats?.[mode] ?? emptyStats
}

function avatarFor(profile) {
  return playerAvatar(profile, profile.kind === 'human' ? 0 : profile.kind === 'local' ? 1 : 2)
}

export function playersView(state) {
  const mode = state.ratingMode
  const players = state.profiles.filter(p => p.kind === 'human' || p.kind === mode).sort((a, b) =>
    statsFor(b, mode).rating - statsFor(a, mode).rating || statsFor(b, mode).rated - statsFor(a, mode).rated)
  return `<div class="page-heading"><div><p class="eyebrow">Личные кабинеты</p><h1>Игроки</h1>
    <p class="subtitle">Профили участников, результаты и рейтинг Elo</p></div>
    <button type="button" class="button primary" data-action="settings">＋ Добавить модель</button></div>
  <section class="panel list-panel" aria-label="Рейтинг игроков">
    <div class="list-top"><h2>Рейтинг</h2>
      <div class="segments">
        ${Object.entries(labels).map(([id, label]) => `<button type="button" data-action="rating" data-id="${id}" aria-pressed="${id === mode}">${label}</button>`).join('')}
      </div>
    </div>
    <div class="profile-grid">${players.map(profile => {
      const stats = statsFor(profile, mode)
      return `<a href="#players/${profile.id}" class="profile-card">
        <div class="profile-card-head">${avatarFor(profile)}<div><h3>${escape(profile.name)}</h3><p>${escape(profileKind(profile))}</p></div></div>
        <div class="profile-card-stats"><div><small>Рейтинг</small><strong>${Math.round(stats.rating)}</strong></div>
        <div><small>Партий</small><strong>${stats.games}</strong></div>
        <div><small>Побед</small><strong>${stats.wins}</strong></div></div>
      </a>`
    }).join('')}</div>
    ${mode === 'openrouter' && players.length === 1 ? '<p class="muted empty-line">Добавьте профили моделей, чтобы видеть их в рейтинге OpenRouter.</p>' : ''}
  </section>`
}

export function profileView(profile, history) {
  const modes = profile.kind === 'human' ? ['local', 'openrouter'] : [profile.kind]
  return `<div class="page-heading"><div><p class="eyebrow"><a href="#players">Игроки</a></p>
    <div class="profile-title">${avatarFor(profile)}<h1>${escape(profile.name)}</h1></div>
    <p class="subtitle">${escape(profileKind(profile))}</p></div>
    ${profile.kind === 'human' ? '<button type="button" class="button secondary" data-action="logout">Выйти</button>' : ''}
  </div>
  <div class="stats-grid">${modes.map(mode => {
    const stats = statsFor(profile, mode)
    return `<section class="panel stat-panel"><h2>${modeLabel(mode)}</h2>
      <div class="profile-card-stats"><div><small>Рейтинг</small><strong>${Math.round(stats.rating)}</strong></div>
      <div><small>Партий</small><strong>${stats.games}</strong></div>
      <div><small>Побед</small><strong>${stats.wins}</strong></div>
      <div><small>Зачётных</small><strong>${stats.rated}</strong></div></div>
    </section>`
  }).join('')}</div>
  ${historyList(history, profile.id, 'История игрока')}`
}

export function historyList(history, profile, title) {
  const items = history?.matches ?? []
  return `<section class="panel list-panel history-panel">
    <div class="list-top"><h2>${title}</h2></div>
    ${!history ? '<p class="empty-line muted">Загружаем партии…</p>' : history.error
      ? `<p class="empty-line muted" role="alert">${escape(history.error)}</p>`
      : items.length === 0 ? '<div class="empty-state"><span aria-hidden="true">♠</span><p>Здесь появятся сыгранные партии.</p><a class="button secondary" href="#table">К столу</a></div>'
      : `<div class="history-items">${items.map(match => {
        const seat = profile ? match.seats.findIndex(p => p.id === profile) : 0
        const position = 1 + match.scores.filter(score => score < match.scores[seat]).length
        const result = match.results[seat]
        const sharedWin = match.results.filter(item => item.won).length > 1
        const outcome = match.status === 'abandoned' ? 'Прервана' : result?.won
          ? (sharedWin ? 'Ничья' : 'Победа') : `${position} место`
        return `<button type="button" class="history-row" data-action="match" data-id="${match.id}">
          <span class="history-symbol" aria-hidden="true">♠</span>
          <span class="history-details"><strong>${outcome}</strong><small>${formatDate(match.updated)} · ${modeLabel(match.mode)} · ${match.rounds} р.</small></span>
          <span class="history-score">${match.status === 'finished' ? match.scores[seat] + ' очк.' : '—'}</span>
          <span class="history-delta ${result?.delta > 0 ? 'positive' : ''}">${result?.delta == null ? '—' : signed(result.delta)}</span>
        </button>`
      }).join('')}</div>`}
    ${history?.more ? '<div class="list-bottom"><button type="button" class="button secondary" data-action="more">Ещё партии</button></div>' : ''}
  </section>`
}

export function resultView(match) {
  const min = Math.min(...match.scores)
  return `<h2 id="dialog-title">Результат партии</h2>
    <p class="modal-subtitle">${formatDate(match.updated)} · ${modeLabel(match.mode)} · ${match.status === 'abandoned' ? 'Прервана' : 'Завершена'}</p>
    ${match.substitutes ? `<p class="notice">Ходов с заменой: ${match.substitutes}. Рейтинг за эту партию не изменился.</p>` : ''}
    <div class="result-list">${match.seats.map((profile, i) => ({ profile, i })).sort((a, b) => match.scores[a.i] - match.scores[b.i]).map(({ profile, i }) => {
      const delta = match.results[i]?.delta
      return `<div class="result-row">${playerAvatar(profile, i)}<div><strong>${escape(profile.name)}</strong>
        <small>${match.status === 'finished' && match.scores[i] === min ? 'Первое место' : escape(profileKind(profile))}</small></div>
        <b>${match.scores[i]}</b><span class="${delta > 0 ? 'positive' : 'muted'}">${delta == null ? '—' : signed(delta)}</span></div>`
    }).join('')}</div>
    ${match.rounds.length ? `<div class="round-results"><h3>Очки по раздачам</h3><div class="table-scroll"><table>
      <thead><tr><th scope="col">Раздача</th>${match.seats.map(p => `<th scope="col">${escape(p.name)}</th>`).join('')}</tr></thead>
      <tbody>${match.rounds.map(r => `<tr><th scope="row">${r.number}</th>${r.points.map(p => `<td>+${p}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></div>` : ''}
    <div class="modal-footer"><button type="button" class="button secondary" data-action="close">Закрыть</button></div>`
}
