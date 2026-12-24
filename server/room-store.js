import { Room } from './game.js';

const RUNTIME_KEYS = new Set([
  'onChange', 'now', 'schedule', 'turnCancel', 'flowCancel',
  'goblinSpawnCancel', 'goblinExpireCancel', 'loanRequestTimers', 'dropTimers',
]);

function resumeFlow(room) {
  if (!room.flowKind || !Number.isFinite(room.flowDueAt)) return false;
  const delay = Math.max(0, room.flowDueAt - room.now());
  const kind = room.flowKind;
  const callbacks = {
    showdown: () => room.showdown(),
    advanceStreet: () => {
      if (!room.hand) return;
      const hand = room.hand;
      room.dealStreet();
      for (const seat of hand.seats) if (!seat.folded && !seat.allIn) seat.lastAction = null;
      room.proceed(hand.buttonIdx + 1);
    },
    runout: () => {
      if (!room.hand) return;
      if (room.hand.street === 'river') return room.showdown();
      room.dealStreet();
      room.runout();
    },
    nextHand: () => { if (room.running) room.startHand(); },
  };
  const callback = callbacks[kind];
  if (!callback) return false;
  room.later(delay, callback, kind);
  return true;
}

export function encodeRoom(room) {
  const state = {};
  for (const [key, value] of Object.entries(room)) {
    if (RUNTIME_KEYS.has(key) || typeof value === 'function') continue;
    state[key] = value;
  }
  return JSON.stringify(state, (_key, value) => {
    if (value instanceof Map) return { __roomMap: [...value] };
    if (value instanceof Set) return { __roomSet: [...value] };
    return value;
  });
}

function decodeRoom(raw) {
  const state = JSON.parse(raw, (_key, value) => {
    if (value && Array.isArray(value.__roomMap)) return new Map(value.__roomMap);
    if (value && Array.isArray(value.__roomSet)) return new Set(value.__roomSet);
    return value;
  });
  return state;
}

export function hydrateRoom(raw, onChange) {
  const state = decodeRoom(raw);
  return applyState(new Room(state.code, { onChange }), state);
}

// Only schedule callbacks on the live room. A temporary hydrated copy would
// keep broadcasting and saving a competing hand after the next action.
function applyState(room, state) {
  delete state.dropTimers;
  Object.assign(room, state);
  room.dropTimers = new Map();
  for (const p of room.players) {
    if (!p.connected && !p.leaving && !p.bot) room.scheduleDrop(p, p.dropAt);
  }
  for (const [id, vote] of room.kickVotes ?? []) room.scheduleKickExpiry(id, vote);
  room.turnCancel = null;
  room.flowCancel = null;
  room.goblinSpawnCancel = null;
  room.goblinExpireCancel = null;
  room.loanRequestTimers = new Map();
  // JSON restores seat.p as a duplicate object. Reconnect each hand seat to
  // the canonical player entry so chip changes appear in the room state.
  for (const seat of room.hand?.seats ?? []) {
    const player = room.player(seat.id);
    if (player) seat.p = player;
  }
  // A function recycle clears native timers. Resume the pending player turn
  // from the restored hand so a recovered room does not remain frozen.
  if (!resumeFlow(room) && room.hand && room.hand.street !== 'done' && room.currentSeat?.()) {
    room.scheduleTurn();
  }
  if (room.goblin?.id) {
    const id = room.goblin.id;
    const remaining = room.goblin.expiresAt - room.now();
    if (remaining <= 0) {
      room.goblin = null;
      room.emit('goblinEscape', { id });
      room.changed();
    } else {
      room.goblinExpireCancel = room.schedule(() => {
        if (room.goblin?.id !== id) return;
        room.goblin = null;
        room.goblinExpireCancel = null;
        room.emit('goblinEscape', { id });
        room.changed();
      }, remaining);
    }
  }
  for (const [id, request] of room.loanRequests) {
    const expire = () => {
      room.loanRequestTimers.delete(id);
      if (room.loanRequests.delete(id)) {
        room.say(`${request.borrowerName}님의 외상 요청이 시간 초과로 만료됐어요.`);
        room.changed();
      }
    };
    const remaining = request.expiresAt - room.now();
    if (remaining <= 0) expire();
    else room.loanRequestTimers.set(id, room.schedule(expire, remaining));
  }
  return room;
}

export function restoreRoom(room, raw) {
  const state = decodeRoom(raw);
  for (const cancel of room.loanRequestTimers.values()) cancel();
  for (const cancel of room.dropTimers?.values() ?? []) cancel?.();
  for (const vote of room.kickVotes?.values() ?? []) vote.cancel?.();
  room.clearTurnTimer?.();
  room.clearFlowTimer?.();
  room.goblinSpawnCancel?.();
  room.goblinExpireCancel?.();
  for (const key of Object.keys(room)) {
    if (!RUNTIME_KEYS.has(key)) delete room[key];
  }
  return applyState(room, state);
}

export function createRoomStore(redis) {
  const key = (code) => `holdem:room:${code}`;
  const pending = new WeakMap();
  const snapshots = new WeakMap();
  return {
    // Restoring a newer snapshot cancels callbacks from the previous state.
    bind(room) {
      const schedule = room.schedule;
      room.schedule = (fn, ms) => {
        let cancelled = false;
        const cancel = schedule(() => {
          if (cancelled) return;
          this.transact(room, () => {
            if (!cancelled) fn();
          }).catch(error => console.error('[room timer]', error));
        }, ms);
        return () => { cancelled = true; cancel(); };
      };
    },
    async load(code) { return redis.get(key(code)); },
    transact(room, operation, options) {
      // Serialize access to this in-memory instance, even while awaiting Redis.
      const previous = pending.get(room) ?? Promise.resolve();
      const task = previous.then(() => this.commit(room, operation, options));
      pending.set(room, task.catch(() => {}));
      return task;
    },
    async commit(room, operation, { create = false } = {}) {
      // A worker can freeze as soon as its socket closes. Never hold a
      // distributed lock across requests. Only publish a successful CAS.
      const deadline = Date.now() + 6000;
      do {
        const latest = await redis.get(key(room.code));
        if (create && latest) return { error: '방 코드가 겹쳤어요. 다시 시도해 주세요' };
        if (!create && !latest) return { error: '방을 찾을 수 없어요' };
        const notify = room.onChange;
        let dirty = false;
        let result;
        room.onChange = () => { dirty = true; };
        try {
          if (latest && snapshots.get(room) !== latest) restoreRoom(room, latest);
          result = operation();
          if (dirty || create) {
            room.revision = (room.revision ?? 0) + 1;
            const raw = encodeRoom(room);
            const saved = create
              ? await redis.set(key(room.code), raw, { NX: true, EX: 86400 })
              : await redis.eval(
                "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('set', KEYS[1], ARGV[2], 'EX', 86400) return 1",
                { keys: [key(room.code)], arguments: [latest, raw] });
            if (!saved) {
              snapshots.delete(room);
              continue;
            }
            snapshots.set(room, raw);
          } else snapshots.set(room, latest);
        } catch (error) {
          snapshots.delete(room);
          throw error;
        } finally {
          room.onChange = notify;
        }
        if (dirty) notify(room);
        return result;
      } while (Date.now() < deadline);
      return { error: '방 상태가 변경됐어요. 다시 시도해 주세요' };
    },
  };
}
