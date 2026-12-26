import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  Check,
  Copy,
  Crown,
  Flag,
  Lock,
  LogOut,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Unlock,
  UserCog,
  UserX,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  claimSeatColorTransaction,
  closeLudoRoom,
  commitDiceRollTransaction,
  commitEndGameTransaction,
  commitRecoverStuckTurnTransaction,
  commitTokenMoveTransaction,
  compressAvatarFile,
  formatFirestoreErrorMessage,
  getEstimatedServerNowMs,
  kickOrLeaveRoom,
  returnRoomToLobby,
  sendRoomReaction,
  setActiveRoomCode,
  startOrRematchRoom,
  TURN_DURATION_MS,
} from '../services/roomService';
import {
  LudoRoomDoc,
  PlayerColor,
  RoomMember,
  UserProfile,
} from '../types';
import {
  COLOR_LABELS,
  COLOR_THEMES,
  getBoardRotationDeg,
  getLegalTokenIds,
  getTokenBoardPosition,
  HOME_GATE_POSITIONS,
  pickBestMoveTokenId,
  PLAYER_ORDER,
} from '../utils/ludoEngine';
import {
  doesRetryMatchRoomState,
  TurnRetryPayload,
} from '../utils/roomTransitions';
import {
  playDiceSound,
  playTurnStartSound,
  triggerHaptic,
  unlockAudio,
} from '../utils/soundFx';
import { useBoardAnimation } from '../hooks/useBoardAnimation';
import { useDiceAnim } from '../hooks/useDiceAnim';
import { useRoomSync } from '../hooks/useRoomSync';
import { LudoBoardSvg } from './LudoBoardSvg';
import { TurnDiceHud } from './TurnDiceHud';
import { WinnerFireworks } from './WinnerFireworks';

interface LudoRoomViewProps {
  roomCode: string;
  currentUser: UserProfile;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onUpdateProfile: (next: UserProfile) => Promise<void>;
  onExitRoom: () => void;
  onRegisterBackHandler?: (handler: (() => 'stay' | 'exit') | null) => void;
  onMatchActiveChange?: (active: boolean) => void;
}

const DEFAULT_QUICK_EMOJIS = ['👏', '🔥', '😂', '😮', '🎉', '😭'];

const EMOJI_LIBRARY = [
  '😎', '🥳', '😡', '🤣', '👍', '👎',
  '❤️', '🙏', '😱', '🤔', '🎯', '🏆',
  '💣', '😴', '🚀', '✨', '😅', '💪',
  '👑', '🤝', '😜', '🙄', '🫡', '😍',
];

const QUICK_EMOJIS_STORAGE_KEY = 'ludo_quick_emojis_v1';
const MAX_QUICK_EMOJIS = 12;

function loadQuickEmojis(): string[] {
  try {
    const raw = window.localStorage.getItem(QUICK_EMOJIS_STORAGE_KEY);
    if (!raw) return DEFAULT_QUICK_EMOJIS;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const cleaned = parsed
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
        .slice(0, MAX_QUICK_EMOJIS);
      if (cleaned.length > 0) return Array.from(new Set(cleaned));
    }
  } catch {
    // Ignore storage read errors
  }
  return DEFAULT_QUICK_EMOJIS;
}

function saveQuickEmojis(list: string[]) {
  try {
    window.localStorage.setItem(QUICK_EMOJIS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage write errors
  }
}

const PLACEMENT_LABELS = ['1st Place', '2nd Place', '3rd Place', '4th Place'];

export const LudoRoomView: React.FC<LudoRoomViewProps> = ({
  roomCode,
  currentUser,
  soundEnabled,
  onToggleSound,
  onUpdateProfile,
  onExitRoom,
  onRegisterBackHandler,
  onMatchActiveChange,
}) => {
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [isTurnSubmitting, setIsTurnSubmitting] = useState(false);
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [showEndGameConfirm, setShowEndGameConfirm] = useState(false);
  const [kickTarget, setKickTarget] = useState<{ uid: string; name: string } | null>(null);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [draftName, setDraftName] = useState(currentUser.displayName);
  const [draftAvatar, setDraftAvatar] = useState(currentUser.avatarData);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profilePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [quickEmojis, setQuickEmojis] = useState<string[]>(() => loadQuickEmojis());
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [customEmojiInput, setCustomEmojiInput] = useState('');
  const [emojiPickerError, setEmojiPickerError] = useState<string | null>(null);

  const actionBusyRef = useRef<boolean>(false);
  const turnWriteInFlightRef = useRef<boolean>(false);
  const lastReactionAtRef = useRef<number>(0);
  const reactionInFlightRef = useRef<boolean>(false);
  const lastFailedTurnRef = useRef<TurnRetryPayload | null>(null);
  const lastFailedLobbyRef = useRef<
    | { type: 'start' }
    | { type: 'rematch' }
    | { type: 'lobby' }
    | { type: 'seat'; color: PlayerColor }
    | { type: 'kick'; targetUid: string }
    | { type: 'leave' }
    | { type: 'end' }
    | null
  >(null);
  const [hasTurnRetry, setHasTurnRetry] = useState(false);
  const [hasLobbyRetry, setHasLobbyRetry] = useState(false);
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  const membersMapRef = useRef<Record<string, RoomMember>>({});
  const memberCacheRef = useRef<Record<string, RoomMember>>({});

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  // Keep mobile WebAudio unlocked across background/tab switches
  useEffect(() => {
    const handleGesture = () => {
      if (soundEnabledRef.current) unlockAudio();
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    return () => window.removeEventListener('pointerdown', handleGesture);
  }, []);

  const {
    isRollingAnim,
    localDiceValue,
    setLocalDiceValue,
    lastLocalRollAtRef,
    diceLandingAtRef,
    startDiceRollAnim,
    stopDiceAnim,
    resetDiceAnim,
    beginLocalRoll,
  } = useDiceAnim();

  const {
    displayedTokens,
    hoppingToken,
    isAnimatingMove,
    swordSlash,
    homeCelebration,
    resetBoardAnimation,
    animateSnapshotTransition,
  } = useBoardAnimation({
    soundEnabledRef,
    membersMapRef,
    lastLocalRollAtRef,
    diceLandingAtRef,
    startDiceRollAnim,
  });

  const handleResetTurnRetry = useCallback(() => {
    lastFailedTurnRef.current = null;
    setHasTurnRetry(false);
  }, []);

  const handleResetLobbyRetry = useCallback(() => {
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
  }, []);

  const handleResetActionError = useCallback(() => {
    setActionError(null);
  }, []);

  const handleServerAckDiceClear = useCallback(() => {
    setLocalDiceValue(null);
  }, [setLocalDiceValue]);

  const {
    room,
    membersMap,
    presenceTick,
    roomNotice,
    syncWarning,
    floatingEmoji,
    isHostUidOffline,
    triggerResync,
  } = useRoomSync({
    roomCode,
    currentUser,
    soundEnabledRef,
    turnWriteInFlightRef,
    onResetTurnRetry: handleResetTurnRetry,
    onResetLobbyRetry: handleResetLobbyRetry,
    onResetActionError: handleResetActionError,
    onResetDiceAnim: resetDiceAnim,
    onStopDiceAnim: stopDiceAnim,
    onServerAckDiceClear: handleServerAckDiceClear,
    onResetBoardAnimation: resetBoardAnimation,
    onAnimateSnapshot: animateSnapshotTransition,
  });

  useEffect(() => {
    membersMapRef.current = membersMap;
    for (const [uid, member] of Object.entries(membersMap)) {
      memberCacheRef.current[uid] = member;
    }
  }, [membersMap]);

  useEffect(() => {
    onMatchActiveChange?.(room?.roundState === 'active');
    return () => {
      onMatchActiveChange?.(false);
    };
  }, [room?.roundState, onMatchActiveChange]);

  const isHost = room?.hostUid === currentUser.uid;
  const myColor = useMemo(() => {
    if (!room) return null;
    return PLAYER_ORDER.find((c) => room.seats[c] === currentUser.uid) ?? null;
  }, [room, currentUser.uid]);
  const boardRotationDeg = getBoardRotationDeg(myColor);

  const isMyTurn =
    room?.roundState === 'active' &&
    room.status === 'open' &&
    myColor !== null &&
    room.turnColor === myColor;

  const canRollNow = Boolean(
    isMyTurn && !room?.awaitingMove && !isAnimatingMove && !isRollingAnim
  );
  const turnChimeInitRef = useRef<boolean>(false);
  const prevCanRollNowRef = useRef<boolean>(false);

  useEffect(() => {
    if (!room || room.roundState !== 'active') {
      turnChimeInitRef.current = false;
      prevCanRollNowRef.current = false;
      return;
    }
    if (!turnChimeInitRef.current) {
      turnChimeInitRef.current = true;
      prevCanRollNowRef.current = canRollNow;
      return;
    }
    if (canRollNow && !prevCanRollNowRef.current) {
      playTurnStartSound(soundEnabledRef.current);
      triggerHaptic([12, 30, 14]);
    }
    prevCanRollNowRef.current = canRollNow;
  }, [room, canRollNow]);

  const activeSeatColors = useMemo(() => {
    if (!room) return [];
    return PLAYER_ORDER.filter((c) => Boolean(room.seats[c]));
  }, [room]);

  const legalTokenIds = useMemo(() => {
    if (!room || !room.awaitingMove || room.roundState !== 'active') return [];
    return getLegalTokenIds(
      room.tokens,
      room.turnColor,
      room.diceValue,
      room.captures[room.turnColor] ?? 0
    );
  }, [room]);

  const getPlayerName = useCallback(
    (uid: string | null | undefined, fallbackColor?: PlayerColor) => {
      if (!uid) return fallbackColor ? COLOR_LABELS[fallbackColor] : 'Player';
      return (
        membersMap[uid]?.displayName ||
        memberCacheRef.current[uid]?.displayName ||
        (uid === currentUser.uid ? currentUser.displayName : null) ||
        (fallbackColor ? COLOR_LABELS[fallbackColor] : 'Player')
      );
    },
    [membersMap, currentUser.uid, currentUser.displayName]
  );

  const getPlayerAvatar = useCallback(
    (uid: string | null | undefined): string => {
      if (!uid) return '';
      if (uid === currentUser.uid) {
        return currentUser.avatarData || membersMap[uid]?.avatarData || '';
      }
      return (
        membersMap[uid]?.avatarData || memberCacheRef.current[uid]?.avatarData || ''
      );
    },
    [membersMap, currentUser.uid, currentUser.avatarData]
  );

  const resolveMemberName = useCallback(
    (uid: string | null | undefined, fallbackColor?: PlayerColor) => {
      if (!uid) return fallbackColor ? COLOR_LABELS[fallbackColor] : 'Player';
      return (
        membersMapRef.current[uid]?.displayName ||
        memberCacheRef.current[uid]?.displayName ||
        (uid === currentUser.uid ? currentUser.displayName : null) ||
        (fallbackColor ? COLOR_LABELS[fallbackColor] : 'Player')
      );
    },
    [currentUser.uid, currentUser.displayName]
  );

  // Execute token move atomically via transaction
  const handleSelectToken = useCallback(
    async (tokenId: number, isAuto = false) => {
      if (!room || room.roundState !== 'active' || !room.awaitingMove) return;
      if (!isAuto && (!isMyTurn || isAnimatingMove)) return;
      if (!isAuto && typeof navigator !== 'undefined' && navigator.onLine === false) {
        setActionError('Offline — reconnect to play.');
        return;
      }
      if (turnWriteInFlightRef.current) return;

      if (!isAuto) {
        triggerHaptic(10);
      }

      turnWriteInFlightRef.current = true;
      setIsTurnSubmitting(true);
      setActionError(null);
      lastFailedTurnRef.current = null;
      setHasTurnRetry(false);

      const expectedRoomCode = room.roomCode;
      const expectedRoundNumber = room.roundNumber;
      const expectedTurnColor = room.turnColor;
      const expectedDiceValue = room.diceValue;
      const expectedTurnDeadlineMs = room.turnDeadlineMs;

      try {
        const res = await commitTokenMoveTransaction({
          roomCode: expectedRoomCode,
          expectedTurnColor,
          expectedDiceValue,
          expectedTurnDeadlineMs,
          tokenId,
          isAuto,
          resolvePlayerName: resolveMemberName,
        });
        if (!res.committed) {
          lastFailedTurnRef.current = null;
          setHasTurnRetry(false);
          triggerResync();
        }
      } catch (err) {
        lastFailedTurnRef.current = {
          type: 'move',
          tokenId,
          isAuto,
          expectedRoomCode,
          expectedRoundNumber,
          expectedTurnColor,
          expectedDiceValue,
          expectedTurnDeadlineMs,
        };
        setHasTurnRetry(true);
        setActionError(formatFirestoreErrorMessage(err, 'Failed to move token.'));
      } finally {
        turnWriteInFlightRef.current = false;
        setIsTurnSubmitting(false);
      }
    },
    [room, isMyTurn, isAnimatingMove, resolveMemberName, triggerResync]
  );

  // Roll dice atomically; retries reuse exact rolled dice value and original turn payload
  const handleRollDice = useCallback(
    async (isAuto = false, fixedRolled?: number) => {
      if (!room || room.roundState !== 'active' || room.awaitingMove) {
        return;
      }
      if (!isAuto && (!isMyTurn || isRollingAnim || isAnimatingMove)) return;
      if (!isAuto && typeof navigator !== 'undefined' && navigator.onLine === false) {
        setActionError('Offline — reconnect to play.');
        return;
      }
      if (turnWriteInFlightRef.current) return;

      turnWriteInFlightRef.current = true;
      setIsTurnSubmitting(true);
      setActionError(null);
      lastFailedTurnRef.current = null;
      setHasTurnRetry(false);

      const expectedRoomCode = room.roomCode;
      const expectedRoundNumber = room.roundNumber;
      const expectedTurnColor = room.turnColor;
      const expectedTurnDeadlineMs = room.turnDeadlineMs;
      const expectedDiceValue = room.diceValue;
      const expectedConsecutiveSixes = room.consecutiveSixes;
      const rolled = fixedRolled ?? Math.floor(Math.random() * 6) + 1;

      if (!isAuto) {
        beginLocalRoll(rolled, 460);
        triggerHaptic(14);
        playDiceSound(soundEnabledRef.current);
      }

      try {
        const res = await commitDiceRollTransaction({
          roomCode: expectedRoomCode,
          expectedTurnColor,
          expectedTurnDeadlineMs,
          expectedDiceValue,
          expectedConsecutiveSixes,
          isAuto,
          rolled,
          resolvePlayerName: resolveMemberName,
        });
        if (!res.committed) {
          lastFailedTurnRef.current = null;
          setHasTurnRetry(false);
          setLocalDiceValue(null);
          triggerResync();
        }
      } catch (err) {
        stopDiceAnim();
        setLocalDiceValue(null);
        lastFailedTurnRef.current = {
          type: 'roll',
          isAuto,
          rolled,
          expectedRoomCode,
          expectedRoundNumber,
          expectedTurnColor,
          expectedTurnDeadlineMs,
          expectedDiceValue,
          expectedConsecutiveSixes,
        };
        setHasTurnRetry(true);
        setActionError(
          formatFirestoreErrorMessage(
            err,
            isAuto ? 'Auto-roll failed.' : 'Failed to roll dice.'
          )
        );
      } finally {
        turnWriteInFlightRef.current = false;
        setIsTurnSubmitting(false);
      }
    },
    [
      room,
      isMyTurn,
      isRollingAnim,
      isAnimatingMove,
      resolveMemberName,
      beginLocalRoll,
      stopDiceAnim,
      setLocalDiceValue,
      triggerResync,
    ]
  );

  const handleAutoMove = useCallback(() => {
    if (!room || room.roundState !== 'active' || !room.awaitingMove) return;
    const autoTokenId = pickBestMoveTokenId(
      room.tokens,
      room.turnColor,
      room.diceValue,
      room.captures,
      room.seats
    );
    if (autoTokenId !== null) {
      void handleSelectToken(autoTokenId, true);
    }
  }, [room, handleSelectToken]);

  const handleAutoRoll = useCallback(() => {
    void handleRollDice(true);
  }, [handleRollDice]);

  const handleHumanRoll = useCallback(() => {
    void handleRollDice(false);
  }, [handleRollDice]);

  const handleRecoverStuckTurn = useCallback(async () => {
    if (!room || room.roundState !== 'active' || !room.awaitingMove) return;
    if (turnWriteInFlightRef.current) return;
    turnWriteInFlightRef.current = true;
    setIsTurnSubmitting(true);
    setActionError(null);
    lastFailedTurnRef.current = null;
    setHasTurnRetry(false);
    const expectedRoomCode = room.roomCode;
    const expectedRoundNumber = room.roundNumber;
    const expectedTurnColor = room.turnColor;
    const expectedTurnDeadlineMs = room.turnDeadlineMs;
    try {
      const res = await commitRecoverStuckTurnTransaction({
        roomCode: expectedRoomCode,
        expectedTurnColor,
      });
      if (!res.recovered) {
        lastFailedTurnRef.current = null;
        setHasTurnRetry(false);
        triggerResync();
      }
    } catch (err) {
      lastFailedTurnRef.current = {
        type: 'recover',
        expectedRoomCode,
        expectedRoundNumber,
        expectedTurnColor,
        expectedTurnDeadlineMs,
      };
      setHasTurnRetry(true);
      setActionError(formatFirestoreErrorMessage(err, 'Unable to recover turn.'));
    } finally {
      turnWriteInFlightRef.current = false;
      setIsTurnSubmitting(false);
    }
  }, [room, triggerResync]);

  const handleRetryTurnAction = useCallback(() => {
    const failed = lastFailedTurnRef.current;
    if (!failed || turnWriteInFlightRef.current) return;
    if (!doesRetryMatchRoomState(failed, room)) {
      lastFailedTurnRef.current = null;
      setHasTurnRetry(false);
      setActionError(null);
      return;
    }
    if (failed.type === 'roll') {
      void handleRollDice(failed.isAuto, failed.rolled);
    } else if (failed.type === 'move') {
      void handleSelectToken(failed.tokenId, failed.isAuto);
    } else {
      void handleRecoverStuckTurn();
    }
  }, [room, handleRollDice, handleSelectToken, handleRecoverStuckTurn]);

  // Spacebar shortcut to roll on your turn
  useEffect(() => {
    if (
      !isMyTurn ||
      room?.awaitingMove ||
      isRollingAnim ||
      isAnimatingMove ||
      isTurnSubmitting
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        void handleRollDice(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    isMyTurn,
    room?.awaitingMove,
    isRollingAnim,
    isAnimatingMove,
    isTurnSubmitting,
    handleRollDice,
  ]);

  // Compute positioned tokens with cluster offsets for overlapping tokens
  const positionedTokens = useMemo(() => {
    if (!room) return [];
    interface FlatToken {
      color: PlayerColor;
      id: number;
      progress: number;
      row: number;
      col: number;
      cellKey: string;
    }

    const sourceTokens = displayedTokens ?? room.tokens;
    const flat: FlatToken[] = [];
    for (const color of activeSeatColors) {
      const arr = sourceTokens[color] ?? [];
      arr.forEach((progress, id) => {
        const pos = getTokenBoardPosition(color, id, progress);
        flat.push({
          color,
          id,
          progress,
          row: pos.row,
          col: pos.col,
          cellKey: pos.cellKey,
        });
      });
    }

    const groups = new Map<string, FlatToken[]>();
    for (const tk of flat) {
      const list = groups.get(tk.cellKey) ?? [];
      list.push(tk);
      groups.set(tk.cellKey, list);
    }

    return flat.map((tk) => {
      const group = groups.get(tk.cellKey) ?? [tk];
      const idx = group.findIndex(
        (g) => g.color === tk.color && g.id === tk.id
      );
      const count = group.length;
      let dx = 0;
      let dy = 0;
      if (count === 2) {
        dx = idx === 0 ? -0.17 : 0.17;
      } else if (count >= 3) {
        const offsets = [
          [-0.17, -0.17],
          [0.17, -0.17],
          [-0.17, 0.17],
          [0.17, 0.17],
        ];
        const [ox, oy] = offsets[idx % 4];
        dx = ox;
        dy = oy;
      }
      return {
        ...tk,
        topPct: ((tk.row + dy) / 15) * 100,
        leftPct: ((tk.col + dx) / 15) * 100,
        compact: count > 1,
      };
    });
  }, [room, displayedTokens, activeSeatColors]);

  const baseUrl = window.location.href.split('?')[0].split('#')[0];
  const isPrivateDevPreview = window.location.hostname.startsWith('ais-dev-');
  const inviteUrl = `${baseUrl}?room=${roomCode}`;
  const whatsappShareUrl = `https://wa.me/?text=${encodeURIComponent(
    `Join my Ludo Link game!\nRoom Code: ${roomCode}\nTap here to join directly: ${inviteUrl}`
  )}`;

  const handleCopy = async (type: 'code' | 'link', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedType(type);
      window.setTimeout(() => setCopiedType(null), 2000);
    } catch {
      setActionError('Clipboard copy failed. Please copy the code manually.');
    }
  };

  const handleStartOrRematch = async (isRematch: boolean) => {
    if (!room || !isHost || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      await startOrRematchRoom(room, isRematch);
    } catch (err) {
      lastFailedLobbyRef.current = { type: isRematch ? 'rematch' : 'start' };
      setHasLobbyRetry(true);
      setActionError(formatFirestoreErrorMessage(err, 'Unable to start match.'));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleKick = async (targetUid: string) => {
    if (!room || !isHost || targetUid === currentUser.uid || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      await kickOrLeaveRoom(
        room,
        targetUid,
        getPlayerName(targetUid),
        true
      );
    } catch (err) {
      lastFailedLobbyRef.current = { type: 'kick', targetUid };
      setHasLobbyRetry(true);
      setActionError(formatFirestoreErrorMessage(err, 'Could not remove player.'));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleSelectSeatColor = async (targetColor: PlayerColor) => {
    if (!room || room.roundState !== 'lobby' || busy || actionBusyRef.current) return;
    const currentOccupant = room.seats[targetColor];
    if (currentOccupant === currentUser.uid) return;
    if (currentOccupant) {
      setActionError(`${COLOR_LABELS[targetColor]} is already selected by another player.`);
      return;
    }

    triggerHaptic(10);
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      await claimSeatColorTransaction({
        roomCode: room.roomCode,
        uid: currentUser.uid,
        playerName: currentUser.displayName,
        targetColor,
      });
    } catch (err) {
      lastFailedLobbyRef.current = { type: 'seat', color: targetColor };
      setHasLobbyRetry(true);
      setActionError(
        formatFirestoreErrorMessage(err, `Could not select ${COLOR_LABELS[targetColor]}.`)
      );
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleLeaveOrClose = async () => {
    if (actionBusyRef.current) return;
    if (!room) {
      setActiveRoomCode(null);
      onExitRoom();
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      if (isHost) {
        await closeLudoRoom(room.roomCode);
      } else {
        await kickOrLeaveRoom(
          room,
          currentUser.uid,
          currentUser.displayName,
          false
        );
      }
      setActiveRoomCode(null);
      onExitRoom();
    } catch (err) {
      lastFailedLobbyRef.current = { type: 'leave' };
      setHasLobbyRetry(true);
      setActionError(formatFirestoreErrorMessage(err, 'Failed to leave room.'));
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleEndGame = async () => {
    if (!room || !isHost || room.roundState !== 'active' || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      await commitEndGameTransaction({
        roomCode: room.roomCode,
        actorUid: currentUser.uid,
        endedByName: currentUser.displayName,
      });
      setShowEndGameConfirm(false);
    } catch (err) {
      lastFailedLobbyRef.current = { type: 'end' };
      setHasLobbyRetry(true);
      setActionError(formatFirestoreErrorMessage(err, 'Failed to end game.'));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleBackToLobby = async () => {
    if (!room || !isHost || room.roundState !== 'round_over' || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setActionError(null);
    lastFailedLobbyRef.current = null;
    setHasLobbyRetry(false);
    try {
      await returnRoomToLobby(room);
    } catch (err) {
      lastFailedLobbyRef.current = { type: 'lobby' };
      setHasLobbyRetry(true);
      setActionError(
        formatFirestoreErrorMessage(err, 'Unable to return to lobby.')
      );
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const handleRetryLobbyAction = () => {
    const failed = lastFailedLobbyRef.current;
    if (!failed || busy || actionBusyRef.current) return;
    if (failed.type === 'start') void handleStartOrRematch(false);
    else if (failed.type === 'rematch') void handleStartOrRematch(true);
    else if (failed.type === 'lobby') void handleBackToLobby();
    else if (failed.type === 'seat') void handleSelectSeatColor(failed.color);
    else if (failed.type === 'kick') void handleKick(failed.targetUid);
    else if (failed.type === 'leave') void handleLeaveOrClose();
    else if (failed.type === 'end') void handleEndGame();
  };

  const handleSendReaction = async (text: string) => {
    if (!room || !text.trim() || reactionInFlightRef.current) return;
    const now = Date.now();
    if (now - lastReactionAtRef.current < 600) return;
    lastReactionAtRef.current = now;
    reactionInFlightRef.current = true;
    triggerHaptic(10);
    try {
      await sendRoomReaction(
        room.roomCode,
        currentUser.uid,
        currentUser.displayName,
        'emoji',
        text
      );
    } catch (err) {
      setActionError(
        formatFirestoreErrorMessage(err, 'Failed to send reaction.')
      );
    } finally {
      reactionInFlightRef.current = false;
    }
  };

  const updateQuickEmojis = (next: string[]) => {
    setQuickEmojis(next);
    saveQuickEmojis(next);
  };

  const handleToggleQuickEmoji = (emoji: string) => {
    setEmojiPickerError(null);
    const clean = emoji.trim();
    if (!clean) return;
    if (quickEmojis.includes(clean)) {
      if (quickEmojis.length <= 1) {
        setEmojiPickerError('Keep at least 1 emoji.');
        return;
      }
      updateQuickEmojis(quickEmojis.filter((e) => e !== clean));
      return;
    }
    if (quickEmojis.length >= MAX_QUICK_EMOJIS) {
      setEmojiPickerError(`Max ${MAX_QUICK_EMOJIS} emojis. Remove one first.`);
      return;
    }
    updateQuickEmojis([...quickEmojis, clean]);
  };

  const handleAddCustomEmoji = () => {
    setEmojiPickerError(null);
    const raw = customEmojiInput.trim();
    if (!raw) return;
    // Extract the first grapheme cluster so multi-codepoint emojis stay intact
    let token = raw;
    if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
      const segs = Array.from(
        new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(raw)
      );
      if (segs.length > 0) token = segs[0].segment;
    } else {
      token = Array.from(raw).slice(0, 2).join('');
    }
    if (quickEmojis.includes(token)) {
      setCustomEmojiInput('');
      return;
    }
    if (quickEmojis.length >= MAX_QUICK_EMOJIS) {
      setEmojiPickerError(`Max ${MAX_QUICK_EMOJIS} emojis. Remove one first.`);
      return;
    }
    updateQuickEmojis([...quickEmojis, token]);
    setCustomEmojiInput('');
  };

  // Keep latest modal/room state accessible to Android Back (popstate) handler
  const backStateRef = useRef({
    showProfileModal,
    profileBusy,
    showEmojiPicker,
    kickTarget,
    showEndGameConfirm,
    showLeaveConfirm,
    busy,
    roomNotice,
    roundState: room?.roundState ?? null,
  });
  backStateRef.current = {
    showProfileModal,
    profileBusy,
    showEmojiPicker,
    kickTarget,
    showEndGameConfirm,
    showLeaveConfirm,
    busy,
    roomNotice,
    roundState: room?.roundState ?? null,
  };

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    const handleBack = (): 'stay' | 'exit' => {
      const s = backStateRef.current;
      if (s.showProfileModal) {
        if (!s.profileBusy) setShowProfileModal(false);
        return 'stay';
      }
      if (s.showEmojiPicker) {
        setShowEmojiPicker(false);
        setEmojiPickerError(null);
        return 'stay';
      }
      if (s.kickTarget) {
        if (!s.busy) setKickTarget(null);
        return 'stay';
      }
      if (s.showEndGameConfirm) {
        if (!s.busy) setShowEndGameConfirm(false);
        return 'stay';
      }
      if (s.showLeaveConfirm) {
        if (!s.busy) setShowLeaveConfirm(false);
        return 'stay';
      }
      if (s.roomNotice) {
        setActiveRoomCode(null);
        return 'exit';
      }
      if (s.roundState === 'lobby' || s.roundState === 'active') {
        setShowLeaveConfirm(true);
        return 'stay';
      }
      return 'exit';
    };
    onRegisterBackHandler(handleBack);
    return () => {
      onRegisterBackHandler(null);
    };
  }, [onRegisterBackHandler]);

  // Prevent phone screen from sleeping while a match is actively in progress
  const isMatchActive = room?.roundState === 'active';
  useEffect(() => {
    if (!isMatchActive || typeof navigator === 'undefined') return;
    type WakeLockLike = { release: () => Promise<void> };
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockLike> };
    };
    if (!nav.wakeLock) return;

    let cancelled = false;
    let sentinel: WakeLockLike | null = null;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      try {
        const next = await nav.wakeLock!.request('screen');
        if (cancelled) {
          void next.release().catch(() => {});
          return;
        }
        sentinel = next;
      } catch {
        // Ignore denied/unsupported wake lock (e.g. battery saver)
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !sentinel) {
        void acquire();
      } else if (document.visibilityState !== 'visible') {
        sentinel = null;
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [isMatchActive]);

  // Closed / Removed / Missing Room Notice
  if (roomNotice) {
    return (
      <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 text-center space-y-4">
        <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 flex items-center justify-center">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900 dark:text-white">
          Room Unavailable
        </h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">{roomNotice}</p>
        <button
          type="button"
          onClick={() => {
            setActiveRoomCode(null);
            onExitRoom();
          }}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Home</span>
        </button>
      </div>
    );
  }

  // Initial loading state
  if (!room) {
    return (
      <div className="max-w-md mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-3">
        <div className="w-8 h-8 mx-auto rounded-full border-2 border-emerald-600 border-t-transparent animate-spin" />
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Connecting to room <span className="font-mono-tabular font-bold">{roomCode}</span>...
        </p>
      </div>
    );
  }

  const kickConfirmDialog =
    kickTarget && isHost && room.memberUids.includes(kickTarget.uid) ? (
      <div
        role="dialog"
        aria-modal="true"
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
        onClick={() => !busy && setKickTarget(null)}
      >
        <div
          className="animate-ludo-modal-in w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <UserX className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Kick {kickTarget.name}?
              </h2>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {room.roundState === 'active'
                  ? `Remove ${kickTarget.name} from Room ${room.roomCode}? Their coins will be removed and they cannot rejoin this match.`
                  : `Remove ${kickTarget.name} from Room ${room.roomCode}?`}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => setKickTarget(null)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const targetUid = kickTarget.uid;
                setKickTarget(null);
                void handleKick(targetUid);
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
            >
              Yes, Kick
            </button>
          </div>
        </div>
      </div>
    ) : null;

  // LOBBY SCREEN (Create Ludo -> Room Code, Copy, WhatsApp, 2-4 Players, Kick, Host Start)
  if (room.roundState === 'lobby') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Room Lobby · {room.memberUids.length}/4 Players Joined
              </span>
              <h2 className="mt-0.5 text-2xl font-extrabold font-mono-tabular tracking-wider text-slate-900 dark:text-white">
                {room.roomCode}
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleSound}
                aria-label="Toggle sound"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowLeaveConfirm(true)}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Home</span>
              </button>
            </div>
          </div>

          {/* Copy Code, Copy Link, and WhatsApp Direct Invite */}
          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-4 space-y-3">
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Share this Room Code or WhatsApp invite link so friends join directly:
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => handleCopy('code', room.roomCode)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                {copiedType === 'code' ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                <span>{copiedType === 'code' ? 'Code Copied' : `Copy ${room.roomCode}`}</span>
              </button>

              <button
                type="button"
                onClick={() => handleCopy('link', inviteUrl)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-white text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                {copiedType === 'link' ? (
                  <Check className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                <span>{copiedType === 'link' ? 'Link Copied' : 'Copy Link'}</span>
              </button>

              <a
                href={whatsappShareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#25D366] hover:bg-[#1fb858] text-slate-950 text-xs font-bold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="w-4 h-4 fill-current shrink-0"
                  aria-hidden="true"
                >
                  <path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.33.16 11.9c0 2.1.55 4.15 1.6 5.96L0 24l6.33-1.66a11.85 11.85 0 0 0 5.73 1.46h.01c6.56 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42Zm-8.46 18.32h-.01a9.9 9.9 0 0 1-5.04-1.38l-.36-.21-3.76.98 1-3.66-.24-.38a9.87 9.87 0 0 1-1.51-5.26c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.84 9.84 0 0 1 2.9 7c0 5.45-4.44 9.9-9.88 9.9Zm5.42-7.4c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.5h-.57c-.2 0-.52.07-.8.37-.27.3-1.05 1.02-1.05 2.5s1.08 2.9 1.23 3.1c.15.2 2.12 3.24 5.14 4.54.72.31 1.28.5 1.72.64.72.23 1.38.2 1.9.12.58-.09 1.76-.72 2.01-1.41.25-.7.25-1.3.17-1.42-.07-.12-.27-.2-.57-.35Z" />
                </svg>
                <span>Invite on WhatsApp</span>
              </a>
            </div>
            {isPrivateDevPreview && (
              <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                Note: You are currently on a private preview link (<code>ais-dev-...</code>). Friends can only open links from your <strong>Shared / Published</strong> app URL.
              </p>
            )}
          </div>

          {/* Seated Players & Color Selection */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-4 h-4" />
                Choose Your Color
              </span>
              <span>
                {myColor
                  ? `Your color: ${COLOR_LABELS[myColor]} · Tap an open color`
                  : 'Tap an open color'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {PLAYER_ORDER.map((color) => {
                const uid = room.seats[color];
                const theme = COLOR_THEMES[color];
                const isMe = uid === currentUser.uid;
                const playerName = uid ? getPlayerName(uid, color) : null;
                const playerAvatar = uid ? getPlayerAvatar(uid) : '';
                const initial = (playerName?.[0] || COLOR_LABELS[color][0]).toUpperCase();

                if (!uid) {
                  return (
                    <button
                      key={color}
                      type="button"
                      disabled={busy}
                      onClick={() => handleSelectSeatColor(color)}
                      aria-label={`Choose ${COLOR_LABELS[color]} color`}
                      className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50 hover:border-slate-400 dark:hover:border-slate-500 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 active:scale-[0.99] p-3.5 min-h-[68px] flex items-center justify-between gap-3 text-left transition-all cursor-pointer disabled:opacity-50"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`w-10 h-10 rounded-xl ${theme.bg} text-white flex items-center justify-center font-bold text-sm shrink-0 opacity-90`}
                        >
                          {COLOR_LABELS[color][0]}
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                            {COLOR_LABELS[color]}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400">
                            Available · Tap to choose
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                }

                return (
                  <div
                    key={color}
                    aria-disabled="true"
                    className={`rounded-xl border p-3.5 min-h-[68px] flex items-center justify-between gap-3 ${
                      theme.border
                    } ${theme.softBg} ${isMe ? 'ring-2 ring-slate-900/20 dark:ring-white/25' : ''}`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {playerAvatar ? (
                        <img
                          src={playerAvatar}
                          alt={playerName || COLOR_LABELS[color]}
                          className={`w-10 h-10 rounded-xl object-cover border-2 ${theme.border} shrink-0`}
                        />
                      ) : (
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${theme.bg} text-white`}
                        >
                          {initial}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {playerName}
                          {isMe ? ' (You)' : ''}
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                          <span className={`w-2 h-2 rounded-full ${theme.bg}`} />
                          <span>{COLOR_LABELS[color]}</span>
                          {uid === room.hostUid && (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              · Host
                            </span>
                          )}
                          {uid === room.hostUid &&
                            presenceTick >= 0 &&
                            isHostUidOffline(uid) && (
                              <span className="text-amber-600 dark:text-amber-400">
                                · Offline
                              </span>
                            )}
                          {!isMe && (
                            <span className="text-slate-500 dark:text-slate-400">
                              · Taken
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {isHost && !isMe && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setKickTarget({ uid, name: playerName || COLOR_LABELS[color] })}
                        title="Remove player"
                        aria-label={`Kick ${playerName}`}
                        className="min-h-[38px] px-2.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <UserX className="w-3.5 h-3.5" />
                        <span>Kick</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {actionError && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                {actionError}
              </p>
              {hasLobbyRetry && !busy && (
                <button
                  type="button"
                  onClick={handleRetryLobbyAction}
                  className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {/* Host Start / Guest Wait + Leave */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {isHost ? (
              <button
                type="button"
                disabled={room.memberUids.length < 2 || busy}
                onClick={() => handleStartOrRematch(false)}
                className="min-h-[48px] px-6 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Play className="w-4 h-4" />
                <span>
                  {room.memberUids.length < 2
                    ? 'Waiting for 1 more player...'
                    : 'Start Match'}
                </span>
              </button>
            ) : (
              <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
                Waiting for host to start the match...
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleLeaveOrClose}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              <span>{isHost ? 'Close Room' : 'Leave Room'}</span>
            </button>
          </div>
        </section>

        {/* Right: Board Preview & Rules Summary */}
        <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="w-full max-w-[260px] mx-auto aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white p-[2%]">
            <div
              style={{ transform: `rotate(${boardRotationDeg}deg)` }}
              className="w-full h-full will-change-transform transition-transform duration-300 ease-out"
            >
              <LudoBoardSvg uprightRotationDeg={-boardRotationDeg} />
            </div>
          </div>
          <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div className="font-semibold text-slate-900 dark:text-white text-sm">
              House Rules Active
            </div>
            <ul className="space-y-1">
              <li>• Roll 6 to exit your yard; 3 consecutive 6s forfeit your turn.</li>
              <li>• 🔒 Home Gate: Capture at least 1 opponent token before entering your Home lane.</li>
              <li>• Choose any open corner color in the lobby before the match starts.</li>
              <li>• Exact roll required to enter center Home; 25s turn timer with auto-move.</li>
            </ul>
          </div>
        </section>

        {showLeaveConfirm && (
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
            onClick={() => !busy && setShowLeaveConfirm(false)}
          >
            <div
              className="animate-ludo-modal-in w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <LogOut className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {isHost ? 'Close Lobby & Go Home?' : 'Leave Lobby & Go Home?'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {isHost
                      ? `Going home will close Room ${room.roomCode} for everyone.`
                      : `Leaving Room ${room.roomCode} will free your color seat for other players.`}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setShowLeaveConfirm(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  Stay in Room
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setShowLeaveConfirm(false);
                    void handleLeaveOrClose();
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                >
                  {isHost ? 'Close Room' : 'Leave Room'}
                </button>
              </div>
            </div>
          </div>
        )}
        {kickConfirmDialog}
      </div>
    );
  }

  const currentTurnColor = room.turnColor;
  const currentTurnUid = room.seats[currentTurnColor];
  const currentTurnName = getPlayerName(currentTurnUid, currentTurnColor);
  const currentTurnAvatar = getPlayerAvatar(currentTurnUid);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <WinnerFireworks
        active={room.roundState === 'round_over' && !isAnimatingMove}
        soundEnabled={soundEnabled}
      />

      {/* Left: Rotatable Vector SVG Board with Aligned Interactive Token Overlay */}
      <div className="lg:col-span-7 flex flex-col items-center gap-3 w-full">
        <div
          className={`relative w-full max-w-[600px] aspect-square rounded-2xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-white p-[2%] shadow-sm select-none ${
            swordSlash ? 'animate-ludo-board-shake' : ''
          }`}
        >
          {/* Rotatable 15x15 Board + Aligned 1:1 Coordinate Overlay */}
          <div
            style={{ transform: `rotate(${boardRotationDeg}deg)` }}
            className="relative w-full h-full will-change-transform transition-transform duration-300 ease-out"
          >
            <LudoBoardSvg uprightRotationDeg={-boardRotationDeg} />

            <div className="absolute inset-0">
              {/* Small Home Gate Lock Icons (counter-rotated to stay upright) */}
              {activeSeatColors.map((color) => {
                if ((room.captures[color] ?? 0) >= 1) return null;
                const gatePos = HOME_GATE_POSITIONS[color];
                const theme = COLOR_THEMES[color];
                return (
                  <div
                    key={`gate-lock-${color}`}
                    title={`${COLOR_LABELS[color]} Home Gate Locked (1 capture needed)`}
                    style={{
                      top: `${(gatePos.row / 15) * 100}%`,
                      left: `${(gatePos.col / 15) * 100}%`,
                      transform: `translate(-50%, -50%) rotate(${-boardRotationDeg}deg)`,
                    }}
                    className={`pointer-events-none absolute z-[15] w-[3.8%] h-[3.8%] rounded-full bg-white/95 border ${theme.border} shadow-xs flex items-center justify-center`}
                  >
                    <Lock className={`w-[64%] h-[64%] ${theme.text}`} />
                  </div>
                );
              })}

              {positionedTokens.map((tk) => {
                const isHopping =
                  hoppingToken?.color === tk.color && hoppingToken?.id === tk.id;
                const isMovable =
                  !isAnimatingMove &&
                  !isTurnSubmitting &&
                  isMyTurn &&
                  room.awaitingMove &&
                  tk.color === currentTurnColor &&
                  legalTokenIds.includes(tk.id);
                const theme = COLOR_THEMES[tk.color];

                return (
                  <div
                    key={`${tk.color}-${tk.id}`}
                    style={{
                      top: `${tk.topPct}%`,
                      left: `${tk.leftPct}%`,
                      transform: `translate(-50%, -50%) rotate(${-boardRotationDeg}deg)`,
                    }}
                    className={`absolute transition-[top,left] duration-125 ease-out ${
                      tk.compact ? 'w-[4.5%] h-[4.5%]' : 'w-[5.6%] h-[5.6%]'
                    } ${
                      isHopping
                        ? 'z-40'
                        : isMovable
                        ? 'z-30'
                        : tk.color === currentTurnColor
                        ? 'z-20'
                        : 'z-10'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!isMovable}
                      onClick={() => isMovable && handleSelectToken(tk.id, false)}
                      aria-label={`${COLOR_LABELS[tk.color]} token ${tk.id + 1}`}
                      className={`relative w-full h-full rounded-full border-2 border-white shadow-[inset_0_2px_3px_rgba(255,255,255,0.45),0_2px_4px_rgba(15,23,42,0.35)] transition-transform duration-125 ease-out flex items-center justify-center ${
                        theme.bg
                      } ${
                        isHopping
                          ? 'scale-125 -translate-y-[22%] shadow-xl ring-2 ring-white'
                          : isMovable
                          ? "animate-ludo-token-ready ring-4 ring-slate-900/90 shadow-lg cursor-pointer active:scale-95 before:content-[''] before:absolute before:-inset-1.5 before:rounded-full"
                          : ''
                      }`}
                    >
                      <span className="w-[44%] h-[44%] rounded-full bg-white/95 shadow-xs" />
                    </button>
                  </div>
                );
              })}

              {/* Sword Slash & Planted Strike Animation on Captured Coin (counter-rotated to strike upright) */}
              {swordSlash && (
                <div
                  key={swordSlash.id}
                  aria-hidden="true"
                  style={{
                    top: `${swordSlash.topPct}%`,
                    left: `${swordSlash.leftPct}%`,
                    transform: `translate(-50%, -50%) rotate(${-boardRotationDeg}deg)`,
                  }}
                  className="pointer-events-none absolute z-50 w-[38%] h-[38%]"
                >
                {/* Impact flash ring where blade pierces the board */}
                <div className="absolute top-1/2 left-1/2 w-[50%] h-[50%] rounded-full border-[4px] border-rose-500 bg-amber-300/45 animate-ludo-slash-flash" />

                {/* Curved slash arc */}
                <svg
                  viewBox="0 0 120 120"
                  className="absolute inset-0 w-full h-full overflow-visible"
                >
                  <path
                    d="M 10 18 Q 60 56 110 100"
                    fill="none"
                    stroke="rgba(244,63,94,0.88)"
                    strokeWidth="13"
                    strokeLinecap="round"
                    className="animate-ludo-slash-arc"
                  />
                  <path
                    d="M 10 18 Q 60 56 110 100"
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth="5"
                    strokeLinecap="round"
                    className="animate-ludo-slash-arc"
                  />
                </svg>

                {/* Larger Steel Sword plunging downward and staying planted in the hit spot */}
                <svg
                  viewBox="0 0 120 120"
                  style={{ transformOrigin: '50% 94%' }}
                  className="absolute top-1/2 left-1/2 w-[112%] h-[112%] overflow-visible animate-ludo-sword-swing"
                >
                  {/* Pommel */}
                  <circle
                    cx="60"
                    cy="11"
                    r="6.5"
                    fill="#fbbf24"
                    stroke="#92400e"
                    strokeWidth="1.8"
                  />
                  {/* Wrapped Hilt */}
                  <rect
                    x="54"
                    y="16"
                    width="12"
                    height="24"
                    rx="3.5"
                    fill="#7f1d1d"
                    stroke="#450a0a"
                    strokeWidth="1.8"
                  />
                  {/* Grip wrap bands */}
                  <path
                    d="M54.5 23h11M54.5 29h11M54.5 35h11"
                    stroke="#fbbf24"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                  {/* Gold Crossguard */}
                  <rect
                    x="40"
                    y="38"
                    width="40"
                    height="8.5"
                    rx="4"
                    fill="#f59e0b"
                    stroke="#92400e"
                    strokeWidth="1.8"
                  />
                  {/* Gleaming Steel Blade pointing downward into the hit coin */}
                  <path
                    d="M 52 46 L 68 46 L 66 96 L 60 112 L 54 96 Z"
                    fill="#e2e8f0"
                    stroke="#334155"
                    strokeWidth="2"
                    strokeLinejoin="round"
                  />
                  {/* Blade Highlight / Edge Shine */}
                  <path d="M 60 47 L 66 95 L 60 109 Z" fill="#ffffff" />
                  {/* Center fuller groove */}
                  <line
                    x1="60"
                    y1="50"
                    x2="60"
                    y2="92"
                    stroke="#64748b"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                </div>
              )}
            </div>
          </div>

          {/* Coin Home Celebration Banner (1st, 2nd, 3rd, 4th coin) */}
          {homeCelebration && (
            <div
              key={homeCelebration.id}
              aria-live="polite"
              className="pointer-events-none absolute top-1/2 left-1/2 z-50 flex flex-col items-center select-none"
            >
              <div className="absolute top-1/2 left-1/2 w-24 h-24 rounded-full border-4 border-amber-400/90 bg-amber-300/20 animate-ludo-home-ring" />
              <div className="animate-ludo-home-burst flex flex-col items-center gap-1">
                <div className="px-4 py-2 rounded-2xl bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-500 text-slate-900 shadow-[0_10px_28px_rgba(245,158,11,0.55)] border-2 border-white flex items-center gap-2 whitespace-nowrap">
                  <Sparkles className="w-5 h-5 text-slate-900 shrink-0" />
                  <span className="text-lg sm:text-xl font-black tracking-tight">
                    {homeCelebration.headline}
                  </span>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold text-white shadow-sm whitespace-nowrap ${
                    COLOR_THEMES[homeCelebration.color].bg
                  }`}
                >
                  {homeCelebration.subtitle}
                </span>
              </div>
            </div>
          )}

          {/* Floating Emoji Reaction Burst on Board */}
          {floatingEmoji && (
            <div
              key={floatingEmoji.id}
              aria-live="polite"
              className="pointer-events-none absolute top-1/2 left-1/2 z-40 flex flex-col items-center gap-1 select-none animate-ludo-reaction"
            >
              <span className="text-7xl sm:text-8xl leading-none drop-shadow-[0_8px_18px_rgba(0,0,0,0.35)]">
                {floatingEmoji.emoji}
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-900/75 text-white text-xs font-semibold shadow-sm backdrop-blur-xs whitespace-nowrap">
                {floatingEmoji.sender}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Right: Turn HUD, Dice, Reactions & Players */}
      <div className="lg:col-span-5 space-y-2.5">
        <TurnDiceHud
          room={room}
          currentTurnColor={currentTurnColor}
          currentTurnName={currentTurnName}
          currentTurnAvatar={currentTurnAvatar}
          displayDiceValue={localDiceValue ?? room.diceValue}
          isMyTurn={isMyTurn}
          isHost={isHost}
          myColor={myColor}
          isAnimatingMove={isAnimatingMove}
          isTurnSubmitting={isTurnSubmitting}
          isRollingAnim={isRollingAnim}
          legalTokenCount={legalTokenIds.length}
          soundEnabled={soundEnabled}
          syncWarning={syncWarning}
          actionError={actionError}
          onToggleSound={onToggleSound}
          onHumanRoll={handleHumanRoll}
          onAutoRoll={handleAutoRoll}
          onAutoMove={handleAutoMove}
          onRecoverStuckTurn={handleRecoverStuckTurn}
          onRetryAction={hasTurnRetry ? handleRetryTurnAction : undefined}
        />

        {/* Quick Emoji Reactions */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Quick Reactions
            </h3>
            <span className="text-[10px] font-mono-tabular text-slate-400">
              Room {room.roomCode}
            </span>
          </div>

          <div className="grid grid-cols-[repeat(auto-fill,minmax(38px,1fr))] gap-1.5">
            {quickEmojis.map((emoji) => (
              <div key={emoji} className="relative">
                <button
                  type="button"
                  onClick={() =>
                    showEmojiPicker
                      ? handleToggleQuickEmoji(emoji)
                      : handleSendReaction(emoji)
                  }
                  title={showEmojiPicker ? `Remove ${emoji}` : `Send ${emoji}`}
                  className={`w-full min-h-[40px] rounded-lg border text-lg active:scale-95 transition-transform cursor-pointer flex items-center justify-center ${
                    showEmojiPicker
                      ? 'border-rose-200 dark:border-rose-900/60 bg-rose-50/40 dark:bg-rose-950/20'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {emoji}
                </button>
                {showEmojiPicker && quickEmojis.length > 1 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-rose-500 text-white flex items-center justify-center shadow-xs"
                  >
                    <X className="w-2.5 h-2.5" />
                  </span>
                )}
              </div>
            ))}

            <button
              type="button"
              onClick={() => {
                setShowEmojiPicker((prev) => !prev);
                setEmojiPickerError(null);
              }}
              aria-label={showEmojiPicker ? 'Close emoji picker' : 'Add emoji'}
              title={showEmojiPicker ? 'Done' : 'Add favorite emoji'}
              className={`min-h-[40px] rounded-lg border border-dashed flex items-center justify-center active:scale-95 transition-colors cursor-pointer ${
                showEmojiPicker
                  ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-300 dark:border-slate-600 bg-transparent text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200'
              }`}
            >
              {showEmojiPicker ? (
                <Check className="w-4 h-4" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
            </button>
          </div>

          {showEmojiPicker && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAddCustomEmoji();
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  value={customEmojiInput}
                  onChange={(e) => {
                    setCustomEmojiInput(e.target.value);
                    if (emojiPickerError) setEmojiPickerError(null);
                  }}
                  placeholder="Type or paste any emoji..."
                  maxLength={12}
                  aria-label="Custom emoji"
                  className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
                <button
                  type="submit"
                  disabled={!customEmojiInput.trim()}
                  className="h-8 px-3 rounded-lg bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  Add
                </button>
              </form>

              <div className="grid grid-cols-8 gap-1">
                {EMOJI_LIBRARY.map((emoji) => {
                  const isAdded = quickEmojis.includes(emoji);
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleToggleQuickEmoji(emoji)}
                      aria-label={isAdded ? `Remove ${emoji}` : `Add ${emoji}`}
                      className={`h-8 rounded-md text-base flex items-center justify-center transition-transform active:scale-95 cursor-pointer ${
                        isAdded
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 ring-1 ring-emerald-500'
                          : 'bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-700'
                      }`}
                    >
                      {emoji}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="text-rose-600 dark:text-rose-400 truncate">
                  {emojiPickerError || `${quickEmojis.length}/${MAX_QUICK_EMOJIS} saved`}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      updateQuickEmojis(DEFAULT_QUICK_EMOJIS);
                      setEmojiPickerError(null);
                    }}
                    className="text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 underline cursor-pointer"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowEmojiPicker(false);
                      setEmojiPickerError(null);
                    }}
                    className="font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Seated Players & Home Gate Status */}
        <section className="space-y-1.5">
          {activeSeatColors.map((color) => {
            const uid = room.seats[color]!;
            const name = getPlayerName(uid, color);
            const avatar = getPlayerAvatar(uid);
            const theme = COLOR_THEMES[color];
            const finishedCount = (room.tokens[color] ?? []).filter(
              (p) => p === 56
            ).length;
            const capturesCount = room.captures[color] ?? 0;
            const isGateOpen = capturesCount >= 1;
            const isTurn = color === room.turnColor && room.roundState === 'active';
            const placeIdx = room.placements.indexOf(color);

            return (
              <div
                key={color}
                className={`rounded-xl border px-2.5 py-1.5 flex items-center justify-between gap-2.5 transition-colors ${
                  isTurn
                    ? `${theme.border} ${theme.softBg}`
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                {/* Left: Color Badge / Avatar + Name & Colour below */}
                <div className="flex items-center gap-2 min-w-0">
                  {avatar ? (
                    <img
                      src={avatar}
                      alt={name}
                      className={`w-7 h-7 rounded-lg object-cover border ${theme.border} shrink-0`}
                    />
                  ) : (
                    <div
                      className={`w-7 h-7 rounded-lg ${theme.bg} text-white text-[11px] font-bold flex items-center justify-center shrink-0`}
                    >
                      {(name[0] || 'P').toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 leading-tight">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {name}
                    </div>
                    <div className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                      {COLOR_LABELS[color]}
                      {placeIdx >= 0 ? ` · #${placeIdx + 1}` : ''}
                    </div>
                  </div>
                </div>

                {/* Right: Home count, Gate status, and optional Kick button */}
                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right leading-tight">
                    <div className="text-[11px] font-mono-tabular font-medium text-slate-700 dark:text-slate-200">
                      Home: {finishedCount}/4
                    </div>
                    <div
                      className={`inline-flex items-center gap-1 text-[10px] font-semibold ${
                        isGateOpen
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {isGateOpen ? (
                        <Unlock className="w-2.5 h-2.5" />
                      ) : (
                        <Lock className="w-2.5 h-2.5" />
                      )}
                      <span>{isGateOpen ? 'Gate Open' : 'Need 1 Capture'}</span>
                    </div>
                  </div>

                  {isHost && uid !== currentUser.uid && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setKickTarget({ uid, name })}
                      title={`Kick ${name}`}
                      aria-label={`Kick ${name}`}
                      className="min-h-[40px] min-w-[40px] w-10 h-10 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 shrink-0 cursor-pointer"
                    >
                      <UserX className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      </div>

      {/* Bottom Footer Actions: Profile Settings, End Game & Close / Leave Room */}
      <div className="lg:col-span-12 flex flex-wrap items-center justify-center gap-2 pt-3 pb-4 border-t border-slate-200/70 dark:border-slate-800/70">
        <button
          type="button"
          onClick={() => {
            setDraftName(currentUser.displayName);
            setDraftAvatar(currentUser.avatarData);
            setProfileError(null);
            setShowProfileModal(true);
          }}
          className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
        >
          <UserCog className="w-3.5 h-3.5" />
          <span>Profile Settings</span>
        </button>
        {isHost && room.roundState === 'active' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setShowEndGameConfirm(true)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-amber-200 dark:border-amber-900/60 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
          >
            <Flag className="w-3.5 h-3.5" />
            <span>End Game</span>
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (room.roundState === 'active') {
              setShowLeaveConfirm(true);
            } else {
              handleLeaveOrClose();
            }
          }}
          className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-rose-200 dark:border-rose-900/60 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{isHost ? 'Close Room' : 'Leave Room'}</span>
        </button>
      </div>

      {/* Match Podium & Rematch Modal */}
      {room.roundState === 'round_over' && !isAnimatingMove && room.placements.length > 0 && (() => {
        const winnerColor = room.placements[0];
        const winnerUid = room.seats[winnerColor];
        const winnerMember = winnerUid
          ? membersMap[winnerUid] || memberCacheRef.current[winnerUid]
          : null;
        const winnerAvatar =
          winnerUid === currentUser.uid
            ? currentUser.avatarData
            : winnerMember?.avatarData;
        const winnerName = getPlayerName(winnerUid, winnerColor);
        const winnerTheme = COLOR_THEMES[winnerColor];

        return (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
        >
          <div className="animate-ludo-modal-in w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border-2 border-amber-300/80 dark:border-amber-500/40 p-6 space-y-5 shadow-2xl">
            <div className="text-center space-y-2.5 pt-2">
              <div className="relative w-28 h-28 sm:w-32 sm:h-32 mx-auto">
                <div className="absolute -inset-1.5 rounded-full bg-gradient-to-tr from-amber-400 via-yellow-300 to-rose-400 opacity-85 blur-[3px]" />
                {winnerAvatar ? (
                  <img
                    src={winnerAvatar}
                    alt={winnerName}
                    className={`relative w-full h-full rounded-full object-cover border-4 border-white dark:border-slate-900 ring-4 ${winnerTheme.border} shadow-xl`}
                  />
                ) : (
                  <div
                    className={`relative w-full h-full rounded-full ${winnerTheme.bg} text-white text-4xl font-black flex items-center justify-center border-4 border-white dark:border-slate-900 shadow-xl`}
                  >
                    {(winnerName[0] || 'W').toUpperCase()}
                  </div>
                )}
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-amber-400 text-slate-900 border-2 border-white shadow-md flex items-center justify-center">
                  <Crown className="w-5 h-5" />
                </div>
              </div>

              <div className="text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                Champion · Round {room.roundNumber}
              </div>
              <h2 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                {winnerName} Wins!
              </h2>
            </div>

            <div className="space-y-2">
              {room.placements.map((color, idx) => {
                const uid = room.seats[color];
                const theme = COLOR_THEMES[color];
                const member = uid
                  ? membersMap[uid] || memberCacheRef.current[uid]
                  : null;
                const rowAvatar =
                  uid === currentUser.uid ? currentUser.avatarData : member?.avatarData;
                const name = getPlayerName(uid, color);

                return (
                  <div
                    key={color}
                    className={`flex items-center justify-between gap-3 rounded-xl border p-3 ${
                      idx === 0
                        ? `${theme.border} ${theme.softBg}`
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-xs font-bold font-mono-tabular text-slate-500 dark:text-slate-400 w-16 shrink-0">
                        {PLACEMENT_LABELS[idx] ?? `#${idx + 1}`}
                      </span>
                      {rowAvatar ? (
                        <img
                          src={rowAvatar}
                          alt={name}
                          className="w-8 h-8 rounded-lg object-cover shrink-0"
                        />
                      ) : (
                        <span className={`w-3.5 h-3.5 rounded-full ${theme.bg} shrink-0`} />
                      )}
                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {name}
                      </span>
                    </div>
                    <span className="text-xs font-mono-tabular text-slate-600 dark:text-slate-300 shrink-0">
                      {room.captures[color] ?? 0} captures
                    </span>
                  </div>
                );
              })}
            </div>

            {actionError && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                  {actionError}
                </p>
                {hasLobbyRetry && !busy && (
                  <button
                    type="button"
                    onClick={handleRetryLobbyAction}
                    className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {isHost && room.memberUids.length < 2 && (
              <p className="text-center text-xs font-medium text-amber-700 dark:text-amber-400">
                Other players left — return to lobby to invite new players.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {isHost ? (
                <>
                  {room.memberUids.length >= 2 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleStartOrRematch(true)}
                      className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>Rematch</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleBackToLobby}
                    className={`min-h-[48px] px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                      room.memberUids.length < 2
                        ? 'flex-1 bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white'
                        : 'border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Users className="w-4 h-4" />
                    <span>Back to Lobby</span>
                  </button>
                </>
              ) : (
                <div className="flex-1 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
                  Waiting for host to rematch or return to lobby...
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={handleLeaveOrClose}
                className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
              >
                {isHost ? 'Close Room' : 'Leave'}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Confirmation Popup when Leaving/Closing an Active Match */}
      {showLeaveConfirm && room.roundState === 'active' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => !busy && setShowLeaveConfirm(false)}
        >
          <div
            className="animate-ludo-modal-in w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <LogOut className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {isHost ? 'Close Active Match?' : 'Leave Active Match?'}
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {isHost
                    ? `This game is currently in progress. Closing Room ${room.roomCode} will end the match for all players.`
                    : `This game is currently in progress. Leaving Room ${room.roomCode} will remove your coins from the board.`}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowLeaveConfirm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Keep Playing
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowLeaveConfirm(false);
                  handleLeaveOrClose();
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
              >
                {isHost ? 'Yes, Close Room' : 'Yes, Leave Game'}
              </button>
            </div>
          </div>
        </div>
      )}
      {kickConfirmDialog}

      {/* Confirmation Popup when Host Ends Active Match Early */}
      {showEndGameConfirm && isHost && room.roundState === 'active' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => !busy && setShowEndGameConfirm(false)}
        >
          <div
            className="animate-ludo-modal-in w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <Flag className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  End Active Game?
                </h2>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Finish Round {room.roundNumber} now and rank players by finished coins, board progress, and captures. You can start a rematch right after.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowEndGameConfirm(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Keep Playing
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleEndGame}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
              >
                Yes, End Game
              </button>
            </div>
          </div>
        </div>
      )}
      {/* In-Game Profile Settings Modal */}
      {showProfileModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => !profileBusy && setShowProfileModal(false)}
        >
          <form
            className="animate-ludo-modal-in w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              const clean = draftName.trim();
              if (!clean) {
                setProfileError('Please enter your name.');
                return;
              }
              setProfileBusy(true);
              setProfileError(null);
              try {
                await onUpdateProfile({
                  uid: currentUser.uid,
                  displayName: clean,
                  avatarData: draftAvatar,
                });
                setShowProfileModal(false);
              } catch (err) {
                setProfileError(
                  formatFirestoreErrorMessage(err, 'Unable to save profile.')
                );
              } finally {
                setProfileBusy(false);
              }
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white inline-flex items-center gap-2">
                <UserCog className="w-4 h-4 text-slate-500" />
                <span>Profile Settings</span>
              </h2>
              <button
                type="button"
                disabled={profileBusy}
                onClick={() => setShowProfileModal(false)}
                aria-label="Close profile settings"
                className="min-h-[44px] min-w-[44px] w-11 h-11 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-4">
              <div className="relative shrink-0">
                {draftAvatar ? (
                  <img
                    src={draftAvatar}
                    alt={draftName || 'Player'}
                    className="w-16 h-16 rounded-full object-cover border-2 border-slate-200 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-full bg-slate-900 dark:bg-emerald-600 text-white text-xl font-bold flex items-center justify-center">
                    {(draftName.trim()[0] || 'P').toUpperCase()}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={profilePhotoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    setProfileError(null);
                    try {
                      const compressed = await compressAvatarFile(file);
                      setDraftAvatar(compressed);
                    } catch (err) {
                      setProfileError(
                        err instanceof Error ? err.message : 'Unable to load image.'
                      );
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={profileBusy}
                  onClick={() => profilePhotoInputRef.current?.click()}
                  className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{draftAvatar ? 'Change Photo' : 'Upload Photo'}</span>
                </button>
                {draftAvatar && (
                  <button
                    type="button"
                    disabled={profileBusy}
                    onClick={() => setDraftAvatar('')}
                    className="min-h-[38px] px-2.5 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ingame-profile-name"
                className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
              >
                Player Name
              </label>
              <input
                id="ingame-profile-name"
                type="text"
                maxLength={24}
                value={draftName}
                onChange={(e) => {
                  setDraftName(e.target.value);
                  if (profileError) setProfileError(null);
                }}
                placeholder="Enter your name"
                className="w-full min-h-[42px] px-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-emerald-600"
              />
            </div>

            {profileError && (
              <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                {profileError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={profileBusy}
                onClick={() => setShowProfileModal(false)}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={profileBusy || !draftName.trim()}
                className="min-h-[40px] px-4 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
              >
                {profileBusy ? 'Saving...' : profileError ? 'Retry' : 'Save Profile'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
