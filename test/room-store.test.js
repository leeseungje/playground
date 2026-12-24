import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/game.js';
import { encodeRoom, restoreRoom } from '../server/room-store.js';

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
