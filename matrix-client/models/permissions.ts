import type { MatrixPowerLevels, MatrixJoinRules } from '../types';
import { matrixRequest } from './api';

/**
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels
 *
 * The mapping covers only the PUT side (#15-#19). However, Matrix requires the
 * entire power_levels event to be re-sent on every update — you cannot send a
 * partial diff. A GET is therefore mandatory before any PUT, but was omitted
 * from the mapping because it focused on logical equivalence not workflow.
 */
export async function getPowerLevels(roomId: string): Promise<MatrixPowerLevels> {
  return matrixRequest<MatrixPowerLevels>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
  );
}

/**
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules
 *
 * Same gap as above — only the PUT side is mapped (#15).
 */
export async function getJoinRules(roomId: string): Promise<MatrixJoinRules> {
  return matrixRequest<MatrixJoinRules>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`,
  );
}

/**
 * MAPPED (partial): PUT /threads/:threadId/permissions
 *   → PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels  (mapping #15)
 *   + PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules     (mapping #15)
 *
 * defaultCanRead  maps to join_rule: public vs invite
 * defaultCanPost  maps to events_default: 0 (open) vs 50 (moderator-only)
 */
export async function setPermissions(
  roomId: string,
  defaultCanRead: boolean,
  defaultCanPost: boolean,
): Promise<void> {
  // Must read before writing — power_levels is a replace-all state event.
  const currentPl = await getPowerLevels(roomId);

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
    { ...currentPl, events_default: defaultCanPost ? 0 : 50, users_default: 0 },
  );

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`,
    { join_rule: defaultCanRead ? 'public' : 'invite' },
  );
}

/**
 * Per-user override — maps to the `users` map in m.room.power_levels  (mapping #18)
 * canPost=true  → level 0  (can post)
 * canPost=false → level 50 (read-only; level below events_default threshold)
 * canPost=null  → remove entry (revert to users_default)
 */
export async function setUserPermission(
  roomId: string,
  userId: string,
  canPost: boolean | null,
): Promise<void> {
  const currentPl = await getPowerLevels(roomId);
  const users: Record<string, number> = { ...(currentPl.users ?? {}) };

  if (canPost === null) {
    delete users[userId];
  } else {
    users[userId] = canPost ? 0 : 50;
  }

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
    { ...currentPl, users },
  );
}
