import type { MatrixRoom } from '../types';
import { matrixRequest } from './api';

/**
 * MAPPED (partial): GET /threads → GET /_matrix/client/v3/joined_rooms  (mapping #6)
 * Returns only room IDs; names need a separate call per room.
 *
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.name
 *   The mapping notes the general /state endpoint (#8) but not this specific
 *   sub-path, which is what clients actually use to read a room's display name.
 */
export async function listRooms(): Promise<MatrixRoom[]> {
  const res = await matrixRequest<{ joined_rooms: string[] }>('GET', '/joined_rooms');

  const rooms: MatrixRoom[] = [];
  for (const roomId of res.joined_rooms) {
    let name = roomId;
    try {
      const ev = await matrixRequest<{ name: string }>(
        'GET',
        `/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
      );
      name = (ev.name && ev.name.trim()) || roomId;
    } catch {
      // No name state event — fall back to room ID.
    }
    rooms.push({ roomId, name });
  }
  return rooms;
}

/**
 * MAPPED (close): POST /threads → POST /_matrix/client/v3/createRoom  (mapping #7)
 */
export async function createRoom(name: string, isPublic: boolean): Promise<string> {
  const res = await matrixRequest<{ room_id: string }>('POST', '/createRoom', {
    name,
    visibility: isPublic ? 'public' : 'private',
    preset: isPublic ? 'public_chat' : 'private_chat',
  });
  return res.room_id;
}

/**
 * MISSING FROM MAPPING: POST /_matrix/client/v3/join/{roomIdOrAlias}
 *
 * Our custom API has no join step — canRead implicitly grants access. In Matrix
 * a client must explicitly join a room before reading or posting. This has no
 * row in MATRIX-MAPPING.md because the mapping focused on logical equivalence;
 * the join prerequisite simply doesn't exist in the custom model.
 */
export async function joinRoom(roomId: string): Promise<void> {
  await matrixRequest('POST', `/join/${encodeURIComponent(roomId)}`, {});
}
