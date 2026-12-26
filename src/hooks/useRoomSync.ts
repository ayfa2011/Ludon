import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  calibrateServerClockOffset,
  claimHostTransaction,
  fetchRoomFromServer,
  getEstimatedServerNowMs,
  HOST_OFFLINE_THRESHOLD_MS,
  isServerClockCalibrated,
  PRESENCE_HEARTBEAT_MS,
  setActiveRoomCode,
  syncMemberProfileInRoom,
  writeRoomPresence,
} from '../services/roomService';
import {
  LudoRoomDoc,
  PlayerColor,
  RoomMember,
  RoomPresence,
  RoomReaction,
  UserProfile,
} from '../types';
import { playReactionSound } from '../utils/soundFx';
import { cloneTokens } from './useBoardAnimation';

export interface FloatingEmojiState {
  id: string;
  emoji: string;
  sender: string;
}

interface UseRoomSyncParams {
  roomCode: string;
  currentUser: UserProfile;
  soundEnabledRef: React.MutableRefObject<boolean>;
  turnWriteInFlightRef: React.MutableRefObject<boolean>;
  onResetTurnRetry: () => void;
  onResetLobbyRetry?: () => void;
  onResetActionError: () => void;
  onResetDiceAnim: () => void;
  onStopDiceAnim: () => void;
  onServerAckDiceClear: () => void;
  onResetBoardAnimation: (tokens?: Record<PlayerColor, number[]> | null) => void;
  onAnimateSnapshot: (params: {
    data: LudoRoomDoc;
    prevTokens: Record<PlayerColor, number[]> | null;
    prevCaptures: Record<PlayerColor, number>;
    prevRoundState: string;
    prevRoundNumber: number;
    prevAwaitingMove: boolean;
    prevEvent: string;
  }) => void;
}

export function useRoomSync({
  roomCode,
  currentUser,
  soundEnabledRef,
  turnWriteInFlightRef,
  onResetTurnRetry,
  onResetLobbyRetry,
  onResetActionError,
  onResetDiceAnim,
  onStopDiceAnim,
  onServerAckDiceClear,
  onResetBoardAnimation,
  onAnimateSnapshot,
}: UseRoomSyncParams) {
  const [room, setRoom] = useState<LudoRoomDoc | null>(null);
  const [membersMap, setMembersMap] = useState<Record<string, RoomMember>>({});
  const [presenceMap, setPresenceMap] = useState<Record<string, RoomPresence>>({});
  const [presenceTick, setPresenceTick] = useState(0);
  const [roomNotice, setRoomNotice] = useState<string | null>(null);
  const [syncWarning, setSyncWarning] = useState<string | null>(null);
  const [syncRetryGen, setSyncRetryGen] = useState(0);
  const [floatingEmoji, setFloatingEmoji] = useState<FloatingEmojiState | null>(null);

  const prevEventRef = useRef<string>('');
  const prevRoundStateRef = useRef<string>('');
  const prevRoundNumberRef = useRef<number>(0);
  const prevTurnColorRef = useRef<PlayerColor | ''>('');
  const prevAwaitingMoveRef = useRef<boolean>(false);
  const prevTokensRef = useRef<Record<PlayerColor, number[]> | null>(null);
  const prevCapturesRef = useRef<Record<PlayerColor, number>>({
    red: 0,
    green: 0,
    yellow: 0,
    blue: 0,
  });
  const prevUpdatedAtMsRef = useRef<number>(0);
  const hasLiveSnapshotRef = useRef<boolean>(false);
  const lastSnapshotAtRef = useRef<number>(Date.now());
  const lastServerAckAtRef = useRef<number>(Date.now());
  const wasBackgroundedAtRef = useRef<number>(0);
  const syncRetryCountRef = useRef<number>(0);
  const syncRetryTimerRef = useRef<number | null>(null);
  const prevReactionIdRef = useRef<string>('');
  const reactionsInitializedRef = useRef<boolean>(false);
  const lastSyncedMemberSigRef = useRef<string>('');
  const roomEnteredAtRef = useRef<number>(Date.now());
  const hostClaimInFlightRef = useRef<boolean>(false);
  const lastHostClaimAttemptRef = useRef<number>(0);
  const membersMapRef = useRef<Record<string, RoomMember>>(membersMap);
  const roomRef = useRef<LudoRoomDoc | null>(room);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    membersMapRef.current = membersMap;
  }, [membersMap]);

  const triggerResync = useCallback(() => {
    setSyncRetryGen((g) => g + 1);
  }, []);

  useEffect(() => () => {
    if (syncRetryTimerRef.current !== null) window.clearTimeout(syncRetryTimerRef.current);
  }, []);

  // Re-sync live Firestore stream when returning from background/WhatsApp or reconnecting
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        wasBackgroundedAtRef.current = Date.now();
        return;
      }
      const hiddenDuration =
        wasBackgroundedAtRef.current > 0
          ? Date.now() - wasBackgroundedAtRef.current
          : 0;
      const staleDuration = Date.now() - lastSnapshotAtRef.current;
      if (hiddenDuration > 3500 || staleDuration > 12000) {
        triggerResync();
      }
    };
    const onOnline = () => {
      setSyncWarning(null);
      triggerResync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [triggerResync]);

  // Active-match watchdog: detects silently stalled mobile listeners and resyncs from server
  useEffect(() => {
    let cancelled = false;
    const interval = window.setInterval(async () => {
      const currentRoom = roomRef.current;
      if (
        !currentRoom ||
        currentRoom.status !== 'open' ||
        currentRoom.roundState !== 'active'
      ) {
        return;
      }
      if (
        document.hidden ||
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        turnWriteInFlightRef.current ||
        Date.now() - lastServerAckAtRef.current < 40000
      ) {
        return;
      }

      const serverRoom = await fetchRoomFromServer(roomCode);
      if (cancelled || !serverRoom) return;

      lastServerAckAtRef.current = Date.now();
      const latestLocal = roomRef.current;
      if (!latestLocal) return;

      const localUpdatedMs = latestLocal.updatedAt?.toMillis?.() ?? 0;
      const serverUpdatedMs = serverRoom.updatedAt?.toMillis?.() ?? 0;
      const diverged =
        serverRoom.turnColor !== latestLocal.turnColor ||
        serverRoom.awaitingMove !== latestLocal.awaitingMove ||
        serverRoom.diceValue !== latestLocal.diceValue ||
        serverRoom.lastEvent !== latestLocal.lastEvent ||
        serverRoom.roundState !== latestLocal.roundState ||
        serverRoom.roundNumber !== latestLocal.roundNumber ||
        (serverUpdatedMs > 0 && serverUpdatedMs !== localUpdatedMs);

      if (diverged) {
        triggerResync();
      }
    }, 40000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [roomCode, turnWriteInFlightRef, triggerResync]);

  // Subscribe to room document with transient-error backoff & clock calibration
  useEffect(() => {
    setRoomNotice(null);
    setSyncWarning(null);
    onResetTurnRetry();
    onResetDiceAnim();
    onResetBoardAnimation(null);
    if (syncRetryGen === 0) {
      onResetActionError();
      onResetLobbyRetry?.();
      prevTokensRef.current = null;
      prevRoundStateRef.current = '';
      prevRoundNumberRef.current = 0;
      prevTurnColorRef.current = '';
      prevAwaitingMoveRef.current = false;
      prevEventRef.current = '';
      prevUpdatedAtMsRef.current = 0;
      hasLiveSnapshotRef.current = false;
    }

    const unsub = onSnapshot(
      doc(db, 'rooms', roomCode),
      (snap) => {
        syncRetryCountRef.current = 0;
        lastSnapshotAtRef.current = Date.now();
        if (!snap.metadata.fromCache) {
          lastServerAckAtRef.current = Date.now();
        }
        setSyncWarning(null);

        if (!snap.exists()) {
          onResetBoardAnimation(null);
          setActiveRoomCode(null);
          setRoom(null);
          setRoomNotice('This Ludo room no longer exists.');
          return;
        }
        const data = snap.data() as LudoRoomDoc;
        if (data.status === 'closed') {
          onResetBoardAnimation(data.tokens);
          setActiveRoomCode(null);
          setRoom(data);
          setRoomNotice('The host has closed this Ludo room.');
          return;
        }
        if (!data.memberUids.includes(currentUser.uid)) {
          onResetBoardAnimation(null);
          setActiveRoomCode(null);
          setRoom(null);
          setRoomNotice('You are no longer seated in this room.');
          return;
        }

        // Calibrate device clock vs Firestore server time on live server-confirmed transitions
        const updatedAtMs = data.updatedAt?.toMillis?.() ?? 0;
        const recentlyWokeFromBg =
          wasBackgroundedAtRef.current > 0 &&
          Date.now() - wasBackgroundedAtRef.current < 4000;
        if (
          hasLiveSnapshotRef.current &&
          !snap.metadata.fromCache &&
          !snap.metadata.hasPendingWrites &&
          !recentlyWokeFromBg &&
          updatedAtMs > 0 &&
          updatedAtMs !== prevUpdatedAtMsRef.current
        ) {
          calibrateServerClockOffset(updatedAtMs, Date.now());
        }
        if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) {
          const stateProgressed =
            hasLiveSnapshotRef.current &&
            (data.roundState !== prevRoundStateRef.current ||
              data.roundNumber !== prevRoundNumberRef.current ||
              data.turnColor !== prevTurnColorRef.current ||
              data.awaitingMove !== prevAwaitingMoveRef.current ||
              (updatedAtMs > 0 && updatedAtMs !== prevUpdatedAtMsRef.current));
          hasLiveSnapshotRef.current = true;
          onServerAckDiceClear();
          if (stateProgressed) {
            onResetTurnRetry();
            onResetLobbyRetry?.();
            onResetActionError();
          }
        }
        if (updatedAtMs > 0) {
          prevUpdatedAtMsRef.current = updatedAtMs;
        }

        onAnimateSnapshot({
          data,
          prevTokens: prevTokensRef.current,
          prevCaptures: prevCapturesRef.current,
          prevRoundState: prevRoundStateRef.current,
          prevRoundNumber: prevRoundNumberRef.current,
          prevAwaitingMove: prevAwaitingMoveRef.current,
          prevEvent: prevEventRef.current,
        });

        prevTokensRef.current = cloneTokens(data.tokens);
        prevCapturesRef.current = { ...data.captures };
        prevEventRef.current = data.lastEvent;
        prevRoundStateRef.current = data.roundState;
        prevRoundNumberRef.current = data.roundNumber;
        prevTurnColorRef.current = data.turnColor;
        prevAwaitingMoveRef.current = data.awaitingMove;

        setRoom(data);
      },
      (err) => {
        const msg = err.message || 'Unable to sync room updates.';
        const lower = msg.toLowerCase();
        if (lower.includes('permission-denied') || lower.includes('not-found')) {
          setRoomNotice(msg);
          return;
        }
        if (syncRetryCountRef.current < 6) {
          syncRetryCountRef.current += 1;
          setSyncWarning('Connection interrupted — reconnecting...');
          if (syncRetryTimerRef.current !== null) {
            window.clearTimeout(syncRetryTimerRef.current);
          }
          syncRetryTimerRef.current = window.setTimeout(() => {
            syncRetryTimerRef.current = null;
            triggerResync();
          }, Math.min(5000, 1400 * syncRetryCountRef.current));
        } else {
          setRoomNotice(msg);
        }
      }
    );

    return () => {
      onResetBoardAnimation(null);
      onStopDiceAnim();
      if (syncRetryTimerRef.current !== null) {
        window.clearTimeout(syncRetryTimerRef.current);
        syncRetryTimerRef.current = null;
      }
      unsub();
    };
  }, [
    roomCode,
    currentUser.uid,
    syncRetryGen,
    onResetTurnRetry,
    onResetLobbyRetry,
    onResetActionError,
    onResetDiceAnim,
    onStopDiceAnim,
    onServerAckDiceClear,
    onResetBoardAnimation,
    onAnimateSnapshot,
    triggerResync,
  ]);

  // Subscribe to room members
  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'rooms', roomCode, 'members'),
      (snap) => {
        const next: Record<string, RoomMember> = {};
        snap.docs.forEach((d) => {
          const m = d.data() as RoomMember;
          next[m.uid] = m;
        });
        setMembersMap(next);
      },
      () => {
        // Handled cleanly if room closes or member removed
      }
    );
    return () => unsub();
  }, [roomCode]);

  // One-time sync if entering a room where our member doc is missing our current photo/name
  useEffect(() => {
    const myMember = membersMap[currentUser.uid];
    if (!myMember) return;
    const remoteAvatar = myMember.avatarData || '';
    const localAvatar = currentUser.avatarData || '';
    if (
      myMember.displayName === currentUser.displayName &&
      remoteAvatar === localAvatar
    ) {
      return;
    }
    const sig = `${roomCode}:${currentUser.displayName}:${localAvatar.length}:${localAvatar.slice(-16)}`;
    if (lastSyncedMemberSigRef.current === sig) return;
    lastSyncedMemberSigRef.current = sig;
    void syncMemberProfileInRoom(roomCode, currentUser);
  }, [roomCode, currentUser, membersMap]);

  // Subscribe to lightweight heartbeat presence for offline host transfer
  useEffect(() => {
    roomEnteredAtRef.current = Date.now();
    const unsub = onSnapshot(
      collection(db, 'rooms', roomCode, 'presence'),
      (snap) => {
        const next: Record<string, RoomPresence> = {};
        snap.docs.forEach((d) => {
          const p = d.data() as RoomPresence;
          next[p.uid || d.id] = p;
        });
        setPresenceMap(next);
      },
      () => {
        // Non-critical if user left or room closed
      }
    );
    return () => unsub();
  }, [roomCode]);

  // Send lightweight heartbeat while active; mark offline on tab close/leave
  useEffect(() => {
    const pingOnline = () => {
      if (document.hidden) return;
      void writeRoomPresence(roomCode, currentUser.uid, true);
    };
    pingOnline();
    const timer = window.setInterval(pingOnline, PRESENCE_HEARTBEAT_MS);
    const onVisibility = () => {
      if (!document.hidden) pingOnline();
    };
    const onOnline = () => pingOnline();
    const onPageHide = () => {
      void writeRoomPresence(roomCode, currentUser.uid, false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onPageHide);
      void writeRoomPresence(roomCode, currentUser.uid, false);
    };
  }, [roomCode, currentUser.uid]);

  const isHostUidOffline = useCallback(
    (uid: string | null | undefined): boolean => {
      if (!uid || uid === currentUser.uid) return false;
      const p = presenceMap[uid];
      if (!p) {
        return Date.now() - roomEnteredAtRef.current > HOST_OFFLINE_THRESHOLD_MS;
      }
      const lastSeenMs = p.lastSeenAt?.toMillis?.() ?? 0;
      if (
        lastSeenMs > 0 &&
        (isServerClockCalibrated() ||
          Date.now() - roomEnteredAtRef.current > HOST_OFFLINE_THRESHOLD_MS)
      ) {
        return getEstimatedServerNowMs() - lastSeenMs > HOST_OFFLINE_THRESHOLD_MS;
      }
      return false;
    },
    [presenceMap, currentUser.uid]
  );

  // Automatic deterministic host handover only after the 3-minute grace period
  useEffect(() => {
    if (!room || room.status !== 'open' || room.hostUid === currentUser.uid) {
      return;
    }

    const checkHandover = async () => {
      setPresenceTick((t) => t + 1);
      if (document.hidden || hostClaimInFlightRef.current) return;
      const currentRoom = roomRef.current;
      if (
        !currentRoom ||
        currentRoom.status !== 'open' ||
        currentRoom.hostUid === currentUser.uid
      ) {
        return;
      }
      const hostUid = currentRoom.hostUid;
      if (!isHostUidOffline(hostUid)) return;

      const others = currentRoom.memberUids.filter((u) => u !== hostUid);
      if (others.length === 0) return;
      const onlineOthers = others.filter((u) => !isHostUidOffline(u));
      const orderedCandidates = onlineOthers.length > 0 ? onlineOthers : others;
      const myRank = orderedCandidates.indexOf(currentUser.uid);
      if (myRank === -1) return;

      const p = presenceMap[hostUid];
      const lastSeenMs = p?.lastSeenAt?.toMillis?.() ?? 0;
      const offlineForMs =
        lastSeenMs > 0
          ? getEstimatedServerNowMs() - lastSeenMs
          : Date.now() - roomEnteredAtRef.current;

      // Stagger backup candidates slightly so devices don't race on the same transaction
      if (myRank > 0 && offlineForMs < HOST_OFFLINE_THRESHOLD_MS + myRank * 6000) {
        return;
      }

      if (Date.now() - lastHostClaimAttemptRef.current < 12000) return;
      lastHostClaimAttemptRef.current = Date.now();
      hostClaimInFlightRef.current = true;
      try {
        await claimHostTransaction({
          roomCode: currentRoom.roomCode,
          expectedHostUid: hostUid,
          candidateUid: currentUser.uid,
          candidateName: currentUser.displayName,
        });
      } finally {
        hostClaimInFlightRef.current = false;
      }
    };

    const interval = window.setInterval(() => {
      void checkHandover();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [
    room?.status,
    room?.hostUid,
    currentUser.uid,
    currentUser.displayName,
    presenceMap,
    isHostUidOffline,
  ]);

  // Subscribe to quick emoji reactions
  useEffect(() => {
    const q = query(
      collection(db, 'rooms', roomCode, 'reactions'),
      orderBy('createdAt', 'desc'),
      limit(1)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: RoomReaction[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<RoomReaction, 'id'>),
        }));

        const newest = list[0];
        if (!reactionsInitializedRef.current) {
          reactionsInitializedRef.current = true;
          prevReactionIdRef.current = newest?.id ?? '';
          return;
        }
        if (newest && newest.id !== prevReactionIdRef.current) {
          if (newest.uid !== currentUser.uid) {
            playReactionSound(soundEnabledRef.current);
          }
          if (newest.kind === 'emoji') {
            setFloatingEmoji({
              id: newest.id,
              emoji: newest.text,
              sender: newest.senderName,
            });
          }
          prevReactionIdRef.current = newest.id;
        }
      },
      () => {
        // Non-critical if user exited
      }
    );
    return () => {
      reactionsInitializedRef.current = false;
      unsub();
    };
  }, [roomCode, currentUser.uid, soundEnabledRef]);

  useEffect(() => {
    if (!floatingEmoji) return;
    const timer = window.setTimeout(() => setFloatingEmoji(null), 3300);
    return () => window.clearTimeout(timer);
  }, [floatingEmoji]);

  return {
    room,
    membersMap,
    membersMapRef,
    presenceTick,
    roomNotice,
    syncWarning,
    floatingEmoji,
    isHostUidOffline,
    triggerResync,
  };
}
