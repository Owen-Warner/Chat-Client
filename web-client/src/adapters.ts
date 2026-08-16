import { MatrixEvent as SDKEvent } from 'matrix-js-sdk';
import type { MatrixEvent } from './types.js';

export function sdkEventToLocal(e: SDKEvent): MatrixEvent {
  const content = e.getContent() as Record<string, unknown>;
  if (e.isDecryptionFailure()) {
    content.body = '(decryption failed)';
    content._decryptionFailed = true;
  }
  return {
    event_id: e.getId()!,
    type: e.getType(),
    sender: e.getSender()!,
    origin_server_ts: e.getTs(),
    content,
  };
}
