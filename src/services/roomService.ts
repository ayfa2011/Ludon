import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { LudoRoomDoc, PlayerColor, UserProfile } from '../types';
import {
  calibrateServerClockOffset,
  getEstimatedServerNowMs,
  isServerClockCalibrated,
} from '../utils/clockSync';
import {
  assignNextOpenSeat,
  assignOppositeCornerSeats,
  COLOR_LABELS,
  computeFinalPlacements,
  getLegalTokenIds,
  getNextActiveColor,
  pickBestMoveTokenId,
  PLAYER_ORDER,
  resolveLudoMove,
} from '../utils/ludoEngine';
import { evaluateStartOrRematchTransition } from '../utils/roomTransitions';

export {
  calibrateServerClockOffset,
  getEstimatedServerNowMs,
  isServerClockCalibrated,
};

export const TURN_DURATION_MS = 25000;
export const WRITE_TIMEOUT_MS = 8000;
export const PRESENCE_HEARTBEAT_MS = 20000;
export const HOST_OFFLINE_THRESHOLD_MS = 180000;
export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;
export const CLOSED_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
export const REACTION_TTL_MS = 24 * 60 * 60 * 1000;

function buildExpiresAt(ttlMs: number): Timestamp {
  return Timestamp.fromMillis(Math.round(getEstimatedServerNowMs() + ttlMs));
}

export class WriteTimeoutError extends Error {
  roomCode?: string;
  constructor(message = 'Slow network — timed out. Tap Retry.', roomCode?: string) {
    super(message);
    this.name = 'WriteTimeoutError';
    this.roomCode = roomCode;
  }
}

export function withWriteTimeout<T>(
  promise: Promise<T>,
  ms = WRITE_TIMEOUT_MS,
  message = 'Slow network — timed out. Tap Retry.'
): Promise<T> {
  let timer: number | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      reject(new WriteTimeoutError(message));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  });
}

function isPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  if (code.includes('permission-denied')) return true;
  if (error instanceof Error) {
    const lower = error.message.toLowerCase();
    return (
      lower.includes('permission-denied') ||
      lower.includes('missing or insufficient permissions')
    );
  }
  return false;
}

export async function syncServerClockFromServer(
  uid?: string,
  fallbackProfile?: UserProfile
): Promise<boolean> {
  const targetUid = uid || auth.currentUser?.uid;
  if (!targetUid) return false;
  const userRef = doc(db, 'users', targetUid);
  try {
    const existingSnap = await withWriteTimeout(getDocFromServer(userRef), 4000);
    let sourceProfile: UserProfile | null = null;
    if (existingSnap.exists()) {
      const data = existingSnap.data() as {
        uid?: string;
        displayName?: string;
        avatarData?: string;
      };
      sourceProfile = {
        uid: targetUid,
        displayName: sanitizeName(data.displayName || 'Player'),
        avatarData: sanitizeAvatar(data.avatarData),
      };
    } else if (fallbackProfile && fallbackProfile.uid === targetUid) {
      sourceProfile = {
        uid: targetUid,
        displayName: sanitizeName(fallbackProfile.displayName),
        avatarData: sanitizeAvatar(fallbackProfile.avatarData),
      };
    } else {
      const cached = getSavedProfileCache(targetUid);
      if (cached) {
        sourceProfile = {
          uid: targetUid,
          displayName: sanitizeName(cached.displayName),
          avatarData: sanitizeAvatar(cached.avatarData),
        };
      }
    }

    if (!sourceProfile) return false;

    const t0 = Date.now();
    await withWriteTimeout(
      setDoc(userRef, {
        uid: sourceProfile.uid,
        displayName: sourceProfile.displayName,
        avatarData: sourceProfile.avatarData,
        updatedAt: serverTimestamp(),
      }),
      4000
    );
    const freshSnap = await withWriteTimeout(getDocFromServer(userRef), 4000);
    const t1 = Date.now();
    const freshData = freshSnap.data() as {
      updatedAt?: { toMillis?: () => number } | null;
    } | undefined;
    const serverMs = freshData?.updatedAt?.toMillis?.();
    if (typeof serverMs === 'number' && Number.isFinite(serverMs) && serverMs > 0) {
      calibrateServerClockOffset(serverMs, Math.round((t0 + t1) / 2));
      return true;
    }
  } catch {
    // Offline or auth unavailable
  }
  return false;
}

async function withClockDriftRetry<T>(
  uid: string | undefined,
  fallbackProfile: UserProfile | undefined,
  op: (includeExpiresAt: boolean) => Promise<T>
): Promise<T> {
  try {
    return await op(true);
  } catch (error) {
    if (isPermissionDeniedError(error)) {
      const calibrated = await syncServerClockFromServer(uid, fallbackProfile);
      if (calibrated) {
        try {
          return await op(true);
        } catch (retryError) {
          if (isPermissionDeniedError(retryError)) {
            return await op(false);
          }
          throw retryError;
        }
      }
      return await op(false);
    }
    throw error;
  }
}

export function formatFirestoreErrorMessage(
  error: unknown,
  fallback: string
): string {
  if (error instanceof WriteTimeoutError) return error.message;
  if (!(error instanceof Error) || !error.message) return fallback;
  try {
    const parsed = JSON.parse(error.message) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      if (lower.includes('permission')) {
        return 'Unable to sync this room. Please retry or rejoin.';
      }
      if (lower.includes('offline') || lower.includes('network')) {
        return 'Network unavailable. Retrying sync...';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  const plainLower = error.message.toLowerCase();
  if (plainLower.includes('permission')) {
    return 'Unable to sync this room. Please retry or rejoin.';
  }
  return error.message;
}

const PROFILE_STORAGE_KEY = 'ludo_saved_profile_v1';
const ACTIVE_ROOM_KEY = 'ludo_active_room_v1';

export function getSavedProfileCache(uid: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    return parsed.uid === uid ? parsed : null;
  } catch {
    return null;
  }
}

export function setSavedProfileCache(profile: UserProfile) {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

export function getActiveRoomCode(): string | null {
  try {
    return localStorage.getItem(ACTIVE_ROOM_KEY);
  } catch {
    return null;
  }
}

export function setActiveRoomCode(roomCode: string | null) {
  try {
    if (roomCode) {
      localStorage.setItem(ACTIVE_ROOM_KEY, roomCode);
    } else {
      localStorage.removeItem(ACTIVE_ROOM_KEY);
    }
  } catch {
    // Ignore
  }
}

export function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const size = 96;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas unavailable.'));
          return;
        }
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
        if (dataUrl.length > 44000) {
          resolve(canvas.toDataURL('image/jpeg', 0.45));
        } else {
          resolve(dataUrl);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function sanitizeName(raw: string): string {
  const trimmed = raw.trim().slice(0, 40);
  return trimmed || 'Player';
}

export function sanitizeAvatar(raw: string | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw.startsWith('data:image/') || raw.startsWith('https://')
    ? raw.slice(0, 45000)
    : '';
}

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await withWriteTimeout(getDoc(doc(db, 'users', uid)));
    if (!snap.exists()) return null;
    const data = snap.data() as {
      uid: string;
      displayName: string;
      avatarData: string;
    };
    const profile: UserProfile = {
      uid: data.uid,
      displayName: data.displayName,
      avatarData: data.avatarData ?? '',
    };
    setSavedProfileCache(profile);
    return profile;
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserProfile(profile: UserProfile): Promise<void> {
  const path = `users/${profile.uid}`;
  const cleanName = sanitizeName(profile.displayName);
  const cleanAvatar = sanitizeAvatar(profile.avatarData);
  try {
    await withWriteTimeout(
      setDoc(doc(db, 'users', profile.uid), {
        uid: profile.uid,
        displayName: cleanName,
        avatarData: cleanAvatar,
        updatedAt: serverTimestamp(),
      })
    );
    setSavedProfileCache({
      uid: profile.uid,
      displayName: cleanName,
      avatarData: cleanAvatar,
    });
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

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

export async function createLudoRoom(
  profile: UserProfile,
  preferredRoomCode?: string
): Promise<string> {
  const cleanName = sanitizeName(profile.displayName);
  const cleanAvatar = sanitizeAvatar(profile.avatarData);
  const normalizedPreferred = preferredRoomCode?.trim().toUpperCase();
  const usePreferred =
    normalizedPreferred && /^[A-Z0-9]{6}$/.test(normalizedPreferred)
      ? normalizedPreferred
      : null;

  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = attempt === 0 && usePreferred ? usePreferred : generateRoomCode();
    const roomRef = doc(db, 'rooms', roomCode);
    const memberRef = doc(db, 'rooms', roomCode, 'members', profile.uid);
    const presenceRef = doc(db, 'rooms', roomCode, 'presence', profile.uid);

    const ensureHostMemberAndPresence = async () => {
      await withClockDriftRetry(profile.uid, profile, async (includeExpiresAt) => {
        const [memberSnap, presenceSnap] = await withWriteTimeout(
          Promise.all([getDoc(memberRef), getDoc(presenceRef)])
        );
        const batch = writeBatch(db);
        const ttlExpiresAt = includeExpiresAt ? buildExpiresAt(ROOM_TTL_MS) : null;

        if (memberSnap.exists()) {
          const memberPatch: Record<string, unknown> = {
            displayName: cleanName,
            avatarData: cleanAvatar,
          };
          if (ttlExpiresAt) memberPatch.expiresAt = ttlExpiresAt;
          batch.update(memberRef, memberPatch);
        } else {
          const memberPayload: Record<string, unknown> = {
            uid: profile.uid,
            displayName: cleanName,
            avatarData: cleanAvatar,
            joinedAt: serverTimestamp(),
          };
          if (ttlExpiresAt) memberPayload.expiresAt = ttlExpiresAt;
          batch.set(memberRef, memberPayload);
        }

        if (presenceSnap.exists()) {
          const presencePatch: Record<string, unknown> = {
            online: true,
            lastSeenAt: serverTimestamp(),
          };
          if (ttlExpiresAt) presencePatch.expiresAt = ttlExpiresAt;
          batch.update(presenceRef, presencePatch);
        } else {
          const presencePayload: Record<string, unknown> = {
            uid: profile.uid,
            online: true,
            lastSeenAt: serverTimestamp(),
          };
          if (ttlExpiresAt) presencePayload.expiresAt = ttlExpiresAt;
          batch.set(presenceRef, presencePayload);
        }

        return withWriteTimeout(batch.commit());
      });
    };

    let existingSnap;
    try {
      existingSnap = await withWriteTimeout(
        attempt === 0 && usePreferred ? getDocFromServer(roomRef) : getDoc(roomRef)
      );
    } catch (error) {
      if (error instanceof WriteTimeoutError) {
        throw new WriteTimeoutError(error.message, roomCode);
      }
      handleFirestoreError(error, OperationType.GET, `rooms/${roomCode}`);
    }
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as LudoRoomDoc;
      // If a previous create timed out locally but committed on the server, reuse it!
      if (
        attempt === 0 &&
        usePreferred &&
        existingData.hostUid === profile.uid &&
        existingData.status === 'open' &&
        existingData.memberUids.includes(profile.uid)
      ) {
        try {
          await ensureHostMemberAndPresence();
        } catch (error) {
          if (error instanceof WriteTimeoutError) {
            throw new WriteTimeoutError(error.message, roomCode);
          }
          handleFirestoreError(
            error,
            OperationType.WRITE,
            `rooms/${roomCode}/members/${profile.uid}`
          );
        }
        setActiveRoomCode(roomCode);
        return roomCode;
      }
      continue;
    }

    try {
      await withClockDriftRetry(profile.uid, profile, (includeExpiresAt) => {
        const roomPayload: Record<string, unknown> = {
          roomCode,
          hostUid: profile.uid,
          status: 'open',
          roundState: 'lobby',
          roundNumber: 1,
          memberUids: [profile.uid],
          seats: assignOppositeCornerSeats([profile.uid]),
          tokens: emptyTokens(),
          captures: emptyCaptures(),
          placements: [],
          turnColor: 'red',
          diceValue: 6,
          awaitingMove: false,
          consecutiveSixes: 0,
          turnDeadlineMs: Math.round(
            getEstimatedServerNowMs() + TURN_DURATION_MS
          ),
          lastEvent: `${cleanName} created room ${roomCode}`.slice(0, 140),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (includeExpiresAt) {
          roomPayload.expiresAt = buildExpiresAt(ROOM_TTL_MS);
        }
        return withWriteTimeout(setDoc(roomRef, roomPayload));
      });
    } catch (error) {
      if (error instanceof WriteTimeoutError) {
        // Verify if the background setDoc actually finished before surfacing timeout
        try {
          const checkSnap = await withWriteTimeout(getDocFromServer(roomRef), 4000);
          if (checkSnap.exists()) {
            const data = checkSnap.data() as LudoRoomDoc;
            if (
              data.hostUid === profile.uid &&
              data.status === 'open' &&
              data.memberUids.includes(profile.uid)
            ) {
              try {
                await ensureHostMemberAndPresence();
                setActiveRoomCode(roomCode);
                return roomCode;
              } catch {
                // Keep roomCode for retry
              }
            }
          }
        } catch {
          // Still offline/unreachable — keep the exact same roomCode for Retry
        }
        throw new WriteTimeoutError(error.message, roomCode);
      }
      handleFirestoreError(error, OperationType.CREATE, `rooms/${roomCode}`);
    }

    try {
      await ensureHostMemberAndPresence();
      setActiveRoomCode(roomCode);
      return roomCode;
    } catch (error) {
      if (error instanceof WriteTimeoutError) {
        throw new WriteTimeoutError(error.message, roomCode);
      }
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `rooms/${roomCode}/members/${profile.uid}`
      );
    }
  }

  throw new Error('Could not generate a unique room code. Please try again.');
}

export async function joinLudoRoom(
  rawCode: string,
  profile: UserProfile
): Promise<string> {
  const roomCode = rawCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(roomCode)) {
    throw new Error('Please enter a valid 6-character Room ID.');
  }

  const roomRef = doc(db, 'rooms', roomCode);
  const memberRef = doc(db, 'rooms', roomCode, 'members', profile.uid);
  const cleanName = sanitizeName(profile.displayName);
  const cleanAvatar = sanitizeAvatar(profile.avatarData);

  try {
    await withClockDriftRetry(profile.uid, profile, (includeExpiresAt) =>
      withWriteTimeout(
        runTransaction(db, async (tx) => {
          const snap = await tx.get(roomRef);
          if (!snap.exists()) {
            throw new Error(`Room "${roomCode}" was not found.`);
          }

          const room = snap.data() as LudoRoomDoc;
          if (room.status === 'closed') {
            throw new Error(`Room "${roomCode}" has been closed by the host.`);
          }

          const presenceRef = doc(db, 'rooms', roomCode, 'presence', profile.uid);
          const [memberSnap, presenceSnap] = await Promise.all([
            tx.get(memberRef),
            tx.get(presenceRef),
          ]);
          const ttlExpiresAt = includeExpiresAt ? buildExpiresAt(ROOM_TTL_MS) : null;

          if (room.memberUids.includes(profile.uid)) {
            if (memberSnap.exists()) {
              const memberPatch: Record<string, unknown> = {
                displayName: cleanName,
                avatarData: cleanAvatar,
              };
              if (ttlExpiresAt) memberPatch.expiresAt = ttlExpiresAt;
              tx.update(memberRef, memberPatch);
            } else {
              const memberPayload: Record<string, unknown> = {
                uid: profile.uid,
                displayName: cleanName,
                avatarData: cleanAvatar,
                joinedAt: serverTimestamp(),
              };
              if (ttlExpiresAt) memberPayload.expiresAt = ttlExpiresAt;
              tx.set(memberRef, memberPayload);
            }
            if (presenceSnap.exists()) {
              const presencePatch: Record<string, unknown> = {
                online: true,
                lastSeenAt: serverTimestamp(),
              };
              if (ttlExpiresAt) presencePatch.expiresAt = ttlExpiresAt;
              tx.update(presenceRef, presencePatch);
            } else {
              const presencePayload: Record<string, unknown> = {
                uid: profile.uid,
                online: true,
                lastSeenAt: serverTimestamp(),
              };
              if (ttlExpiresAt) presencePayload.expiresAt = ttlExpiresAt;
              tx.set(presenceRef, presencePayload);
            }
            return;
          }

          if (room.roundState !== 'lobby') {
            throw new Error(
              'This match has already started. Ask the host for a new room.'
            );
          }

          if (room.memberUids.length >= 4) {
            throw new Error('This room already has the maximum of 4 players.');
          }

          const nextMembers = [...room.memberUids, profile.uid];
          const nextSeats = assignNextOpenSeat(room.seats, profile.uid);
          const firstSeatColor =
            PLAYER_ORDER.find((c) => Boolean(nextSeats[c])) ?? 'red';

          tx.update(roomRef, {
            memberUids: nextMembers,
            seats: nextSeats,
            turnColor: firstSeatColor,
            lastEvent: `${cleanName} joined the room`.slice(0, 140),
            updatedAt: serverTimestamp(),
          });

          if (memberSnap.exists()) {
            const memberPatch: Record<string, unknown> = {
              displayName: cleanName,
              avatarData: cleanAvatar,
            };
            if (ttlExpiresAt) memberPatch.expiresAt = ttlExpiresAt;
            tx.update(memberRef, memberPatch);
          } else {
            const memberPayload: Record<string, unknown> = {
              uid: profile.uid,
              displayName: cleanName,
              avatarData: cleanAvatar,
              joinedAt: serverTimestamp(),
            };
            if (ttlExpiresAt) memberPayload.expiresAt = ttlExpiresAt;
            tx.set(memberRef, memberPayload);
          }
          if (presenceSnap.exists()) {
            const presencePatch: Record<string, unknown> = {
              online: true,
              lastSeenAt: serverTimestamp(),
            };
            if (ttlExpiresAt) presencePatch.expiresAt = ttlExpiresAt;
            tx.update(presenceRef, presencePatch);
          } else {
            const presencePayload: Record<string, unknown> = {
              uid: profile.uid,
              online: true,
              lastSeenAt: serverTimestamp(),
            };
            if (ttlExpiresAt) presencePayload.expiresAt = ttlExpiresAt;
            tx.set(presenceRef, presencePayload);
          }
        })
      )
    );

    setActiveRoomCode(roomCode);
    return roomCode;
  } catch (error) {
    if (error instanceof WriteTimeoutError) {
      // Check if the timed-out join transaction actually committed on the server
      try {
        const checkSnap = await withWriteTimeout(getDocFromServer(roomRef), 4000);
        if (checkSnap.exists()) {
          const data = checkSnap.data() as LudoRoomDoc;
          if (data.status === 'open' && data.memberUids.includes(profile.uid)) {
            setActiveRoomCode(roomCode);
            return roomCode;
          }
        }
      } catch {
        // Still unreachable — surface timeout so user can tap Retry
      }
      throw new WriteTimeoutError(error.message, roomCode);
    }
    if (
      error instanceof Error &&
      (error.message.includes('was not found') ||
        error.message.includes('has been closed') ||
        error.message.includes('already started') ||
        error.message.includes('maximum of 4'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `rooms/${roomCode}`);
  }
}

export async function startOrRematchRoom(
  room: LudoRoomDoc,
  isRematch: boolean
): Promise<{ started: boolean; alreadyStarted: boolean }> {
  if (room.memberUids.length < 1) {
    throw new Error('At least 1 player is required to start.');
  }

  const roomRef = doc(db, 'rooms', room.roomCode);
  try {
    return await withClockDriftRetry(room.hostUid, undefined, (includeExpiresAt) =>
      withWriteTimeout(
        runTransaction(db, async (tx) => {
          const snap = await tx.get(roomRef);
          if (!snap.exists()) {
            throw new Error('Room no longer exists.');
          }
          const latest = snap.data() as LudoRoomDoc;
          const transition = evaluateStartOrRematchTransition({
            latestStatus: latest.status,
            latestRoundState: latest.roundState,
            latestRoundNumber: latest.roundNumber,
            memberCount: latest.memberUids.length,
            expectedRoundNumber: room.roundNumber,
            isRematch,
          });

          if (transition.action === 'noop_already_started') {
            return { started: true, alreadyStarted: true };
          }
          if (transition.action === 'reject' || transition.nextRoundNumber === undefined) {
            throw new Error(transition.reason || 'Unable to start match.');
          }

          let seats: Record<PlayerColor, string | null> = {
            red: latest.seats.red && latest.memberUids.includes(latest.seats.red) ? latest.seats.red : null,
            green: latest.seats.green && latest.memberUids.includes(latest.seats.green) ? latest.seats.green : null,
            yellow: latest.seats.yellow && latest.memberUids.includes(latest.seats.yellow) ? latest.seats.yellow : null,
            blue: latest.seats.blue && latest.memberUids.includes(latest.seats.blue) ? latest.seats.blue : null,
          };
          for (const uid of latest.memberUids) {
            seats = assignNextOpenSeat(seats, uid);
          }
          const firstColor = PLAYER_ORDER.find((c) => Boolean(seats[c])) ?? 'red';

          const payload: Record<string, unknown> = {
            roundState: 'active',
            roundNumber: transition.nextRoundNumber,
            seats,
            tokens: emptyTokens(),
            captures: emptyCaptures(),
            placements: [],
            turnColor: firstColor,
            diceValue: 6,
            awaitingMove: false,
            consecutiveSixes: 0,
            turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
            lastEvent: isRematch ? 'Rematch started!' : 'Match started!',
            updatedAt: serverTimestamp(),
          };
          if (includeExpiresAt) {
            payload.expiresAt = buildExpiresAt(ROOM_TTL_MS);
          }

          tx.update(roomRef, payload);
          return { started: true, alreadyStarted: false };
        })
      )
    );
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    if (
      error instanceof Error &&
      (error.message.includes('closed') ||
        error.message.includes('required to start') ||
        error.message.includes('Round state') ||
        error.message.includes('no longer exists'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function returnRoomToLobby(room: LudoRoomDoc): Promise<void> {
  const roomRef = doc(db, 'rooms', room.roomCode);
  try {
    await withClockDriftRetry(room.hostUid, undefined, (includeExpiresAt) =>
      withWriteTimeout(
        runTransaction(db, async (tx) => {
          const snap = await tx.get(roomRef);
          if (!snap.exists()) {
            throw new Error('Room no longer exists.');
          }
          const latest = snap.data() as LudoRoomDoc;
          if (latest.status === 'closed') {
            throw new Error('This room has been closed.');
          }
          if (
            latest.roundState !== 'round_over' ||
            latest.roundNumber !== room.roundNumber
          ) {
            return;
          }

          let seats: Record<PlayerColor, string | null> = {
            red: latest.seats.red && latest.memberUids.includes(latest.seats.red) ? latest.seats.red : null,
            green: latest.seats.green && latest.memberUids.includes(latest.seats.green) ? latest.seats.green : null,
            yellow: latest.seats.yellow && latest.memberUids.includes(latest.seats.yellow) ? latest.seats.yellow : null,
            blue: latest.seats.blue && latest.memberUids.includes(latest.seats.blue) ? latest.seats.blue : null,
          };
          for (const uid of latest.memberUids) {
            seats = assignNextOpenSeat(seats, uid);
          }
          const firstColor = PLAYER_ORDER.find((c) => Boolean(seats[c])) ?? 'red';

          const payload: Record<string, unknown> = {
            roundState: 'lobby',
            roundNumber: latest.roundNumber + 1,
            seats,
            tokens: emptyTokens(),
            captures: emptyCaptures(),
            placements: [],
            turnColor: firstColor,
            diceValue: 6,
            awaitingMove: false,
            consecutiveSixes: 0,
            turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
            lastEvent: 'Returned to lobby — waiting for players',
            updatedAt: serverTimestamp(),
          };
          if (includeExpiresAt) {
            payload.expiresAt = buildExpiresAt(ROOM_TTL_MS);
          }

          tx.update(roomRef, payload);
        })
      )
    );
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function kickOrLeaveRoom(
  room: LudoRoomDoc,
  targetUid: string,
  targetName: string,
  isKick: boolean
): Promise<void> {
  const roomRef = doc(db, 'rooms', room.roomCode);
  const memberRef = doc(db, 'rooms', room.roomCode, 'members', targetUid);

  try {
    await withWriteTimeout(runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const latest = snap.data() as LudoRoomDoc;
      if (latest.status === 'closed') return;
      if (!latest.memberUids.includes(targetUid)) return;

      const nextMembers = latest.memberUids.filter((u) => u !== targetUid);
      if (nextMembers.length === 0) {
        tx.update(roomRef, {
          status: 'closed',
          updatedAt: serverTimestamp(),
        });
        return;
      }

      let nextSeats: Record<PlayerColor, string | null>;
      let nextTokens: Record<PlayerColor, number[]> | null = null;
      let nextRoundState = latest.roundState;
      const nextPlacements = [...latest.placements];
      let nextTurnColor = latest.turnColor;
      let shouldResetTurnFlags = false;

      if (latest.roundState === 'lobby') {
        nextSeats = { ...latest.seats };
        for (const c of PLAYER_ORDER) {
          if (nextSeats[c] === targetUid) {
            nextSeats[c] = null;
          }
        }
        nextTurnColor = PLAYER_ORDER.find((c) => Boolean(nextSeats[c])) ?? 'red';
      } else {
        nextSeats = { ...latest.seats };
        nextTokens = {
          red: [...(latest.tokens.red ?? [-1, -1, -1, -1])],
          green: [...(latest.tokens.green ?? [-1, -1, -1, -1])],
          yellow: [...(latest.tokens.yellow ?? [-1, -1, -1, -1])],
          blue: [...(latest.tokens.blue ?? [-1, -1, -1, -1])],
        };
        for (const c of PLAYER_ORDER) {
          if (nextSeats[c] === targetUid) {
            nextSeats[c] = null;
            nextTokens[c] = [-1, -1, -1, -1];
          }
        }
        const unfinishedColors = PLAYER_ORDER.filter(
          (c) => Boolean(nextSeats[c]) && !nextPlacements.includes(c)
        );
        if (unfinishedColors.length <= 1 && latest.roundState === 'active') {
          for (const c of unfinishedColors) {
            nextPlacements.push(c);
          }
          nextRoundState = 'round_over';
          shouldResetTurnFlags = true;
        } else if (
          !nextSeats[latest.turnColor] ||
          nextPlacements.includes(latest.turnColor)
        ) {
          nextTurnColor = getNextActiveColor(
            nextSeats,
            nextPlacements,
            latest.turnColor
          );
          shouldResetTurnFlags = true;
        }
      }

      const updatePayload: Record<string, unknown> = {
        memberUids: nextMembers,
        seats: nextSeats,
        turnColor: nextTurnColor,
        roundState: nextRoundState,
        placements: nextPlacements,
        lastEvent: (isKick
          ? `${targetName} was removed by host`
          : `${targetName} left the room`
        ).slice(0, 140),
        updatedAt: serverTimestamp(),
      };

      if (nextTokens) {
        updatePayload.tokens = nextTokens;
      }

      if (shouldResetTurnFlags) {
        updatePayload.awaitingMove = false;
        updatePayload.consecutiveSixes = 0;
        updatePayload.turnDeadlineMs = Math.round(
          getEstimatedServerNowMs() + TURN_DURATION_MS
        );
      }

      tx.update(roomRef, updatePayload);
      tx.delete(memberRef);
      tx.delete(doc(db, 'rooms', room.roomCode, 'presence', targetUid));
    }));
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function claimSeatColorTransaction(params: {
  roomCode: string;
  uid: string;
  playerName: string;
  targetColor: PlayerColor;
}): Promise<void> {
  const { roomCode, uid, playerName, targetColor } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  const cleanName = sanitizeName(playerName);

  try {
    await withWriteTimeout(runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        throw new Error('Room no longer exists.');
      }
      const room = snap.data() as LudoRoomDoc;
      if (room.status !== 'open' || room.roundState !== 'lobby') {
        throw new Error('Colors can only be changed in the lobby before the match starts.');
      }
      if (!room.memberUids.includes(uid)) {
        throw new Error('You are not seated in this room.');
      }

      const occupant = room.seats[targetColor];
      if (occupant === uid) return;
      if (occupant) {
        throw new Error(`${COLOR_LABELS[targetColor]} is already selected by another player.`);
      }

      const nextSeats: Record<PlayerColor, string | null> = { ...room.seats };
      for (const c of PLAYER_ORDER) {
        if (nextSeats[c] === uid) {
          nextSeats[c] = null;
        }
      }
      nextSeats[targetColor] = uid;

      const firstColor = PLAYER_ORDER.find((c) => Boolean(nextSeats[c])) ?? 'red';

      tx.update(roomRef, {
        seats: nextSeats,
        turnColor: firstColor,
        lastEvent: `${cleanName} chose ${COLOR_LABELS[targetColor]}`.slice(0, 140),
        updatedAt: serverTimestamp(),
      });
    }));
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    if (
      error instanceof Error &&
      (error.message.includes('already selected') ||
        error.message.includes('only be changed') ||
        error.message.includes('not seated') ||
        error.message.includes('no longer exists'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function commitDiceRollTransaction(params: {
  roomCode: string;
  expectedTurnColor: PlayerColor;
  expectedTurnDeadlineMs: number;
  expectedDiceValue?: number;
  expectedConsecutiveSixes?: number;
  isAuto: boolean;
  rolled: number;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<{ committed: boolean }> {
  const {
    roomCode,
    expectedTurnColor,
    expectedTurnDeadlineMs,
    expectedDiceValue,
    expectedConsecutiveSixes,
    isAuto,
    rolled,
    resolvePlayerName,
  } = params;

  const roomRef = doc(db, 'rooms', roomCode);
  try {
    const committed = await withWriteTimeout(runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return false;
      const room = snap.data() as LudoRoomDoc;

      if (
        room.status !== 'open' ||
        room.roundState !== 'active' ||
        room.awaitingMove !== false ||
        room.turnColor !== expectedTurnColor ||
        room.turnDeadlineMs !== expectedTurnDeadlineMs
      ) {
        return false;
      }

      if (expectedDiceValue !== undefined && room.diceValue !== expectedDiceValue) {
        return false;
      }

      if (
        expectedConsecutiveSixes !== undefined &&
        room.consecutiveSixes !== expectedConsecutiveSixes
      ) {
        return false;
      }

      const turnUid = room.seats[room.turnColor];
      const playerName = resolvePlayerName(turnUid, room.turnColor);
      const nextSixes = rolled === 6 ? room.consecutiveSixes + 1 : 0;
      const nextDeadline = Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS);

      if (nextSixes >= 3) {
        const nextTurn = getNextActiveColor(
          room.seats,
          room.placements,
          room.turnColor
        );
        tx.update(roomRef, {
          diceValue: rolled,
          awaitingMove: false,
          consecutiveSixes: 0,
          turnColor: nextTurn,
          turnDeadlineMs: nextDeadline,
          lastEvent: `${playerName} rolled three 6s — turn forfeited`.slice(0, 140),
          updatedAt: serverTimestamp(),
        });
        return true;
      }

      const legal = getLegalTokenIds(
        room.tokens,
        room.turnColor,
        rolled,
        room.captures[room.turnColor] ?? 0,
        room.seats
      );

      if (legal.length === 0) {
        const nextTurn = getNextActiveColor(
          room.seats,
          room.placements,
          room.turnColor
        );
        tx.update(roomRef, {
          diceValue: rolled,
          awaitingMove: false,
          consecutiveSixes: 0,
          turnColor: nextTurn,
          turnDeadlineMs: nextDeadline,
          lastEvent: `${playerName} rolled ${rolled} — no moves`.slice(0, 140),
          updatedAt: serverTimestamp(),
        });
        return true;
      }

      if (isAuto || legal.length === 1) {
        const autoTokenId =
          legal.length === 1
            ? legal[0]
            : pickBestMoveTokenId(
                room.tokens,
                room.turnColor,
                rolled,
                room.captures,
                room.seats
              ) ?? legal[0];
        const resolution = resolveLudoMove({
          tokens: room.tokens,
          captures: room.captures,
          placements: room.placements,
          seats: room.seats,
          color: room.turnColor,
          tokenId: autoTokenId,
          dice: rolled,
          consecutiveSixes: nextSixes,
          playerName,
        });
        if (!resolution) return false;

        tx.update(roomRef, {
          diceValue: rolled,
          tokens: resolution.nextTokens,
          captures: resolution.nextCaptures,
          placements: resolution.nextPlacements,
          roundState: resolution.nextRoundState,
          turnColor: resolution.nextTurnColor,
          awaitingMove: false,
          consecutiveSixes: resolution.nextConsecutiveSixes,
          turnDeadlineMs: nextDeadline,
          lastEvent: (isAuto
            ? `Timeout auto-move: ${resolution.eventText}`
            : resolution.eventText
          ).slice(0, 140),
          updatedAt: serverTimestamp(),
        });
        return true;
      }

      tx.update(roomRef, {
        diceValue: rolled,
        awaitingMove: true,
        consecutiveSixes: nextSixes,
        turnDeadlineMs: nextDeadline,
        lastEvent: `${playerName} rolled ${rolled}`.slice(0, 140),
        updatedAt: serverTimestamp(),
      });
      return true;
    }));

    return { committed };
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function commitTokenMoveTransaction(params: {
  roomCode: string;
  expectedTurnColor: PlayerColor;
  expectedDiceValue: number;
  expectedTurnDeadlineMs: number;
  tokenId: number;
  isAuto: boolean;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<{ committed: boolean }> {
  const {
    roomCode,
    expectedTurnColor,
    expectedDiceValue,
    expectedTurnDeadlineMs,
    tokenId,
    isAuto,
    resolvePlayerName,
  } = params;

  const roomRef = doc(db, 'rooms', roomCode);
  try {
    const committed = await withWriteTimeout(runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return false;
      const room = snap.data() as LudoRoomDoc;

      if (
        room.status !== 'open' ||
        room.roundState !== 'active' ||
        room.awaitingMove !== true ||
        room.turnColor !== expectedTurnColor ||
        room.diceValue !== expectedDiceValue ||
        room.turnDeadlineMs !== expectedTurnDeadlineMs
      ) {
        return false;
      }

      const turnUid = room.seats[room.turnColor];
      const playerName = resolvePlayerName(turnUid, room.turnColor);

      const resolution = resolveLudoMove({
        tokens: room.tokens,
        captures: room.captures,
        placements: room.placements,
        seats: room.seats,
        color: room.turnColor,
        tokenId,
        dice: room.diceValue,
        consecutiveSixes: room.consecutiveSixes,
        playerName,
      });
      if (!resolution) return false;

      tx.update(roomRef, {
        tokens: resolution.nextTokens,
        captures: resolution.nextCaptures,
        placements: resolution.nextPlacements,
        roundState: resolution.nextRoundState,
        turnColor: resolution.nextTurnColor,
        awaitingMove: false,
        consecutiveSixes: resolution.nextConsecutiveSixes,
        turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
        lastEvent: (isAuto
          ? `Auto-move: ${resolution.eventText}`
          : resolution.eventText
        ).slice(0, 140),
        updatedAt: serverTimestamp(),
      });
      return true;
    }));

    return { committed };
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function fetchRoomFromServer(
  roomCode: string
): Promise<LudoRoomDoc | null> {
  try {
    const snap = await getDocFromServer(doc(db, 'rooms', roomCode));
    if (!snap.exists()) return null;
    return snap.data() as LudoRoomDoc;
  } catch {
    return null;
  }
}

export async function commitHumanDiceRoll(params: {
  room: LudoRoomDoc;
  rolled: number;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<boolean> {
  const { room, rolled, resolvePlayerName } = params;
  const res = await commitDiceRollTransaction({
    roomCode: room.roomCode,
    expectedTurnColor: room.turnColor,
    expectedTurnDeadlineMs: room.turnDeadlineMs,
    expectedDiceValue: room.diceValue,
    expectedConsecutiveSixes: room.consecutiveSixes,
    isAuto: false,
    rolled,
    resolvePlayerName,
  });
  return res.committed;
}

export async function commitHumanTokenMove(params: {
  room: LudoRoomDoc;
  tokenId: number;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<boolean> {
  const { room, tokenId, resolvePlayerName } = params;
  const res = await commitTokenMoveTransaction({
    roomCode: room.roomCode,
    expectedTurnColor: room.turnColor,
    expectedDiceValue: room.diceValue,
    expectedTurnDeadlineMs: room.turnDeadlineMs,
    tokenId,
    isAuto: false,
    resolvePlayerName,
  });
  return res.committed;
}

export async function commitRecoverStuckTurnTransaction(params: {
  roomCode: string;
  expectedTurnColor: PlayerColor;
}): Promise<{ recovered: boolean }> {
  const { roomCode, expectedTurnColor } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  try {
    const recovered = await withWriteTimeout(
      runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return false;
        const room = snap.data() as LudoRoomDoc;

        if (
          room.status !== 'open' ||
          room.roundState !== 'active' ||
          room.awaitingMove !== true ||
          room.turnColor !== expectedTurnColor
        ) {
          return false;
        }

        const legal = getLegalTokenIds(
          room.tokens,
          room.turnColor,
          room.diceValue,
          room.captures[room.turnColor] ?? 0,
          room.seats
        );
        if (legal.length > 0) {
          return false;
        }

        const nextTurn = getNextActiveColor(
          room.seats,
          room.placements,
          room.turnColor
        );

        tx.update(roomRef, {
          turnColor: nextTurn,
          awaitingMove: false,
          consecutiveSixes: 0,
          turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
          lastEvent: `${COLOR_LABELS[room.turnColor]} had no legal moves — turn advanced`.slice(0, 140),
          updatedAt: serverTimestamp(),
        });
        return true;
      })
    );

    return { recovered };
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function commitEndGameTransaction(params: {
  roomCode: string;
  actorUid: string;
  endedByName: string;
}): Promise<void> {
  const { roomCode, actorUid, endedByName } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  try {
    await withWriteTimeout(
      runTransaction(db, async (tx) => {
        const snap = await tx.get(roomRef);
        if (!snap.exists()) return;
        const room = snap.data() as LudoRoomDoc;
        if (room.status !== 'open' || room.roundState !== 'active') return;
        if (room.hostUid !== actorUid) {
          throw new Error('Only the room host can end the game.');
        }

        const placements = computeFinalPlacements(
          room.seats,
          room.tokens,
          room.captures,
          room.placements
        );

        tx.update(roomRef, {
          roundState: 'round_over',
          placements,
          awaitingMove: false,
          consecutiveSixes: 0,
          lastEvent: `${endedByName} ended the game`.slice(0, 140),
          updatedAt: serverTimestamp(),
        });
      })
    );
  } catch (error) {
    if (
      error instanceof WriteTimeoutError ||
      (error instanceof Error && error.message === 'Only the room host can end the game.')
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function sendRoomReaction(
  roomCode: string,
  uid: string,
  senderName: string,
  kind: 'emoji' | 'chat',
  text: string
): Promise<void> {
  const cleanText = text.trim().slice(0, 120);
  if (!cleanText) return;
  try {
    await withClockDriftRetry(uid, undefined, (includeExpiresAt) => {
      const payload: Record<string, unknown> = {
        uid,
        senderName: sanitizeName(senderName),
        kind,
        text: cleanText,
        createdAt: serverTimestamp(),
      };
      if (includeExpiresAt) {
        payload.expiresAt = buildExpiresAt(REACTION_TTL_MS);
      }
      return withWriteTimeout(
        addDoc(collection(db, 'rooms', roomCode, 'reactions'), payload)
      );
    });
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `rooms/${roomCode}/reactions`
    );
  }
}

export async function closeLudoRoom(roomCode: string): Promise<void> {
  try {
    await withClockDriftRetry(auth.currentUser?.uid, undefined, (includeExpiresAt) => {
      const payload: Record<string, unknown> = {
        status: 'closed',
        updatedAt: serverTimestamp(),
      };
      if (includeExpiresAt) {
        payload.expiresAt = buildExpiresAt(CLOSED_ROOM_TTL_MS);
      }
      return withWriteTimeout(updateDoc(doc(db, 'rooms', roomCode), payload));
    });
    if (getActiveRoomCode() === roomCode) {
      setActiveRoomCode(null);
    }
  } catch (error) {
    if (error instanceof WriteTimeoutError) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function syncMemberProfileInRoom(
  roomCode: string,
  profile: UserProfile
): Promise<void> {
  try {
    await withClockDriftRetry(profile.uid, profile, (includeExpiresAt) => {
      const payload: Record<string, unknown> = {
        displayName: sanitizeName(profile.displayName),
        avatarData: sanitizeAvatar(profile.avatarData),
      };
      if (includeExpiresAt) {
        payload.expiresAt = buildExpiresAt(ROOM_TTL_MS);
      }
      return withWriteTimeout(
        updateDoc(doc(db, 'rooms', roomCode, 'members', profile.uid), payload)
      );
    });
  } catch {
    // Non-critical if user already left or slow network
  }
}

export async function cleanupOldMemberDoc(
  roomCode: string,
  uid: string
): Promise<void> {
  try {
    await withWriteTimeout(deleteDoc(doc(db, 'rooms', roomCode, 'members', uid)));
  } catch {
    // Ignore
  }
}

export async function writeRoomPresence(
  roomCode: string,
  uid: string,
  online: boolean
): Promise<void> {
  try {
    await withClockDriftRetry(uid, undefined, async (includeExpiresAt) => {
      const presenceRef = doc(db, 'rooms', roomCode, 'presence', uid);
      const snap = await withWriteTimeout(getDoc(presenceRef));
      if (snap.exists()) {
        const patch: Record<string, unknown> = {
          online,
          lastSeenAt: serverTimestamp(),
        };
        if (includeExpiresAt) {
          patch.expiresAt = buildExpiresAt(ROOM_TTL_MS);
        }
        return withWriteTimeout(updateDoc(presenceRef, patch));
      }
      const payload: Record<string, unknown> = {
        uid,
        online,
        lastSeenAt: serverTimestamp(),
      };
      if (includeExpiresAt) {
        payload.expiresAt = buildExpiresAt(ROOM_TTL_MS);
      }
      return withWriteTimeout(setDoc(presenceRef, payload));
    });
  } catch {
    // Non-critical heartbeat failure (offline or leaving room)
  }
}

export async function claimHostTransaction(params: {
  roomCode: string;
  expectedHostUid: string;
  candidateUid: string;
  candidateName: string;
}): Promise<{ claimed: boolean }> {
  const { roomCode, expectedHostUid, candidateUid, candidateName } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  const oldHostPresenceRef = doc(db, 'rooms', roomCode, 'presence', expectedHostUid);
  const cleanName = sanitizeName(candidateName);

  try {
    const claimed = await withWriteTimeout(
      runTransaction(db, async (tx) => {
        const roomSnap = await tx.get(roomRef);
        if (!roomSnap.exists()) return false;
        const latest = roomSnap.data() as LudoRoomDoc;
        if (
          latest.status !== 'open' ||
          latest.hostUid !== expectedHostUid ||
          latest.hostUid === candidateUid ||
          !latest.memberUids.includes(candidateUid)
        ) {
          return false;
        }

        const presenceSnap = await tx.get(oldHostPresenceRef);
        const nowMs = getEstimatedServerNowMs();
        if (presenceSnap.exists()) {
          const p = presenceSnap.data() as {
            online?: boolean;
            lastSeenAt?: { toMillis?: () => number } | null;
          };
          const lastSeenMs = p.lastSeenAt?.toMillis?.() ?? 0;
          const isStale =
            lastSeenMs > 0 && nowMs - lastSeenMs > HOST_OFFLINE_THRESHOLD_MS;
          if (!isStale) {
            return false;
          }
        } else {
          const createdMs =
            (latest as { createdAt?: { toMillis?: () => number } | null }).createdAt?.toMillis?.() ?? 0;
          if (createdMs === 0 || nowMs - createdMs <= HOST_OFFLINE_THRESHOLD_MS) {
            return false;
          }
        }

        tx.update(roomRef, {
          hostUid: candidateUid,
          lastEvent: `${cleanName} is now the host`.slice(0, 140),
          updatedAt: serverTimestamp(),
        });
        return true;
      })
    );
    return { claimed };
  } catch {
    // Rules reject if host came back online or another player claimed first
    return { claimed: false };
  }
}

export async function leaveExistingRoomBeforeSwitch(
  oldRoomCode: string | null,
  profile: UserProfile,
  nextActiveRoomCode?: string | null
): Promise<void> {
  const normalizedOld = oldRoomCode?.trim().toUpperCase() || null;
  const normalizedNext = nextActiveRoomCode?.trim().toUpperCase() || null;
  if (!normalizedOld || normalizedOld === normalizedNext) return;

  try {
    const snap = await withWriteTimeout(getDoc(doc(db, 'rooms', normalizedOld)));
    if (snap.exists()) {
      const oldRoom = snap.data() as LudoRoomDoc;
      if (oldRoom.status === 'open' && oldRoom.memberUids.includes(profile.uid)) {
        if (oldRoom.hostUid === profile.uid) {
          if (oldRoom.memberUids.length <= 1) {
            await closeLudoRoom(oldRoom.roomCode);
          } else {
            // Mark offline; next player inherits host after the 3-minute grace period
            await writeRoomPresence(oldRoom.roomCode, profile.uid, false);
          }
        } else {
          await kickOrLeaveRoom(oldRoom, profile.uid, profile.displayName, false);
        }
      }
    }
  } catch {
    // Never block creating or joining a new room if old room cleanup fails
  } finally {
    if (normalizedNext) {
      setActiveRoomCode(normalizedNext);
    } else if (getActiveRoomCode() === normalizedOld) {
      setActiveRoomCode(null);
    }
  }
}
