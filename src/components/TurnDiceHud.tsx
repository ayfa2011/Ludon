import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import {
  getEstimatedServerNowMs,
  isServerClockCalibrated,
  TURN_DURATION_MS,
} from '../services/roomService';
import { LudoRoomDoc, PlayerColor } from '../types';
import { COLOR_LABELS, COLOR_THEMES } from '../utils/ludoEngine';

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

interface TurnDiceHudProps {
  room: LudoRoomDoc;
  currentTurnColor: PlayerColor;
  currentTurnName: string;
  currentTurnAvatar?: string;
  displayDiceValue?: number;
  isMyTurn: boolean;
  isHost: boolean;
  myColor: PlayerColor | null;
  isAnimatingMove: boolean;
  isTurnSubmitting: boolean;
  isRollingAnim: boolean;
  legalTokenCount: number;
  soundEnabled: boolean;
  syncWarning: string | null;
  actionError: string | null;
  onToggleSound: () => void;
  onHumanRoll: () => void;
  onAutoRoll: () => void;
  onAutoMove: () => void;
  onRecoverStuckTurn: () => void;
  onRetryAction?: () => void;
}

export const TurnDiceHud: React.FC<TurnDiceHudProps> = ({
  room,
  currentTurnColor,
  currentTurnName,
  currentTurnAvatar,
  displayDiceValue,
  isMyTurn,
  isHost,
  myColor,
  isAnimatingMove,
  isTurnSubmitting,
  isRollingAnim,
  legalTokenCount,
  soundEnabled,
  syncWarning,
  actionError,
  onToggleSound,
  onHumanRoll,
  onAutoRoll,
  onAutoMove,
  onRecoverStuckTurn,
  onRetryAction,
}) => {
  const [secondsLeft, setSecondsLeft] = useState<number>(25);
  const [showSyncingLabel, setShowSyncingLabel] = useState<boolean>(false);
  const timeoutAttemptRef = useRef<{ key: string; at: number }>({
    key: '',
    at: 0,
  });
  const turnObservedPerfRef = useRef<{ key: string; perfAt: number }>({
    key: '',
    perfAt: 0,
  });

  useEffect(() => {
    if (!isTurnSubmitting) {
      setShowSyncingLabel(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setShowSyncingLabel(true);
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [isTurnSubmitting]);

  // Turn countdown + server-offset-aligned timeout & deadlock recovery
  useEffect(() => {
    if (room.roundState !== 'active' || room.status !== 'open') {
      return;
    }

    const turnKey = `${room.roundNumber}-${room.turnColor}-${room.turnDeadlineMs}-${room.awaitingMove}`;
    if (turnObservedPerfRef.current.key !== turnKey) {
      turnObservedPerfRef.current = {
        key: turnKey,
        perfAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      };
    }

    const updatedAtMs = room.updatedAt?.toMillis?.();
    const effectiveDeadlineMs =
      typeof updatedAtMs === 'number' && Number.isFinite(updatedAtMs)
        ? updatedAtMs + TURN_DURATION_MS
        : room.turnDeadlineMs;

    const tick = () => {
      const estimatedServerNow = getEstimatedServerNowMs();
      const remaining = Math.max(
        0,
        Math.ceil((effectiveDeadlineMs - estimatedServerNow) / 1000)
      );
      setSecondsLeft((prev) => (prev === remaining ? prev : remaining));

      if (isRollingAnim || isAnimatingMove || isTurnSubmitting) return;

      const perfNow =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      const observedElapsedMs = perfNow - turnObservedPerfRef.current.perfAt;
      const nowMs = Date.now();

      // Immediate deadlock recovery if awaitingMove is true with 0 legal moves
      if (room.awaitingMove && legalTokenCount === 0 && observedElapsedMs >= 800) {
        const recoverKey = `recover-${turnKey}`;
        if (
          timeoutAttemptRef.current.key !== recoverKey ||
          nowMs - timeoutAttemptRef.current.at >= 4000
        ) {
          timeoutAttemptRef.current = { key: recoverKey, at: nowMs };
          onRecoverStuckTurn();
        }
        return;
      }

      if (
        timeoutAttemptRef.current.key === turnKey &&
        nowMs - timeoutAttemptRef.current.at < 4500
      ) {
        return;
      }

      // Guard against uncalibrated device clocks hijacking a turn right after page load
      const canTriggerExpiry =
        isServerClockCalibrated() || observedElapsedMs >= TURN_DURATION_MS;
      if (!canTriggerExpiry) return;

      const expiredForOwner = isMyTurn && estimatedServerNow >= effectiveDeadlineMs;
      const expiredForHostFallback =
        !isMyTurn && isHost && estimatedServerNow >= effectiveDeadlineMs + 1400;
      const expiredForAnyMemberFallback =
        !isMyTurn &&
        !isHost &&
        myColor !== null &&
        estimatedServerNow >= effectiveDeadlineMs + 3000;

      if (
        expiredForOwner ||
        expiredForHostFallback ||
        expiredForAnyMemberFallback
      ) {
        timeoutAttemptRef.current = { key: turnKey, at: nowMs };
        if (room.awaitingMove) {
          onAutoMove();
        } else {
          onAutoRoll();
        }
      }
    };

    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [
    room.roundState,
    room.status,
    room.roundNumber,
    room.turnColor,
    room.turnDeadlineMs,
    room.awaitingMove,
    room.updatedAt,
    isMyTurn,
    isHost,
    myColor,
    isRollingAnim,
    isAnimatingMove,
    isTurnSubmitting,
    legalTokenCount,
    onAutoMove,
    onAutoRoll,
    onRecoverStuckTurn,
  ]);

  const shownDiceValue = displayDiceValue ?? room.diceValue;
  const currentTurnTheme = COLOR_THEMES[currentTurnColor];
  const timerPct = Math.min(100, Math.max(0, (secondsLeft / 25) * 100));
  const canTapDice =
    isMyTurn &&
    !room.awaitingMove &&
    !isRollingAnim &&
    !isAnimatingMove &&
    !isTurnSubmitting;

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2 select-none touch-manipulation">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative shrink-0">
            {currentTurnAvatar ? (
              <img
                src={currentTurnAvatar}
                alt={currentTurnName}
                className="w-9 h-9 rounded-full object-cover border-2 border-white dark:border-slate-800 shadow-xs"
              />
            ) : (
              <div
                className={`w-9 h-9 rounded-full ${currentTurnTheme.bg} text-white text-xs font-bold flex items-center justify-center border-2 border-white dark:border-slate-800 shadow-xs`}
              >
                {(currentTurnName[0] || 'P').toUpperCase()}
              </div>
            )}
            <span
              aria-hidden="true"
              className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full ${currentTurnTheme.bg} ring-2 ring-white dark:ring-slate-900`}
            />
          </div>
          <div className="min-w-0 leading-tight">
            <div className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate">
              {currentTurnName}{' '}
              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                ({COLOR_LABELS[currentTurnColor]})
              </span>
            </div>
            <div className="text-[10px] leading-tight text-slate-500 dark:text-slate-400 truncate">
              {isRollingAnim
                ? 'Rolling...'
                : isAnimatingMove
                ? 'Moving...'
                : showSyncingLabel
                ? 'Syncing...'
                : !isMyTurn
                ? 'Waiting...'
                : room.awaitingMove
                ? 'Tap a coin'
                : 'Tap dice to roll'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleSound}
            aria-label="Toggle sound"
            className="w-7 h-7 flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 active:scale-90 transition-all cursor-pointer"
          >
            {soundEnabled ? (
              <Volume2 className="w-3.5 h-3.5" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
          </button>

          <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
            <svg
              viewBox="0 0 56 56"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 w-full h-full"
            >
              <rect
                x="2.5"
                y="2.5"
                width="51"
                height="51"
                rx="11"
                ry="11"
                fill="none"
                className="stroke-slate-200 dark:stroke-slate-700"
                strokeWidth="4"
              />
              <rect
                x="2.5"
                y="2.5"
                width="51"
                height="51"
                rx="11"
                ry="11"
                fill="none"
                pathLength={100}
                strokeDasharray={100}
                strokeDashoffset={100 - timerPct}
                stroke={secondsLeft <= 6 ? '#f43f5e' : currentTurnTheme.hex}
                strokeWidth="4"
                strokeLinecap="round"
                style={{
                  transformOrigin: 'center',
                  transform: 'rotate(-90deg)',
                }}
                className="transition-[stroke-dashoffset,stroke] duration-300 ease-linear"
              />
            </svg>

            <button
              type="button"
              disabled={!canTapDice}
              onClick={onHumanRoll}
              aria-label="Roll dice"
              title={
                isMyTurn && !room.awaitingMove
                  ? 'Tap dice to roll'
                  : `Rolled ${shownDiceValue}`
              }
              className={`relative w-10 h-10 rounded-[9px] bg-gradient-to-b from-white to-slate-100 dark:from-slate-700 dark:to-slate-800 border border-slate-200/90 dark:border-slate-600/80 flex items-center justify-center shadow-[inset_0_-2px_0_rgba(15,23,42,0.12),0_1px_2px_rgba(15,23,42,0.08)] transition-transform duration-150 ${
                canTapDice
                  ? 'cursor-pointer animate-ludo-dice-ready hover:scale-105 active:scale-90 active:translate-y-[1px]'
                  : 'cursor-default'
              } ${isRollingAnim ? 'animate-ludo-dice-roll shadow-md' : ''}`}
            >
              <svg viewBox="0 0 100 100" className="w-8 h-8">
                {(DIE_PIPS[shownDiceValue] ?? DIE_PIPS[1]).map(([cx, cy], idx) => (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r="10.5"
                    fill={currentTurnTheme.hex}
                  />
                ))}
              </svg>
            </button>
          </div>
        </div>
      </div>

      {syncWarning && (
        <p className="mt-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
          {syncWarning}
        </p>
      )}
      {actionError && (
        <div className="mt-1 flex items-center justify-between gap-2">
          <p className="text-[10px] font-medium text-rose-600 dark:text-rose-400 leading-snug">
            {actionError}
          </p>
          {onRetryAction && !isTurnSubmitting && (
            <button
              type="button"
              onClick={onRetryAction}
              className="px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-700 active:scale-95 text-white text-[10px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </section>
  );
};
