import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LimitlineRoom } from '../server/limitline.js';

function roomWithPlayers(count) {
  const room = new LimitlineRoom('LINE', { schedule: () => () => {} });
  const players = Array.from({ length: count }, (_, index) => room.join({ token: `limit-token-${index}-abcdefghijkl`, name: `P${index}`, socketId: `s${index}` }).player);
  return { room, players };
}

function revealAndCall(room, players) {
  for (const player of players) assert.equal(room.reveal(player.id, 0).error, undefined);
  while (room.round.phase === 'bet1') {
    const actor = room.round.players.find((player) => player.id === room.round.betting.actorId);
    assert.equal(room.bet(actor.id, 'check').error, undefined);
  }
}

test('힛스테이는 최대 8명까지 입장시킨다', () => {
  const { room } = roomWithPlayers(8);
  assert.equal(room.players.length, 8);
  assert.ok(room.join({ token: 'limit-token-extra-abcdefghijkl', name: 'P8', socketId: 's8' }).error);
});

test('혼자 연습 방은 선택한 수만큼 AI 상대를 추가하고 외부 입장을 막는다', () => {
  const room = new LimitlineRoom('AI01', { practiceOwner: 'human-token-abcdefghijkl', schedule: () => () => {} });
  const human = room.join({ token: 'human-token-abcdefghijkl', name: '나', socketId: 'human' }).player;
  room.startPractice(7);
  assert.equal(room.players.length, 8);
  assert.equal(room.round.players.length, 8);
  assert.equal(room.round.players.every((player) => player.cards.length === 3), true);
  assert.ok(room.round.target >= 5 && room.round.target <= 12);
  assert.equal(room.join({ token: 'visitor-token-abcdefghijkl', name: '방문자', socketId: 'visitor' }).error, 'AI 연습 전용 방이에요');
  assert.equal(room.players.filter((player) => player.bot).length, 7);
  assert.ok(room.round.players.some((player) => player.id === human.id));
  assert.equal(room.round.phase, 'reveal');
  assert.equal(room.reveal(human.id, 1).error, undefined);
  assert.equal(room.round.phase, 'bet1');
});

test('초기 3장 중 공개할 한 장을 선택하면 다른 두 장은 숨기고 1차 베팅으로 넘어간다', () => {
  const { room, players } = roomWithPlayers(2);
  assert.equal(room.start(players[0].id).error, undefined);
  assert.equal(room.round.players[0].cards.length, 3);
  const firstSeat = room.round.players.find((player) => player.id === players[0].id);
  assert.equal(room.reveal(players[0].id, 2).error, undefined);
  const opponentView = room.viewFor(players[1].id).round.players.find((player) => player.id === players[0].id);
  assert.deepEqual(opponentView.cards, [firstSeat.cards[2]]);
  assert.equal(opponentView.hiddenCount, 2);
  assert.equal(room.reveal(players[1].id, 0).error, undefined);
  assert.equal(room.round.phase, 'bet1');
  revealAndCall(room, []);
  const over = room.round.players[0];
  over.total = room.round.target + 1;
  assert.equal(room.currentActor().id, players[0].id);
  assert.equal(room.play(players[0].id, 'draw').error, undefined);
});

test('선은 첫 라운드 무작위, 다음 라운드부터 한 자리씩 이동한다', () => {
  const { room, players } = roomWithPlayers(3);
  room.start(players[0].id);
  const firstLead = room.round.players[0].id;
  room.finishRound();
  room.start(players[0].id);
  const firstIndex = room.players.findIndex((player) => player.id === firstLead);
  assert.equal(room.round.players[0].id, room.players[(firstIndex + 1) % room.players.length].id);
});

test('1차 레이즈 뒤 콜을 받으면 HIT/STAY 단계로 전환한다', () => {
  const { room, players } = roomWithPlayers(2);
  room.start(players[0].id);
  for (const player of players) room.reveal(player.id, 0);
  const actor = room.round.players.find((player) => player.id === room.round.betting.actorId);
  const other = room.round.players.find((player) => player.id !== actor.id);
  assert.equal(room.bet(actor.id, 'raise', 2).error, undefined);
  assert.equal(room.round.betting.actorId, other.id);
  assert.equal(room.round.betting.currentBet, 2);
  assert.equal(room.bet(other.id, 'call').error, undefined);
  assert.equal(room.round.phase, 'play');
  assert.equal(room.round.pot, 4);
});

test('AI는 자기 차례에 사람보다 짧은 타이머로 자동 베팅한다', () => {
  const scheduled = [];
  const room = new LimitlineRoom('BOT1', { practiceOwner: 'solo-token-abcdefghijkl', schedule: (fn, ms) => { scheduled.push({ fn, ms }); return () => {}; } });
  const human = room.join({ token: 'solo-token-abcdefghijkl', name: '나', socketId: 'solo' }).player;
  room.startPractice(1);
  room.reveal(human.id, 0);
  const bot = room.players.find((player) => player.bot);
  while (room.round.phase === 'bet1' && room.round.betting.actorId !== bot.id) {
    assert.equal(room.bet(room.round.betting.actorId, 'check').error, undefined);
  }
  const aiTimer = scheduled.at(-1);
  assert.ok(aiTimer.ms >= 850 && aiTimer.ms <= 1550);
  aiTimer.fn();
  assert.ok(room.round.phase === 'play' || room.round.betting.actorId === human.id);
  assert.ok(room.logEntries.some((entry) => entry.text.includes('AI') || entry.text.includes('MIRA')));
});

test('라운드가 끝나면 같은 합과 카드 수의 승자가 팟을 나눠 칩 총량을 보존한다', () => {
  const { room, players } = roomWithPlayers(2);
  const before = players.reduce((sum, player) => sum + player.chips, 0);
  assert.equal(room.start(players[0].id).error, undefined);
  revealAndCall(room, players);
  const first = room.round.players[0];
  const second = room.round.players[1];
  second.total = first.total;
  for (const player of room.round.players) player.locked = true;
  room.finishRound();
  assert.equal(room.round.winners.length, 2);
  assert.equal(players.reduce((sum, player) => sum + player.chips, 0), before);
});
