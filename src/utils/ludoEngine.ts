import { PlayerColor } from '../types';

// Clockwise visual order matching the base board:
// Red (Bottom-Left) -> Green (Top-Left) -> Yellow (Top-Right) -> Blue (Bottom-Right)
export const PLAYER_ORDER: PlayerColor[] = ['red', 'green', 'yellow', 'blue'];

// Rotation in degrees so the player's own corner always moves to Bottom-Left
export const BOARD_ROTATION_DEG: Record<PlayerColor, number> = {
  red: 0,
  green: -90,
  yellow: 180,
  blue: 90,
};

export function getBoardRotationDeg(color: PlayerColor | null | undefined): number {
  return color ? BOARD_ROTATION_DEG[color] : 0;
}

// 52-cell outer clockwise track [row, col] on 15x15 grid matching image_ba7d70ac.png
export const OUTER_TRACK: [number, number][] = [
  // Red start (13,6) -> up to (9,6) -> left along (8,5..0) -> (7,0) -> (6,0)
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 0], [6, 0],
  // Green start (6,1) -> right to (6,5) -> up along (5..0,6) -> (0,7) -> (0,8)
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
  [0, 7], [0, 8],
  // Yellow start (1,8) -> down to (5,8) -> right along (6,9..14) -> (7,14) -> (8,14)
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  [7, 14], [8, 14],
  // Blue start (8,13) -> left to (8,9) -> down along (9..14,8) -> (14,7) -> (14,6)
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  [14, 7], [14, 6],
];

export const START_TRACK_INDEX: Record<PlayerColor, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

// Safe squares: 4 colored starts + 4 star squares
export const SAFE_TRACK_INDICES = new Set<number>([0, 8, 13, 21, 26, 34, 39, 47]);

// Home lanes (progress 51..55) matching image_ba7d70ac.png
export const HOME_STRETCH: Record<PlayerColor, [number, number][]> = {
  red: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
  green: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  yellow: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  blue: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
};

// Exact board coordinates (in 15x15 grid units) for each player's Home Gate entrance
export const HOME_GATE_POSITIONS: Record<PlayerColor, { row: number; col: number }> = {
  red: { row: 13.92, col: 7.5 },
  green: { row: 7.5, col: 1.08 },
  yellow: { row: 1.08, col: 7.5 },
  blue: { row: 7.5, col: 13.92 },
};

// Exact yard circle centers in 15x15 grid coordinates matching image_ba7d70ac.png
export const YARD_SLOTS: Record<PlayerColor, [number, number][]> = {
  green: [[2.05, 2.05], [2.05, 3.95], [3.95, 2.05], [3.95, 3.95]],
  yellow: [[2.05, 11.05], [2.05, 12.95], [3.95, 11.05], [3.95, 12.95]],
  red: [[11.05, 2.05], [11.05, 3.95], [12.95, 2.05], [12.95, 3.95]],
  blue: [[11.05, 11.05], [11.05, 12.95], [12.95, 11.05], [12.95, 12.95]],
};

// Finished token positions inside center 3x3 crown triangles
export const FINISH_SLOTS: Record<PlayerColor, [number, number]> = {
  red: [8.35, 7.5],
  green: [7.5, 6.65],
  yellow: [6.65, 7.5],
  blue: [7.5, 8.35],
};

export const COLOR_LABELS: Record<PlayerColor, string> = {
  red: 'Red',
  green: 'Green',
  yellow: 'Yellow',
  blue: 'Blue',
};

export const COLOR_THEMES: Record<
  PlayerColor,
  {
    bg: string;
    softBg: string;
    border: string;
    text: string;
    hex: string;
  }
> = {
  red: {
    bg: 'bg-red-600',
    softBg: 'bg-red-50 dark:bg-red-950/40',
    border: 'border-red-500',
    text: 'text-red-700 dark:text-red-400',
    hex: '#dc2626',
  },
  green: {
    bg: 'bg-emerald-600',
    softBg: 'bg-emerald-50 dark:bg-emerald-950/40',
    border: 'border-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-400',
    hex: '#16a34a',
  },
  yellow: {
    bg: 'bg-amber-400',
    softBg: 'bg-amber-50 dark:bg-amber-950/40',
    border: 'border-amber-500',
    text: 'text-amber-700 dark:text-amber-400',
    hex: '#eab308',
  },
  blue: {
    bg: 'bg-sky-500',
    softBg: 'bg-sky-50 dark:bg-sky-950/40',
    border: 'border-sky-500',
    text: 'text-sky-700 dark:text-sky-400',
    hex: '#0ea5e9',
  },
};

export function assignOppositeCornerSeats(
  memberUids: string[]
): Record<PlayerColor, string | null> {
  const seats: Record<PlayerColor, string | null> = {
    red: null,
    green: null,
    yellow: null,
    blue: null,
  };
  if (memberUids.length === 1) {
    seats.red = memberUids[0];
  } else if (memberUids.length === 2) {
    // 2 players sit in opposite corners: Red (bottom-left) & Yellow (top-right)
    seats.red = memberUids[0];
    seats.yellow = memberUids[1];
  } else if (memberUids.length === 3) {
    seats.red = memberUids[0];
    seats.green = memberUids[1];
    seats.yellow = memberUids[2];
  } else if (memberUids.length >= 4) {
    seats.red = memberUids[0];
    seats.green = memberUids[1];
    seats.yellow = memberUids[2];
    seats.blue = memberUids[3];
  }
  return seats;
}

export function assignNextOpenSeat(
  existingSeats: Record<PlayerColor, string | null>,
  newUid: string
): Record<PlayerColor, string | null> {
  const nextSeats: Record<PlayerColor, string | null> = {
    red: existingSeats.red ?? null,
    green: existingSeats.green ?? null,
    yellow: existingSeats.yellow ?? null,
    blue: existingSeats.blue ?? null,
  };
  if (PLAYER_ORDER.some((c) => nextSeats[c] === newUid)) {
    return nextSeats;
  }

  const occupied = PLAYER_ORDER.filter((c) => Boolean(nextSeats[c]));
  if (occupied.length === 1) {
    const oppositeCorner: Record<PlayerColor, PlayerColor> = {
      red: 'yellow',
      yellow: 'red',
      green: 'blue',
      blue: 'green',
    };
    const preferred = oppositeCorner[occupied[0]];
    if (!nextSeats[preferred]) {
      nextSeats[preferred] = newUid;
      return nextSeats;
    }
  }

  const firstOpen = PLAYER_ORDER.find((c) => !nextSeats[c]);
  if (firstOpen) {
    nextSeats[firstOpen] = newUid;
  }
  return nextSeats;
}

/**
 * Progress encoding:
 * -1       = In yard
 * 0..50    = Outer track steps 0..50
 * 57       = Outer track step 51 (cell right past the player's Home Gate when looping)
 * 51..55   = Colored Home lane (only accessible after >= 1 capture)
 * 56       = Center Home (finished)
 */
export function isOuterTrackProgress(progress: number): boolean {
  return (progress >= 0 && progress <= 50) || progress === 57;
}

export function getOuterTrackOffset(progress: number): number | null {
  if (progress === 57) return 51;
  if (progress >= 0 && progress <= 50) return progress;
  return null;
}

export function getOuterTrackIndex(
  color: PlayerColor,
  progress: number
): number | null {
  const offset = getOuterTrackOffset(progress);
  if (offset === null) return null;
  return (START_TRACK_INDEX[color] + offset) % 52;
}

export function getTokenBoardPosition(
  color: PlayerColor,
  tokenId: number,
  progress: number
): { row: number; col: number; cellKey: string } {
  if (progress === -1) {
    const [r, c] = YARD_SLOTS[color][tokenId];
    return { row: r, col: c, cellKey: `yard-${color}-${tokenId}` };
  }
  if (progress === 56) {
    const [r, c] = FINISH_SLOTS[color];
    return { row: r, col: c, cellKey: `finish-${color}` };
  }
  if (progress >= 51 && progress <= 55) {
    const idx = progress - 51;
    const [r, c] = HOME_STRETCH[color][idx];
    return { row: r + 0.5, col: c + 0.5, cellKey: `cell-${r}-${c}` };
  }
  const trackIdx = getOuterTrackIndex(color, progress) ?? START_TRACK_INDEX[color];
  const [r, c] = OUTER_TRACK[trackIdx];
  return { row: r + 0.5, col: c + 0.5, cellKey: `cell-${r}-${c}` };
}

/**
 * Computes next progress enforcing the Home Gate rule:
 * - A player must capture at least 1 opponent token (hasCaptured = captures[color] >= 1)
 *   before any token can enter the home lane (51..55 -> 56).
 * - If not yet captured, rolling past step 50 bypasses the home lane and continues
 *   clockwise along the 52-cell outer track (step 51 -> encoded as 57, then 0, 1, ...).
 */
export function computeNextProgress(
  currentProgress: number,
  dice: number,
  hasCaptured: boolean
): number | null {
  if (currentProgress === -1) {
    return dice === 6 ? 0 : null;
  }
  if (currentProgress === 56) return null;

  // Already inside home lane (51..55)
  if (currentProgress >= 51 && currentProgress <= 55) {
    const raw = currentProgress + dice;
    return raw <= 56 ? raw : null;
  }

  // On outer track (0..50 or 57 representing offset 51)
  const currentOffset = currentProgress === 57 ? 51 : currentProgress;
  const raw = currentOffset + dice;

  if (currentOffset <= 50) {
    if (raw <= 50) return raw;
    if (hasCaptured) {
      return raw <= 56 ? raw : null;
    }
    const wrappedOffset = raw % 52;
    return wrappedOffset === 51 ? 57 : wrappedOffset;
  }

  // From offset 51 (progress === 57): already past the Home Gate, continue clockwise onto 0..5
  const wrappedOffset = raw % 52;
  return wrappedOffset === 51 ? 57 : wrappedOffset;
}

/**
 * Generates the exact sequence of intermediate progress states for animating
 * a token one square at a time from fromProgress to toProgress.
 */
export function computeProgressPath(
  fromProgress: number,
  toProgress: number,
  hasCaptured: boolean
): number[] {
  if (fromProgress === toProgress) return [];
  if (fromProgress === -1) {
    return toProgress === 0 ? [0] : [toProgress];
  }
  if (toProgress === -1) {
    return [-1];
  }

  const steps: number[] = [];
  let cur: number | null = fromProgress;
  for (let i = 0; i < 12; i++) {
    cur = computeNextProgress(cur, 1, hasCaptured);
    if (cur === null) break;
    steps.push(cur);
    if (cur === toProgress) return steps;
  }

  // Safe fallback if a client jumped across multiple turns (e.g. reconnect)
  return [toProgress];
}

/** Solo practice can enter the home lane without capturing an opponent. */
export function isHomeUnlocked(
  capturesCount: number,
  seats?: Record<PlayerColor, string | null>
): boolean {
  return capturesCount >= 1 || Boolean(seats && PLAYER_ORDER.filter((color) => seats[color] != null).length === 1);
}

export function getLegalTokenIds(
  tokens: Record<PlayerColor, number[]>,
  color: PlayerColor,
  dice: number,
  capturesCount: number,
  seats?: Record<PlayerColor, string | null>
): number[] {
  const hasCaptured = isHomeUnlocked(capturesCount, seats);
  const arr = tokens[color] ?? [];
  const legal: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    if (computeNextProgress(arr[i], dice, hasCaptured) !== null) {
      legal.push(i);
    }
  }
  return legal;
}

export function pickBestMoveTokenId(
  tokens: Record<PlayerColor, number[]>,
  color: PlayerColor,
  dice: number,
  captures: Record<PlayerColor, number>,
  seats?: Record<PlayerColor, string | null>
): number | null {
  const legal = getLegalTokenIds(tokens, color, dice, captures[color] ?? 0, seats);
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];

  const hasCaptured = isHomeUnlocked(captures[color] ?? 0, seats);
  let bestId = legal[0];
  let bestScore = -Infinity;

  for (const id of legal) {
    const curr = tokens[color][id];
    const next = computeNextProgress(curr, dice, hasCaptured)!;
    let score = 0;

    if (curr === -1 && dice === 6) {
      score += 55;
    } else if (next === 56) {
      score += 130;
    } else if (next >= 51 && next <= 55 && (curr < 51 || curr === 57)) {
      score += 80;
    } else if (isOuterTrackProgress(next)) {
      const nextTrack = getOuterTrackIndex(color, next)!;
      const hitsOpponent = PLAYER_ORDER.some(
        (other) =>
          other !== color &&
          (!seats || Boolean(seats[other])) &&
          (tokens[other] ?? []).some(
            (opProg) =>
              isOuterTrackProgress(opProg) &&
              getOuterTrackIndex(other, opProg) === nextTrack &&
              !SAFE_TRACK_INDICES.has(nextTrack)
          )
      );
      if (hitsOpponent) score += 115;
      if (SAFE_TRACK_INDICES.has(nextTrack)) score += 30;
      const nextOffset = getOuterTrackOffset(next) ?? 0;
      score += nextOffset * 0.4;
    } else {
      score += next * 0.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }

  return bestId;
}

export function getNextActiveColor(
  seats: Record<PlayerColor, string | null>,
  placements: PlayerColor[],
  currentColor: PlayerColor
): PlayerColor {
  const startIdx = PLAYER_ORDER.indexOf(currentColor);
  for (let offset = 1; offset <= 4; offset++) {
    const candidate = PLAYER_ORDER[(startIdx + offset) % 4];
    if (seats[candidate] && !placements.includes(candidate)) {
      return candidate;
    }
  }
  return currentColor;
}

export interface MoveResolution {
  nextTokens: Record<PlayerColor, number[]>;
  nextCaptures: Record<PlayerColor, number>;
  nextPlacements: PlayerColor[];
  nextRoundState: 'active' | 'round_over';
  nextTurnColor: PlayerColor;
  extraRoll: boolean;
  nextConsecutiveSixes: number;
  capturedOpponent: PlayerColor | null;
  capturedCount: number;
  reachedHome: boolean;
  unlockedHomeGate: boolean;
  eventText: string;
}

export function resolveLudoMove(params: {
  tokens: Record<PlayerColor, number[]>;
  captures: Record<PlayerColor, number>;
  placements: PlayerColor[];
  seats: Record<PlayerColor, string | null>;
  color: PlayerColor;
  tokenId: number;
  dice: number;
  consecutiveSixes: number;
  playerName: string;
}): MoveResolution | null {
  const {
    tokens,
    captures,
    placements,
    seats,
    color,
    tokenId,
    dice,
    consecutiveSixes,
    playerName,
  } = params;

  const currentProgress = tokens[color][tokenId];
  const prevCaptures = captures[color] ?? 0;
  const nextProgress = computeNextProgress(
    currentProgress,
    dice,
    isHomeUnlocked(prevCaptures, seats)
  );
  if (nextProgress === null) return null;

  const nextTokens: Record<PlayerColor, number[]> = {
    red: [...tokens.red],
    green: [...tokens.green],
    yellow: [...tokens.yellow],
    blue: [...tokens.blue],
  };
  const nextCaptures: Record<PlayerColor, number> = { ...captures };

  nextTokens[color][tokenId] = nextProgress;

  let capturedOpponent: PlayerColor | null = null;
  let capturedCount = 0;
  if (isOuterTrackProgress(nextProgress)) {
    const targetTrack = getOuterTrackIndex(color, nextProgress)!;
    if (!SAFE_TRACK_INDICES.has(targetTrack)) {
      for (const other of PLAYER_ORDER) {
        if (other === color || !seats[other]) continue;
        for (let j = 0; j < nextTokens[other].length; j++) {
          const opProg = nextTokens[other][j];
          if (
            isOuterTrackProgress(opProg) &&
            getOuterTrackIndex(other, opProg) === targetTrack
          ) {
            nextTokens[other][j] = -1;
            capturedOpponent = other;
            capturedCount += 1;
          }
        }
      }
    }
  }

  let unlockedHomeGate = false;
  if (capturedCount > 0) {
    nextCaptures[color] = prevCaptures + capturedCount;
    if (prevCaptures === 0) unlockedHomeGate = true;
  }

  const reachedHome = nextProgress === 56;
  const allFinished = nextTokens[color].every((p) => p === 56);
  const nextPlacements = [...placements];
  if (allFinished && !nextPlacements.includes(color)) {
    nextPlacements.push(color);
  }

  const unfinishedSeatColors = PLAYER_ORDER.filter(
    (c) => Boolean(seats[c]) && !nextPlacements.includes(c)
  );
  let nextRoundState: 'active' | 'round_over' = 'active';
  const soloPractice = PLAYER_ORDER.filter((c) => Boolean(seats[c])).length === 1;
  if (unfinishedSeatColors.length === 0 || (!soloPractice && unfinishedSeatColors.length <= 1)) {
    for (const c of unfinishedSeatColors) {
      nextPlacements.push(c);
    }
    nextRoundState = 'round_over';
  }

  const extraRoll =
    nextRoundState === 'active' &&
    !allFinished &&
    (dice === 6 || Boolean(capturedOpponent) || reachedHome);

  const nextTurnColor = extraRoll
    ? color
    : getNextActiveColor(seats, nextPlacements, color);

  const nextConsecutiveSixes = extraRoll
    ? dice === 6
      ? consecutiveSixes
      : 0
    : 0;

  const prevOffset = getOuterTrackOffset(currentProgress);
  const nextOffset = getOuterTrackOffset(nextProgress);
  const loopedPastGate =
    prevCaptures === 0 &&
    !capturedOpponent &&
    prevOffset !== null &&
    nextOffset !== null &&
    prevOffset <= 50 &&
    (nextOffset === 51 || nextOffset < prevOffset);

  let eventText = `${playerName} moved ${COLOR_LABELS[color]} (+${dice})`;
  if (allFinished) {
    eventText = `${playerName} finished all tokens!`;
  } else if (capturedOpponent) {
    eventText = unlockedHomeGate
      ? `${playerName} captured ${COLOR_LABELS[capturedOpponent]} & unlocked Home Gate!`
      : `${playerName} captured ${COLOR_LABELS[capturedOpponent]} — bonus roll!`;
  } else if (reachedHome) {
    eventText = `${playerName} reached Home — bonus roll!`;
  } else if (loopedPastGate) {
    eventText = `${playerName} passed locked Home Gate — looping track again!`;
  } else if (currentProgress === -1) {
    eventText = `${playerName} entered the board on a 6!`;
  } else if (dice === 6) {
    eventText = `${playerName} rolled 6 — bonus roll!`;
  }

  return {
    nextTokens,
    nextCaptures,
    nextPlacements,
    nextRoundState,
    nextTurnColor,
    extraRoll,
    nextConsecutiveSixes,
    capturedOpponent,
    capturedCount,
    reachedHome,
    unlockedHomeGate,
    eventText,
  };
}

function getNormalizedProgressScore(progress: number): number {
  if (progress === 56) return 100;
  if (progress >= 51 && progress <= 55) return 52 + (progress - 51);
  if (progress === 57) return 51;
  if (progress >= 0 && progress <= 50) return progress;
  return -1;
}

export function computeFinalPlacements(
  seats: Record<PlayerColor, string | null>,
  tokens: Record<PlayerColor, number[]>,
  captures: Record<PlayerColor, number>,
  existingPlacements: PlayerColor[]
): PlayerColor[] {
  const result: PlayerColor[] = [...existingPlacements];
  const remaining = PLAYER_ORDER.filter(
    (c) => Boolean(seats[c]) && !result.includes(c)
  );

  remaining.sort((a, b) => {
    const tokensA = tokens[a] ?? [];
    const tokensB = tokens[b] ?? [];
    const finishedA = tokensA.filter((p) => p === 56).length;
    const finishedB = tokensB.filter((p) => p === 56).length;
    if (finishedB !== finishedA) return finishedB - finishedA;

    const scoreA = tokensA.reduce(
      (sum, p) => sum + getNormalizedProgressScore(p),
      0
    );
    const scoreB = tokensB.reduce(
      (sum, p) => sum + getNormalizedProgressScore(p),
      0
    );
    if (scoreB !== scoreA) return scoreB - scoreA;

    return (captures[b] ?? 0) - (captures[a] ?? 0);
  });

  return [...result, ...remaining];
}

