const $ = (selector) => document.querySelector(selector);
const socket = io('/limitline');
const storedToken = sessionStorage.getItem('limitline.token') || crypto.randomUUID().replaceAll('-', '');
sessionStorage.setItem('limitline.token', storedToken);
const lobby = $('#lobby');
const game = $('#game');
const nameInput = $('#name');
const error = $('#error');
const fromQuery = new URLSearchParams(location.search).get('room');
let state = null;
let shownRound = 0;
let diceTimer = null;
let diceRolling = false;
let selectedReveal = null;

function setError(message = '') { error.textContent = message; }
function send(event, payload = {}) { return new Promise((resolve) => socket.emit(event, payload, resolve)); }

function updateClocks() {
  if (!state) return;
  const round = state.round;
  const clock = $('#turn-clock');
  const ticking = !!round && round.phase !== 'result' && Number.isFinite(state.turnEndsAt);
  clock.classList.toggle('hidden', !ticking);
  if (ticking) {
    const remaining = Math.max(0, state.turnEndsAt - Date.now());
    const seconds = Math.ceil(remaining / 1000);
    const actor = state.players.find((player) => player.id === round.turnId);
    $('#clock-label').textContent = round.phase === 'reveal' ? '공개할 카드 선택 마감' : actor?.id === state.me ? '내 차례' : `${actor?.name ?? '상대'} 차례`;
    $('#turn-time').textContent = `00:${String(seconds).padStart(2, '0')}`;
    $('#turn-progress').style.transform = `scaleX(${Math.max(0, remaining / Math.max(1, state.turnDurationMs ?? 30_000))})`;
    clock.classList.toggle('urgent', seconds <= 5);
  } else clock.classList.remove('urgent');
  if (state.matchStartedAt) {
    const elapsed = Math.max(0, (state.matchEndedAt ?? Date.now()) - state.matchStartedAt);
    const totalSeconds = Math.floor(elapsed / 1000);
    $('#match-time').textContent = `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
  } else $('#match-time').textContent = '00:00';
}

setInterval(updateClocks, 200);

async function enter(create, practice = false) {
  const name = nameInput.value.trim();
  if (!name) return setError('닉네임을 입력해 주세요');
  setError();
  const result = await send(create ? 'create' : 'join', { name, token: storedToken, practice, botCount: Number($('#bot-count').value), code: $('#code').value.trim().toUpperCase() });
  if (result.error) return setError(result.error);
  sessionStorage.setItem('limitline.name', name);
  sessionStorage.setItem('limitline.room', result.code);
  lobby.classList.add('hidden');
  game.classList.remove('hidden');
}

$('#create').addEventListener('click', () => enter(true));
$('#practice').addEventListener('click', () => enter(true, true));
$('#join').addEventListener('click', () => enter(false));
$('#code').addEventListener('keydown', (event) => event.key === 'Enter' && enter(false));
$('#start').addEventListener('click', async () => { const result = await send('start'); if (result.error) $('#status').textContent = result.error; });
$('#copy-invite').addEventListener('click', async () => {
  const invite = `${location.origin}/limitline/?room=${state?.code ?? ''}`;
  if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(invite);
  else {
    const temporary = document.createElement('textarea');
    temporary.value = invite;
    document.body.append(temporary);
    temporary.select();
    document.execCommand('copy');
    temporary.remove();
  }
  $('#copy-invite').textContent = '복사했어요';
  setTimeout(() => { $('#copy-invite').textContent = '초대 링크 복사'; }, 1500);
});
$('#draw').addEventListener('click', async () => { const result = await send('play', { move: 'draw' }); if (result.error) $('#status').textContent = result.error; });
$('#lock').addEventListener('click', async () => { const result = await send('play', { move: 'lock' }); if (result.error) $('#status').textContent = result.error; });
$('#reveal').addEventListener('click', async () => {
  if (!Number.isInteger(selectedReveal)) return;
  const result = await send('reveal', { index: selectedReveal });
  if (result.error) $('#status').textContent = result.error;
});
$('#fold').addEventListener('click', async () => { const result = await send('bet', { action: 'fold' }); if (result.error) $('#status').textContent = result.error; });
$('#call').addEventListener('click', async () => { const result = await send('bet', { action: state?.round?.betting?.toCall ? 'call' : 'check' }); if (result.error) $('#status').textContent = result.error; });
$('#raise').addEventListener('click', async () => { const result = await send('bet', { action: 'raise', raiseTo: Number($('#raise-to').value) }); if (result.error) $('#status').textContent = result.error; });
$('#chat-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#chat-input');
  if (!input.value.trim()) return;
  const result = await send('chat', { text: input.value });
  if (result.error) return;
  input.value = '';
});

$('#new-game').addEventListener('click', () => {
  sessionStorage.removeItem('limitline.name');
  sessionStorage.removeItem('limitline.room');
  location.assign('/limitline/');
});

function card(value, small = false, selectable = false, selected = false, index = 0) {
  const element = document.createElement(selectable ? 'button' : 'span');
  if (selectable) {
    element.type = 'button';
    element.setAttribute('aria-label', `시작 카드 ${index + 1}, ${value > 0 ? `플러스 ${value}` : value}, 공개 카드로 선택`);
    element.setAttribute('aria-pressed', String(selected));
    element.addEventListener('click', () => { selectedReveal = index; render(); });
  }
  element.className = `${small ? 'mini-card' : 'card'}${value < 0 ? ' over' : ''}${selectable ? ' selectable' : ''}${selected ? ' selected' : ''}`;
  element.textContent = value > 0 ? `+${value}` : String(value);
  return element;
}

function rollDie(target) {
  const face = $('#die-face');
  $('.target').classList.add('rolling');
  let ticks = 0;
  clearInterval(diceTimer);
  diceTimer = setInterval(() => {
    face.textContent = String(5 + Math.floor(Math.random() * 8));
    ticks++;
    if (ticks < 15) return;
    clearInterval(diceTimer);
    diceTimer = null;
    face.textContent = String(target);
    $('#target').textContent = String(target);
    $('.target').classList.remove('rolling');
    diceRolling = false;
    render();
  }, 65);
}

function render() {
  if (!state) return;
  $('#room-code').textContent = state.code;
  $('#copy-invite').classList.toggle('hidden', state.practice);
  const round = state.round;
  $('#match-overlay')?.classList.toggle('hidden', !state.gameOver);
  if (state.gameOver) {
    const champion = state.players.find((player) => player.id === state.matchWinnerId);
    $('#champion-name').textContent = champion?.name ?? '우승자';
    $('#champion-chips').textContent = `${champion?.chips ?? 0}칩 · ${state.hand}라운드`;
  }
  if (round && round.no !== shownRound) {
    shownRound = round.no;
    selectedReveal = null;
    diceRolling = true;
    $('#target').textContent = '·';
    rollDie(round.target);
  } else if (round && !diceRolling) $('#target').textContent = String(round.target);
  $('#start').classList.toggle('hidden', !state.canStart);
  $('#start').textContent = round ? '다음 라운드' : '게임 시작';
  const phaseLabel = { reveal: '공개 카드 선택', bet1: '1차 베팅', play: 'HIT / STAY', bet2: '2차 베팅', result: '라운드 결과' };
  $('#round-label').textContent = round ? `ROUND ${String(round.no).padStart(2, '0')} · ${phaseLabel[round.phase]}` : `${state.players.length}/8명 · 방장이 게임을 시작해요`;
  $('#pot').textContent = round?.pot ?? 0;
  if (!round) { $('#target').textContent = '—'; $('#die-face').textContent = '?'; }
  $('#ante').textContent = round ? `기본 ${round.ante}칩 · 라운드 한도 ${round.cap}칩` : '주사위가 매 라운드 목표를 정해요';

  const seats = $('#seats');
  seats.replaceChildren(...state.players.map((player) => {
    const seat = document.createElement('article');
    const roundPlayer = round?.players.find((item) => item.id === player.id);
    seat.className = `seat${player.id === state.me ? ' me' : ''}${player.bot ? ' bot' : ''}${round?.turnId === player.id ? ' turn' : ''}`;
    const top = document.createElement('div'); top.className = 'seat-name';
    const playerName = document.createElement('span'); playerName.textContent = player.name + (player.id === state.me ? ' · 나' : player.bot ? ' · AI' : '') + (round?.leadId === player.id ? ' · 선' : '');
    const status = document.createElement('span'); status.textContent = roundPlayer?.folded ? '포기' : round?.phase === 'result' && round.winners.includes(player.id) ? '승리' : player.bot ? 'AI' : !player.connected ? '접속 끊김' : roundPlayer?.locked ? 'STAY' : roundPlayer?.busted ? '초과 · HIT 가능' : '';
    top.append(playerName, status);
    const chips = document.createElement('div'); chips.className = 'seat-chips'; chips.textContent = `${player.chips} 칩 · ${player.handsWon}승`;
    const cards = document.createElement('div'); cards.className = 'seat-cards';
    if (roundPlayer) {
      cards.append(...roundPlayer.cards.map((value) => card(value, true)));
      for (let index = 0; index < (roundPlayer.hiddenCount ?? 0); index++) {
        const hidden = document.createElement('span'); hidden.className = 'mini-card hidden-card'; hidden.setAttribute('aria-label', '비공개 카드'); cards.append(hidden);
      }
    }
    seat.append(top, chips, cards);
    return seat;
  }));

  const mine = round?.players.find((player) => player.id === state.me);
  const canReveal = state.canReveal && !diceRolling;
  const revealSelection = Number.isInteger(selectedReveal) ? selectedReveal : mine?.selectedIndex;
  $('#cards').replaceChildren(...(mine?.cards ?? []).map((value, index) => card(value, false, canReveal && index < 3, index === revealSelection, index)));
  $('#sum').textContent = `합계 ${mine?.total ?? '—'}`;
  const result = $('#round-result');
  const won = !!round && round.phase === 'result' && round.winners.includes(state.me);
  result.classList.toggle('hidden', round?.phase !== 'result');
  if (round?.phase === 'result') {
    const names = round.winners.map((id) => state.players.find((player) => player.id === id)?.name).filter(Boolean);
    const share = Math.floor(round.pot / Math.max(1, round.winners.length));
    const remainder = won && round.winners[0] === state.me ? round.pot % Math.max(1, round.winners.length) : 0;
    const net = won ? share + remainder - (mine?.paid ?? 0) : -(mine?.paid ?? 0);
    result.classList.toggle('won', won);
    result.classList.toggle('lost', !won);
    result.textContent = `${won ? '이번 라운드 승리' : '이번 라운드 패배'} · ${names.join(', ')} · 팟 ${round.pot}칩 · ${net >= 0 ? '+' : ''}${net}칩`;
  }
  const canAct = state.canPlay && round?.phase === 'play' && !diceRolling;
  const canBet = state.canBet && !diceRolling;
  $('#reveal-actions').classList.toggle('hidden', round?.phase !== 'reveal' || !state.canReveal);
  $('#reveal').disabled = !Number.isInteger(revealSelection) || diceRolling;
  $('#bet-actions').classList.toggle('hidden', !canBet);
  if (round?.betting) {
    const { toCall, currentBet, maxBet, canCall } = round.betting;
    $('#bet-note').textContent = toCall ? canCall ? `${toCall}칩을 더 내면 콜 · 현재 베팅 ${currentBet}칩` : `보유 칩 한도로 콜할 수 없어요. 이번 라운드를 포기해야 합니다.` : `맞출 베팅이 없어 체크 가능 · 레이즈 한도 ${maxBet}칩`;
    $('#call').textContent = toCall ? `콜 ${toCall}칩` : '체크';
    $('#call').disabled = !canCall;
    $('#raise-to').min = String(currentBet + 1);
    $('#raise-to').max = String(maxBet);
    if (Number($('#raise-to').value) < currentBet + 1 || Number($('#raise-to').value) > maxBet) $('#raise-to').value = String(Math.min(maxBet, currentBet + Math.max(1, round.ante)));
    $('#raise').disabled = maxBet <= currentBet;
  }
  $('#actions').classList.toggle('hidden', !canAct);
  $('#draw').disabled = false;
  const handHint = $('#hand-hint');
  handHint.textContent = round?.phase === 'reveal' ? state.canReveal ? '공개할 시작 카드 한 장을 눌러 선택' : '다른 참가자가 공개 카드를 고르는 중' : '처음 3장 중 1장 공개 · HIT 카드는 공개';
  $('#status').textContent = !round ? '친구가 입장하면 게임을 시작하세요. 혼자라면 AI 테이블을 이용할 수 있어요.'
    : round.phase === 'reveal' ? state.canReveal ? Number.isInteger(revealSelection) ? '선택한 한 장만 다른 사람에게 공개돼요.' : '카드 한 장을 눌러 공개 패로 선택하세요.' : '다른 참가자의 선택을 기다리고 있어요.'
      : round.phase === 'result' ? `${round.winners.map((id) => state.players.find((p) => p.id === id)?.name).join(', ')} 승리 · ${round.pot}칩 팟 정산 · 다음 라운드를 시작할 수 있어요.`
        : round.phase === 'bet1' || round.phase === 'bet2' ? canBet ? '체크·콜·레이즈 중 선택하세요. 승산이 낮다면 포기할 수 있어요.' : round.turnId ? `${state.players.find((p) => p.id === round.turnId)?.name} 베팅 중` : '다음 베팅 차례를 정리하고 있어요.'
          : canAct ? mine?.busted ? '목표를 넘었어요. -1 카드로 돌아올 수도 있습니다. HIT 또는 STAY를 고르세요.' : '목표까지 남은 수와 공개 카드를 보고 HIT 또는 STAY를 고르세요.'
            : round.turnId ? `${state.players.find((p) => p.id === round.turnId)?.name} 차례예요.` : '라운드 진행 중';

  const messages = $('#messages');
  const entries = [...(state.logs ?? []).map((entry) => ({ ...entry, name: '게임', system: true })), ...state.chat.map((entry) => ({ ...entry, system: false }))].sort((a, b) => a.at - b.at);
  messages.replaceChildren(...entries.map((message) => {
    const item = document.createElement('li');
    item.className = message.system ? 'log-entry' : 'chat-entry';
    const sender = document.createElement('b'); sender.textContent = message.name;
    item.append(sender, document.createTextNode(message.text));
    return item;
  }));
  messages.scrollTop = messages.scrollHeight;
  updateClocks();
}

socket.on('state', (next) => { state = next; game.classList.toggle('hidden', !sessionStorage.getItem('limitline.name')); lobby.classList.toggle('hidden', !!sessionStorage.getItem('limitline.name')); if (sessionStorage.getItem('limitline.name')) render(); });
socket.on('connect_error', () => setError('서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.'));
socket.on('connect', async () => {
  const name = sessionStorage.getItem('limitline.name');
  const code = sessionStorage.getItem('limitline.room');
  if (name && code) {
    const result = await send('join', { name, code, token: storedToken });
    if (result.error) { sessionStorage.removeItem('limitline.room'); sessionStorage.removeItem('limitline.name'); lobby.classList.remove('hidden'); game.classList.add('hidden'); setError(result.error); }
  }
});
nameInput.value = sessionStorage.getItem('limitline.name') || '';
if (fromQuery) { $('#code').value = fromQuery; setError('초대받은 방에 입장하려면 닉네임을 입력하세요'); }
