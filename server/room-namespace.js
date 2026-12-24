import { randomInt } from 'node:crypto';

const MAX_ROOMS = 200;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value);
const cleanName = (value) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 12) : '');
const reply = (callback, value) => typeof callback === 'function' && callback(value);

/** Attach one room-based game to a Socket.IO namespace. */
export function attachRoomGame(nsp, { makeRoom, handlers, dispose = () => {}, lanUrls = [], maxRooms = MAX_ROOMS, store = null }) {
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
    const transact = (room, fn, options) => store ? store.transact(room, fn, options) : fn();
    const disconnect = room => transact(room, () => room.disconnect(socket.id));
    const enter = async (room, message, callback, create = false) => {
      const { name, token, spectator, botCount } = message;
      const previous = rooms.get(socket.data.code);
      if (previous && previous !== room) await disconnect(previous);
      const result = await transact(room, () => {
        const joined = room.join({ token, name: cleanName(name), socketId: socket.id, spectator: !!spectator });
        if (!joined.error && create) room.startPractice?.(botCount);
        return joined;
      }, { create });
      if (result.error) return reply(callback, { error: result.error });
      rooms.set(room.code, room);
      socket.data.code = room.code;
      socket.data.playerId = result.player.id;
      if (!socket.connected) return disconnect(room);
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
      const room = makeRoom(code, broadcast, message);
      store?.bind(room);
      await enter(room, message, callback, true);
    });
    on('join', async (message, callback) => {
      if (!isToken(message.token)) return reply(callback, { error: '잘못된 요청이에요' });
      const code = typeof message.code === 'string' ? message.code.trim().toUpperCase().slice(0, 8) : '';
      let room = rooms.get(code);
      if (!room && store && await store.load(code)) {
        room = rooms.get(code);
        if (!room) {
          room = makeRoom(code, broadcast, {});
          store.bind(room);
          rooms.set(code, room);
        }
      }
      if (!room) return reply(callback, { error: `${code || '그런'} 방이 없어요. 코드를 확인해 주세요` });
      await enter(room, message, callback);
    });
    for (const [event, handler] of Object.entries(handlers)) {
      on(event, async (message, callback) => {
        const room = rooms.get(socket.data.code);
        const pid = socket.data.playerId;
        if (!room) return reply(callback, { error: '방에 들어가 있지 않아요' });
        const result = await transact(room, () => {
          // A refresh may have replaced this socket on another server.
          if (room.player(pid)?.socketId !== socket.id) return { error: '새로 접속한 창에서 진행해 주세요' };
          return handler(room, pid, message) ?? {};
        });
        if (result.kickSocket) {
          nsp.to(result.kickSocket).emit('kicked', { code: room.code });
          delete result.kickSocket;
        }
        if (result.error && room.player(pid)?.socketId === socket.id) socket.emit('state', room.viewFor(pid));
        reply(callback, result);
      });
    }
    on('leave', async (_message, callback) => {
      const room = rooms.get(socket.data.code);
      const pid = socket.data.playerId;
      if (room) await transact(room, () => {
        if (room.player(pid)?.socketId === socket.id) room.leave(pid);
      });
      socket.data.code = null;
      socket.data.playerId = null;
      reply(callback, {});
    });
    socket.on('disconnect', () => {
      const room = rooms.get(socket.data.code);
      if (room) Promise.resolve(disconnect(room)).catch(error => console.error('[disconnect]', error));
    });
  });

  function cleanupRooms(idleMs = 10 * 60_000) {
    for (const [code, room] of rooms) {
      const someone = room.players.some((player) => player.connected && !player.bot && (!store || nsp.sockets.has(player.socketId)));
      if (!someone && Date.now() - room.lastActive >= idleMs) {
        dispose(room);
        rooms.delete(code);
        // Redis expires the shared room. Another server may still own live sockets.
      }
    }
  }

  return { rooms, dispose, cleanupRooms };
}
