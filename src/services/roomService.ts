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
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { LudoRoomDoc, PlayerColor, UserProfile } from '../types';
import {
  assignOppositeCornerSeats,
  COLOR_LABELS,
  getLegalTokenIds,
  getNextActiveColor,
  pickBestMoveTokenId,
  PLAYER_ORDER,
  resolveLudoMove,
} from '../utils/ludoEngine';

export const TURN_DURATION_MS = 25000;

let serverClockOffsetMs = 0;
let serverClockCalibrated = false;

export function calibrateServerClockOffset(
  serverTimeMs: number,
  localReferenceMs = Date.now()
) {
  if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) return;
  const nextOffset = serverTimeMs - localReferenceMs;
  if (!serverClockCalibrated) {
    serverClockOffsetMs = nextOffset;
    serverClockCalibrated = true;
    return;
  }
  // Smooth small jitter, snap on noticeable device clock drift
  if (Math.abs(nextOffset - serverClockOffsetMs) > 2500) {
    serverClockOffsetMs = nextOffset;
  } else {
    serverClockOffsetMs = serverClockOffsetMs * 0.6 + nextOffset * 0.4;
  }
}

export function getEstimatedServerNowMs(): number {
  return Date.now() + serverClockOffsetMs;
}

export function isServerClockCalibrated(): boolean {
  return serverClockCalibrated;
}

export function formatFirestoreErrorMessage(
  error: unknown,
  fallback: string
): string {
  if (!(error instanceof Error) || !error.message) return fallback;
  try {
    const parsed = JSON.parse(error.message) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      if (lower.includes('permission')) {
        return 'Sync check failed. Reconnecting to room...';
      }
      if (lower.includes('offline') || lower.includes('network')) {
        return 'Network unavailable. Retrying sync...';
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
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
        const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
        if (dataUrl.length > 44000) {
          resolve(canvas.toDataURL('image/jpeg', 0.5));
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

export async function fetchUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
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
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserProfile(profile: UserProfile): Promise<void> {
  const path = `users/${profile.uid}`;
  const cleanName = sanitizeName(profile.displayName);
  const cleanAvatar = profile.avatarData.slice(0, 45000);
  try {
    await setDoc(doc(db, 'users', profile.uid), {
      uid: profile.uid,
      displayName: cleanName,
      avatarData: cleanAvatar,
      updatedAt: serverTimestamp(),
    });
    setSavedProfileCache({
      uid: profile.uid,
      displayName: cleanName,
      avatarData: cleanAvatar,
    });
  } catch (error) {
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

export async function createLudoRoom(profile: UserProfile): Promise<string> {
  const cleanName = sanitizeName(profile.displayName);

  for (let attempt = 0; attempt < 5; attempt++) {
    const roomCode = generateRoomCode();
    const roomRef = doc(db, 'rooms', roomCode);
    let existingSnap;
    try {
      existingSnap = await getDoc(roomRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `rooms/${roomCode}`);
    }
    if (existingSnap.exists()) continue;

    const batch = writeBatch(db);
    batch.set(roomRef, {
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
      turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
      lastEvent: `${cleanName} created room ${roomCode}`.slice(0, 140),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'rooms', roomCode, 'members', profile.uid), {
      uid: profile.uid,
      displayName: cleanName,
      avatarData: '',
      joinedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      setActiveRoomCode(roomCode);
      return roomCode;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `rooms/${roomCode}`);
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

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        throw new Error(`Room "${roomCode}" was not found.`);
      }

      const room = snap.data() as LudoRoomDoc;
      if (room.status === 'closed') {
        throw new Error(`Room "${roomCode}" has been closed by the host.`);
      }

      const memberSnap = await tx.get(memberRef);

      if (room.memberUids.includes(profile.uid)) {
        if (memberSnap.exists()) {
          tx.update(memberRef, {
            displayName: cleanName,
            avatarData: '',
          });
        } else {
          tx.set(memberRef, {
            uid: profile.uid,
            displayName: cleanName,
            avatarData: '',
            joinedAt: serverTimestamp(),
          });
        }
        return;
      }

      if (room.roundState !== 'lobby') {
        throw new Error('This match has already started. Ask the host for a new room.');
      }

      if (room.memberUids.length >= 4) {
        throw new Error('This room already has the maximum of 4 players.');
      }

      const nextMembers = [...room.memberUids, profile.uid];
      const nextSeats = assignOppositeCornerSeats(nextMembers);

      tx.update(roomRef, {
        memberUids: nextMembers,
        seats: nextSeats,
        turnColor: 'red',
        lastEvent: `${cleanName} joined the room`.slice(0, 140),
        updatedAt: serverTimestamp(),
      });

      if (memberSnap.exists()) {
        tx.update(memberRef, {
          displayName: cleanName,
          avatarData: '',
        });
      } else {
        tx.set(memberRef, {
          uid: profile.uid,
          displayName: cleanName,
          avatarData: '',
          joinedAt: serverTimestamp(),
        });
      }
    });

    setActiveRoomCode(roomCode);
    return roomCode;
  } catch (error) {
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
): Promise<void> {
  if (room.memberUids.length < 2) {
    throw new Error('At least 2 players are required to start.');
  }

  const roomRef = doc(db, 'rooms', room.roomCode);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) {
        throw new Error('Room no longer exists.');
      }
      const latest = snap.data() as LudoRoomDoc;
      if (latest.status === 'closed') {
        throw new Error('This room has been closed.');
      }
      if (latest.memberUids.length < 2) {
        throw new Error('At least 2 players are required to start.');
      }

      const seats = assignOppositeCornerSeats(latest.memberUids);
      const firstColor = PLAYER_ORDER.find((c) => Boolean(seats[c])) ?? 'red';

      tx.update(roomRef, {
        roundState: 'active',
        roundNumber: isRematch ? latest.roundNumber + 1 : latest.roundNumber,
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
      });
    });
  } catch (error) {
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
    await runTransaction(db, async (tx) => {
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
      let nextRoundState = latest.roundState;
      const nextPlacements = [...latest.placements];
      let nextTurnColor = latest.turnColor;
      let shouldResetTurnFlags = false;

      if (latest.roundState === 'lobby') {
        nextSeats = assignOppositeCornerSeats(nextMembers);
        nextTurnColor = PLAYER_ORDER.find((c) => Boolean(nextSeats[c])) ?? 'red';
      } else {
        nextSeats = { ...latest.seats };
        for (const c of PLAYER_ORDER) {
          if (nextSeats[c] === targetUid) {
            nextSeats[c] = null;
          }
        }
        const remainingColors = PLAYER_ORDER.filter((c) => Boolean(nextSeats[c]));
        if (remainingColors.length === 1 && latest.roundState === 'active') {
          if (!nextPlacements.includes(remainingColors[0])) {
            nextPlacements.push(remainingColors[0]);
          }
          nextRoundState = 'round_over';
          shouldResetTurnFlags = true;
        } else if (!nextSeats[latest.turnColor]) {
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

      if (shouldResetTurnFlags) {
        updatePayload.awaitingMove = false;
        updatePayload.consecutiveSixes = 0;
        updatePayload.turnDeadlineMs = Math.round(
          getEstimatedServerNowMs() + TURN_DURATION_MS
        );
      }

      tx.update(roomRef, updatePayload);
      tx.delete(memberRef);
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function commitDiceRollTransaction(params: {
  roomCode: string;
  expectedTurnColor: PlayerColor;
  expectedTurnDeadlineMs: number;
  isAuto: boolean;
  rolled: number;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<{ committed: boolean }> {
  const {
    roomCode,
    expectedTurnColor,
    expectedTurnDeadlineMs,
    isAuto,
    rolled,
    resolvePlayerName,
  } = params;

  const roomRef = doc(db, 'rooms', roomCode);
  try {
    const committed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return false;
      const room = snap.data() as LudoRoomDoc;

      if (
        room.status !== 'open' ||
        room.roundState !== 'active' ||
        room.awaitingMove !== false ||
        room.turnColor !== expectedTurnColor
      ) {
        return false;
      }

      if (isAuto && room.turnDeadlineMs !== expectedTurnDeadlineMs) {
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
        room.captures[room.turnColor] ?? 0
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
                room.captures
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
    });

    return { committed };
  } catch (error) {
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
    const committed = await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return false;
      const room = snap.data() as LudoRoomDoc;

      if (
        room.status !== 'open' ||
        room.roundState !== 'active' ||
        room.awaitingMove !== true ||
        room.turnColor !== expectedTurnColor ||
        room.diceValue !== expectedDiceValue
      ) {
        return false;
      }

      if (isAuto && room.turnDeadlineMs !== expectedTurnDeadlineMs) {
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
    });

    return { committed };
  } catch (error) {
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
  if (
    room.status !== 'open' ||
    room.roundState !== 'active' ||
    room.awaitingMove !== false
  ) {
    return false;
  }

  const roomRef = doc(db, 'rooms', room.roomCode);
  const turnUid = room.seats[room.turnColor];
  const playerName = resolvePlayerName(turnUid, room.turnColor);
  const nextSixes = rolled === 6 ? room.consecutiveSixes + 1 : 0;
  const nextDeadline = Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS);

  let payload: Record<string, unknown>;
  if (nextSixes >= 3) {
    const nextTurn = getNextActiveColor(
      room.seats,
      room.placements,
      room.turnColor
    );
    payload = {
      diceValue: rolled,
      awaitingMove: false,
      consecutiveSixes: 0,
      turnColor: nextTurn,
      turnDeadlineMs: nextDeadline,
      lastEvent: `${playerName} rolled three 6s — turn forfeited`.slice(0, 140),
      updatedAt: serverTimestamp(),
    };
  } else {
    const legal = getLegalTokenIds(
      room.tokens,
      room.turnColor,
      rolled,
      room.captures[room.turnColor] ?? 0
    );

    if (legal.length === 0) {
      const nextTurn = getNextActiveColor(
        room.seats,
        room.placements,
        room.turnColor
      );
      payload = {
        diceValue: rolled,
        awaitingMove: false,
        consecutiveSixes: 0,
        turnColor: nextTurn,
        turnDeadlineMs: nextDeadline,
        lastEvent: `${playerName} rolled ${rolled} — no moves`.slice(0, 140),
        updatedAt: serverTimestamp(),
      };
    } else if (legal.length === 1) {
      const resolution = resolveLudoMove({
        tokens: room.tokens,
        captures: room.captures,
        placements: room.placements,
        seats: room.seats,
        color: room.turnColor,
        tokenId: legal[0],
        dice: rolled,
        consecutiveSixes: nextSixes,
        playerName,
      });
      if (!resolution) return false;
      payload = {
        diceValue: rolled,
        tokens: resolution.nextTokens,
        captures: resolution.nextCaptures,
        placements: resolution.nextPlacements,
        roundState: resolution.nextRoundState,
        turnColor: resolution.nextTurnColor,
        awaitingMove: false,
        consecutiveSixes: resolution.nextConsecutiveSixes,
        turnDeadlineMs: nextDeadline,
        lastEvent: resolution.eventText.slice(0, 140),
        updatedAt: serverTimestamp(),
      };
    } else {
      payload = {
        diceValue: rolled,
        awaitingMove: true,
        consecutiveSixes: nextSixes,
        turnDeadlineMs: nextDeadline,
        lastEvent: `${playerName} rolled ${rolled}`.slice(0, 140),
        updatedAt: serverTimestamp(),
      };
    }
  }

  try {
    await updateDoc(roomRef, payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function commitHumanTokenMove(params: {
  room: LudoRoomDoc;
  tokenId: number;
  resolvePlayerName: (uid: string | null | undefined, color: PlayerColor) => string;
}): Promise<boolean> {
  const { room, tokenId, resolvePlayerName } = params;
  if (
    room.status !== 'open' ||
    room.roundState !== 'active' ||
    room.awaitingMove !== true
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

  const roomRef = doc(db, 'rooms', room.roomCode);
  try {
    await updateDoc(roomRef, {
      tokens: resolution.nextTokens,
      captures: resolution.nextCaptures,
      placements: resolution.nextPlacements,
      roundState: resolution.nextRoundState,
      turnColor: resolution.nextTurnColor,
      awaitingMove: false,
      consecutiveSixes: resolution.nextConsecutiveSixes,
      turnDeadlineMs: Math.round(getEstimatedServerNowMs() + TURN_DURATION_MS),
      lastEvent: resolution.eventText.slice(0, 140),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function commitRecoverStuckTurnTransaction(params: {
  roomCode: string;
  expectedTurnColor: PlayerColor;
}): Promise<{ recovered: boolean }> {
  const { roomCode, expectedTurnColor } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  try {
    const recovered = await runTransaction(db, async (tx) => {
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
        room.captures[room.turnColor] ?? 0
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
    });

    return { recovered };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function commitEndGameTransaction(params: {
  roomCode: string;
  placements: PlayerColor[];
  endedByName: string;
}): Promise<void> {
  const { roomCode, placements, endedByName } = params;
  const roomRef = doc(db, 'rooms', roomCode);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const room = snap.data() as LudoRoomDoc;
      if (room.status !== 'open' || room.roundState !== 'active') return;

      tx.update(roomRef, {
        roundState: 'round_over',
        placements,
        awaitingMove: false,
        consecutiveSixes: 0,
        lastEvent: `${endedByName} ended the game`.slice(0, 140),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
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
    await addDoc(collection(db, 'rooms', roomCode, 'reactions'), {
      uid,
      senderName: sanitizeName(senderName),
      kind,
      text: cleanText,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      `rooms/${roomCode}/reactions`
    );
  }
}

export async function closeLudoRoom(roomCode: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'rooms', roomCode), {
      status: 'closed',
      updatedAt: serverTimestamp(),
    });
    setActiveRoomCode(null);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }
}

export async function syncMemberProfileInRoom(
  roomCode: string,
  profile: UserProfile
): Promise<void> {
  try {
    await updateDoc(doc(db, 'rooms', roomCode, 'members', profile.uid), {
      displayName: sanitizeName(profile.displayName),
      avatarData: '',
    });
  } catch {
    // Non-critical if user already left
  }
}

export async function cleanupOldMemberDoc(
  roomCode: string,
  uid: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'rooms', roomCode, 'members', uid));
  } catch {
    // Ignore
  }
}
