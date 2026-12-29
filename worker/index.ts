import { generateRoomCode } from '../src/shared/engine';
import type { RoomConfig } from '../src/shared/types';
import { TileRoom } from './room-do';

export { TileRoom };

interface Env {
  TILE_ROOM: DurableObjectNamespace<TileRoom>;
  ASSETS: Fetcher;
}

const CODE_REGEX = /^[A-Z2-9]{6}$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // 1. Create a new room (returns 6-char unambiguous code)
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        config?: Partial<RoomConfig>;
      };

      const roomCode = generateRoomCode(6);
      const id = env.TILE_ROOM.idFromName(roomCode);
      const stub = env.TILE_ROOM.get(id);

      const initRes = await stub.fetch('https://room.internal/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode, config: body.config }),
      });

      const data = await initRes.json();
      return Response.json(data, { status: 201 });
    }

    // 2. Query room metadata
    const infoMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{6})$/);
    if (infoMatch && request.method === 'GET') {
      const roomCode = infoMatch[1].toUpperCase();
      if (!CODE_REGEX.test(roomCode)) {
        return Response.json({ exists: false, message: '房號格式無效' }, { status: 400 });
      }
      const id = env.TILE_ROOM.idFromName(roomCode);
      const stub = env.TILE_ROOM.get(id);
      // Pass the asking device's player id through, so the room can say whether it holds a seat
      const pid = (url.searchParams.get('pid') ?? '').slice(0, 64);
      const infoUrl = new URL('https://room.internal/info');
      if (pid) infoUrl.searchParams.set('pid', pid);
      return stub.fetch(infoUrl.toString());
    }

    // 3. WebSocket upgrade for room multiplayer
    const wsMatch = url.pathname.match(/^\/ws\/([A-Za-z0-9]{6})$/);
    if (wsMatch) {
      const roomCode = wsMatch[1].toUpperCase();
      if (!CODE_REGEX.test(roomCode)) {
        return new Response('Invalid room code', { status: 400 });
      }
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const id = env.TILE_ROOM.idFromName(roomCode);
      const stub = env.TILE_ROOM.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', roomCode);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    // 4. Static SPA fallback via Workers Assets
    return env.ASSETS.fetch(request);
  },
};
