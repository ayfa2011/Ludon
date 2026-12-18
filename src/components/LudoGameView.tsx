import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Crown,
  Dices,
  Lock,
  Play,
  RotateCcw,
  Unlock,
  User,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { PlayerColor } from '../types';
import {
  COLOR_LABELS,
  COLOR_THEMES,
  getLegalTokenIds,
  getNextActiveColor,
  getTokenBoardPosition,
  pickBestMoveTokenId,
  PLAYER_ORDER,
  resolveLudoMove,
} from '../utils/ludoEngine';
import {
  playCaptureSound,
  playDiceSound,
  playMoveSound,
  playWinSound,
} from '../utils/soundFx';
import { WinnerFireworks } from './WinnerFireworks';

interface LudoGameViewProps {
  soundEnabled: boolean;
  onToggleSound: () => void;
}

type OfflineSeatMode = 'human' | 'bot' | 'off';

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

function initialTokens(): Record<PlayerColor, number[]> {
  return {
    red: [-1, -1, -1, -1],
    green: [-1, -1, -1, -1],
    yellow: [-1, -1, -1, -1],
    blue: [-1, -1, -1, -1],
  };
}

export const LudoGameView: React.FC<LudoGameViewProps> = ({
  soundEnabled,
  onToggleSound,
}) => {
  const [phase, setPhase] = useState<'SETUP' | 'PLAYING' | 'GAME_OVER'>('SETUP');
  const [seatModes, setSeatModes] = useState<Record<PlayerColor, OfflineSeatMode>>({
    red: 'human',
    green: 'off',
    yellow: 'bot',
    blue: 'off',
  });

  const [tokens, setTokens] = useState<Record<PlayerColor, number[]>>(initialTokens);
  const [captures, setCaptures] = useState<Record<PlayerColor, number>>({
    red: 0,
    green: 0,
    yellow: 0,
    blue: 0,
  });
  const [placements, setPlacements] = useState<PlayerColor[]>([]);
  const [turnColor, setTurnColor] = useState<PlayerColor>('red');
  const [diceValue, setDiceValue] = useState<number>(6);
  const [awaitingMove, setAwaitingMove] = useState(false);
  const [isRollingAnim, setIsRollingAnim] = useState(false);
  const [consecutiveSixes, setConsecutiveSixes] = useState(0);
  const [statusMessage, setStatusMessage] = useState('Roll dice to begin!');

  const activeSeatColors = useMemo(
    () => PLAYER_ORDER.filter((c) => seatModes[c] !== 'off'),
    [seatModes]
  );

  const seatsMap = useMemo<Record<PlayerColor, string | null>>(
    () => ({
      red: seatModes.red !== 'off' ? 'red' : null,
      green: seatModes.green !== 'off' ? 'green' : null,
      yellow: seatModes.yellow !== 'off' ? 'yellow' : null,
      blue: seatModes.blue !== 'off' ? 'blue' : null,
    }),
    [seatModes]
  );

  const currentSeatMode = seatModes[turnColor];

  const legalTokenIds = useMemo(() => {
    if (!awaitingMove || phase !== 'PLAYING') return [];
    return getLegalTokenIds(tokens, turnColor, diceValue, captures[turnColor] ?? 0);
  }, [awaitingMove, phase, tokens, turnColor, diceValue, captures]);

  const executeTokenMove = useCallback(
    (tokenId: number) => {
      if (!awaitingMove || phase !== 'PLAYING') return;
      const label =
        seatModes[turnColor] === 'bot'
          ? `${COLOR_LABELS[turnColor]} Bot`
          : COLOR_LABELS[turnColor];

      const resolution = resolveLudoMove({
        tokens,
        captures,
        placements,
        seats: seatsMap,
        color: turnColor,
        tokenId,
        dice: diceValue,
        consecutiveSixes,
        playerName: label,
      });
      if (!resolution) return;

      setTokens(resolution.nextTokens);
      setCaptures(resolution.nextCaptures);
      setPlacements(resolution.nextPlacements);
      setTurnColor(resolution.nextTurnColor);
      setAwaitingMove(false);
      setConsecutiveSixes(resolution.nextConsecutiveSixes);
      setStatusMessage(resolution.eventText);

      if (resolution.nextRoundState === 'round_over') {
        playWinSound(soundEnabled);
        setPhase('GAME_OVER');
      } else if (resolution.capturedOpponent) {
        playCaptureSound(soundEnabled);
      } else {
        playMoveSound(soundEnabled);
      }
    },
    [
      awaitingMove,
      phase,
      seatModes,
      turnColor,
      tokens,
      captures,
      placements,
      seatsMap,
      diceValue,
      consecutiveSixes,
      soundEnabled,
    ]
  );

  const handleRollDice = useCallback(() => {
    if (phase !== 'PLAYING' || awaitingMove || isRollingAnim) return;
    playDiceSound(soundEnabled);
    setIsRollingAnim(true);

    window.setTimeout(() => {
      const rolled = Math.floor(Math.random() * 6) + 1;
      setDiceValue(rolled);
      setIsRollingAnim(false);

      const nextSixes = rolled === 6 ? consecutiveSixes + 1 : 0;
      const label =
        seatModes[turnColor] === 'bot'
          ? `${COLOR_LABELS[turnColor]} Bot`
          : COLOR_LABELS[turnColor];

      if (nextSixes >= 3) {
        setStatusMessage(`${label} rolled three 6s — turn forfeited!`);
        setConsecutiveSixes(0);
        setAwaitingMove(false);
        setTurnColor(getNextActiveColor(seatsMap, placements, turnColor));
        return;
      }

      const legal = getLegalTokenIds(
        tokens,
        turnColor,
        rolled,
        captures[turnColor] ?? 0
      );

      if (legal.length === 0) {
        setStatusMessage(`${label} rolled ${rolled} — no legal moves.`);
        setConsecutiveSixes(0);
        setAwaitingMove(false);
        setTurnColor(getNextActiveColor(seatsMap, placements, turnColor));
        return;
      }

      setConsecutiveSixes(nextSixes);
      setAwaitingMove(true);
      setStatusMessage(
        seatModes[turnColor] === 'bot'
          ? `${label} rolled ${rolled}...`
          : `${label} rolled ${rolled} — select a glowing coin`
      );
    }, 220);
  }, [
    phase,
    awaitingMove,
    isRollingAnim,
    soundEnabled,
    consecutiveSixes,
    seatModes,
    turnColor,
    seatsMap,
    placements,
    tokens,
    captures,
  ]);

  // Bot turn driver
  useEffect(() => {
    if (phase !== 'PLAYING' || currentSeatMode !== 'bot') return;

    if (!awaitingMove && !isRollingAnim) {
      const t = window.setTimeout(handleRollDice, 450);
      return () => window.clearTimeout(t);
    }
    if (awaitingMove) {
      const t = window.setTimeout(() => {
        const chosen = pickBestMoveTokenId(tokens, turnColor, diceValue, captures);
        if (chosen !== null) executeTokenMove(chosen);
      }, 420);
      return () => window.clearTimeout(t);
    }
  }, [
    phase,
    currentSeatMode,
    awaitingMove,
    isRollingAnim,
    tokens,
    turnColor,
    diceValue,
    captures,
    handleRollDice,
    executeTokenMove,
  ]);

  // Spacebar shortcut for Human roll
  useEffect(() => {
    if (phase !== 'PLAYING' || currentSeatMode !== 'human') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !awaitingMove && !isRollingAnim) {
        e.preventDefault();
        handleRollDice();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, currentSeatMode, awaitingMove, isRollingAnim, handleRollDice]);

  const applyPreset = (count: 2 | 4) => {
    if (count === 2) {
      setSeatModes({ red: 'human', green: 'off', yellow: 'bot', blue: 'off' });
    } else {
      setSeatModes({ red: 'human', green: 'bot', yellow: 'bot', blue: 'bot' });
    }
  };

  const toggleSeat = (color: PlayerColor, next: OfflineSeatMode) => {
    const candidate = { ...seatModes, [color]: next };
    const count = PLAYER_ORDER.filter((c) => candidate[c] !== 'off').length;
    if (count < 2) return;
    setSeatModes(candidate);
  };

  const startNewMatch = () => {
    const first = activeSeatColors[0] ?? 'red';
    setTokens(initialTokens());
    setCaptures({ red: 0, green: 0, yellow: 0, blue: 0 });
    setPlacements([]);
    setTurnColor(first);
    setDiceValue(6);
    setAwaitingMove(false);
    setIsRollingAnim(false);
    setConsecutiveSixes(0);
    setStatusMessage(`${COLOR_LABELS[first]}'s turn — roll the dice!`);
    setPhase('PLAYING');
  };

  const positionedTokens = useMemo(() => {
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
      tokens[color].forEach((progress, id) => {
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
      const idx = group.findIndex((g) => g.color === tk.color && g.id === tk.id);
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
  }, [activeSeatColors, tokens]);

  if (phase === 'SETUP') {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7 space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                Offline Practice Match
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                Play offline against Bots or Pass &amp; Play on one device using the exact Home Gate rules.
              </p>
            </div>
            <button
              type="button"
              onClick={onToggleSound}
              aria-label="Toggle sound"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => applyPreset(2)}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              2 Players (Opposite Corners)
            </button>
            <button
              type="button"
              onClick={() => applyPreset(4)}
              className="min-h-[40px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              4 Players (vs 3 Bots)
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {PLAYER_ORDER.map((color) => {
              const theme = COLOR_THEMES[color];
              const seat = seatModes[color];
              return (
                <div
                  key={color}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col gap-3"
                >
                  <div className="flex items-center gap-2.5">
                    <span className={`w-4 h-4 rounded-full ${theme.bg} shrink-0`} />
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {COLOR_LABELS[color]}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
                    {(['human', 'bot', 'off'] as OfflineSeatMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => toggleSeat(color, mode)}
                        className={`min-h-[38px] px-2 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                          seat === mode
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            onClick={startNewMatch}
            className="min-h-[48px] px-6 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 text-white text-sm font-semibold inline-flex items-center gap-2 active:scale-[0.98] transition-all whitespace-nowrap"
          >
            <Play className="w-4 h-4" />
            <span>Start Offline Game</span>
          </button>
        </section>

        <section className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="w-full max-w-[260px] mx-auto aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-white">
            <img
              src="/assets/aistudio/image_ba7d70ac.png"
              alt="Ludo Board"
              className="w-full h-full object-contain block"
            />
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            🔒 Home Gate active: Capture at least 1 opponent token before entering your colored Home lane. Works 100% offline inside the installed PWA.
          </p>
        </section>
      </div>
    );
  }

  const currentTheme = COLOR_THEMES[turnColor];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <WinnerFireworks active={phase === 'GAME_OVER'} />

      <div className="lg:col-span-7 flex justify-center">
        <div className="relative w-full max-w-[600px] aspect-square rounded-2xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-white shadow-sm select-none">
          <img
            src="/assets/aistudio/image_ba7d70ac.png"
            alt="Ludo 15x15 Board"
            draggable={false}
            className="w-full h-full object-contain block pointer-events-none"
          />

          <div className="absolute inset-[1.96%]">
            {positionedTokens.map((tk) => {
              const isMovable =
                awaitingMove &&
                currentSeatMode === 'human' &&
                tk.color === turnColor &&
                legalTokenIds.includes(tk.id);
              const theme = COLOR_THEMES[tk.color];

              return (
                <button
                  key={`${tk.color}-${tk.id}`}
                  type="button"
                  disabled={!isMovable}
                  onClick={() => isMovable && executeTokenMove(tk.id)}
                  aria-label={`${COLOR_LABELS[tk.color]} token ${tk.id + 1}`}
                  style={{ top: `${tk.topPct}%`, left: `${tk.leftPct}%` }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md transition-all duration-200 flex items-center justify-center ${
                    theme.bg
                  } ${tk.compact ? 'w-[4.5%] h-[4.5%]' : 'w-[5.6%] h-[5.6%]'} ${
                    isMovable
                      ? 'z-30 scale-125 ring-4 ring-slate-900/75 dark:ring-white cursor-pointer animate-bounce'
                      : tk.color === turnColor
                      ? 'z-20'
                      : 'z-10'
                  }`}
                >
                  <span className="w-[42%] h-[42%] rounded-full bg-white/90" />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="lg:col-span-5 space-y-4">
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className={`w-4 h-4 rounded-full ${currentTheme.bg} shrink-0`} />
              <div className="min-w-0">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Offline Turn
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-white truncate">
                  {COLOR_LABELS[turnColor]}{' '}
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    ({currentSeatMode === 'bot' ? 'Bot' : 'Human'})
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
                onClick={() => setPhase('SETUP')}
                className="min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Setup</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div
              className={`w-16 h-16 rounded-2xl border-2 border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 transition-transform duration-150 ${
                isRollingAnim ? 'scale-110 rotate-12' : ''
              }`}
            >
              <svg viewBox="0 0 100 100" className="w-12 h-12">
                {(DIE_PIPS[diceValue] ?? DIE_PIPS[1]).map(([cx, cy], idx) => (
                  <circle key={idx} cx={cx} cy={cy} r="9" fill={currentTheme.hex} />
                ))}
              </svg>
            </div>

            <div className="flex-1 min-w-0 space-y-1.5">
              <button
                type="button"
                disabled={currentSeatMode === 'bot' || awaitingMove || isRollingAnim}
                onClick={handleRollDice}
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-emerald-600 hover:bg-slate-800 dark:hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-all whitespace-nowrap"
              >
                <Dices className="w-4 h-4 shrink-0" />
                <span>Roll Dice</span>
              </button>
              <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                {statusMessage}
              </p>
            </div>
          </div>
        </section>

        <section className="grid grid-cols-2 gap-3">
          {activeSeatColors.map((color) => {
            const theme = COLOR_THEMES[color];
            const finishedCount = tokens[color].filter((p) => p === 56).length;
            const isGateOpen = (captures[color] ?? 0) >= 1;
            const isTurn = color === turnColor && phase === 'PLAYING';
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
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-3 h-3 rounded-full ${theme.bg} shrink-0`} />
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {COLOR_LABELS[color]}
                    </span>
                  </div>
                  {seatModes[color] === 'bot' ? (
                    <Bot className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  ) : (
                    <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 font-mono-tabular">
                  <span>Home: {finishedCount}/4</span>
                  <span
                    className={`inline-flex items-center gap-1 font-sans font-semibold ${
                      isGateOpen
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {isGateOpen ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                    <span>{isGateOpen ? 'Open' : 'Locked'}</span>
                  </span>
                </div>
              </div>
            );
          })}
        </section>
      </div>

      {phase === 'GAME_OVER' && placements.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 text-center shadow-2xl space-y-4">
            <div
              className={`w-14 h-14 mx-auto rounded-2xl ${
                COLOR_THEMES[placements[0]].bg
              } text-white flex items-center justify-center`}
            >
              <Crown className="w-7 h-7" />
            </div>
            <div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Match Complete
              </div>
              <h2 className="mt-1 text-xl font-bold text-slate-900 dark:text-white">
                {COLOR_LABELS[placements[0]]} Wins!
              </h2>
            </div>
            <div className="space-y-1.5 text-left">
              {placements.map((c, idx) => (
                <div
                  key={c}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-xs font-semibold"
                >
                  <span>
                    #{idx + 1} · {COLOR_LABELS[c]}
                  </span>
                  <span className="font-mono-tabular">{captures[c] ?? 0} captures</span>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={startNewMatch}
                className="flex-1 min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 dark:bg-emerald-600 text-white text-sm font-semibold whitespace-nowrap"
              >
                Play Again
              </button>
              <button
                type="button"
                onClick={() => setPhase('SETUP')}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Setup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
