import { useCallback, useEffect, useRef, useState } from 'react';
import { LudoRoomDoc, PlayerColor, RoomMember } from '../types';
import {
  COLOR_LABELS,
  computeProgressPath,
  getTokenBoardPosition,
  PLAYER_ORDER,
} from '../utils/ludoEngine';
import {
  playCaptureSound,
  playCoinHomeSound,
  playDiceSound,
  playMoveSound,
  playWinSound,
  triggerHaptic,
} from '../utils/soundFx';

const STEP_HOP_MS = 135;

export function cloneTokens(
  tokens: Record<PlayerColor, number[]>
): Record<PlayerColor, number[]> {
  return {
    red: [...(tokens.red ?? [-1, -1, -1, -1])],
    green: [...(tokens.green ?? [-1, -1, -1, -1])],
    yellow: [...(tokens.yellow ?? [-1, -1, -1, -1])],
    blue: [...(tokens.blue ?? [-1, -1, -1, -1])],
  };
}

export interface SwordSlashState {
  id: string;
  topPct: number;
  leftPct: number;
}

export interface HomeCelebrationState {
  id: string;
  headline: string;
  subtitle: string;
  color: PlayerColor;
}

interface UseBoardAnimationParams {
  soundEnabledRef: React.MutableRefObject<boolean>;
  membersMapRef: React.MutableRefObject<Record<string, RoomMember>>;
  lastLocalRollAtRef: React.MutableRefObject<number>;
  diceLandingAtRef: React.MutableRefObject<number>;
  startDiceRollAnim: (durationMs?: number) => void;
}

export function useBoardAnimation({
  soundEnabledRef,
  membersMapRef,
  lastLocalRollAtRef,
  diceLandingAtRef,
  startDiceRollAnim,
}: UseBoardAnimationParams) {
  const [displayedTokens, setDisplayedTokens] = useState<Record<PlayerColor, number[]> | null>(null);
  const [hoppingToken, setHoppingToken] = useState<{ color: PlayerColor; id: number } | null>(null);
  const [isAnimatingMove, setIsAnimatingMove] = useState(false);
  const [swordSlash, setSwordSlash] = useState<SwordSlashState | null>(null);
  const [homeCelebration, setHomeCelebration] = useState<HomeCelebrationState | null>(null);

  const animTimerRef = useRef<number | null>(null);
  const animSafetyTimerRef = useRef<number | null>(null);
  const animSeqRef = useRef<number>(0);

  const clearStepAnimation = useCallback(() => {
    animSeqRef.current += 1;
    if (animTimerRef.current !== null) {
      window.clearTimeout(animTimerRef.current);
      animTimerRef.current = null;
    }
    if (animSafetyTimerRef.current !== null) {
      window.clearTimeout(animSafetyTimerRef.current);
      animSafetyTimerRef.current = null;
    }
  }, []);

  const resetBoardAnimation = useCallback(
    (tokens?: Record<PlayerColor, number[]> | null) => {
      clearStepAnimation();
      setIsAnimatingMove(false);
      setHoppingToken(null);
      setDisplayedTokens(tokens ? cloneTokens(tokens) : null);
    },
    [clearStepAnimation]
  );

  useEffect(() => clearStepAnimation, [clearStepAnimation]);

  useEffect(() => {
    if (!swordSlash) return;
    const timer = window.setTimeout(() => setSwordSlash(null), 2100);
    return () => window.clearTimeout(timer);
  }, [swordSlash]);

  useEffect(() => {
    if (!homeCelebration) return;
    const timer = window.setTimeout(() => setHomeCelebration(null), 2250);
    return () => window.clearTimeout(timer);
  }, [homeCelebration]);

  const animateSnapshotTransition = useCallback(
    (params: {
      data: LudoRoomDoc;
      prevTokens: Record<PlayerColor, number[]> | null;
      prevCaptures: Record<PlayerColor, number>;
      prevRoundState: string;
      prevRoundNumber: number;
      prevAwaitingMove: boolean;
      prevEvent: string;
    }) => {
      const {
        data,
        prevTokens,
        prevCaptures,
        prevRoundState,
        prevRoundNumber,
        prevAwaitingMove,
        prevEvent,
      } = params;

      const soundOn = soundEnabledRef.current;
      const isRecentLocalRoll = Date.now() - lastLocalRollAtRef.current < 1600;

      const isResetOrFirst =
        !prevTokens ||
        data.roundState === 'lobby' ||
        (prevRoundNumber !== 0 && prevRoundNumber !== data.roundNumber) ||
        (prevRoundState !== 'active' && data.roundState === 'active');

      if (isResetOrFirst) {
        resetBoardAnimation(data.tokens);
        return;
      }

      // Detect forward coin movement and any captured coins
      let moved: { color: PlayerColor; id: number; from: number; to: number } | null = null;
      let movedForwardCount = 0;
      let hadCapture = false;
      let capturedHit: SwordSlashState | null = null;

      for (const color of PLAYER_ORDER) {
        const oldArr = prevTokens[color] ?? [];
        const newArr = data.tokens[color] ?? [];
        for (let id = 0; id < 4; id++) {
          const from = oldArr[id] ?? -1;
          const to = newArr[id] ?? -1;
          if (from !== to) {
            if (to === -1 && from !== -1) {
              hadCapture = true;
              const hitPos = getTokenBoardPosition(color, id, from);
              capturedHit = {
                id: `${Date.now()}-${color}-${id}`,
                topPct: (hitPos.row / 15) * 100,
                leftPct: (hitPos.col / 15) * 100,
              };
            } else if (to !== -1) {
              movedForwardCount += 1;
              if (!moved) {
                moved = { color, id, from, to };
              }
            }
          }
        }
      }

      const tokensChanged = movedForwardCount > 0 || hadCapture;

      // If reconnecting after missing multiple turns, snap directly instead of animating stale steps
      if (moved && movedForwardCount === 1) {
        clearStepAnimation();
        const mySeq = animSeqRef.current;
        const hasCapturedBeforeMove = (prevCaptures[moved.color] ?? 0) >= 1;
        const steps = computeProgressPath(moved.from, moved.to, hasCapturedBeforeMove);

        if (steps.length > 0 && steps.length <= 7) {
          const working = cloneTokens(prevTokens);
          const finalTokens = cloneTokens(data.tokens);
          const reachedRoundOver =
            prevRoundState !== data.roundState && data.roundState === 'round_over';

          let hopStartDelayMs = 0;
          if (!isRecentLocalRoll && !prevAwaitingMove) {
            playDiceSound(soundOn);
            startDiceRollAnim(440);
            hopStartDelayMs = 440;
          } else if (isRecentLocalRoll && Date.now() < diceLandingAtRef.current) {
            hopStartDelayMs = Math.max(0, diceLandingAtRef.current - Date.now());
          }

          setIsAnimatingMove(true);
          setHoppingToken({ color: moved.color, id: moved.id });

          // Safety release so background-throttled timers can never lock UI/turns
          animSafetyTimerRef.current = window.setTimeout(() => {
            if (animSeqRef.current !== mySeq) return;
            resetBoardAnimation(finalTokens);
          }, hopStartDelayMs + steps.length * STEP_HOP_MS + 1400);

          const advanceStep = (idx: number) => {
            if (animSeqRef.current !== mySeq) return;
            working[moved!.color][moved!.id] = steps[idx];
            setDisplayedTokens(cloneTokens(working));
            playMoveSound(soundEnabledRef.current, idx);

            if (idx + 1 < steps.length) {
              animTimerRef.current = window.setTimeout(
                () => advanceStep(idx + 1),
                STEP_HOP_MS
              );
            } else {
              animTimerRef.current = window.setTimeout(() => {
                if (animSeqRef.current !== mySeq) return;
                if (animSafetyTimerRef.current !== null) {
                  window.clearTimeout(animSafetyTimerRef.current);
                  animSafetyTimerRef.current = null;
                }
                setDisplayedTokens(finalTokens);
                setHoppingToken(null);
                setIsAnimatingMove(false);
                animTimerRef.current = null;
                if (hadCapture) {
                  if (capturedHit) {
                    setSwordSlash(capturedHit);
                  }
                  playCaptureSound(soundEnabledRef.current);
                  triggerHaptic([24, 30, 42]);
                } else if (moved!.to === 56 && moved!.from !== 56 && !reachedRoundOver) {
                  const finishedCount = (finalTokens[moved!.color] ?? []).filter(
                    (p) => p === 56
                  ).length;
                  const headline =
                    finishedCount === 1
                      ? 'Good Job!'
                      : finishedCount === 2
                      ? 'Great Job!'
                      : finishedCount === 3
                      ? 'Awesome!'
                      : 'Finished!';
                  const moverName =
                    membersMapRef.current[data.seats[moved!.color] ?? '']?.displayName ||
                    COLOR_LABELS[moved!.color];
                  setHomeCelebration({
                    id: `${Date.now()}-${moved!.color}-${finishedCount}`,
                    headline,
                    subtitle: `${moverName} · ${finishedCount}/4 Home`,
                    color: moved!.color,
                  });
                  playCoinHomeSound(soundEnabledRef.current, finishedCount);
                  triggerHaptic([20, 35, 25, 35, 45]);
                }
                if (reachedRoundOver) {
                  playWinSound(soundEnabledRef.current);
                  triggerHaptic([25, 40, 25, 40, 60]);
                }
              }, hadCapture ? 110 : 65);
            }
          };

          if (hopStartDelayMs > 0) {
            animTimerRef.current = window.setTimeout(
              () => advanceStep(0),
              hopStartDelayMs
            );
          } else {
            advanceStep(0);
          }
        } else {
          resetBoardAnimation(data.tokens);
        }
        return;
      }

      // Preserve active hop animations across non-token metadata/server-ack snapshots
      if (tokensChanged) {
        resetBoardAnimation(data.tokens);
      }

      if (prevRoundState && prevRoundState !== data.roundState) {
        if (data.roundState === 'round_over') {
          playWinSound(soundOn);
        }
      } else if (prevEvent && prevEvent !== data.lastEvent) {
        const ev = data.lastEvent.toLowerCase();
        if (ev.includes('rolled') && !isRecentLocalRoll) {
          playDiceSound(soundOn);
          startDiceRollAnim(460);
        }
      }
    },
    [
      clearStepAnimation,
      resetBoardAnimation,
      soundEnabledRef,
      membersMapRef,
      lastLocalRollAtRef,
      diceLandingAtRef,
      startDiceRollAnim,
    ]
  );

  return {
    displayedTokens,
    hoppingToken,
    isAnimatingMove,
    swordSlash,
    homeCelebration,
    clearStepAnimation,
    resetBoardAnimation,
    animateSnapshotTransition,
  };
}
