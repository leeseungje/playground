import http from 'http';
import { Server } from 'socket.io';
import { createClient } from 'redis';
import { createAdapter } from '@socket.io/redis-streams-adapter';
import { attachRoomGame } from '../server/room-namespace.js';
import { holdemGame } from '../server/holdem-game.js';
import { createRoomStore, hydrateRoom } from '../server/room-store.js';

const server = http.createServer();
const io = new Server(server, {
  // Vercel routes this file at /api/holdem. Keep Socket.IO on the exact
  // function URL so the platform can perform the WebSocket upgrade directly.
  path: '/api/holdem',
  addTrailingSlash: false,
  cors: { origin: true },
  pingInterval: 12_000,
  pingTimeout: 8_000,
});

let store = null;
if (process.env.REDIS_URL) {
  const redis = createClient({ url: process.env.REDIS_URL });
  redis.on('error', (error) => console.error('[redis]', error.message));
  await redis.connect();
  io.adapter(createAdapter(redis));
  store = createRoomStore(redis);
}

const game = attachRoomGame(io.of('/'), { ...holdemGame, lanUrls: [], store, hydrate: hydrateRoom });
setInterval(() => game.cleanupRooms(), 60_000).unref?.();

export default server;
