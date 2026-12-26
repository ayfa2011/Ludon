export type PlayerColor = 'red' | 'green' | 'yellow' | 'blue';

export type ThemeMode = 'light' | 'dark';

export interface UserProfile {
  uid: string;
  displayName: string;
  avatarData: string;
}

export interface RoomMember {
  uid: string;
  displayName: string;
  avatarData: string;
}

export interface RoomReaction {
  id: string;
  uid: string;
  senderName: string;
  kind: 'emoji' | 'chat';
  text: string;
}

export interface LudoRoomDoc {
  roomCode: string;
  hostUid: string;
  status: 'open' | 'closed';
  roundState: 'lobby' | 'active' | 'round_over';
  roundNumber: number;
  memberUids: string[];
  seats: Record<PlayerColor, string | null>;
  tokens: Record<PlayerColor, number[]>;
  captures: Record<PlayerColor, number>;
  placements: PlayerColor[];
  turnColor: PlayerColor;
  diceValue: number;
  awaitingMove: boolean;
  consecutiveSixes: number;
  turnDeadlineMs: number;
  lastEvent: string;
  updatedAt?: { toMillis?: () => number } | null;
}
