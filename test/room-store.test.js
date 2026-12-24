import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/game.js';
import { createRoomStore, encodeRoom, restoreRoom } from '../server/room-store.js';

test('AI 연습방을 반복 복원해도 두 번째 판은 한 번만 시작한다', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const updates = [];
  const token = 'practice-owner-123';
  const room = new Room('TEST', {
    practiceOwner: token,
    onChange: r => updates.push(r),
    options: { nextHandMs: 100 },
  });
  room.join({ token, name: 'P', socketId: 's' });
  room.startPractice();
  room.act(room.currentSeat().id, 'fold');
  assert.equal(room.flowKind, 'nextHand');
  const raw = encodeRoom(room);
  restoreRoom(room, raw);
  restoreRoom(room, raw);
  updates.length = 0;
  t.mock.timers.tick(100);
  assert.equal(room.hand.no, 2);
  assert.equal(updates.length, 1);
  assert.ok(updates[0] === room);
  for (const seat of room.hand.seats) assert.ok(seat.p === room.player(seat.id));
});

test('복원해도 AI 행동 시각과 패를 유지하고 한 번만 베팅한다', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const token = 'practice-owner-123';
  const updates = [];
  const room = new Room('TEST', { practiceOwner: token, onChange: r => updates.push(r) });
  room.join({ token, name: 'P', socketId: 's' });
  room.startPractice();
  if (!room.currentSeat().p.bot) room.act(room.currentSeat().id, 'call');
  assert.ok(room.currentSeat().p.bot);
  const { actionDueAt, turnEndsAt, seats } = room.hand;
  updates.length = 0;
  t.mock.timers.tick(actionDueAt - Date.now() - 1);
  restoreRoom(room, encodeRoom(room));
  assert.equal(room.hand.turnEndsAt, turnEndsAt);
  assert.equal(updates.length, 0);
  t.mock.timers.tick(1);
  assert.equal(updates.length, 1);
  assert.ok(updates[0] === room);
  assert.deepEqual(room.hand.seats.map(s => s.hole), seats.map(s => s.hole));
});

test('재접속한 차례에 이전 요청은 거절하고 새 콜과 레이즈는 한 번만 반영한다', () => {
  for (const type of ['call', 'raise']) {
    const room = new Room('TEST', { schedule: () => () => {} });
    for (const name of ['A', 'B']) room.join({ name, socketId: name, token: name.repeat(24) });
    room.start(room.hostId);
    const { p, hole } = room.currentSeat();
    const old = { handNo: room.hand.no, turnId: room.hand.turnId };
    room.disconnect(p.socketId);
    restoreRoom(room, encodeRoom(room));
    room.join({ token: p.token, name: p.name, socketId: 'new' });
    room.disconnect(p.name);
    assert.equal(room.player(p.id).socketId, 'new');
    assert.deepEqual(room.currentSeat().hole, hole);
    const { hand, actions } = room.viewFor(p.id);
    const current = { handNo: hand.no, turnId: hand.turnId };
    assert.ok(room.act(p.id, type, actions.minTo, old).error);
    const before = room.player(p.id).chips;
    assert.equal(room.act(p.id, type, actions.minTo, current).error, undefined);
    assert.ok(room.act(p.id, type, actions.minTo, current).error);
    assert.equal(before - room.player(p.id).chips, type === 'raise' ? actions.minTo - actions.myBet : actions.toCall);
  }
});

test('동시 요청이 충돌해도 최신 상태에서 재시도하고 성공한 변경만 전송한다', async () => {
  const published = [];
  const room = new Room('TEST', { onChange: r => published.push(r.revision) });
  let raw = encodeRoom(room);
  let conflict = true;
  const store = createRoomStore({
    get: async () => raw,
    async eval(_, { arguments: [expected, next] }) {
      if (conflict) {
        conflict = false;
        raw = JSON.stringify({ ...JSON.parse(raw), revision: 1, roomTitle: 'remote' });
        return 0;
      }
      assert.equal(expected, raw);
      raw = next;
      return 1;
    },
  });
  await Promise.all(['a', 'b'].map(letter => store.transact(room, () => {
    room.roomTitle += letter;
    room.changed();
  })));
  assert.deepEqual(published, [2, 3]);
  assert.equal(JSON.parse(raw).roomTitle, 'remoteab');
});
