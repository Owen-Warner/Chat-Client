import { createClient, MatrixClient, ClientEvent, RoomEvent, RoomMemberEvent } from 'matrix-js-sdk';
import { state } from './state.js';
import { sdkEventToLocal } from './adapters.js';
import type { MatrixEvent, Room } from './types.js';

let _client: MatrixClient | null = null;
const LAST_SESSION_KEY = 'matrix-last-session'; // stored as "userId::deviceId"

export function getClient(): MatrixClient {
  if (!_client) throw new Error('Matrix client not initialized');
  return _client;
}

export function hasClient(): boolean {
  return _client !== null;
}

export async function initClient(
  userId: string,
  accessToken: string,
  deviceId: string,
  onRoomListUpdate: (rooms: Room[]) => void,
  onMessage: (roomId: string, events: MatrixEvent[]) => void,
  onTyping: (names: string[]) => void,
  onRoomRefresh: (roomId: string) => void,
  onMemberUpdate: (roomId: string) => void,
): Promise<MatrixClient> {
  if (_client) await destroyClient();

  // Clear crypto stores when the session changes (different user or different device) to prevent
  // "account in the store does not match the account in the constructor".
  const sessionKey = `${userId}::${deviceId}`;
  const lastSession = localStorage.getItem(LAST_SESSION_KEY);
  if (lastSession !== null && lastSession !== sessionKey) {
    await clearCryptoStores();
  }
  localStorage.setItem(LAST_SESSION_KEY, sessionKey);

  _client = createClient({
    baseUrl: window.location.origin,
    accessToken,
    userId,
    deviceId,
  });

  await _client.initRustCrypto();
  registerListeners(_client, onRoomListUpdate, onMessage, onTyping, onRoomRefresh, onMemberUpdate);
  await _client.startClient({ initialSyncLimit: 20 });

  return _client;
}

export async function destroyClient(): Promise<void> {
  if (_client) {
    _client.stopClient();
    _client = null;
  }
}

async function clearCryptoStores(): Promise<void> {
  if (!('databases' in indexedDB)) return;
  try {
    const dbs = await (indexedDB as typeof indexedDB & { databases(): Promise<{ name?: string }[]> }).databases();
    await Promise.all(
      dbs
        .filter(db => db.name && /matrix.*(sdk|rust|crypto)/i.test(db.name))
        .map(db => new Promise<void>(resolve => {
          const req = indexedDB.deleteDatabase(db.name!);
          // onblocked fires when other tabs still have the DB open; resolve anyway
          // so we don't hang — the deletion will complete once those connections close.
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        })),
    );
    // Brief pause so the old client's WASM connections have time to close before
    // initRustCrypto opens the same database for the new account.
    await new Promise(r => setTimeout(r, 300));
  } catch { /* non-fatal — worst case initRustCrypto will throw a clearer error */ }
}

function registerListeners(
  sdkClient: MatrixClient,
  onRoomListUpdate: (rooms: Room[]) => void,
  onMessage: (roomId: string, events: MatrixEvent[]) => void,
  onTyping: (names: string[]) => void,
  onRoomRefresh: (roomId: string) => void,
  onMemberUpdate: (roomId: string) => void,
): void {
  sdkClient.on(ClientEvent.Sync, (syncState) => {
    if (syncState !== 'PREPARED' && syncState !== 'SYNCING') return;
    const myUserId = sdkClient.getUserId();
    const rooms = sdkClient.getRooms()
      .filter(r => {
        const member = myUserId ? r.getMember(myUserId) : null;
        return !member || member.membership === 'join';
      })
      .map(r => ({ roomId: r.roomId, name: r.name || r.roomId }));
    onRoomListUpdate(rooms);
  });

  sdkClient.on(RoomEvent.Timeline, (event, room, toStartOfTimeline) => {
    if (!room || toStartOfTimeline) return;
    if (room.roomId !== state.activeRoomId) return;
    const type = event.getType();
    if (type === 'm.room.redaction' || (type === 'm.room.message' && event.isRelation('m.replace')) || type === 'm.reaction') {
      onRoomRefresh(room.roomId);
      return;
    }
    // Nickname or name-color state event — refresh display names for all visible messages.
    if (type === 'm.room.member' || type === 'com.example.name_color') {
      onMemberUpdate(room.roomId);
      return;
    }
    if (type !== 'm.room.message') return;
    onMessage(room.roomId, [sdkEventToLocal(event)]);
  });

  sdkClient.on(RoomMemberEvent.Typing, (_event, _member) => {
    if (!state.activeRoomId) return;
    const room = sdkClient.getRoom(state.activeRoomId);
    if (!room) return;
    const names = room.getMembers()
      .filter(m => m.typing && m.userId !== state.currentUserId)
      .map(m => m.name);
    onTyping(names);
  });
}
