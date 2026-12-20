import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Crown,
  Dices,
  Flag,
  Lock,
  LogOut,
  MessageCircle,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Unlock,
  UserX,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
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
  closeLudoRoom,
  kickOrLeaveRoom,
  sendRoomReaction,
  setActiveRoomCode,
  startOrRematchRoom,
  TURN_DURATION_MS,
  updateRoomTurn,
} from '../services/roomService';
import {
  LudoRoomDoc,
  PlayerColor,
  RoomMember,
  RoomReaction,
  UserProfile,
} from '../types';
import {
  COLOR_LABELS,
  COLOR_THEMES,
  computeFinalPlacements,
  getLegalTokenIds,
  getNextActiveColor,
  getTokenBoardPosition,
  HOME_GATE_POSITIONS,
  pickBestMoveTokenId,
  PLAYER_ORDER,
  resolveLudoMove,
} from '../utils/ludoEngine';
import {
  playCaptureSound,
  playDiceSound,
  playMoveSound,
  playReactionSound,
  playWinSound,
} from '../utils/soundFx';
import { WinnerFireworks } from './WinnerFireworks';

interface LudoRoomViewProps {
  roomCode: string;
  currentUser: UserProfile;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onExitRoom: () => void;
}

const DIE_PIPS: Record<number, [number, number][]> = {
  1: [[50, 50]],
  2: [
    [28, 28],
    [72, 72],
  ],
  3: [
    [28, 28],
    [50, 50],
    [72, 72],
  ],
  4: [
    [28, 28],
    [72, 28],
    [28, 72],
    [72, 72],
  ],
  5: [
    [28, 28],
    [72, 28],
    [50, 50],
    [28, 72],
    [72, 72],
  ],
  6: [
    [28, 24],
    [72, 24],
    [28, 50],
    [72, 50],
    [28, 76],
    [72, 76],
  ],
};

const QUICK_EMOJIS = ['👏', '🔥', '😂', '😮', '🎉', '😭'];

const PLACEMENT_LABELS = ['1st Place', '2nd Place', '3rd Place', '4th Place'];

export const LudoRoomView: React.FC<LudoRoomViewProps> = ({
  roomCode,
  currentUser,
  soundEnabled,
  onToggleSound,
  onExitRoom,
}) => {
  const [room, setRoom] = useState<LudoRoomDoc | null>(null);
  const [membersMap, setMembersMap] = useState<Record<string, RoomMember>>({});
  const [reactions, setReactions] = useState<RoomReaction[]>([]);
  const [roomNotice, setRoomNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [isRollingAnim, setIsRollingAnim] = useState(false);
  const [copiedType, setCopiedType] = useState<'code' | 'link' | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [secondsLeft, setSecondsLeft] = useState<number>(25);
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [showEndGameConfirm, setShowEndGameConfirm] = useState(false);
  const [floatingEmoji, setFloatingEmoji] = useState<{
    id: string;
    emoji: string;
    sender: string;
  } | null>(null);

  const prevEventRef = useRef<string>('');
  const prevRoundStateRef = useRef<string>('');
  const prevReactionIdRef = useRef<string>('');
  const timeoutLockRef = useRef<string>('');

  // Subscribe to room document
  useEffect(() => {
    setRoomNotice(null);
    setActionError(null);
    const unsub = onSnapshot(
      doc(db, 'rooms', roomCode),
      (snap) => {
        if (!snap.exists()) {
          setActiveRoomCode(null);
          setRoom(null);
          setRoomNotice('This Ludo room no longer exists.');
          return;
        }
        const data = snap.data() as LudoRoomDoc;
        if (data.status === 'closed') {
          setActiveRoomCode(null);
          setRoom(data);
          setRoomNotice('The host has closed this Ludo room.');
          return;
        }
        if (!data.memberUids.includes(currentUser.uid)) {
          setActiveRoomCode(null);
          setRoom(null);
          setRoomNotice('You are no longer seated in this room.');
          return;
        }

        // Play contextual sound cues on remote/local state changes
        if (prevRoundStateRef.current && prevRoundStateRef.current !== data.roundState) {
          if (data.roundState === 'round_over') {
            playWinSound(soundEnabled);
          }
        } else if (prevEventRef.current && prevEventRef.current !== data.lastEvent) {
          const ev = data.lastEvent.toLowerCase();
          if (ev.includes('captured')) {
            playCaptureSound(soundEnabled);
          } else if (ev.includes('rolled')) {
            playDiceSound(soundEnabled);
          } else if (data.roundState === 'active') {
            playMoveSound(soundEnabled);
          }
        }
        prevEventRef.current = data.lastEvent;
        prevRoundStateRef.current = data.roundState;

        setRoom(data);
      },
      (err) => {
        setRoomNotice(err.message || 'Unable to sync room updates.');
      }
    );
    return () => unsub();
  }, [roomCode, currentUser.uid, soundEnabled]);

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

  // Subscribe to quick emoji reactions & chat
  useEffect(() => {
    const q = query(
      collection(db, 'rooms', roomCode, 'reactions'),
      orderBy('createdAt', 'desc'),
      limit(25)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: RoomReaction[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<RoomReaction, 'id'>),
        }));
        setReactions(list);

        const newest = list[0];
        if (newest && prevReactionIdRef.current && newest.id !== prevReactionIdRef.current) {
          if (newest.uid !== currentUser.uid) {
            playReactionSound(soundEnabled);
          }
          if (newest.kind === 'emoji') {
            setFloatingEmoji({
              id: newest.id,
              emoji: newest.text,
              sender: newest.senderName,
            });
          }
        }
        if (newest) {
          prevReactionIdRef.current = newest.id;
        }
      },
      () => {
        // Non-critical if user exited
      }
    );
    return () => unsub();
  }, [roomCode, currentUser.uid, soundEnabled]);

  useEffect(() => {
    if (!floatingEmoji) return;
    const timer = window.setTimeout(() => setFloatingEmoji(null), 2400);
    return () => window.clearTimeout(timer);
  }, [floatingEmoji]);

  const isHost = room?.hostUid === currentUser.uid;
  const myColor = useMemo(() => {
    if (!room) return null;
    return PLAYER_ORDER.find((c) => room.seats[c] === currentUser.uid) ?? null;
  }, [room, currentUser.uid]);

  const isMyTurn =
    room?.roundState === 'active' &&
    room.status === 'open' &&
    myColor !== null &&
    room.turnColor === myColor;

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
        (uid === currentUser.uid ? currentUser.displayName : null) ||
        (fallbackColor ? COLOR_LABELS[fallbackColor] : 'Player')
      );
    },
    [membersMap, currentUser.uid, currentUser.displayName]
  );

  // Execute token move
  const handleSelectToken = useCallback(
    async (tokenId: number, isAuto = false) => {
      if (!room || room.roundState !== 'active' || !room.awaitingMove) return;
      if (!isAuto && !isMyTurn) return;

      const turnUid = room.seats[room.turnColor];
      const playerName = getPlayerName(turnUid, room.turnColor);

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
      if (!resolution) return;

      setActionError(null);
      try {
        await updateRoomTurn(room.roomCode, {
          tokens: resolution.nextTokens,
          captures: resolution.nextCaptures,
          placements: resolution.nextPlacements,
          roundState: resolution.nextRoundState,
          turnColor: resolution.nextTurnColor,
          awaitingMove: false,
          consecutiveSixes: resolution.nextConsecutiveSixes,
          turnDeadlineMs: Date.now() + TURN_DURATION_MS,
          lastEvent: isAuto
            ? `Auto-move: ${resolution.eventText}`
            : resolution.eventText,
        });
      } catch (err) {
        setActionError(
          err instanceof Error ? err.message : 'Failed to move token.'
        );
      }
    },
    [room, isMyTurn, getPlayerName]
  );

  // Roll dice (human or timeout auto-roll)
  const handleRollDice = useCallback(
    async (isAuto = false) => {
      if (!room || room.roundState !== 'active' || room.awaitingMove || isRollingAnim) {
        return;
      }
      if (!isAuto && !isMyTurn) return;

      setActionError(null);
      if (!isAuto) {
        playDiceSound(soundEnabled);
        setIsRollingAnim(true);
      }

      const executeRoll = async () => {
        const rolled = Math.floor(Math.random() * 6) + 1;
        setIsRollingAnim(false);

        const turnUid = room.seats[room.turnColor];
        const playerName = getPlayerName(turnUid, room.turnColor);
        const nextSixes = rolled === 6 ? room.consecutiveSixes + 1 : 0;

        if (nextSixes >= 3) {
          const nextTurn = getNextActiveColor(
            room.seats,
            room.placements,
            room.turnColor
          );
          await updateRoomTurn(room.roomCode, {
            diceValue: rolled,
            awaitingMove: false,
            consecutiveSixes: 0,
            turnColor: nextTurn,
            turnDeadlineMs: Date.now() + TURN_DURATION_MS,
            lastEvent: `${playerName} rolled three 6s — turn forfeited`,
          });
          return;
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
          await updateRoomTurn(room.roomCode, {
            diceValue: rolled,
            awaitingMove: false,
            consecutiveSixes: 0,
            turnColor: nextTurn,
            turnDeadlineMs: Date.now() + TURN_DURATION_MS,
            lastEvent: `${playerName} rolled ${rolled} — no moves`,
          });
          return;
        }

        if (isAuto) {
          const autoTokenId =
            pickBestMoveTokenId(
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
          if (resolution) {
            await updateRoomTurn(room.roomCode, {
              diceValue: rolled,
              tokens: resolution.nextTokens,
              captures: resolution.nextCaptures,
              placements: resolution.nextPlacements,
              roundState: resolution.nextRoundState,
              turnColor: resolution.nextTurnColor,
              awaitingMove: false,
              consecutiveSixes: resolution.nextConsecutiveSixes,
              turnDeadlineMs: Date.now() + TURN_DURATION_MS,
              lastEvent: `Timeout auto-move: ${resolution.eventText}`,
            });
          }
          return;
        }

        await updateRoomTurn(room.roomCode, {
          diceValue: rolled,
          awaitingMove: true,
          consecutiveSixes: nextSixes,
          turnDeadlineMs: Date.now() + TURN_DURATION_MS,
          lastEvent: `${playerName} rolled ${rolled}`,
        });
      };

      if (isAuto) {
        try {
          await executeRoll();
        } catch (err) {
          setActionError(
            err instanceof Error ? err.message : 'Auto-roll failed.'
          );
        }
      } else {
        window.setTimeout(() => {
          executeRoll().catch((err) => {
            setIsRollingAnim(false);
            setActionError(
              err instanceof Error ? err.message : 'Failed to roll dice.'
            );
          });
        }, 220);
      }
    },
    [room, isMyTurn, isRollingAnim, soundEnabled, getPlayerName]
  );

  // 25s Turn Timer + Auto-Move on Expiry
  useEffect(() => {
    if (!room || room.roundState !== 'active' || room.status !== 'open') {
      return;
    }

    const tick = () => {
      const now = Date.now();
      const remaining = Math.max(0, Math.ceil((room.turnDeadlineMs - now) / 1000));
      setSecondsLeft(remaining);

      const lockKey = `${room.turnColor}-${room.turnDeadlineMs}-${room.awaitingMove}`;
      if (timeoutLockRef.current === lockKey) return;

      const expiredForOwner = isMyTurn && now >= room.turnDeadlineMs;
      const expiredForHostFallback =
        !isMyTurn && isHost && now >= room.turnDeadlineMs + 1800;

      if (expiredForOwner || expiredForHostFallback) {
        timeoutLockRef.current = lockKey;
        if (room.awaitingMove) {
          const autoTokenId = pickBestMoveTokenId(
            room.tokens,
            room.turnColor,
            room.diceValue,
            room.captures
          );
          if (autoTokenId !== null) {
            handleSelectToken(autoTokenId, true);
          }
        } else {
          handleRollDice(true);
        }
      }
    };

    tick();
    const interval = window.setInterval(tick, 300);
    return () => window.clearInterval(interval);
  }, [room, isMyTurn, isHost, handleSelectToken, handleRollDice]);

  // Spacebar shortcut to roll on your turn
  useEffect(() => {
    if (!isMyTurn || room?.awaitingMove || isRollingAnim) return;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        handleRollDice(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isMyTurn, room?.awaitingMove, isRollingAnim, handleRollDice]);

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

    const flat: FlatToken[] = [];
    for (const color of activeSeatColors) {
      const arr = room.tokens[color] ?? [];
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
  }, [room, activeSeatColors]);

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
    if (!room || !isHost) return;
    setBusy(true);
    setActionError(null);
    try {
      await startOrRematchRoom(room, isRematch);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to start match.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleKick = async (targetUid: string) => {
    if (!room || !isHost || targetUid === currentUser.uid) return;
    setBusy(true);
    setActionError(null);
    try {
      await kickOrLeaveRoom(
        room,
        targetUid,
        getPlayerName(targetUid),
        true
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Could not remove player.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLeaveOrClose = async () => {
    if (!room) {
      setActiveRoomCode(null);
      onExitRoom();
      return;
    }
    setBusy(true);
    setActionError(null);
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
      setActionError(
        err instanceof Error ? err.message : 'Failed to leave room.'
      );
      setBusy(false);
    }
  };

  const handleEndGame = async () => {
    if (!room || !isHost || room.roundState !== 'active') return;
    setBusy(true);
    setActionError(null);
    try {
      const finalPlacements = computeFinalPlacements(
        room.seats,
        room.tokens,
        room.captures,
        room.placements
      );
      await updateRoomTurn(room.roomCode, {
        roundState: 'round_over',
        placements: finalPlacements,
        awaitingMove: false,
        lastEvent: `${currentUser.displayName} ended the game`.slice(0, 140),
      });
      setShowEndGameConfirm(false);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to end game.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSendReaction = async (kind: 'emoji' | 'chat', text: string) => {
    if (!room || !text.trim()) return;
    try {
      await sendRoomReaction(
        room.roomCode,
        currentUser.uid,
        currentUser.displayName,
        kind,
        text
      );
      if (kind === 'chat') {
        setChatDraft('');
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to send message.'
      );
    }
  };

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
                onClick={onExitRoom}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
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

          {/* Seated Players List */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <Users className="w-4 h-4" />
                Players Seated
              </span>
              {room.memberUids.length === 2 && (
                <span>Opposite Corners (Red vs Yellow)</span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {PLAYER_ORDER.map((color) => {
                const uid = room.seats[color];
                const theme = COLOR_THEMES[color];
                const member = uid ? membersMap[uid] : null;
                const playerName = uid ? getPlayerName(uid, color) : null;
                const initial = (playerName?.[0] || COLOR_LABELS[color][0]).toUpperCase();

                return (
                  <div
                    key={color}
                    className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
                      uid
                        ? `${theme.border} ${theme.softBg}`
                        : 'border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {uid && member?.avatarData ? (
                        <img
                          src={member.avatarData}
                          alt={playerName ?? ''}
                          className="w-10 h-10 rounded-xl object-cover border border-white dark:border-slate-700 shrink-0"
                        />
                      ) : (
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-sm shrink-0 ${
                            uid
                              ? `${theme.bg} text-white`
                              : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                          }`}
                        >
                          {uid ? initial : '—'}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {uid ? playerName : 'Open Seat'}
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                          <span className={`w-2 h-2 rounded-full ${theme.bg}`} />
                          <span>{COLOR_LABELS[color]}</span>
                          {uid === room.hostUid && (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              · Host
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {isHost && uid && uid !== currentUser.uid && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleKick(uid)}
                        title="Remove player"
                        aria-label={`Kick ${playerName}`}
                        className="min-h-[38px] px-2.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium inline-flex items-center gap-1 shrink-0"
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
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {actionError}
            </p>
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
          <div className="w-full max-w-[260px] mx-auto aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white">
            <img
              src={`${import.meta.env.BASE_URL}assets/aistudio/image_ba7d70ac.png`}
              alt="Ludo Board Preview"
              className="w-full h-full object-contain block"
            />
          </div>
          <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <div className="font-semibold text-slate-900 dark:text-white text-sm">
              House Rules Active
            </div>
            <ul className="space-y-1">
              <li>• Roll 6 to exit your yard; 3 consecutive 6s forfeit your turn.</li>
              <li>• 🔒 Home Gate: Capture at least 1 opponent token before entering your Home lane.</li>
              <li>• 2 players sit in opposite corners (Red &amp; Yellow).</li>
              <li>• Exact roll required to enter center Home; 25s turn timer with auto-move.</li>
            </ul>
          </div>
        </section>
      </div>
    );
  }

  const currentTurnColor = room.turnColor;
  const currentTurnTheme = COLOR_THEMES[currentTurnColor];
  const currentTurnName = getPlayerName(room.seats[currentTurnColor], currentTurnColor);
  const timerPct = Math.min(100, Math.max(0, (secondsLeft / 25) * 100));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <WinnerFireworks active={room.roundState === 'round_over'} />

      {/* Left: Exact Board Image with Interactive Token Overlay */}
      <div className="lg:col-span-7 flex flex-col items-center gap-3">
        <div className="relative w-full max-w-[600px] aspect-square rounded-2xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-white shadow-sm select-none">
          <img
            src={`${import.meta.env.BASE_URL}assets/aistudio/image_ba7d70ac.png`}
            alt="Ludo 15x15 Board"
            draggable={false}
            className="w-full h-full object-contain block pointer-events-none"
          />

          {/* 15x15 Grid Coordinate Overlay calibrated to image_ba7d70ac.png 12px margin (1.96%) */}
          <div className="absolute inset-[1.96%]">
            {/* Small Home Gate Lock Icons (disappear once player gets >= 1 capture) */}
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
                  }}
                  className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-[15] w-[3.8%] h-[3.8%] rounded-full bg-white/95 border ${theme.border} shadow-xs flex items-center justify-center`}
                >
                  <Lock className={`w-[64%] h-[64%] ${theme.text}`} />
                </div>
              );
            })}

            {positionedTokens.map((tk) => {
              const isMovable =
                isMyTurn &&
                room.awaitingMove &&
                tk.color === currentTurnColor &&
                legalTokenIds.includes(tk.id);
              const theme = COLOR_THEMES[tk.color];

              return (
                <button
                  key={`${tk.color}-${tk.id}`}
                  type="button"
                  disabled={!isMovable}
                  onClick={() => isMovable && handleSelectToken(tk.id, false)}
                  aria-label={`${COLOR_LABELS[tk.color]} token ${tk.id + 1}`}
                  style={{
                    top: `${tk.topPct}%`,
                    left: `${tk.leftPct}%`,
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md transition-all duration-200 flex items-center justify-center ${
                    theme.bg
                  } ${tk.compact ? 'w-[4.5%] h-[4.5%]' : 'w-[5.6%] h-[5.6%]'} ${
                    isMovable
                      ? 'z-30 scale-125 ring-4 ring-slate-900/75 dark:ring-white cursor-pointer animate-bounce'
                      : tk.color === currentTurnColor
                      ? 'z-20'
                      : 'z-10'
                  }`}
                >
                  <span className="w-[42%] h-[42%] rounded-full bg-white/90" />
                </button>
              );
            })}
          </div>

          {/* Floating Emoji Reaction Burst */}
          {floatingEmoji && (
            <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-2xl bg-slate-900/90 text-white shadow-lg flex items-center gap-2 text-sm font-semibold">
              <span className="text-2xl leading-none">{floatingEmoji.emoji}</span>
              <span>{floatingEmoji.sender}</span>
            </div>
          )}
        </div>
      </div>

      {/* Right: Turn HUD, Dice, Timer, Players, Reactions & Chat */}
      <div className="lg:col-span-5 space-y-4">
        {/* Turn & Dice Roller */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`w-4 h-4 rounded-full ${currentTurnTheme.bg} shrink-0`}
              />
              <div className="min-w-0">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {isMyTurn ? 'Your Turn' : 'Active Turn'} · Round {room.roundNumber}
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-white truncate">
                  {currentTurnName}{' '}
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    ({COLOR_LABELS[currentTurnColor]})
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onToggleSound}
                aria-label="Toggle sound"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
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
                title={isHost ? 'Close Room' : 'Leave Room'}
                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{isHost ? 'Close' : 'Leave'}</span>
              </button>
            </div>
          </div>

          {/* 25s Turn Timer Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-medium">
              <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                <Clock className="w-3.5 h-3.5" />
                <span>Turn Timer</span>
              </span>
              <span
                className={`font-mono-tabular font-bold ${
                  secondsLeft <= 6
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-700 dark:text-slate-200'
                }`}
              >
                {secondsLeft}s
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  secondsLeft <= 6 ? 'bg-rose-500' : currentTurnTheme.bg
                }`}
                style={{ width: `${timerPct}%` }}
              />
            </div>
          </div>

          {/* Tactile Dice + Roll Button */}
          <div className="flex items-center gap-4">
            <div
              className={`w-16 h-16 rounded-2xl border-2 border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 transition-transform duration-150 ${
                isRollingAnim ? 'scale-110 rotate-12' : ''
              }`}
            >
              <svg viewBox="0 0 100 100" className="w-12 h-12">
                {(DIE_PIPS[room.diceValue] ?? DIE_PIPS[1]).map(([cx, cy], idx) => (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r="9"
                    fill={currentTurnTheme.hex}
                  />
                ))}
              </svg>
            </div>

            <div className="flex-1 min-w-0 space-y-1.5">
              <button
                type="button"
                disabled={!isMyTurn || room.awaitingMove || isRollingAnim}
                onClick={() => handleRollDice(false)}
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-all whitespace-nowrap"
              >
                <Dices className="w-4 h-4 shrink-0" />
                <span>
                  {!isMyTurn
                    ? `Waiting for ${currentTurnName}...`
                    : room.awaitingMove
                    ? 'Tap a glowing coin'
                    : 'Roll Dice'}
                </span>
              </button>
              <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                {room.lastEvent}
              </p>
            </div>
          </div>

          {actionError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
              {actionError}
            </p>
          )}

          {isHost && room.roundState === 'active' && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Host Controls
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => setShowEndGameConfirm(true)}
                className="min-h-[44px] px-3.5 py-2 rounded-xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-950/50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>End Game</span>
              </button>
            </div>
          )}
        </section>

        {/* Seated Players & Home Gate Status */}
        <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {activeSeatColors.map((color) => {
            const uid = room.seats[color]!;
            const member = membersMap[uid];
            const name = getPlayerName(uid, color);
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
                className={`rounded-2xl border p-3.5 transition-colors ${
                  isTurn
                    ? `${theme.border} ${theme.softBg}`
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {member?.avatarData ? (
                      <img
                        src={member.avatarData}
                        alt={name}
                        className="w-8 h-8 rounded-lg object-cover border border-white dark:border-slate-700 shrink-0"
                      />
                    ) : (
                      <div
                        className={`w-8 h-8 rounded-lg ${theme.bg} text-white text-xs font-bold flex items-center justify-center shrink-0`}
                      >
                        {(name[0] || 'P').toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {COLOR_LABELS[color]}
                        {placeIdx >= 0 ? ` · #${placeIdx + 1}` : ''}
                      </div>
                    </div>
                  </div>

                  {isHost && uid !== currentUser.uid && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleKick(uid)}
                      title={`Kick ${name}`}
                      aria-label={`Kick ${name}`}
                      className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 shrink-0"
                    >
                      <UserX className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 font-mono-tabular">
                  <span>Home: {finishedCount}/4</span>
                  <span
                    className={`inline-flex items-center gap-1 font-sans font-semibold ${
                      isGateOpen
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {isGateOpen ? (
                      <Unlock className="w-3 h-3" />
                    ) : (
                      <Lock className="w-3 h-3" />
                    )}
                    <span>{isGateOpen ? 'Gate Open' : 'Need 1 Capture'}</span>
                  </span>
                </div>
              </div>
            );
          })}
        </section>

        {/* Quick Emoji Reactions & Short Chat */}
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5">
              <MessageCircle className="w-3.5 h-3.5" />
              <span>Quick Reactions &amp; Chat</span>
            </h3>
            <span className="text-[11px] font-mono-tabular text-slate-400">
              Room {room.roomCode}
            </span>
          </div>

          <div className="grid grid-cols-6 gap-1.5">
            {QUICK_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => handleSendReaction('emoji', emoji)}
                className="min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-lg active:scale-95 transition-transform"
              >
                {emoji}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendReaction('chat', chatDraft);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              maxLength={120}
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
              placeholder="Send a quick message..."
              className="min-h-[42px] flex-1 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <button
              type="submit"
              aria-label="Send message"
              className="min-h-[42px] min-w-[42px] rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white flex items-center justify-center shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>

          {reactions.length > 0 && (
            <ul className="space-y-1 max-h-28 overflow-y-auto pt-1">
              {reactions.slice(0, 6).map((item) => (
                <li
                  key={item.id}
                  className="text-xs text-slate-600 dark:text-slate-300 truncate"
                >
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {item.senderName}:
                  </span>{' '}
                  {item.text}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Match Podium & Rematch Modal */}
      {room.roundState === 'round_over' && room.placements.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-5 shadow-2xl">
            <div className="text-center space-y-2">
              <div
                className={`w-14 h-14 mx-auto rounded-2xl ${
                  COLOR_THEMES[room.placements[0]].bg
                } text-white flex items-center justify-center`}
              >
                <Crown className="w-7 h-7" />
              </div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Match Complete · Round {room.roundNumber}
              </div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                {getPlayerName(room.seats[room.placements[0]], room.placements[0])} Wins!
              </h2>
            </div>

            <div className="space-y-2">
              {room.placements.map((color, idx) => {
                const uid = room.seats[color];
                const theme = COLOR_THEMES[color];
                const member = uid ? membersMap[uid] : null;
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
                      {member?.avatarData ? (
                        <img
                          src={member.avatarData}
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

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {isHost ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleStartOrRematch(true)}
                  className="flex-1 min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Rematch</span>
                </button>
              ) : (
                <div className="flex-1 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
                  Waiting for host to start a rematch...
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={handleLeaveOrClose}
                className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {isHost ? 'Close Room' : 'Leave'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Popup when Leaving/Closing an Active Match */}
      {showLeaveConfirm && room.roundState === 'active' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => !busy && setShowLeaveConfirm(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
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

      {/* Confirmation Popup when Host Ends Active Match Early */}
      {showEndGameConfirm && isHost && room.roundState === 'active' && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
          onClick={() => !busy && setShowEndGameConfirm(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-4 shadow-2xl"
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
    </div>
  );
};
