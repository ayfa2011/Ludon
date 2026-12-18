import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { LudoRoomDoc, PlayerColor, UserProfile } from '../types';
import {
  assignOppositeCornerSeats,
  getNextActiveColor,
  PLAYER_ORDER,
} from '../utils/ludoEngine';

export const TURN_DURATION_MS = 25000;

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
  const cleanAvatar = profile.avatarData.slice(0, 45000);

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
      turnDeadlineMs: Date.now() + TURN_DURATION_MS,
      lastEvent: `${cleanName} created room ${roomCode}`.slice(0, 140),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.set(doc(db, 'rooms', roomCode, 'members', profile.uid), {
      uid: profile.uid,
      displayName: cleanName,
      avatarData: cleanAvatar,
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
  let snap;
  try {
    snap = await getDoc(roomRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `rooms/${roomCode}`);
  }

  if (!snap.exists()) {
    throw new Error(`Room "${roomCode}" was not found.`);
  }

  const room = snap.data() as LudoRoomDoc;
  if (room.status === 'closed') {
    throw new Error(`Room "${roomCode}" has been closed by the host.`);
  }

  const cleanName = sanitizeName(profile.displayName);
  const cleanAvatar = profile.avatarData.slice(0, 45000);
  const memberRef = doc(db, 'rooms', roomCode, 'members', profile.uid);

  // Rejoin seamlessly if already a member
  if (room.memberUids.includes(profile.uid)) {
    try {
      await updateDoc(memberRef, {
        displayName: cleanName,
        avatarData: cleanAvatar,
      });
    } catch {
      // Ignore if member doc needs creation or unchanged
    }
    setActiveRoomCode(roomCode);
    return roomCode;
  }

  if (room.roundState !== 'lobby') {
    throw new Error('This match has already started. Ask the host for a new room.');
  }

  if (room.memberUids.length >= 4) {
    throw new Error('This room already has the maximum of 4 players.');
  }

  const nextMembers = [...room.memberUids, profile.uid];
  const nextSeats = assignOppositeCornerSeats(nextMembers);

  try {
    await updateDoc(roomRef, {
      memberUids: nextMembers,
      seats: nextSeats,
      turnColor: 'red',
      lastEvent: `${cleanName} joined the room`.slice(0, 140),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${roomCode}`);
  }

  try {
    const memberSnap = await getDoc(memberRef);
    if (memberSnap.exists()) {
      await updateDoc(memberRef, {
        displayName: cleanName,
        avatarData: cleanAvatar,
      });
    } else {
      await setDoc(memberRef, {
        uid: profile.uid,
        displayName: cleanName,
        avatarData: cleanAvatar,
        joinedAt: serverTimestamp(),
      });
    }
    setActiveRoomCode(roomCode);
    return roomCode;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `rooms/${roomCode}/members/${profile.uid}`
    );
  }
}

export async function startOrRematchRoom(
  room: LudoRoomDoc,
  isRematch: boolean
): Promise<void> {
  if (room.memberUids.length < 2) {
    throw new Error('At least 2 players are required to start.');
  }
  const seats = assignOppositeCornerSeats(room.memberUids);
  const firstColor = PLAYER_ORDER.find((c) => Boolean(seats[c])) ?? 'red';

  try {
    await updateDoc(doc(db, 'rooms', room.roomCode), {
      roundState: 'active',
      roundNumber: isRematch ? room.roundNumber + 1 : room.roundNumber,
      seats,
      tokens: emptyTokens(),
      captures: emptyCaptures(),
      placements: [],
      turnColor: firstColor,
      diceValue: 6,
      awaitingMove: false,
      consecutiveSixes: 0,
      turnDeadlineMs: Date.now() + TURN_DURATION_MS,
      lastEvent: isRematch ? 'Rematch started!' : 'Match started!',
      updatedAt: serverTimestamp(),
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
  const nextMembers = room.memberUids.filter((u) => u !== targetUid);
  if (nextMembers.length === 0) {
    try {
      await updateDoc(doc(db, 'rooms', room.roomCode), {
        status: 'closed',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
    }
    return;
  }

  let nextSeats: Record<PlayerColor, string | null>;
  let nextRoundState = room.roundState;
  let nextPlacements = [...room.placements];
  let nextTurnColor = room.turnColor;

  if (room.roundState === 'lobby') {
    nextSeats = assignOppositeCornerSeats(nextMembers);
    nextTurnColor = PLAYER_ORDER.find((c) => Boolean(nextSeats[c])) ?? 'red';
  } else {
    nextSeats = { ...room.seats };
    for (const c of PLAYER_ORDER) {
      if (nextSeats[c] === targetUid) {
        nextSeats[c] = null;
      }
    }
    const remainingColors = PLAYER_ORDER.filter((c) => Boolean(nextSeats[c]));
    if (remainingColors.length === 1 && room.roundState === 'active') {
      if (!nextPlacements.includes(remainingColors[0])) {
        nextPlacements.push(remainingColors[0]);
      }
      nextRoundState = 'round_over';
    } else if (!nextSeats[room.turnColor]) {
      nextTurnColor = getNextActiveColor(nextSeats, nextPlacements, room.turnColor);
    }
  }

  const batch = writeBatch(db);
  batch.update(doc(db, 'rooms', room.roomCode), {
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
  });
  batch.delete(doc(db, 'rooms', room.roomCode, 'members', targetUid));

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `rooms/${room.roomCode}`);
  }
}

export async function updateRoomTurn(
  roomCode: string,
  patch: Partial<
    Pick<
      LudoRoomDoc,
      | 'tokens'
      | 'captures'
      | 'placements'
      | 'roundState'
      | 'turnColor'
      | 'diceValue'
      | 'awaitingMove'
      | 'consecutiveSixes'
      | 'turnDeadlineMs'
      | 'lastEvent'
    >
  >
): Promise<void> {
  const payload: Record<string, unknown> = {
    ...patch,
    updatedAt: serverTimestamp(),
  };
  if (patch.lastEvent !== undefined) {
    payload.lastEvent = patch.lastEvent.slice(0, 140);
  }
  try {
    await updateDoc(doc(db, 'rooms', roomCode), payload);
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
      avatarData: profile.avatarData.slice(0, 45000),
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
