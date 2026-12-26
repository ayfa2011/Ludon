import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  calibrateServerClockOffset,
  getEstimatedServerNowMs,
  getServerClockOffsetMs,
  isServerClockCalibrated,
  resetServerClockForTests,
} from '../src/utils/clockSync.ts';
import {
  applySafePwaUpdate,
  canTriggerReloadNow,
  dismissPwaUpdateError,
  getPwaUpdateState,
  markPwaUpdateAvailable,
  registerPwaUpdateExecutor,
  resetPwaUpdateStateForTests,
  setPwaMatchActive,
  subscribePwaUpdate,
} from '../src/utils/pwaUpdate.ts';
import { switchRoomSafely } from '../src/utils/roomSwitch.ts';
import {
  doesRetryMatchRoomState,
  evaluateStartOrRematchTransition,
  type TurnRetryPayload,
} from '../src/utils/roomTransitions.ts';

describe('Step 1: Safe room switch regression suite', () => {
  const profile = { uid: 'u1', displayName: 'Asha', avatarData: '' };

  it('preserves existing room on invalid, full, started, closed, unavailable, offline, and timeout errors', async () => {
    const failureReasons = [
      'Please enter a valid 6-character Room ID.',
      'This room already has the maximum of 4 players.',
      'This match has already started.',
      'Room "DEST99" has been closed by the host.',
      'Room "NONE00" was not found.',
      'Network unavailable (offline).',
      'Slow network — timed out. Tap Retry.',
    ];

    for (const msg of failureReasons) {
      let currentStored: string | null = 'OLD123';
      let leftOldCount = 0;

      await assert.rejects(
        () =>
          switchRoomSafely({
            oldRoomCode: 'OLD123',
            targetRoomCode: 'DEST99',
            profile,
            enterNewRoom: async () => {
              throw new Error(msg);
            },
            leaveOldRoom: async () => {
              leftOldCount += 1;
              currentStored = null;
            },
            setActiveRoomCode: (code) => {
              currentStored = code;
            },
          }),
        (err: Error) => err.message === msg
      );

      assert.equal(leftOldCount, 0);
      assert.equal(currentStored, 'OLD123');
    }
  });

  it('leaves the old room only after entering the new room succeeds and preserves the new room code', async () => {
    const events: string[] = [];
    let currentStored: string | null = 'OLD123';

    const result = await switchRoomSafely({
      oldRoomCode: 'OLD123',
      targetRoomCode: 'NEW789',
      profile,
      enterNewRoom: async () => {
        events.push('enter:NEW789');
        return 'new789';
      },
      leaveOldRoom: async (oldCode, _prof, newCode) => {
        events.push(`leave:${oldCode}->${newCode}`);
      },
      setActiveRoomCode: (code) => {
        currentStored = code;
        events.push(`store:${code}`);
      },
    });

    assert.equal(result, 'NEW789');
    assert.equal(currentStored, 'NEW789');
    assert.deepEqual(events, [
      'enter:NEW789',
      'leave:OLD123->NEW789',
      'store:NEW789',
    ]);
  });

  it('does not leave the room if user joins or recovers the same room code', async () => {
    let leftOld = false;
    let currentStored: string | null = 'SAME12';

    const code = await switchRoomSafely({
      oldRoomCode: 'same12',
      targetRoomCode: 'SAME12',
      profile,
      enterNewRoom: async () => 'SAME12',
      leaveOldRoom: async () => {
        leftOld = true;
      },
      setActiveRoomCode: (c) => {
        currentStored = c;
      },
    });

    assert.equal(code, 'SAME12');
    assert.equal(leftOld, false);
    assert.equal(currentStored, 'SAME12');
  });

  it('still enters the new room cleanly if cleanup of the old room fails', async () => {
    let currentStored: string | null = 'OLD123';
    const code = await switchRoomSafely({
      oldRoomCode: 'OLD123',
      targetRoomCode: 'NEW123',
      profile,
      enterNewRoom: async () => 'NEW123',
      leaveOldRoom: async () => {
        throw new Error('Old room cleanup timed out');
      },
      setActiveRoomCode: (c) => {
        currentStored = c;
      },
    });

    assert.equal(code, 'NEW123');
    assert.equal(currentStored, 'NEW123');
  });
});

describe('Step 3: Safe PWA update lifecycle', () => {
  beforeEach(() => {
    resetPwaUpdateStateForTests();
  });

  it('defers reload during an active match and notifies subscribers without throwing', async () => {
    let appliedCount = 0;
    registerPwaUpdateExecutor(async () => {
      appliedCount += 1;
    });

    const states: boolean[] = [];
    const unsub = subscribePwaUpdate((s) => states.push(s.isMatchActive));

    markPwaUpdateAvailable();
    setPwaMatchActive(true);

    const blocked = await applySafePwaUpdate();
    assert.deepEqual(blocked, { applied: false, reason: 'match_active' });
    assert.equal(appliedCount, 0);
    assert.equal(getPwaUpdateState().updateAvailable, true);

    setPwaMatchActive(false);
    const allowed = await applySafePwaUpdate();
    assert.deepEqual(allowed, { applied: true });
    assert.equal(appliedCount, 1);
    assert.equal(getPwaUpdateState().updateAvailable, false);
    assert.equal(states.includes(true), true);
    unsub();
  });

  it('captures update execution failures gracefully and supports dismissal', async () => {
    registerPwaUpdateExecutor(async () => {
      throw new Error('Service worker activation failed');
    });
    markPwaUpdateAvailable();

    const res = await applySafePwaUpdate();
    assert.deepEqual(res, { applied: false, reason: 'error' });
    assert.equal(
      getPwaUpdateState().error,
      'Service worker activation failed'
    );

    dismissPwaUpdateError();
    assert.equal(getPwaUpdateState().error, null);
  });

  it('prevents reload loops via time-window guard when sessionStorage is present', () => {
    const mockStorage = new Map<string, string>();
    (globalThis as Record<string, unknown>).window = {
      sessionStorage: {
        getItem: (k: string) => mockStorage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          mockStorage.set(k, v);
        },
      },
    };
    try {
      assert.equal(canTriggerReloadNow(100_000), true);
      assert.equal(canTriggerReloadNow(105_000), false);
      assert.equal(canTriggerReloadNow(120_000), true);
    } finally {
      delete (globalThis as Record<string, unknown>).window;
    }
  });
});

describe('Step 4: Start / Rematch duplicate protection', () => {
  it('allows a solo host to start and rematch, and rejects an empty room', () => {
    const base = {
      latestStatus: 'open' as const, latestRoundState: 'lobby' as const,
      latestRoundNumber: 1, memberCount: 1, expectedRoundNumber: 1, isRematch: false,
    };
    assert.deepEqual(evaluateStartOrRematchTransition(base), { action: 'proceed', nextRoundNumber: 1 });
    assert.deepEqual(evaluateStartOrRematchTransition({ ...base, latestRoundState: 'round_over', isRematch: true }),
      { action: 'proceed', nextRoundNumber: 2 });
    assert.equal(evaluateStartOrRematchTransition({ ...base, memberCount: 0 }).action, 'reject');
  });

  it('allows legitimate lobby start and rematch round increments', () => {
    assert.deepEqual(
      evaluateStartOrRematchTransition({
        latestStatus: 'open',
        latestRoundState: 'lobby',
        latestRoundNumber: 1,
        memberCount: 2,
        expectedRoundNumber: 1,
        isRematch: false,
      }),
      { action: 'proceed', nextRoundNumber: 1 }
    );

    assert.deepEqual(
      evaluateStartOrRematchTransition({
        latestStatus: 'open',
        latestRoundState: 'round_over',
        latestRoundNumber: 1,
        memberCount: 2,
        expectedRoundNumber: 1,
        isRematch: true,
      }),
      { action: 'proceed', nextRoundNumber: 2 }
    );
  });

  it('returns safe no-op when timed-out Start or Rematch already committed on server', () => {
    // Delayed initial Start succeeded on server (now active, roundNumber 1)
    assert.deepEqual(
      evaluateStartOrRematchTransition({
        latestStatus: 'open',
        latestRoundState: 'active',
        latestRoundNumber: 1,
        memberCount: 2,
        expectedRoundNumber: 1,
        isRematch: false,
      }),
      { action: 'noop_already_started' }
    );

    // Delayed Rematch from round 1 succeeded on server (now active, roundNumber 2)
    assert.deepEqual(
      evaluateStartOrRematchTransition({
        latestStatus: 'open',
        latestRoundState: 'active',
        latestRoundNumber: 2,
        memberCount: 3,
        expectedRoundNumber: 1,
        isRematch: true,
      }),
      { action: 'noop_already_started' }
    );
  });

  it('rejects stale round retries once a later round is active', () => {
    const stale = evaluateStartOrRematchTransition({
      latestStatus: 'open',
      latestRoundState: 'active',
      latestRoundNumber: 3,
      memberCount: 2,
      expectedRoundNumber: 1,
      isRematch: true,
    });
    assert.equal(stale.action, 'reject');
  });
});

describe('Step 5: Retry state and dice consistency', () => {
  const baseRoom = {
    roomCode: 'AB12CD',
    status: 'open' as const,
    roundState: 'active' as const,
    roundNumber: 2,
    turnColor: 'red' as const,
    turnDeadlineMs: 1_700_000_000_000,
    awaitingMove: false,
    diceValue: 4,
    consecutiveSixes: 1,
  };

  it('validates that queued dice roll retry still targets exact same turn and dice state', () => {
    const rollRetry: TurnRetryPayload = {
      type: 'roll',
      isAuto: false,
      rolled: 6,
      expectedRoomCode: 'AB12CD',
      expectedRoundNumber: 2,
      expectedTurnColor: 'red',
      expectedTurnDeadlineMs: 1_700_000_000_000,
      expectedDiceValue: 4,
      expectedConsecutiveSixes: 1,
    };

    assert.equal(doesRetryMatchRoomState(rollRetry, baseRoom), true);
    // Preserves rolled=6 payload
    assert.equal(rollRetry.rolled, 6);

    // Delayed roll already committed -> awaitingMove became true and diceValue changed
    assert.equal(
      doesRetryMatchRoomState(rollRetry, {
        ...baseRoom,
        awaitingMove: true,
        diceValue: 6,
        turnDeadlineMs: 1_700_000_025_000,
      }),
      false
    );

    // Another player or timeout auto-roll advanced turnColor
    assert.equal(
      doesRetryMatchRoomState(rollRetry, {
        ...baseRoom,
        turnColor: 'yellow',
      }),
      false
    );
  });

  it('validates queued move retry against expected dice, turn, and awaitingMove', () => {
    const moveRetry: TurnRetryPayload = {
      type: 'move',
      isAuto: false,
      tokenId: 2,
      expectedRoomCode: 'AB12CD',
      expectedRoundNumber: 2,
      expectedTurnColor: 'red',
      expectedDiceValue: 5,
      expectedTurnDeadlineMs: 1_700_000_000_000,
    };

    assert.equal(
      doesRetryMatchRoomState(moveRetry, {
        ...baseRoom,
        awaitingMove: true,
        diceValue: 5,
      }),
      true
    );

    // Move already committed -> awaitingMove became false
    assert.equal(
      doesRetryMatchRoomState(moveRetry, {
        ...baseRoom,
        awaitingMove: false,
        diceValue: 5,
      }),
      false
    );
  });
});

describe('Step 7: Clock drift calibration', () => {
  beforeEach(() => {
    resetServerClockForTests();
  });

  it('corrects multi-day forward and backward device clock drift accurately', () => {
    const trueServerMs = 1_750_000_000_000;
    const aheadDeviceMs = trueServerMs + 10 * 24 * 60 * 60 * 1000; // +10 days

    assert.equal(isServerClockCalibrated(), false);
    calibrateServerClockOffset(trueServerMs, aheadDeviceMs);
    assert.equal(isServerClockCalibrated(), true);
    assert.equal(getServerClockOffsetMs(), -10 * 24 * 60 * 60 * 1000);

    const estimated = getEstimatedServerNowMs(aheadDeviceMs);
    assert.equal(estimated, trueServerMs);
  });

  it('smooths minor jitter while snapping large sudden drift changes', () => {
    calibrateServerClockOffset(1_000_500, 1_000_000); // +500ms offset
    calibrateServerClockOffset(1_001_000, 1_000_000); // +1000ms (small jitter <= 2500)
    assert.equal(getServerClockOffsetMs(), 500 * 0.6 + 1000 * 0.4);

    // Large clock jump (+1 hour) snaps immediately
    calibrateServerClockOffset(4_600_000, 1_000_000);
    assert.equal(getServerClockOffsetMs(), 3_600_000);
  });
});
