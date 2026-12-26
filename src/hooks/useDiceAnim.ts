import { useCallback, useEffect, useRef, useState } from 'react';

export function useDiceAnim() {
  const [isRollingAnim, setIsRollingAnim] = useState(false);
  const [localDiceValue, setLocalDiceValue] = useState<number | null>(null);
  const diceEndTimerRef = useRef<number | null>(null);
  const lastLocalRollAtRef = useRef<number>(0);
  const diceLandingAtRef = useRef<number>(0);

  const clearDiceTimer = useCallback(() => {
    if (diceEndTimerRef.current !== null) {
      window.clearTimeout(diceEndTimerRef.current);
      diceEndTimerRef.current = null;
    }
  }, []);

  const resetDiceAnim = useCallback(() => {
    clearDiceTimer();
    setIsRollingAnim(false);
    setLocalDiceValue(null);
  }, [clearDiceTimer]);

  const stopDiceAnim = useCallback(() => {
    clearDiceTimer();
    setIsRollingAnim(false);
  }, [clearDiceTimer]);

  const startDiceRollAnim = useCallback(
    (durationMs = 660) => {
      clearDiceTimer();
      setIsRollingAnim(true);
      diceEndTimerRef.current = window.setTimeout(() => {
        diceEndTimerRef.current = null;
        setIsRollingAnim(false);
      }, durationMs);
    },
    [clearDiceTimer]
  );

  const beginLocalRoll = useCallback(
    (rolled: number, durationMs = 460) => {
      const now = Date.now();
      lastLocalRollAtRef.current = now;
      diceLandingAtRef.current = now + durationMs;
      setLocalDiceValue(rolled);
      startDiceRollAnim(durationMs);
    },
    [startDiceRollAnim]
  );

  useEffect(() => clearDiceTimer, [clearDiceTimer]);

  return {
    isRollingAnim,
    localDiceValue,
    setLocalDiceValue,
    lastLocalRollAtRef,
    diceLandingAtRef,
    startDiceRollAnim,
    stopDiceAnim,
    resetDiceAnim,
    beginLocalRoll,
  };
}
