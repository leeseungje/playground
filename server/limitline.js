import { randomInt, randomBytes } from 'node:crypto';

const MAX_PLAYERS = 8;
const START_CHIPS = 30;
const TARGETS = [5, 6, 7, 8, 9, 10, 11, 12];
const VALUES = [
  ...Array(7).fill(-1), ...Array(7).fill(1), ...Array(6).fill(2),
  ...Array(5).fill(3), ...Array(4).fill(4), ...Array(3).fill(5),
  ...Array(2).fill(6), 7,
];
const baseBetFor = (hand) => hand <= 16 ? Math.ceil(hand / 2) : 8 + Math.ceil((hand - 16) / 2) * 5;
const tokenId = () => randomBytes(8).toString('hex');

export class LimitlineRoom {
  constructor(code, { onChange = () => {}, schedule, practiceOwner = null } = {}) {
    this.code = code;
    this.onChange = onChange;
    this.practiceOwner = practiceOwner;
    this.players = [];
    this.hostId = null;
    this.leadId = null;
    this.hand = 0;
    this.round = null;
    this.history = [];
    this.chat = [];
    this.logEntries = [];
    this.lastActive = Date.now();
    this.schedule = schedule ?? ((fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); });
    this.turnCancel = null;
    this.turnEndsAt = null;
    this.turnDurationMs = null;
    this.matchStartedAt = null;
    this.matchEndedAt = null;
    this.matchWinnerId = null;
    this.gameOver = false;
  }

  changed() { this.lastActive = Date.now(); this.onChange(this); }
  log(text) {
    this.logEntries.push({ id: randomInt(1_000_000_000), text, at: Date.now() });
    this.logEntries = this.logEntries.slice(-60);
  }
  player(id) { return this.players.find((player) => player.id === id); }

  join({ token, name, socketId, bot = false, botLevel = 1 }) {
    if (this.practiceOwner && !bot && token !== this.practiceOwner) return { error: 'AI 연습 전용 방이에요' };
    let player = this.players.find((item) => item.token === token);
    if (player) {
      player.name = name || player.name;
      player.socketId = socketId;
      player.connected = true;
      this.changed();
      return { player };
    }
    if (this.players.length >= MAX_PLAYERS) return { error: '이 방은 최대 8명까지 참여할 수 있어요' };
    player = { id: tokenId(), token, name, socketId, connected: !bot, bot, botLevel, chips: START_CHIPS, handsWon: 0 };
    this.players.push(player);
    this.hostId ??= player.id;
    this.changed();
    return { player };
  }

  startPractice(botCount = 1) {
    if (!this.practiceOwner || this.players.length !== 1) return;
    const count = Math.max(1, Math.min(7, Number(botCount) || 1));
    const names = ['MIRA', 'ROOK', 'SOL', 'NOVA', 'ECHO', 'KAI', 'LUX'];
    for (let index = 0; index < count; index++) {
      this.join({ token: `bot-${this.code}-${index}`, name: names[index], socketId: null, bot: true, botLevel: (index % 3) + 1 });
    }
    this.start(this.hostId);
  }

  disconnect(socketId) {
    const player = this.players.find((item) => item.socketId === socketId);
    if (player) { player.connected = false; this.changed(); }
  }

  start(playerId) {
    if (playerId !== this.hostId) return { error: '방장만 시작할 수 있어요' };
    if (this.gameOver) return { error: '게임이 종료됐어요. 새 방에서 다시 시작해 주세요' };
    if (this.round && this.round.phase !== 'result') return { error: '라운드가 진행 중이에요' };
    const active = this.players.filter((player) => player.chips > 0 && (player.connected || player.bot));
    if (active.length < 2) return { error: '두 명 이상 접속해야 시작할 수 있어요' };
    let leadIndex = 0;
    if (this.leadId) {
      const previousIndex = this.players.findIndex((player) => player.id === this.leadId);
      for (let offset = 1; offset <= this.players.length; offset++) {
        const next = this.players[(previousIndex + offset) % this.players.length];
        const index = active.indexOf(next);
        if (index >= 0) { leadIndex = index; break; }
      }
    } else leadIndex = randomInt(active.length);
    const ordered = [...active.slice(leadIndex), ...active.slice(0, leadIndex)];
    this.matchStartedAt ??= Date.now();
    this.leadId = ordered[0].id;
    this.hand++;
    const target = TARGETS[randomInt(TARGETS.length)];
    const deck = [...VALUES];
    for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    const ante = Math.min(baseBetFor(this.hand), Math.min(...active.map((p) => p.chips)));
    const cap = Math.min(...active.map((player) => player.chips));
    const players = ordered.map((player) => {
      player.chips -= ante;
      const cards = [deck.pop(), deck.pop(), deck.pop()];
      return { id: player.id, bot: player.bot, botLevel: player.botLevel, cards, publicIndex: null, total: cards.reduce((sum, value) => sum + value, 0), locked: false, folded: false, paid: ante, phaseBet: ante };
    });
    this.round = { no: this.hand, target, phase: 'reveal', pot: ante * active.length, ante, cap, deck, players, startedAt: Date.now(), betting: null };
    for (const seat of players) {
      const player = this.player(seat.id);
      if (player.bot) seat.publicIndex = this.botRevealIndex(seat, player.botLevel);
    }
    this.log(`라운드 ${this.hand} 시작 · 목표 ${target} · 기본 베팅 ${ante}칩 · 선 ${this.player(this.leadId).name}`);
    this.scheduleReveal();
    this.changed();
    return {};
  }

  botRevealIndex(seat, level = 1) {
    const values = seat.cards.slice(0, 3).map((value, index) => ({ value, index }));
    if (level === 1) return values.reduce((best, item) => item.value > best.value ? item : best).index;
    if (level === 2) return [...values].sort((a, b) => b.value - a.value)[1].index;
    return values.reduce((best, item) => item.value < best.value ? item : best).index;
  }

  reveal(playerId, index) {
    const round = this.round;
    if (!round || round.phase !== 'reveal') return { error: '공개 카드를 고르는 단계가 아니에요' };
    const seat = round.players.find((player) => player.id === playerId);
    if (!seat || this.player(playerId)?.bot || !Number.isInteger(index) || index < 0 || index > 2) return { error: '공개할 카드를 선택해 주세요' };
    if (seat.publicIndex !== null) return { error: '공개 카드는 이미 정했어요' };
    seat.publicIndex = index;
    this.log(`${this.player(playerId).name}님이 시작 패 한 장을 공개했어요`);
    if (round.players.every((player) => player.publicIndex !== null)) this.beginBetting('bet1');
    else this.changed();
    return {};
  }

  beginBetting(phase) {
    const round = this.round;
    this.clearTurnTimer();
    const active = round.players.filter((player) => !player.folded);
    if (active.length <= 1) return this.finishRound(active[0]?.id);
    round.phase = phase;
    for (const player of active) player.phaseBet = phase === 'bet1' ? round.ante : 0;
    const currentBet = phase === 'bet1' ? round.ante : 0;
    round.betting = { phase, currentBet, order: active.map((player) => player.id), pending: active.map((player) => player.id), actorId: null };
    this.advanceBetting(null);
  }

  advanceBetting(afterId) {
    const round = this.round;
    const betting = round?.betting;
    if (!betting || round.phase === 'result') return;
    betting.pending = betting.pending.filter((id) => round.players.some((player) => player.id === id && !player.folded));
    if (!betting.pending.length) {
      if (betting.phase === 'bet1') {
        round.betting = null;
        round.phase = 'play';
        for (const player of round.players) player.locked = false;
        this.log('1차 베팅 종료 · HIT / STAY 시작');
        this.scheduleTurn();
        this.changed();
        return;
      }
      return this.finishRound();
    }
    const start = afterId ? betting.order.indexOf(afterId) : -1;
    for (let offset = 1; offset <= betting.order.length; offset++) {
      const id = betting.order[(start + offset) % betting.order.length];
      if (betting.pending.includes(id)) { betting.actorId = id; break; }
    }
    this.scheduleTurn();
    this.changed();
  }

  bet(playerId, action, raiseTo = null) {
    const round = this.round;
    const betting = round?.betting;
    if (!betting || (round.phase !== 'bet1' && round.phase !== 'bet2')) return { error: '베팅 중인 단계가 아니에요' };
    const seat = round.players.find((player) => player.id === playerId);
    const participant = this.player(playerId);
    if (!seat || seat.folded || seat.id !== betting.actorId || !participant) return { error: '지금은 베팅할 차례가 아니에요' };
    const toCall = betting.currentBet - seat.phaseBet;
    const maxPhaseBet = seat.phaseBet + Math.min(participant.chips, round.cap - seat.paid);
    if (action === 'fold') {
      seat.folded = true;
      betting.pending = betting.pending.filter((id) => id !== playerId);
      this.log(`${this.player(playerId).name}님이 이번 라운드를 포기했어요`);
    } else if (action === 'call' || action === 'check') {
      if (action === 'check' && toCall > 0) return { error: '맞출 베팅이 있어 체크할 수 없어요' };
      if (toCall > participant.chips || seat.paid + toCall > round.cap) return { error: '남은 칩 한도보다 베팅 금액이 커요' };
      participant.chips -= toCall;
      seat.paid += toCall;
      seat.phaseBet += toCall;
      round.pot += toCall;
      betting.pending = betting.pending.filter((id) => id !== playerId);
      this.log(toCall ? `${this.player(playerId).name}님이 ${toCall}칩 콜` : `${this.player(playerId).name}님 체크`);
    } else if (action === 'raise') {
      if (!Number.isInteger(raiseTo) || raiseTo <= betting.currentBet || raiseTo > maxPhaseBet || raiseTo > round.cap - (seat.paid - seat.phaseBet)) return { error: `레이즈는 ${betting.currentBet + 1}~${maxPhaseBet}칩으로 입력해 주세요` };
      const amount = raiseTo - seat.phaseBet;
      participant.chips -= amount;
      seat.paid += amount;
      seat.phaseBet = raiseTo;
      round.pot += amount;
      betting.currentBet = raiseTo;
      betting.pending = round.players.filter((player) => !player.folded && player.id !== playerId).map((player) => player.id);
      this.log(`${this.player(playerId).name}님이 ${raiseTo}칩으로 레이즈`);
    } else return { error: '베팅 선택을 확인해 주세요' };
    if (round.players.filter((player) => !player.folded).length <= 1) this.finishRound(round.players.find((player) => !player.folded)?.id);
    else this.advanceBetting(playerId);
    return {};
  }

  play(playerId, move) {
    const round = this.round;
    if (!round || round.phase !== 'play') return { error: '진행 중인 라운드가 없어요' };
    const current = round.players.find((player) => player.id === playerId);
    if (!current || current.locked || current.folded || this.currentActor()?.id !== playerId) return { error: '지금은 차례가 아니에요' };
    if (move !== 'draw' && move !== 'lock') return { error: '올바른 선택이 아니에요' };
    if (move === 'draw' && !round.deck.length) return { error: '더 받을 카드가 없어요' };
    this.clearTurnTimer();
    if (move === 'draw') {
      const card = round.deck.pop();
      current.cards.push(card);
      current.total += card;
      this.log(`${this.player(playerId).name}님 HIT · ${card > 0 ? '+' : ''}${card}`);
    } else { current.locked = true; this.log(`${this.player(playerId).name}님 STAY`); }
    if (round.players.every((player) => player.locked || player.folded) || !round.deck.length) this.beginBetting('bet2');
    else { this.scheduleTurn(); this.changed(); }
    return {};
  }

  clearTurnTimer() {
    this.turnCancel?.();
    this.turnCancel = null;
    this.turnEndsAt = null;
    this.turnDurationMs = null;
  }

  scheduleReveal() {
    this.clearTurnTimer();
    const round = this.round;
    if (!round || round.phase !== 'reveal') return;
    const duration = 10_000;
    this.turnDurationMs = duration;
    this.turnEndsAt = Date.now() + duration;
    this.turnCancel = this.schedule(() => {
      if (this.round !== round || round.phase !== 'reveal') return;
      for (const seat of round.players) {
        if (seat.publicIndex !== null) continue;
        seat.publicIndex = this.botRevealIndex(seat, this.player(seat.id)?.botLevel ?? 1);
        this.log(`${this.player(seat.id)?.name ?? '플레이어'} 공개 카드를 시간 초과로 자동 선택`);
      }
      this.beginBetting('bet1');
    }, duration);
  }

  scheduleTurn() {
    this.clearTurnTimer();
    const round = this.round;
    if (!round) return;
    const isBetting = round.phase === 'bet1' || round.phase === 'bet2';
    const active = isBetting ? round.players.find((player) => player.id === round.betting?.actorId) : this.currentActor();
    if (!active) return;
    const delay = this.player(active.id)?.bot ? randomInt(850, 1551) : 30_000;
    this.turnDurationMs = delay;
    this.turnEndsAt = Date.now() + delay;
    this.turnCancel = this.schedule(() => {
      if (this.round !== round) return;
      if (isBetting) {
        const current = round.players.find((player) => player.id === round.betting?.actorId);
        if (!current) return;
        const toCall = round.betting.currentBet - current.phaseBet;
        const participant = this.player(current.id);
        const canCall = toCall <= participant.chips && current.paid + toCall <= round.cap;
        if (current.bot) {
          const decision = this.playBotBet(current);
          this.bet(current.id, decision.action, decision.raiseTo);
        } else {
          this.log(`${participant.name} 시간 초과 · ${canCall ? (toCall ? '콜' : '체크') : '폴드'} 처리`);
          this.bet(current.id, canCall ? (toCall ? 'call' : 'check') : 'fold');
        }
        return;
      }
      const current = this.currentActor();
      if (!current) return;
      if (!current.bot) this.log(`${this.player(current.id)?.name ?? '플레이어'} 시간 초과 · STAY 처리`);
      this.play(current.id, current.bot ? this.playBot(current) : 'lock');
    }, delay);
  }

  currentActor() {
    if (this.round?.phase !== 'play') return null;
    return this.round.players.find((player) => !player.locked && !player.folded) ?? null;
  }

  playBot(bot) {
    const { target } = this.round;
    const gap = target - bot.total;
    const risk = bot.cards.at(-1) >= 5 ? 0.42 : bot.cards.at(-1) >= 3 ? 0.25 : 0.12;
    const aggression = [0, 0.08, 0.2, 0.32][bot.botLevel] ?? 0.12;
    const drawLimit = Math.max(1.2, 2.8 - risk + aggression);
    const drawChance = gap < 0 ? (gap >= -2 ? 88 : gap >= -4 ? 62 : 28) : gap > drawLimit ? 70 + bot.botLevel * 8 : 12;
    return this.round.deck.length > 0 && randomInt(100) < drawChance ? 'draw' : 'lock';
  }

  playBotBet(seat) {
    const round = this.round;
    const betting = round.betting;
    const player = this.player(seat.id);
    const toCall = betting.currentBet - seat.phaseBet;
    const maxPhaseBet = seat.phaseBet + Math.min(player.chips, round.cap - seat.paid);
    const gap = round.target - seat.total;
    const confidence = gap >= 0 ? Math.max(0.12, 1 - gap / 14) : Math.max(0.05, 0.5 - Math.abs(gap) / 12);
    if ((gap < -3 && toCall > round.ante) || toCall > player.chips || seat.paid + toCall > round.cap) return { action: 'fold' };
    const aggression = [0, 0.08, 0.2, 0.32][player.botLevel] ?? 0.12;
    if (confidence > 0.72 + aggression && maxPhaseBet > betting.currentBet && randomInt(100) < player.botLevel * 18) {
      return { action: 'raise', raiseTo: Math.min(maxPhaseBet, Math.max(betting.currentBet + 1, betting.currentBet + round.ante)) };
    }
    if (toCall === 0) return { action: 'check' };
    if (confidence < 0.28 && randomInt(100) > player.botLevel * 10) return { action: 'fold' };
    return { action: 'call' };
  }

  finishRound(soleWinnerId = null) {
    const round = this.round;
    this.clearTurnTimer();
    const eligible = round.players.filter((player) => !player.folded);
    const contenders = soleWinnerId ? eligible.filter((player) => player.id === soleWinnerId) : eligible;
    if (soleWinnerId) {
      const winner = this.player(soleWinnerId);
      winner.chips += round.pot;
      winner.handsWon++;
      round.phase = 'result';
      round.showdown = false;
      round.winners = [soleWinnerId];
      this.history.unshift({ no: round.no, target: round.target, pot: round.pot, winners: round.winners });
      this.history = this.history.slice(0, 20);
      this.log(`${winner.name}님이 모두의 포기로 팟 ${round.pot}칩 획득`);
      this.finalizeMatch();
      this.changed();
      return;
    }
    const alive = contenders.filter((player) => player.total <= round.target);
    const pool = alive.length ? alive : contenders;
    const bestTotal = alive.length ? Math.max(...pool.map((player) => player.total)) : Math.min(...pool.map((player) => player.total));
    const closest = pool.filter((player) => player.total === bestTotal);
    const bestCardCount = Math.max(...closest.map((player) => player.cards.length));
    const winners = closest.filter((player) => player.cards.length === bestCardCount);
    const share = Math.floor(round.pot / winners.length);
    for (const winner of winners) { const player = this.player(winner.id); player.chips += share; player.handsWon++; }
    const remainder = round.pot - share * winners.length;
    if (remainder) this.player(winners[0].id).chips += remainder;
    round.phase = 'result';
    round.showdown = true;
    round.winners = winners.map((player) => player.id);
    this.log(`${winners.map((player) => this.player(player.id).name).join(', ')} 승리 · 팟 ${round.pot}칩 정산`);
    this.history.unshift({ no: round.no, target: round.target, pot: round.pot, winners: round.winners });
    this.history = this.history.slice(0, 20);
    this.finalizeMatch();
    this.changed();
  }

  finalizeMatch() {
    const remaining = this.players.filter((player) => player.chips > 0);
    if (remaining.length !== 1) return;
    this.gameOver = true;
    this.matchWinnerId = remaining[0].id;
    this.matchEndedAt = Date.now();
    this.log(`${remaining[0].name} 최종 우승 · ${this.hand}라운드`);
  }

  sendChat(playerId, text) {
    const player = this.player(playerId);
    const clean = typeof text === 'string' ? Array.from(text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).slice(0, 120).join('') : '';
    if (!player || !clean) return { error: '메시지를 확인해 주세요' };
    this.chat.push({ id: randomInt(1_000_000_000), name: player.name, text: clean, at: Date.now() });
    this.chat = this.chat.slice(-40);
    this.changed();
    return {};
  }

  viewFor(playerId) {
    const me = this.player(playerId);
    const round = this.round;
    const active = round?.players ?? [];
    const current = this.currentActor();
    const mySeat = active.find((player) => player.id === playerId);
    const bettingActor = round?.betting?.actorId ?? null;
    const myBettingSeat = active.find((player) => player.id === playerId);
    const showAll = (player) => player.id === playerId || (round.phase === 'result' && round.showdown && !player.folded);
    return {
      code: this.code, me: playerId, hostId: this.hostId, hand: this.hand, practice: !!this.practiceOwner,
      gameOver: this.gameOver, matchWinnerId: this.matchWinnerId, matchStartedAt: this.matchStartedAt, matchEndedAt: this.matchEndedAt,
      players: this.players.map((player) => ({ id: player.id, name: player.name, chips: player.chips, connected: player.connected, bot: !!player.bot, botLevel: player.botLevel ?? null, handsWon: player.handsWon })),
      round: round ? { no: round.no, target: round.target, phase: round.phase, pot: round.pot, ante: round.ante, cap: round.cap, leadId: round.players[0].id,
        turnId: round.phase === 'play' ? current?.id ?? null : bettingActor,
        betting: round.betting ? { currentBet: round.betting.currentBet, actorId: bettingActor, phase: round.betting.phase,
          toCall: myBettingSeat ? Math.max(0, round.betting.currentBet - myBettingSeat.phaseBet) : 0,
          canCall: !!myBettingSeat && !!me && Math.max(0, round.betting.currentBet - myBettingSeat.phaseBet) <= me.chips && myBettingSeat.paid + Math.max(0, round.betting.currentBet - myBettingSeat.phaseBet) <= round.cap,
          maxBet: myBettingSeat && me ? myBettingSeat.phaseBet + Math.min(me.chips, round.cap - myBettingSeat.paid) : 0 } : null,
        players: active.map((player) => {
          const revealReady = player.publicIndex !== null;
          const cards = showAll(player) ? player.cards : revealReady ? [player.cards[player.publicIndex], ...player.cards.slice(3)] : [];
          return { id: player.id, cards, hiddenCount: showAll(player) ? 0 : player.cards.length - cards.length, selectedIndex: player.id === playerId ? player.publicIndex : null,
            cardCount: player.cards.length, total: showAll(player) ? player.total : null, locked: player.locked, folded: player.folded, busted: player.total > round.target,
            paid: player.paid, phaseBet: player.phaseBet };
        }),
        winners: round.winners ?? [],
      } : null,
      chat: this.chat, logs: this.logEntries, history: this.history,
      canStart: !this.gameOver && playerId === this.hostId && (!round || round.phase === 'result') && this.players.filter((player) => player.chips > 0 && (player.connected || player.bot)).length >= 2,
      canReveal: !!me && round?.phase === 'reveal' && mySeat?.publicIndex === null,
      canBet: !!me && (round?.phase === 'bet1' || round?.phase === 'bet2') && bettingActor === playerId,
      canPlay: !!me && round?.phase === 'play' && current?.id === playerId,
      turnEndsAt: this.turnEndsAt,
      turnDurationMs: this.turnDurationMs,
    };
  }
}
