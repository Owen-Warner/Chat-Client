/**
 * @typedef {{
 *   accessToken: string|null,
 *   currentUserId: string|null,
 *   activeRoomId: string|null,
 *   rooms: {roomId: string, name: string}[],
 *   lastEventPerRoom: Record<string, string>,
 *   txnCounter: number,
 *   currentPowerLevels: object|null,
 *   pollTimer: ReturnType<typeof setInterval>|null,
 * }} AppState
 */

/** @type {AppState} */
export const state = {
  accessToken: null,
  currentUserId: null,
  activeRoomId: null,
  rooms: [],
  lastEventPerRoom: {},
  txnCounter: Date.now(),
  currentPowerLevels: null,
  pollTimer: null,
};
