import type { MatrixEvent, MatrixMessagesResponse } from '../types';
import { matrixRequest, nextTxnId } from './api';
import { state } from './state';

/**
 * MAPPED (close): GET /threads/:threadId/messages
 *   → GET /_matrix/client/v3/rooms/{roomId}/messages  (mapping #10)
 *
 * Matrix paginates with opaque tokens and a dir parameter; the custom API uses
 * an ISO timestamp. We always fetch the most recent N messages (dir=b, no from)
 * and reverse them for oldest-to-newest display.
 *
 * paginationToken: an opaque Matrix pagination token (from a prior response's
 * `end` field), NOT an ISO timestamp. The mapping notes this difference but
 * the two models are not directly compatible.
 */
export async function getMessages(
  roomId: string,
  limit: number = 50,
  paginationToken?: string,
): Promise<MatrixEvent[]> {
  const params: Record<string, string> = {
    dir: 'b',
    limit: String(limit),
  };
  if (paginationToken) params.from = paginationToken;

  const res = await matrixRequest<MatrixMessagesResponse>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/messages`,
    undefined,
    params,
  );

  const messages = res.chunk.filter((e) => e.type === 'm.room.message');

  // Record the newest event ID for read receipts (chunk[0] is newest with dir=b).
  if (messages.length > 0) {
    state.lastEventPerRoom[roomId] = messages[0].event_id;
  }

  // Reverse so display order is oldest-to-newest.
  return messages.reverse();
}

/**
 * MAPPED (close): POST /threads/:threadId/messages
 *   → PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}  (mapping #11)
 *
 * Matrix uses PUT + client-generated txn ID for idempotency; our API uses POST.
 * Matrix also requires msgtype (e.g. m.text); our API takes a plain string.
 */
export async function postMessage(roomId: string, content: string): Promise<string> {
  const txnId = nextTxnId();
  const res = await matrixRequest<{ event_id: string }>(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
    { msgtype: 'm.text', body: content },
  );
  state.lastEventPerRoom[roomId] = res.event_id;
  return res.event_id;
}
