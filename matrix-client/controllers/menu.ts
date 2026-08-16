import { state } from '../models/state';
import { listRooms, createRoom, joinRoom } from '../models/rooms';
import { getMessages, postMessage } from '../models/messages';
import { getPowerLevels, getJoinRules, setPermissions, setUserPermission } from '../models/permissions';
import { setActiveThread } from '../models/session';
import { getCachedSummary, storeSummary, generateSummary, anthropic, SUMMARY_EVENT_TYPE } from '../models/summary';
import { ask, header, printRoom, printMessage } from '../views/console';

export async function menuListRooms(): Promise<void> {
  header('Threads (Joined Rooms)');
  console.log('Fetching…');
  const rooms = await listRooms();
  if (rooms.length === 0) {
    console.log('  You are not in any rooms. Use option 8 to join one.');
    return;
  }
  console.log(`\n  ${rooms.length} room(s):\n`);
  for (const room of rooms) printRoom(room, room.roomId === state.activeRoomId);
}

export async function menuViewMessages(): Promise<void> {
  header('View Messages');

  const defaultRoom = state.activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  const limitStr = (await ask('Max messages [50]: ')).trim();
  const limit = parseInt(limitStr, 10) || 50;

  // Auto-join: Matrix requires membership before reading the timeline.
  try {
    await joinRoom(roomId);
  } catch {
    // Already joined or public room — ignore the error and proceed.
  }

  console.log(`\nFetching up to ${limit} messages…`);
  const messages = await getMessages(roomId, limit);
  if (messages.length === 0) {
    console.log('  No messages found.');
    return;
  }
  console.log(`\n  ${messages.length} message(s):\n`);
  for (const msg of messages) printMessage(msg);
}

export async function menuPostMessage(): Promise<void> {
  header('Post Message');

  const defaultRoom = state.activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  const content = (await ask('Message: ')).trim();
  if (!content) { console.log('Empty message — aborted.'); return; }

  // Auto-join before posting if not already a member.
  try {
    await joinRoom(roomId);
  } catch {
    // Already a member.
  }

  const eventId = await postMessage(roomId, content);
  console.log(`\nSent. event_id: ${eventId}`);
}

export async function menuCreateRoom(): Promise<void> {
  header('Create New Thread (Room)');

  const name = (await ask('Thread name: ')).trim();
  if (!name) { console.log('Name required.'); return; }

  const pubAnswer = (await ask('Public (anyone can read/join)? [Y/n]: ')).trim();
  const isPublic = !pubAnswer.toLowerCase().startsWith('n');

  const roomId = await createRoom(name, isPublic);
  console.log(`\nCreated: ${roomId}`);
  console.log(`Name   : ${name}`);
  console.log(`Access : ${isPublic ? 'public' : 'invite-only'}`);
}

export async function menuSetPermissions(): Promise<void> {
  header('Thread Permissions');

  const defaultRoom = state.activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  // Show current state so the user can make an informed choice.
  console.log('\nFetching current permissions…');
  try {
    const [pl, jr] = await Promise.all([getPowerLevels(roomId), getJoinRules(roomId)]);
    const canReadNow = jr.join_rule === 'public';
    const canPostNow = (pl.events_default ?? 0) === 0;
    console.log(`  Current: defaultCanRead=${canReadNow}  defaultCanPost=${canPostNow}`);
    if (pl.users && Object.keys(pl.users).length > 0) {
      console.log('  Per-user overrides:');
      for (const [uid, level] of Object.entries(pl.users)) {
        console.log(`    ${uid}: level ${level} (${level >= 50 ? 'read-only' : 'can post'})`);
      }
    }
  } catch (e) {
    console.warn(`  (Could not read current state: ${(e as Error).message})`);
  }

  const readAnswer = (await ask('\nDefault can read? [Y/n]: ')).trim();
  const defaultCanRead = !readAnswer.toLowerCase().startsWith('n');

  const postAnswer = (await ask('Default can post? [Y/n]: ')).trim();
  const defaultCanPost = !postAnswer.toLowerCase().startsWith('n');

  await setPermissions(roomId, defaultCanRead, defaultCanPost);
  console.log('\nDefault permissions updated.');
  console.log(`  join_rule      : ${defaultCanRead ? 'public' : 'invite'}`);
  console.log(`  events_default : ${defaultCanPost ? '0 (open)' : '50 (moderator-only)'}`);

  const overrideAnswer = (await ask('\nSet per-user override? [y/N]: ')).trim();
  if (overrideAnswer.toLowerCase().startsWith('y')) {
    const userId = (await ask('User ID (e.g. @bob:localhost): ')).trim();
    if (!userId) { console.log('No user ID.'); return; }
    const answer = (await ask('Allow post? [y / n / remove]: ')).trim().toLowerCase();
    const canPost = answer.startsWith('y') ? true : answer.startsWith('n') ? false : null;
    await setUserPermission(roomId, userId, canPost);
    console.log(
      `  Override for ${userId}: ${canPost === null ? 'removed (reverts to default)' : canPost ? 'can post' : 'read-only'}`,
    );
  }
}

export async function menuSwitchActiveThread(): Promise<void> {
  header('Switch Active Thread');

  const roomId = (await ask('Room ID to activate (blank to deselect): ')).trim();

  if (!roomId) {
    state.activeRoomId = null;
    console.log('\nActive thread cleared.');
    console.log('(Client-side only — Matrix has no server-side active-thread concept.)');
    return;
  }

  // Attempt auto-join so we can send a read receipt.
  try {
    await joinRoom(roomId);
  } catch {
    // Already a member.
  }

  await setActiveThread(roomId);
  console.log(`\nActive thread: ${roomId}`);
  console.log('(Read receipt + read_markers sent as the closest Matrix proxy for active-thread.)');
}

export async function menuGetSummary(): Promise<void> {
  header('Thread Summary');

  const defaultRoom = state.activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  // Show cached summary if one exists.
  const cached = await getCachedSummary(roomId);
  if (cached?.summary) {
    console.log(`\n=== Cached summary (generated ${cached.generated_at ?? 'unknown'}) ===`);
    console.log(cached.summary);
    const regen = (await ask('\nRegenerate? [y/N]: ')).trim();
    if (!regen.toLowerCase().startsWith('y')) return;
  }

  console.log('\nGenerating…');
  const summary = await generateSummary(roomId);
  console.log('\n=== Summary ===');
  console.log(summary);

  if (anthropic) {
    const save = (await ask('\nStore as room state event? [Y/n]: ')).trim();
    if (!save.toLowerCase().startsWith('n')) {
      try {
        await storeSummary(roomId, summary);
        console.log(`Stored as ${SUMMARY_EVENT_TYPE} state event.`);
      } catch (e) {
        console.warn(`Could not store: ${(e as Error).message}`);
      }
    }
  }
}

export async function menuJoinRoom(): Promise<void> {
  header('Join Room');
  const roomId = (await ask('Room ID or alias: ')).trim();
  if (!roomId) { console.log('No room ID.'); return; }
  await joinRoom(roomId);
  console.log(`\nJoined ${roomId}`);
}
