export const state = {
  accessToken: null as string | null,
  currentUserId: null as string | null,
  activeRoomId: null as string | null,
  lastEventPerRoom: {} as Record<string, string>,
  txnCounter: Date.now(),
};
