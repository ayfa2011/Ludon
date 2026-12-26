import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assignNextOpenSeat,
  assignOppositeCornerSeats,
  computeFinalPlacements,
  computeNextProgress,
  computeProgressPath,
  getLegalTokenIds,
  getNextActiveColor,
  getOuterTrackIndex,
  pickBestMoveTokenId,
  resolveLudoMove,
  SAFE_TRACK_INDICES,
} from '../src/utils/ludoEngine.ts';
import type { PlayerColor } from '../src/types.ts';

function emptyTokens(): Record<PlayerColor, number[]> {
  return {
    red: [-1, -1, -1, -1],
    green: [-1, -1, -1, -1],
    yellow: [-1, -1, -1, -1],
    blue: [-1, -1, -1, -1],
  };
}

function emptyCaptures(): Record<PlayerColor, number> {
  return { red: 0, green: 0, yellow: 0, blue: 0 };
}

describe('Seat assignment', () => {
  it('places 2 players in opposite corners (red and yellow)', () => {
    const seats = assignOppositeCornerSeats(['u1', 'u2']);
    assert.deepEqual(seats, {
      red: 'u1',
      green: null,
      yellow: 'u2',
      blue: null,
    });
  });

  it('assigns second joiner opposite to a lone occupied seat', () => {
    const seats = assignNextOpenSeat(
      { red: null, green: 'u1', yellow: null, blue: null },
      'u2'
    );
    assert.equal(seats.green, 'u1');
    assert.equal(seats.blue, 'u2');
  });

  it('does not duplicate an already-seated player', () => {
    const initial = { red: 'u1', green: null, yellow: null, blue: null };
    const next = assignNextOpenSeat(initial, 'u1');
    assert.deepEqual(next, initial);
  });
});

describe('computeNextProgress & Home Gate rules', () => {
  it('requires a 6 to exit the yard', () => {
    assert.equal(computeNextProgress(-1, 1, false), null);
    assert.equal(computeNextProgress(-1, 5, false), null);
    assert.equal(computeNextProgress(-1, 6, false), 0);
  });

  it('bypasses Home lane and wraps onto step 51 (57) when Home Gate is locked', () => {
    assert.equal(computeNextProgress(50, 1, false), 57);
    assert.equal(computeNextProgress(50, 2, false), 0);
    assert.equal(computeNextProgress(50, 6, false), 4);
    assert.equal(computeNextProgress(57, 1, false), 0);
    assert.equal(computeNextProgress(57, 4, false), 3);
  });

  it('enters Home lane once the player has captured at least one opponent', () => {
    assert.equal(computeNextProgress(50, 1, true), 51);
    assert.equal(computeNextProgress(50, 6, true), 56);
  });

  it('requires exact roll to enter center Home (56)', () => {
    assert.equal(computeNextProgress(54, 2, true), 56);
    assert.equal(computeNextProgress(54, 3, true), null);
    assert.equal(computeNextProgress(56, 1, true), null);
  });

  it('builds step-by-step animation path through wrap and home entry', () => {
    assert.deepEqual(computeProgressPath(-1, 0, false), [0]);
    assert.deepEqual(computeProgressPath(49, 1, false), [50, 57, 0, 1]);
    assert.deepEqual(computeProgressPath(50, 54, true), [51, 52, 53, 54]);
  });
});

describe('resolveLudoMove', () => {
  it('keeps solo practice active until all four tokens finish and permits home entry', () => {
    const tokens = emptyTokens();
    tokens.red = [49, -1, -1, -1];
    const seats = { red: 'u1', green: null, yellow: null, blue: null };
    const args = { tokens, captures: emptyCaptures(), placements: [], seats,
      color: 'red' as const, tokenId: 0, dice: 2, consecutiveSixes: 0, playerName: 'Asha' };
    const move = resolveLudoMove(args);
    assert.ok(move);
    assert.equal(move.nextTokens.red[0], 51);
    assert.equal(move.nextRoundState, 'active');
    assert.equal(move.nextTurnColor, 'red');
    const finished = resolveLudoMove({ ...args, tokens: { ...tokens, red: [56, 56, 56, 54] }, tokenId: 3 });
    assert.ok(finished);
    assert.equal(finished.nextRoundState, 'round_over');
    assert.deepEqual(finished.nextPlacements, ['red']);
    const multiplayer = resolveLudoMove({ ...args, seats: { ...seats, yellow: 'u2' } });
    assert.ok(multiplayer);
    assert.equal(multiplayer.nextTokens.red[0], 57);
  });

  it('captures opponent on unsafe square, unlocks Home Gate, and grants bonus roll', () => {
    const tokens = emptyTokens();
    tokens.red[0] = 2; // moving +3 -> track index 5 (unsafe)
    tokens.green[0] = 44; // green start 13 + 44 = 57 % 52 = 5
    assert.equal(getOuterTrackIndex('red', 5), 5);
    assert.equal(getOuterTrackIndex('green', 44), 5);
    assert.equal(SAFE_TRACK_INDICES.has(5), false);

    const res = resolveLudoMove({
      tokens,
      captures: emptyCaptures(),
      placements: [],
      seats: { red: 'u1', green: 'u2', yellow: null, blue: null },
      color: 'red',
      tokenId: 0,
      dice: 3,
      consecutiveSixes: 0,
      playerName: 'Asha',
    });

    assert.ok(res);
    assert.equal(res.capturedOpponent, 'green');
    assert.equal(res.nextTokens.green[0], -1);
    assert.equal(res.nextCaptures.red, 1);
    assert.equal(res.unlockedHomeGate, true);
    assert.equal(res.extraRoll, true);
    assert.equal(res.nextTurnColor, 'red');
    assert.equal(res.nextRoundState, 'active');
  });

  it('does not capture opponent on a safe square', () => {
    const tokens = emptyTokens();
    tokens.red[0] = 6; // moving +2 -> track index 8 (star/safe square)
    tokens.yellow[0] = 34; // yellow start 26 + 34 = 60 % 52 = 8
    assert.equal(SAFE_TRACK_INDICES.has(8), true);

    const res = resolveLudoMove({
      tokens,
      captures: emptyCaptures(),
      placements: [],
      seats: { red: 'u1', green: null, yellow: 'u2', blue: null },
      color: 'red',
      tokenId: 0,
      dice: 2,
      consecutiveSixes: 0,
      playerName: 'Asha',
    });

    assert.ok(res);
    assert.equal(res.capturedOpponent, null);
    assert.equal(res.nextTokens.yellow[0], 34);
    assert.equal(res.extraRoll, false);
    assert.equal(res.nextTurnColor, 'yellow');
  });

  it('ends round immediately when only 1 unfinished seated player remains (bug #7)', () => {
    const tokens = emptyTokens();
    tokens.red = [56, 56, 56, 56]; // already finished 1st
    tokens.green = [56, 56, 56, 54]; // about to finish 2nd
    tokens.yellow = [10, -1, -1, -1]; // last unfinished player

    const res = resolveLudoMove({
      tokens,
      captures: { red: 1, green: 1, yellow: 0, blue: 0 },
      placements: ['red'],
      seats: { red: 'u1', green: 'u2', yellow: 'u3', blue: null },
      color: 'green',
      tokenId: 3,
      dice: 2,
      consecutiveSixes: 0,
      playerName: 'Kiran',
    });

    assert.ok(res);
    assert.equal(res.nextRoundState, 'round_over');
    assert.deepEqual(res.nextPlacements, ['red', 'green', 'yellow']);
    assert.equal(res.extraRoll, false);
  });

  it('ends round when 2nd player finishes in a 2-player game', () => {
    const tokens = emptyTokens();
    tokens.red = [56, 56, 56, 55];
    tokens.yellow = [12, 4, -1, -1];

    const res = resolveLudoMove({
      tokens,
      captures: { red: 1, green: 0, yellow: 0, blue: 0 },
      placements: [],
      seats: { red: 'u1', green: null, yellow: 'u2', blue: null },
      color: 'red',
      tokenId: 3,
      dice: 1,
      consecutiveSixes: 0,
      playerName: 'Asha',
    });

    assert.ok(res);
    assert.equal(res.nextRoundState, 'round_over');
    assert.deepEqual(res.nextPlacements, ['red', 'yellow']);
  });

  it('keeps round active when 1st of 3 players finishes and skips them on next turn', () => {
    const tokens = emptyTokens();
    tokens.red = [56, 56, 56, 53];
    tokens.green = [1, -1, -1, -1];
    tokens.yellow = [1, -1, -1, -1];

    const res = resolveLudoMove({
      tokens,
      captures: { red: 1, green: 0, yellow: 0, blue: 0 },
      placements: [],
      seats: { red: 'u1', green: 'u2', yellow: 'u3', blue: null },
      color: 'red',
      tokenId: 3,
      dice: 3,
      consecutiveSixes: 0,
      playerName: 'Asha',
    });

    assert.ok(res);
    assert.equal(res.nextRoundState, 'active');
    assert.deepEqual(res.nextPlacements, ['red']);
    assert.equal(res.nextTurnColor, 'green');
    assert.equal(
      getNextActiveColor(
        { red: 'u1', green: 'u2', yellow: 'u3', blue: null },
        ['red'],
        'yellow'
      ),
      'green'
    );
  });
});

describe('Helpers: legal moves, best move AI, final placements', () => {
  it('returns only tokens that can legally move', () => {
    const tokens = emptyTokens();
    tokens.red = [-1, 55, 56, 10];
    assert.deepEqual(getLegalTokenIds(tokens, 'red', 2, 1), [3]);
    assert.deepEqual(getLegalTokenIds(tokens, 'red', 1, 1), [1, 3]);
    assert.deepEqual(getLegalTokenIds(tokens, 'red', 6, 1), [0, 3]);
  });

  it('prefers reaching home over regular movement in pickBestMoveTokenId', () => {
    const tokens = emptyTokens();
    tokens.red = [10, 54, -1, -1];
    const best = pickBestMoveTokenId(
      tokens,
      'red',
      2,
      { red: 1, green: 0, yellow: 0, blue: 0 },
      { red: 'u1', green: null, yellow: 'u2', blue: null }
    );
    assert.equal(best, 1);
  });

  it('ranks remaining players by finished count, progress score, then captures', () => {
    const tokens = emptyTokens();
    tokens.red = [56, 56, 56, 56]; // already placed 1st
    tokens.green = [56, 10, -1, -1]; // 1 finished
    tokens.yellow = [40, 20, -1, -1]; // 0 finished, higher progress
    tokens.blue = [5, -1, -1, -1]; // 0 finished, lower progress

    const ranked = computeFinalPlacements(
      { red: 'u1', green: 'u2', yellow: 'u3', blue: 'u4' },
      tokens,
      { red: 2, green: 1, yellow: 1, blue: 0 },
      ['red']
    );
    assert.deepEqual(ranked, ['red', 'green', 'yellow', 'blue']);
  });

  it('captures multiple stacked opponent tokens on the same unsafe square and increments capture count accurately', () => {
    const tokens = emptyTokens();
    tokens.red[0] = 2; // moving +3 -> track index 5 (unsafe)
    tokens.green[0] = 44; // 13 + 44 = 57 % 52 = 5
    tokens.green[1] = 44; // second green token stacked on same unsafe square
    tokens.yellow[0] = 31; // 26 + 31 = 57 % 52 = 5 (third opponent token on same square)
    tokens.blue[0] = 18; // 39 + 18 = 57 % 52 = 5

    const res = resolveLudoMove({
      tokens,
      captures: emptyCaptures(),
      placements: [],
      seats: { red: 'u1', green: 'u2', yellow: 'u3', blue: 'u4' },
      color: 'red',
      tokenId: 0,
      dice: 3,
      consecutiveSixes: 0,
      playerName: 'Asha',
    });

    assert.ok(res);
    assert.equal(res.capturedCount, 4);
    assert.equal(res.nextCaptures.red, 4);
    assert.equal(res.unlockedHomeGate, true);
    assert.equal(res.nextTokens.green[0], -1);
    assert.equal(res.nextTokens.green[1], -1);
    assert.equal(res.nextTokens.yellow[0], -1);
    assert.equal(res.nextTokens.blue[0], -1);
    assert.equal(res.extraRoll, true);
    assert.equal(res.nextTurnColor, 'red');
  });

  it('uses updated multi-capture totals to break podium placement ties cleanly', () => {
    const tokens = emptyTokens();
    tokens.red = [15, -1, -1, -1];
    tokens.yellow = [15, -1, -1, -1];

    const ranked = computeFinalPlacements(
      { red: 'u1', green: null, yellow: 'u2', blue: null },
      tokens,
      { red: 3, green: 0, yellow: 1, blue: 0 },
      []
    );
    assert.deepEqual(ranked, ['red', 'yellow']);
  });
});

