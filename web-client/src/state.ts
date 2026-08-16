export interface AppState {
  currentUserId: string | null;
  displayName: string | null;
  activeRoomId: string | null;
  currentPowerLevels: Record<string, unknown> | null;
  typingTimer: ReturnType<typeof setTimeout> | null;
}

export const state: AppState = {
  currentUserId: null,
  displayName: null,
  activeRoomId: null,
  currentPowerLevels: null,
  typingTimer: null,
};
