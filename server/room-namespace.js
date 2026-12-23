import { randomInt } from 'node:crypto';

const MAX_ROOMS = 200;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value);
const cleanName = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12) : '');
const reply = (callback, value) => typeof callback === 'function' && callback(value);

/** Attach one room-based game to a Socket.IO namespace. */
export function attachRoomGame(nsp, { makeRoom, handlers, dispose = () => {}, lanUrls = [], maxRooms = MAX_ROOMS, store = null, hydrate = null }) {
  const rooms = new Map();
  const newCode = () => {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
      if (!rooms.has(code)) return code;
    }
  };
  const broadcast = (room) => {
    for (const player of room.players) {
      if (player.connected && player.socketId) nsp.to(player.socketId).emit('state', room.viewFor(player.id));
    }
  };

  nsp.on('connection', (socket) => {
    socket.emit('hello', { lanUrls });
    const current = () => {
      const room = rooms.get(socket.data.code);
      const playerId = socket.data.playerId;
      if (!room || !room.player(playerId) || room.player(playerId).socketId !== socket.id) return {};
      return { room, pid: playerId };
    };
    const enter = async (room, { name, token, spectator }, callback) => {
      const previous = rooms.get(socket.data.code);
      if (previous && previous !== room) previous.disconnect(socket.id);
      const result = room.join({ token, name: cleanName(name), socketId: socket.id, spectator: !!spectator });
      if (result.error) return reply(callback, { error: result.error });
      socket.data.code = room.code;
      socket.data.playerId = result.player.id;
      if (store) await store.save(room);
      reply(callback, { ok: true, code: room.code });
      socket.emit('state', room.viewFor(result.player.id));
    };
    const on = (event, fn) =>
      socket.on(event, (...args) => {
        const callback = typeof args.at(-1) === 'function' ? args.at(-1) : null;
        const message = args[0] && typeof args[0] === 'object' ? args[0] : {};
        Promise.resolve().then(() => fn(message, callback)).catch((error) => {
          console.error(`[${nsp.name} ${event}]`, error);
          reply(callback, { error: '서버 오류가 났어요' });
        });
      });

    on('create', async (message, callback) => {
      if (!isToken(message.token)) return reply(callback, { error: '잘못된 요청이에요' });
      if (rooms.size >= maxRooms) cleanupRooms(0);
      if (rooms.size >= maxRooms) return reply(callback, { error: '방이 너무 많아요. 잠시 뒤에 다시 시도해 주세요' });
      const code = newCode();
      const room = makeRoom(code, (changed) => {
        broadcast(changed);
        if (store) void store.save(changed).catch((error) => console.error('[room persistence]', error));
      }, message);
      rooms.set(code, room);
      await enter(room, message, callback);
      room.startPractice?.(message.botCount);
    });
    on('join', async (message, callback) => {
      if (!isToken(message.token)) return reply(callback, { error: '잘못된 요청이에요' });
      const code = typeof message.code === 'string' ? message.code.trim().toUpperCase().slice(0, 8) : '';
      let room = rooms.get(code);
      if (!room && store && hydrate) {
        const saved = await store.load(code);
        if (saved) {
          room = hydrate(saved, (changed) => {
            broadcast(changed);
            void store.save(changed).catch((error) => console.error('[room persistence]', error));
          });
          rooms.set(code, room);
        }
      }
      if (!room) return reply(callback, { error: `${code || '그런'} 방이 없어요. 코드를 확인해 주세요` });
      await enter(room, message, callback);
    });
    for (const [event, handler] of Object.entries(handlers)) {
      on(event, async (message, callback) => {
        const { room, pid } = current();
        if (!room) return reply(callback, { error: '방에 들어가 있지 않아요' });
        const execute = () => {
          const result = handler(room, pid, message) ?? {};
          if (result.kickSocket) {
          const target = nsp.sockets.get(result.kickSocket);
          if (target) {
            target.data.code = null;
            target.data.playerId = null;
            target.emit('kicked', { code: room.code });
          }
          }
          delete result.kickSocket;
          return result;
        };
        const result = store ? await store.transact(room, execute) : execute();
        reply(callback, result);
      });
    }
    on('leave', (_message, callback) => {
      const { room, pid } = current();
      if (!room) return reply(callback, { error: '방에 들어가 있지 않아요' });
      room.leave(pid);
      socket.data.code = null;
      socket.data.playerId = null;
      reply(callback, {});
    });
    socket.on('disconnect', () => {
      const { room } = current();
      room?.disconnect(socket.id);
    });
  });

  function cleanupRooms(idleMs = 10 * 60_000) {
    for (const [code, room] of rooms) {
      const someone = room.players.some((player) => player.connected && !player.bot);
      if (!someone && Date.now() - room.lastActive >= idleMs) {
        dispose(room);
        rooms.delete(code);
        if (store) void store.remove(code).catch((error) => console.error('[room persistence]', error));
      }
    }
  }

  return { rooms, dispose, cleanupRooms };
}
