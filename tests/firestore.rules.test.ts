import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';

const PROJECT_ID = 'ludo-link-rules-test';
const ROOM_CODE = 'AB12CD';

let testEnv: RulesTestEnvironment;

function futureTimestamp(hoursFromNow = 24): Timestamp {
  return Timestamp.fromMillis(Date.now() + hoursFromNow * 60 * 60 * 1000);
}

function baseRoom(overrides: Record<string, unknown> = {}) {
  return {
    roomCode: ROOM_CODE,
    hostUid: 'host1',
    status: 'open',
    roundState: 'lobby',
    roundNumber: 1,
    memberUids: ['host1'],
    seats: { red: 'host1', green: null, yellow: null, blue: null },
    tokens: {
      red: [-1, -1, -1, -1],
      green: [-1, -1, -1, -1],
      yellow: [-1, -1, -1, -1],
      blue: [-1, -1, -1, -1],
    },
    captures: { red: 0, green: 0, yellow: 0, blue: 0 },
    placements: [],
    turnColor: 'red',
    diceValue: 6,
    awaitingMove: false,
    consecutiveSixes: 0,
    turnDeadlineMs: Date.now() + 25000,
    lastEvent: 'Host created room',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    expiresAt: futureTimestamp(24),
    ...overrides,
  };
}

async function seedLobbyRoom(options?: {
  memberUids?: string[];
  seats?: Record<'red' | 'green' | 'yellow' | 'blue', string | null>;
}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Date.now();
    const memberUids = options?.memberUids ?? ['host1', 'guest1'];
    const seats = options?.seats ?? {
      red: 'host1',
      green: null,
      yellow: memberUids.includes('guest1') ? 'guest1' : null,
      blue: null,
    };
    await setDoc(doc(db, 'rooms', ROOM_CODE), {
      roomCode: ROOM_CODE,
      hostUid: 'host1',
      status: 'open',
      roundState: 'lobby',
      roundNumber: 1,
      memberUids,
      seats,
      tokens: {
        red: [-1, -1, -1, -1],
        green: [-1, -1, -1, -1],
        yellow: [-1, -1, -1, -1],
        blue: [-1, -1, -1, -1],
      },
      captures: { red: 0, green: 0, yellow: 0, blue: 0 },
      placements: [],
      turnColor: 'red',
      diceValue: 6,
      awaitingMove: false,
      consecutiveSixes: 0,
      turnDeadlineMs: now + 25000,
      lastEvent: 'Lobby ready',
      createdAt: Timestamp.fromMillis(now - 60000),
      updatedAt: Timestamp.fromMillis(now - 1000),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
    for (const uid of memberUids) {
      await setDoc(doc(db, 'rooms', ROOM_CODE, 'members', uid), {
        uid,
        displayName: uid,
        avatarData: '',
        joinedAt: Timestamp.fromMillis(now - 30000),
        expiresAt: Timestamp.fromMillis(now + 86400000),
      });
      await setDoc(doc(db, 'rooms', ROOM_CODE, 'presence', uid), {
        uid,
        online: true,
        lastSeenAt: Timestamp.fromMillis(now - 5000),
        expiresAt: Timestamp.fromMillis(now + 86400000),
      });
    }
  });
}

async function seedActiveTwoPlayerRoom(options?: {
  redTokens?: number[];
  yellowTokens?: number[];
  hostLastSeenOffsetMs?: number;
  hostOnline?: boolean;
  updatedAtOffsetMs?: number;
}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Date.now();
    await setDoc(doc(db, 'rooms', ROOM_CODE), {
      roomCode: ROOM_CODE,
      hostUid: 'host1',
      status: 'open',
      roundState: 'active',
      roundNumber: 1,
      memberUids: ['host1', 'guest1'],
      seats: { red: 'host1', green: null, yellow: 'guest1', blue: null },
      tokens: {
        red: options?.redTokens ?? [5, -1, -1, -1],
        green: [-1, -1, -1, -1],
        yellow: options?.yellowTokens ?? [10, -1, -1, -1],
        blue: [-1, -1, -1, -1],
      },
      captures: { red: 1, green: 0, yellow: 1, blue: 0 },
      placements: [],
      turnColor: 'red',
      diceValue: 3,
      awaitingMove: false,
      consecutiveSixes: 0,
      turnDeadlineMs: now + 25000,
      lastEvent: 'Match started',
      createdAt: Timestamp.fromMillis(now - 60000),
      updatedAt: Timestamp.fromMillis(now + (options?.updatedAtOffsetMs ?? -1000)),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
    await setDoc(doc(db, 'rooms', ROOM_CODE, 'presence', 'host1'), {
      uid: 'host1',
      online: options?.hostOnline ?? true,
      lastSeenAt: Timestamp.fromMillis(now + (options?.hostLastSeenOffsetMs ?? 0)),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
    await setDoc(doc(db, 'rooms', ROOM_CODE, 'presence', 'guest1'), {
      uid: 'guest1',
      online: true,
      lastSeenAt: Timestamp.fromMillis(now - 1000),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
  });
}

async function seedActiveThreePlayerRoom() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = Date.now();
    await setDoc(doc(db, 'rooms', ROOM_CODE), {
      roomCode: ROOM_CODE,
      hostUid: 'host1',
      status: 'open',
      roundState: 'active',
      roundNumber: 1,
      memberUids: ['host1', 'guest1', 'guest2'],
      seats: { red: 'host1', green: 'guest2', yellow: 'guest1', blue: null },
      tokens: {
        red: [5, -1, -1, -1],
        green: [7, -1, -1, -1],
        yellow: [10, -1, -1, -1],
        blue: [-1, -1, -1, -1],
      },
      captures: { red: 0, green: 0, yellow: 0, blue: 0 },
      placements: [],
      turnColor: 'red',
      diceValue: 3,
      awaitingMove: false,
      consecutiveSixes: 0,
      turnDeadlineMs: now + 25000,
      lastEvent: 'Match started',
      createdAt: Timestamp.fromMillis(now - 60000),
      updatedAt: Timestamp.fromMillis(now - 1000),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
  });
}

describe('Firestore security rules', () => {
  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        rules: readFileSync('firestore.rules', 'utf8'),
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  after(async () => {
    await testEnv.cleanup();
  });

  it('denies unauthenticated access to rooms and user profiles', async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(unauthDb, 'users', 'u1'), { uid: 'u1' }));
    await assertFails(setDoc(doc(unauthDb, 'rooms', ROOM_CODE), baseRoom()));
  });

  it('allows host to create lobby room with valid expiresAt TTL timestamp', async () => {
    const hostDb = testEnv.authenticatedContext('host1').firestore();
    await assertSucceeds(setDoc(doc(hostDb, 'rooms', ROOM_CODE), baseRoom()));
  });

  it('allows anonymous guests to host and join a lobby by room code', async () => {
    const hostDb = testEnv.authenticatedContext('host1', {
      firebase: { sign_in_provider: 'anonymous', identities: {} },
    }).firestore();
    const guestDb = testEnv.authenticatedContext('guest1', {
      firebase: { sign_in_provider: 'anonymous', identities: {} },
    }).firestore();
    await assertSucceeds(setDoc(doc(hostDb, 'rooms', ROOM_CODE), baseRoom()));
    await assertSucceeds(updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
      memberUids: ['host1', 'guest1'],
      seats: { red: 'host1', green: null, yellow: 'guest1', blue: null },
      lastEvent: 'Guest joined',
      updatedAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
      hostUid: 'guest1', updatedAt: serverTimestamp(),
    }));
  });

  it('allows atomic writeBatch creating room, member, and presence docs simultaneously', async () => {
    const hostDb = testEnv.authenticatedContext('host1').firestore();
    const batch = writeBatch(hostDb);
    batch.set(doc(hostDb, 'rooms', ROOM_CODE), baseRoom());
    batch.set(doc(hostDb, 'rooms', ROOM_CODE, 'members', 'host1'), {
      uid: 'host1',
      displayName: 'Host',
      avatarData: '',
      joinedAt: serverTimestamp(),
      expiresAt: futureTimestamp(24),
    });
    batch.set(doc(hostDb, 'rooms', ROOM_CODE, 'presence', 'host1'), {
      uid: 'host1',
      online: true,
      lastSeenAt: serverTimestamp(),
      expiresAt: futureTimestamp(24),
    });
    await assertSucceeds(batch.commit());
  });

  it('blocks Action 1 from overwriting existing occupied seats or joining full room', async () => {
    await seedLobbyRoom({
      memberUids: ['host1', 'guest1'],
      seats: { red: 'host1', green: null, yellow: 'guest1', blue: null },
    });
    const guest2Db = testEnv.authenticatedContext('guest2').firestore();

    // Overwriting host1's red seat must fail
    await assertFails(
      updateDoc(doc(guest2Db, 'rooms', ROOM_CODE), {
        memberUids: ['host1', 'guest1', 'guest2'],
        seats: { red: 'guest2', green: null, yellow: 'guest1', blue: null },
        turnColor: 'red',
        lastEvent: 'hijacked seat',
        updatedAt: serverTimestamp(),
      })
    );

    // Valid join into open green seat succeeds
    await assertSucceeds(
      updateDoc(doc(guest2Db, 'rooms', ROOM_CODE), {
        memberUids: ['host1', 'guest1', 'guest2'],
        seats: { red: 'host1', green: 'guest2', yellow: 'guest1', blue: null },
        turnColor: 'red',
        lastEvent: 'guest2 joined',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('allows a solo host to start and enter the home lane without a capture', async () => {
    await seedLobbyRoom({ memberUids: ['host1'], seats: { red: 'host1', green: null, yellow: null, blue: null } });
    const hostDb = testEnv.authenticatedContext('host1').firestore();
    await assertSucceeds(updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
      roundState: 'active', roundNumber: 1, lastEvent: 'Match started!',
      updatedAt: serverTimestamp(),
    }));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'rooms', ROOM_CODE), {
        'tokens.red': [49, -1, -1, -1], diceValue: 2, awaitingMove: true,
      });
    });
    await assertSucceeds(updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
      'tokens.red': [51, -1, -1, -1], diceValue: 2, awaitingMove: false,
      turnColor: 'red', consecutiveSixes: 0, lastEvent: 'Moved', updatedAt: serverTimestamp(),
    }));
  });

  it('blocks non-host from manually ending an active game (Action 9)', async () => {
    await seedActiveTwoPlayerRoom();
    const guestDb = testEnv.authenticatedContext('guest1').firestore();

    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        roundState: 'round_over',
        placements: ['red', 'yellow'],
        awaitingMove: false,
        consecutiveSixes: 0,
        lastEvent: 'guest1 ended the game',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('allows host to manually end an active game (Action 9)', async () => {
    await seedActiveTwoPlayerRoom();
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        roundState: 'round_over',
        placements: ['red', 'yellow'],
        awaitingMove: false,
        consecutiveSixes: 0,
        lastEvent: 'host1 ended the game',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks Action 3 out-of-turn writes before 25s timeout, allows turn owner, and allows timeout fallback after 25s', async () => {
    await seedActiveTwoPlayerRoom({ updatedAtOffsetMs: -2000 });
    const guestDb = testEnv.authenticatedContext('guest1').firestore();
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    // Out-of-turn guest1 cannot roll before 25s timeout
    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        diceValue: 6,
        awaitingMove: true,
        consecutiveSixes: 1,
        turnDeadlineMs: Date.now() + 25000,
        lastEvent: 'hijacked roll',
        updatedAt: serverTimestamp(),
      })
    );

    // Turn owner (host1 = red) can roll immediately
    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 4,
        awaitingMove: true,
        consecutiveSixes: 0,
        turnDeadlineMs: Date.now() + 25000,
        lastEvent: 'host1 rolled 4',
        updatedAt: serverTimestamp(),
      })
    );

    // After 25s timeout, guest1 can auto-play for timed-out red (moves legal token 5 -> 8 on roll 3)
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ updatedAtOffsetMs: -30000 });
    await assertSucceeds(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        diceValue: 3,
        tokens: {
          red: [8, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'yellow',
        awaitingMove: false,
        consecutiveSixes: 0,
        turnDeadlineMs: Date.now() + 25000,
        lastEvent: 'Timeout auto-move: host1 moved Red (+3)',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks Action 3 invalid token lengths, out-of-range tokens, and forged round_over wins', async () => {
    await seedActiveTwoPlayerRoom({ redTokens: [10, -1, -1, -1] });
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    // Bad token array length
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        tokens: {
          red: [10, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        updatedAt: serverTimestamp(),
      })
    );

    // Out-of-bounds token value
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        tokens: {
          red: [59, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        updatedAt: serverTimestamp(),
      })
    );

    // Forged multi-token jump to finish in one write
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        tokens: {
          red: [56, 56, 56, 56],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        roundState: 'round_over',
        placements: ['red', 'yellow'],
        awaitingMove: false,
        consecutiveSixes: 0,
        lastEvent: 'forged win',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('allows Action 3 when the turn owner legitimately finishes the match', async () => {
    await seedActiveTwoPlayerRoom({ redTokens: [56, 56, 56, 54] });
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 2,
        tokens: {
          red: [56, 56, 56, 56],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        roundState: 'round_over',
        placements: ['red', 'yellow'],
        awaitingMove: false,
        consecutiveSixes: 0,
        lastEvent: 'host1 finished all tokens!',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('Finding A: blocks dice-to-step mismatches, invalid base exits, wrong turnColor, and forged awaitingMove transitions', async () => {
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    // 1. Moving 6 steps when diceValue is 1 must fail
    await seedActiveTwoPlayerRoom({ redTokens: [5, -1, -1, -1] });
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 1,
        tokens: {
          red: [11, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'yellow',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );

    // 2. Exiting base (-1 -> 0) without diceValue == 6 must fail
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ redTokens: [5, -1, -1, -1] });
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 4,
        tokens: {
          red: [5, 0, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'yellow',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );

    // 3. Keeping turnColor on non-6 non-capture non-home move must fail
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ redTokens: [5, -1, -1, -1] });
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 2,
        tokens: {
          red: [7, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'red',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );

    // 4. Re-rolling / modifying diceValue while awaitingMove == true must fail
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ redTokens: [5, 10, -1, -1] });
    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 3,
        awaitingMove: true,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 6,
        awaitingMove: true,
        consecutiveSixes: 1,
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 6,
        tokens: {
          red: [11, 10, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'red',
        awaitingMove: false,
        consecutiveSixes: 1,
        updatedAt: serverTimestamp(),
      })
    );

    // Valid move matching locked diceValue (3) succeeds and passes turn to yellow
    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        tokens: {
          red: [8, 10, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [10, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'yellow',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('Finding B: blocks fake opponent captures and safe-square captures while allowing valid unsafe captures', async () => {
    const hostDb = testEnv.authenticatedContext('host1').firestore();

    // 1. Fake capture: red moves 5 -> 7 (track 7), tries to capture yellow at 10 (track 36) -> must fail
    await seedActiveTwoPlayerRoom({ redTokens: [5, -1, -1, -1], yellowTokens: [10, -1, -1, -1] });
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 2,
        tokens: {
          red: [7, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [-1, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        captures: { red: 2, green: 0, yellow: 1, blue: 0 },
        turnColor: 'red',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );

    // 2. Safe-square capture attempt: red moves 6 -> 8 (star safe square 8), yellow is at 34 (26+34=60%52=8) -> capture must fail
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ redTokens: [6, -1, -1, -1], yellowTokens: [34, -1, -1, -1] });
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 2,
        tokens: {
          red: [8, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [-1, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        captures: { red: 2, green: 0, yellow: 1, blue: 0 },
        turnColor: 'red',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );

    // 3. Valid unsafe capture: red moves 2 -> 5 (track 5, unsafe), yellow is at 31 (26+31=57%52=5) -> capture succeeds & grants bonus roll
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ redTokens: [2, -1, -1, -1], yellowTokens: [31, -1, -1, -1] });
    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        diceValue: 3,
        tokens: {
          red: [5, -1, -1, -1],
          green: [-1, -1, -1, -1],
          yellow: [-1, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        captures: { red: 2, green: 0, yellow: 1, blue: 0 },
        turnColor: 'red',
        awaitingMove: false,
        consecutiveSixes: 0,
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('blocks leaving player from finishing a 3-player active game (Action 4)', async () => {
    await seedActiveThreePlayerRoom();
    const guest1Db = testEnv.authenticatedContext('guest1').firestore();

    // Leaving 2 unfinished players still seated must NOT allow transitioning to round_over
    await assertFails(
      updateDoc(doc(guest1Db, 'rooms', ROOM_CODE), {
        memberUids: ['host1', 'guest2'],
        seats: { red: 'host1', green: 'guest2', yellow: null, blue: null },
        tokens: {
          red: [5, -1, -1, -1],
          green: [7, -1, -1, -1],
          yellow: [-1, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        roundState: 'round_over',
        placements: ['host1', 'green'] as unknown[],
        lastEvent: 'guest1 tried to end game',
        updatedAt: serverTimestamp(),
      })
    );

    // Valid leave keeping roundState active succeeds
    await assertSucceeds(
      updateDoc(doc(guest1Db, 'rooms', ROOM_CODE), {
        memberUids: ['host1', 'guest2'],
        seats: { red: 'host1', green: 'guest2', yellow: null, blue: null },
        tokens: {
          red: [5, -1, -1, -1],
          green: [7, -1, -1, -1],
          yellow: [-1, -1, -1, -1],
          blue: [-1, -1, -1, -1],
        },
        turnColor: 'red',
        roundState: 'active',
        placements: [],
        lastEvent: 'guest1 left the room',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('protects active host presence from deletion while allowing transactional kick/leave cleanup', async () => {
    await seedActiveTwoPlayerRoom();
    const hostDb = testEnv.authenticatedContext('host1').firestore();
    const guestDb = testEnv.authenticatedContext('guest1').firestore();

    // Non-host guest cannot delete host presence; even host cannot delete own presence while still seated in open room
    await assertFails(deleteDoc(doc(guestDb, 'rooms', ROOM_CODE, 'presence', 'host1')));
    await assertFails(deleteDoc(doc(hostDb, 'rooms', ROOM_CODE, 'presence', 'host1')));

    // Removing guest1 in a transaction (removing from memberUids + deleting guest1 presence) succeeds
    await assertSucceeds(
      runTransaction(hostDb, async (tx) => {
        const roomRef = doc(hostDb, 'rooms', ROOM_CODE);
        const guestPresenceRef = doc(hostDb, 'rooms', ROOM_CODE, 'presence', 'guest1');
        tx.update(roomRef, {
          memberUids: ['host1'],
          seats: { red: 'host1', green: null, yellow: null, blue: null },
          tokens: {
            red: [5, -1, -1, -1],
            green: [-1, -1, -1, -1],
            yellow: [-1, -1, -1, -1],
            blue: [-1, -1, -1, -1],
          },
          roundState: 'round_over',
          placements: ['red'],
          awaitingMove: false,
          consecutiveSixes: 0,
          turnDeadlineMs: Date.now() + 25000,
          lastEvent: 'guest1 was removed by host',
          updatedAt: serverTimestamp(),
        });
        tx.delete(guestPresenceRef);
      })
    );
  });

  it('allows host takeover only after a 3-minute (180s) grace period (Action 8)', async () => {
    const guestDb = testEnv.authenticatedContext('guest1').firestore();

    await seedActiveTwoPlayerRoom({ hostOnline: true, hostLastSeenOffsetMs: -5000 });
    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );

    // Even if online is false (e.g. refresh / WhatsApp / Home), takeover is blocked inside 180s
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ hostOnline: false, hostLastSeenOffsetMs: -5000 });
    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );

    // After 180s grace period has elapsed, takeover succeeds
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ hostOnline: false, hostLastSeenOffsetMs: -190000 });
    await assertSucceeds(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );

    // Also succeeds when heartbeat stays online:true but is stale > 180s
    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ hostOnline: true, hostLastSeenOffsetMs: -190000 });
    await assertSucceeds(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('allows room members to create reactions and presence with valid expiresAt TTL', async () => {
    await seedActiveTwoPlayerRoom();
    const guestDb = testEnv.authenticatedContext('guest1').firestore();
    await assertSucceeds(
      setDoc(doc(guestDb, 'rooms', ROOM_CODE, 'reactions', 'r1'), {
        uid: 'guest1',
        senderName: 'Guest',
        kind: 'emoji',
        text: '🔥',
        createdAt: serverTimestamp(),
        expiresAt: futureTimestamp(24),
      })
    );
    await assertSucceeds(
      setDoc(doc(guestDb, 'rooms', ROOM_CODE, 'presence', 'guest1'), {
        uid: 'guest1',
        online: true,
        lastSeenAt: serverTimestamp(),
        expiresAt: futureTimestamp(24),
      })
    );
  });

  it('locks closed rooms from further updates and accepts shortened expiresAt on close', async () => {
    await seedActiveTwoPlayerRoom();
    const hostDb = testEnv.authenticatedContext('host1').firestore();
    await assertSucceeds(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        status: 'closed',
        expiresAt: futureTimestamp(2),
        updatedAt: serverTimestamp(),
      })
    );
    await assertFails(
      updateDoc(doc(hostDb, 'rooms', ROOM_CODE), {
        roundState: 'lobby',
        updatedAt: serverTimestamp(),
      })
    );
  });
});
