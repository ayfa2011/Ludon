import React from 'react';
import { PlayerColor } from '../types';
import { YARD_SLOTS } from '../utils/ludoEngine';

interface LudoBoardSvgProps {
  /** Inverse rotation in degrees applied to upright elements like safe-square stars */
  uprightRotationDeg?: number;
  className?: string;
}

const BOARD_COLORS = {
  green: '#009A00',
  yellow: '#FFD200',
  blue: '#5CC2FA',
  red: '#F50000',
  starBg: '#DFDFDF',
  starFill: '#B2B2B2',
  line: '#1E1E1E',
} as const;

// 5-pointed star path centered at (0, 0) with outer radius 34 and inner radius 14
const STAR_POINTS = Array.from({ length: 10 }, (_, idx) => {
  const angleRad = ((-90 + idx * 36) * Math.PI) / 180;
  const radius = idx % 2 === 0 ? 34 : 14.5;
  const x = Math.cos(angleRad) * radius;
  const y = Math.sin(angleRad) * radius;
  return `${x.toFixed(2)},${y.toFixed(2)}`;
}).join(' ');

// Entry arrow centered at (0, 0), pointing RIGHT by default
const ARROW_PATH = 'M -30 -7.5 L 4 -7.5 L 4 -19.5 L 31 0 L 4 19.5 L 4 7.5 L -30 7.5 Z';

interface TrackCellSpec {
  key: string;
  row: number;
  col: number;
  fill: string;
}

function buildTrackCells(): TrackCellSpec[] {
  const cells: TrackCellSpec[] = [];

  // Top arm (rows 0..5, cols 6..8) — Yellow
  for (let row = 0; row < 6; row++) {
    for (let col = 6; col < 9; col++) {
      let fill = '#FFFFFF';
      if ((row === 1 && col === 8) || (col === 7 && row >= 1 && row <= 5)) {
        fill = BOARD_COLORS.yellow;
      } else if (row === 2 && col === 6) {
        fill = BOARD_COLORS.starBg;
      }
      cells.push({ key: `t-${row}-${col}`, row, col, fill });
    }
  }

  // Right arm (rows 6..8, cols 9..14) — Blue
  for (let row = 6; row < 9; row++) {
    for (let col = 9; col < 15; col++) {
      let fill = '#FFFFFF';
      if ((row === 8 && col === 13) || (row === 7 && col >= 9 && col <= 13)) {
        fill = BOARD_COLORS.blue;
      } else if (row === 6 && col === 12) {
        fill = BOARD_COLORS.starBg;
      }
      cells.push({ key: `r-${row}-${col}`, row, col, fill });
    }
  }

  // Bottom arm (rows 9..14, cols 6..8) — Red
  for (let row = 9; row < 15; row++) {
    for (let col = 6; col < 9; col++) {
      let fill = '#FFFFFF';
      if ((row === 13 && col === 6) || (col === 7 && row >= 9 && row <= 13)) {
        fill = BOARD_COLORS.red;
      } else if (row === 12 && col === 8) {
        fill = BOARD_COLORS.starBg;
      }
      cells.push({ key: `b-${row}-${col}`, row, col, fill });
    }
  }

  // Left arm (rows 6..8, cols 0..5) — Green
  for (let row = 6; row < 9; row++) {
    for (let col = 0; col < 6; col++) {
      let fill = '#FFFFFF';
      if ((row === 6 && col === 1) || (row === 7 && col >= 1 && col <= 5)) {
        fill = BOARD_COLORS.green;
      } else if (row === 8 && col === 2) {
        fill = BOARD_COLORS.starBg;
      }
      cells.push({ key: `l-${row}-${col}`, row, col, fill });
    }
  }

  return cells;
}

const TRACK_CELLS = buildTrackCells();

const YARD_BASES: {
  color: PlayerColor;
  x: number;
  y: number;
  fill: string;
}[] = [
  { color: 'green', x: 0, y: 0, fill: BOARD_COLORS.green },
  { color: 'yellow', x: 900, y: 0, fill: BOARD_COLORS.yellow },
  { color: 'red', x: 0, y: 900, fill: BOARD_COLORS.red },
  { color: 'blue', x: 900, y: 900, fill: BOARD_COLORS.blue },
];

const ENTRY_ARROWS: {
  key: string;
  cx: number;
  cy: number;
  deg: number;
  fill: string;
}[] = [
  { key: 'green', cx: 50, cy: 750, deg: 0, fill: BOARD_COLORS.green },
  { key: 'yellow', cx: 750, cy: 50, deg: 90, fill: BOARD_COLORS.yellow },
  { key: 'blue', cx: 1450, cy: 750, deg: 180, fill: BOARD_COLORS.blue },
  { key: 'red', cx: 750, cy: 1450, deg: -90, fill: BOARD_COLORS.red },
];

const STAR_POSITIONS: { key: string; cx: number; cy: number }[] = [
  { key: 'star-green-arm', cx: 250, cy: 850 }, // row 8, col 2
  { key: 'star-yellow-arm', cx: 650, cy: 250 }, // row 2, col 6
  { key: 'star-blue-arm', cx: 1250, cy: 650 }, // row 6, col 12
  { key: 'star-red-arm', cx: 850, cy: 1250 }, // row 12, col 8
];

export const LudoBoardSvg: React.FC<LudoBoardSvgProps> = React.memo(
  ({ uprightRotationDeg = 0, className = 'w-full h-full block' }) => {
    return (
      <svg
        viewBox="0 0 1500 1500"
        xmlns="http://www.w3.org/2000/svg"
        role="img"
        aria-label="Ludo 15 by 15 game board"
        className={className}
      >
        {/* Crisp white canvas */}
        <rect x="0" y="0" width="1500" height="1500" fill="#FFFFFF" />

        {/* 52 outer track cells + 4 colored home stretch lanes */}
        {TRACK_CELLS.map((cell) => (
          <rect
            key={cell.key}
            x={cell.col * 100}
            y={cell.row * 100}
            width="100"
            height="100"
            fill={cell.fill}
            stroke={BOARD_COLORS.line}
            strokeWidth="2.5"
          />
        ))}

        {/* Four 6x6 Corner Home Yards + White inner squares + 4 circular slots each */}
        {YARD_BASES.map((yard) => (
          <g key={yard.color}>
            <rect
              x={yard.x}
              y={yard.y}
              width="600"
              height="600"
              fill={yard.fill}
              stroke={BOARD_COLORS.line}
              strokeWidth="2.5"
            />
            <rect
              x={yard.x + 100}
              y={yard.y + 100}
              width="400"
              height="400"
              fill="#FFFFFF"
              stroke={BOARD_COLORS.line}
              strokeWidth="2.5"
            />
            {YARD_SLOTS[yard.color].map(([row, col], idx) => (
              <circle
                key={`${yard.color}-slot-${idx}`}
                cx={col * 100}
                cy={row * 100}
                r="52"
                fill={yard.fill}
                stroke={BOARD_COLORS.line}
                strokeWidth="2.5"
              />
            ))}
          </g>
        ))}

        {/* 4 Gray Safe Star Icons (counter-rotated so stars stay upright) */}
        {STAR_POSITIONS.map((star) => (
          <polygon
            key={star.key}
            points={STAR_POINTS}
            fill={BOARD_COLORS.starFill}
            stroke={BOARD_COLORS.line}
            strokeWidth="2.5"
            strokeLinejoin="round"
            transform={`translate(${star.cx} ${star.cy}) rotate(${uprightRotationDeg})`}
          />
        ))}

        {/* 4 Colored Home-Entry Arrows */}
        {ENTRY_ARROWS.map((arrow) => (
          <path
            key={arrow.key}
            d={ARROW_PATH}
            fill={arrow.fill}
            stroke={BOARD_COLORS.line}
            strokeWidth="2.5"
            strokeLinejoin="round"
            transform={`translate(${arrow.cx} ${arrow.cy}) rotate(${arrow.deg})`}
          />
        ))}

        {/* Center 3x3 Home Triangles meeting at (750, 750) */}
        <g stroke={BOARD_COLORS.line} strokeWidth="2.5" strokeLinejoin="round">
          <polygon points="600,600 900,600 750,750" fill={BOARD_COLORS.yellow} />
          <polygon points="900,600 900,900 750,750" fill={BOARD_COLORS.blue} />
          <polygon points="600,900 900,900 750,750" fill={BOARD_COLORS.red} />
          <polygon points="600,600 600,900 750,750" fill={BOARD_COLORS.green} />
        </g>

        {/* Outer board frame outline */}
        <rect
          x="1.5"
          y="1.5"
          width="1497"
          height="1497"
          fill="none"
          stroke={BOARD_COLORS.line}
          strokeWidth="3"
        />
      </svg>
    );
  }
);

LudoBoardSvg.displayName = 'LudoBoardSvg';
