import { matrixRequest } from './api';
import { state } from './state';
import { getMessages } from './messages';

/**
 * MISSING FROM MAPPING — two endpoints:
 *
 *   POST /_matrix/client/v3/rooms/{roomId}/receipt/m.read/{eventId}
 *   POST /_matrix/client/v3/rooms/{roomId}/read_markers
 *
 * PUT /session/active-thread has no Matrix equivalent (mapping #22).
 * The best available proxy is sending a read receipt and setting read markers,
 * which tell the homeserver the user has read up to a given event. Neither
 * endpoint appears in MATRIX-MAPPING.md because the mapping concluded "no match"
 * and listed no approximation.
 *
 * If no event has been loaded for the room yet, this function fetches the
 * latest message first so there is something to mark as read.
 */
export async function setActiveThread(roomId: string): Promise<void> {
  state.activeRoomId = roomId;

  if (!state.lastEventPerRoom[roomId]) {
    try {
      await getMessages(roomId, 1);
    } catch {
      // Room may be empty or inaccessible — proceed without a receipt.
    }
  }

  const eventId = state.lastEventPerRoom[roomId];
  if (!eventId) {
    console.log('  (No events in room — active thread set client-side only.)');
    return;
  }

  try {
    await matrixRequest(
      'POST',
      `/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`,
      {},
    );
    console.log(`  Read receipt sent for event ${eventId}`);
  } catch (e) {
    console.warn(`  (Read receipt failed: ${(e as Error).message})`);
  }

  try {
    await matrixRequest(
      'POST',
      `/rooms/${encodeURIComponent(roomId)}/read_markers`,
      { 'm.fully_read': eventId, 'm.read': eventId },
    );
    console.log('  Read markers updated.');
  } catch (e) {
    console.warn(`  (Read markers failed: ${(e as Error).message})`);
  }
}
