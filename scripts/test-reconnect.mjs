import { io } from 'socket.io-client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
// REDIS_URL=redis://127.0.0.1:6379 node scripts/test-reconnect.mjs 3
// Run against an isolated local Redis instance only.
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(process.env.REDIS_URL).hostname));
const servers = [];
for (let i = 0; i < 2; i++) {
  const { default: server } = await import('../api/holdem.js?worker=' + i);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  servers.push('http://127.0.0.1:' + server.address().port);
}
const login = {
  token: crypto.randomUUID(),
  name: 'tester',
  practice: true,
  botCount: Number(process.argv[2] || 1),
};
let n = 0,
  code,
  me;
async function connect() {
  const s = io(servers[n++ % 2], {
    path: '/api/holdem',
    addTrailingSlash: false,
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  s.on('state', (v) => (s.v = v));
  await once(s, 'connect');
  const r = await s.timeout(5000).emitWithAck(code ? 'join' : 'create', { ...login, code });
  assert.ok(r.ok, JSON.stringify(r));
  code = r.code;
  for (let k = 0; k < 50 && !s.v; k++) await wait(100);
  assert.ok(s.v);
  me ??= s.v.me;
  assert.equal(s.v.me, me);
  return s;
}
let s = await connect(),
  moves = 0,
  seen = new Map();
const cards = (s) => s.v.players.find((p) => p.id === me).cards;
for (let i = 0; i < 2000; i++) {
  await wait(100);
  let v = s.v,
    h = v.hand;
  if (!h) continue;
  if (h.no >= 4) break;
  if (h.street === 'done') {
    continue;
  }
  if (seen.has(h.no)) assert.deepEqual(cards(s), seen.get(h.no));
  seen.set(h.no, cards(s));
  if (!v.actions) continue;
  let old = s;
  if (moves % 2 === 0) old.disconnect();
  s = await connect();
  if (old.connected) old.disconnect();
  assert.deepEqual(cards(s), seen.get(h.no));
  let a = s.v.actions;
  assert.ok(a);
  let type = moves % 2 === 1 && a.canRaise ? 'raise' : a.canCheck ? 'check' : 'call';
  const payload = { type, amount: a.minTo, handNo: h.no, turnId: s.v.hand.turnId };
  const result = await s.timeout(5000).emitWithAck('action', payload);
  console.log(code, h.no, h.street, type, result);
  assert.ok(!result.error);
  moves++;
  const duplicate = await s.timeout(5000).emitWithAck('action', payload);
  assert.ok(duplicate.error);
}
assert.ok(s.v.hand.no >= 4);
console.log('PASS', moves);
await s.timeout(3000).emitWithAck('leave', {});
process.exit();
