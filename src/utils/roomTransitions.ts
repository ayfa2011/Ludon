import { LudoRoomDoc, PlayerColor } from '../types';

export interface StartTransitionResult {
  action: 'proceed' | 'noop_already_started' | 'reject';
  nextRoundNumber?: number;
  reason?: string;
}

/**
 * Validates Start Match and Rematch transitions against latest server state.
 * If a timed-out Start/Rematch already committed cleanly on the server,
 * returns 'noop_already_started' so retrying does not reset an active match.
 */
export function evaluateStartOrRematchTransition(params: {
  latestStatus: 'open' | 'closed';
  latestRoundState: 'lobby' | 'active' | 'round_over';
  latestRoundNumber: number;
  memberCount: number;
  expectedRoundNumber: number;
  isRematch: boolean;
}): StartTransitionResult {
  const {
    latestStatus,
    latestRoundState,
    latestRoundNumber,
    memberCount,
    expectedRoundNumber,
    isRematch,
  } = params;

  if (latestStatus === 'closed') {
    return { action: 'reject', reason: 'This room has been closed.' };
  }
  if (memberCount < 2) {
    return {
      action: 'reject',
      reason: 'At least 2 players are required to start.',
    };
  }

  const targetRoundNumber = isRematch
    ? expectedRoundNumber + 1
    : expectedRoundNumber;
  const expectedPrevState = isRematch ? 'round_over' : 'lobby';

  if (
    latestRoundState === 'active' &&
    latestRoundNumber === targetRoundNumber
  ) {
    return { action: 'noop_already_started' };
  }

  if (
    latestRoundState !== expectedPrevState ||
    latestRoundNumber !== expectedRoundNumber
  ) {
    return {
      action: 'reject',
      reason: 'Round state already changed on the server.',
    };
  }

  return {
    action: 'proceed',
    nextRoundNumber: targetRoundNumber,
  };
}

export type TurnRetryPayload =
  | {
      type: 'roll';
      isAuto: boolean;
      rolled: number;
      expectedRoomCode: string;
      expectedRoundNumber: number;
      expectedTurnColor: PlayerColor;
      expectedTurnDeadlineMs: number;
      expectedDiceValue: number;
      expectedConsecutiveSixes: number;
    }
  | {
      type: 'move';
      isAuto: boolean;
      tokenId: number;
      expectedRoomCode: string;
      expectedRoundNumber: number;
      expectedTurnColor: PlayerColor;
      expectedDiceValue: number;
      expectedTurnDeadlineMs: number;
    }
  | {
      type: 'recover';
      expectedRoomCode: string;
      expectedRoundNumber: number;
      expectedTurnColor: PlayerColor;
      expectedTurnDeadlineMs: number;
    };

/**
 * Checks whether a queued retry still matches the current authoritative room state.
 * If the timed-out action already succeeded on the server (or the turn moved on),
 * returns false so the client clears retry UI instead of sending a duplicate write.
 */
export function doesRetryMatchRoomState(
  retry: TurnRetryPayload,
  room: Pick<
    LudoRoomDoc,
    | 'roomCode'
    | 'status'
    | 'roundState'
    | 'roundNumber'
    | 'turnColor'
    | 'turnDeadlineMs'
    | 'awaitingMove'
    | 'diceValue'
    | 'consecutiveSixes'
  > | null
): boolean {
  if (!room || room.status !== 'open' || room.roundState !== 'active') {
    return false;
  }
  if (
    room.roomCode !== retry.expectedRoomCode ||
    room.roundNumber !== retry.expectedRoundNumber ||
    room.turnColor !== retry.expectedTurnColor ||
    room.turnDeadlineMs !== retry.expectedTurnDeadlineMs
  ) {
    return false;
  }

  if (retry.type === 'roll') {
    return (
      room.awaitingMove === false &&
      room.diceValue === retry.expectedDiceValue &&
      room.consecutiveSixes === retry.expectedConsecutiveSixes
    );
  }

  if (retry.type === 'move') {
    return (
      room.awaitingMove === true &&
      room.diceValue === retry.expectedDiceValue
    );
  }

  return room.awaitingMove === true;
}
