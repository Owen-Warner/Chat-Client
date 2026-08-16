export interface MatrixLoginResponse {
  access_token: string;
  user_id: string;
  device_id: string;
}

export interface MatrixRoom {
  roomId: string;
  name: string;
}

export interface MatrixEvent {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  unsigned?: { age?: number };
}

export interface MatrixMessagesResponse {
  start: string;
  end?: string;
  chunk: MatrixEvent[];
}

export interface MatrixPowerLevels {
  users?: Record<string, number>;
  users_default?: number;
  events_default?: number;
  state_default?: number;
  ban?: number;
  kick?: number;
  redact?: number;
  [key: string]: unknown;
}

export interface MatrixJoinRules {
  join_rule: 'public' | 'invite' | 'knock' | 'restricted';
}

export interface MatrixSummaryState {
  summary?: string;
  generated_at?: string;
}
