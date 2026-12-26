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
  doc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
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

async function seedActiveTwoPlayerRoom(options?: {
  redTokens?: number[];
  yellowTokens?: number[];
  hostLastSeenOffsetMs?: number;
  hostOnline?: boolean;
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
      updatedAt: Timestamp.fromMillis(now - 1000),
      expiresAt: Timestamp.fromMillis(now + 86400000),
    });
    await setDoc(doc(db, 'rooms', ROOM_CODE, 'presence', 'host1'), {
      uid: 'host1',
      online: options?.hostOnline ?? true,
      lastSeenAt: Timestamp.fromMillis(now + (options?.hostLastSeenOffsetMs ?? 0)),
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

  it('blocks Action 3 from forging round_over without a valid winning move', async () => {
    await seedActiveTwoPlayerRoom({ redTokens: [10, -1, -1, -1] });
    const guestDb = testEnv.authenticatedContext('guest1').firestore();

    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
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

  it('allows Action 3 when the active turn legitimately finishes the match', async () => {
    await seedActiveTwoPlayerRoom({ redTokens: [56, 56, 56, 54] });
    const guestDb = testEnv.authenticatedContext('guest1').firestore();

    await assertSucceeds(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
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

  it('allows host takeover only when current host is offline or stale >45s (Action 8)', async () => {
    await seedActiveTwoPlayerRoom({ hostOnline: true, hostLastSeenOffsetMs: -5000 });
    const guestDb = testEnv.authenticatedContext('guest1').firestore();
    await assertFails(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );

    await testEnv.clearFirestore();
    await seedActiveTwoPlayerRoom({ hostOnline: false, hostLastSeenOffsetMs: -5000 });
    await assertSucceeds(
      updateDoc(doc(guestDb, 'rooms', ROOM_CODE), {
        hostUid: 'guest1',
        lastEvent: 'Took over host',
        updatedAt: serverTimestamp(),
      })
    );
  });

  it('allows room members to create reactions with valid expiresAt TTL', async () => {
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
