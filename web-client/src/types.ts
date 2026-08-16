export interface Room {
  roomId: string;
  name: string;
}

export interface MatrixEvent {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
}

export interface PowerLevels {
  users?: Record<string, number>;
  users_default?: number;
  events_default?: number;
  [key: string]: unknown;
}

export interface JoinRules {
  join_rule: 'public' | 'invite' | 'knock' | 'restricted';
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  myReactionEventId: string | null;
}

export interface RoomShellCallbacks {
  onSend: () => void;
  onPerms: () => void;
  onSummary: () => void;
  onNickname: () => void;
  onMembers: () => void;
  onMic: () => void;
  onSearchToggle: () => void;
  onImageUpload: (file: File) => void;
  onPinned: () => void;
  onDeleteRoom: () => void;
}
