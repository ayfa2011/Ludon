import React, { useEffect, useRef } from 'react';
import { playFireworkSound } from '../utils/soundFx';

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  alpha: number;
  size: number;
  decay: number;
  gravity: number;
}

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetY: number;
  color: string;
  exploded: boolean;
}

interface Balloon {
  x: number;
  y: number;
  vy: number;
  swayPhase: number;
  swaySpeed: number;
  swayAmp: number;
  radius: number;
  color: string;
}

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  color: string;
  angle: number;
  spin: number;
}

const FIREWORK_PALETTE = [
  '#f43f5e',
  '#22c55e',
  '#facc15',
  '#38bdf8',
  '#a855f7',
  '#fb923c',
  '#ffffff',
];

const BALLOON_PALETTE = [
  '#ef4444',
  '#10b981',
  '#f59e0b',
  '#0ea5e9',
  '#ec4899',
  '#8b5cf6',
];

export const WinnerFireworks: React.FC<{
  active: boolean;
  soundEnabled?: boolean;
}> = ({ active, soundEnabled = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const soundEnabledRef = useRef<boolean>(soundEnabled);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    if (!active || document.hidden) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);

    let particles: SparkParticle[] = [];
    let rockets: Rocket[] = [];
    let balloons: Balloon[] = [];
    let confetti: ConfettiPiece[] = [];
    let rafId = 0;
    let soundBurstsPlayed = 0;
    let spawningActive = true;
    let stopped = false;
    const MAX_SOUND_BURSTS = 4;
    const startedAt = Date.now();
    const SPAWN_DURATION_MS = 3800;
    const HARD_STOP_MS = 5800;

    const explodeAt = (cx: number, cy: number, mainColor: string, playAudio: boolean) => {
      const secondaryColor =
        FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)];
      const count = 44;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.14;
        const speed = 2.4 + Math.random() * 5.2;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          color: i % 3 === 0 ? secondaryColor : mainColor,
          alpha: 1,
          size: 2.4 + Math.random() * 2.4,
          decay: 0.968,
          gravity: 0.055,
        });
      }
      for (let i = 0; i < 16; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 0.8 + Math.random() * 2.2;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          color: '#fef08a',
          alpha: 1,
          size: 1.8 + Math.random() * 1.4,
          decay: 0.955,
          gravity: 0.03,
        });
      }
      if (playAudio && soundBurstsPlayed < MAX_SOUND_BURSTS) {
        soundBurstsPlayed += 1;
        playFireworkSound(soundEnabledRef.current, false);
      }
    };

    const launchRocket = () => {
      if (!spawningActive || document.hidden || rockets.length >= 6) return;
      const color =
        FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)];
      const edgeBias = Math.random() < 0.7;
      const startX = edgeBias
        ? Math.random() < 0.5
          ? canvas.width * (0.08 + Math.random() * 0.24)
          : canvas.width * (0.68 + Math.random() * 0.24)
        : canvas.width * (0.25 + Math.random() * 0.5);
      rockets.push({
        x: startX,
        y: canvas.height + 10,
        vx: (Math.random() - 0.5) * 1.8,
        vy: -(8.5 + Math.random() * 3.5),
        targetY: canvas.height * (0.1 + Math.random() * 0.28),
        color,
        exploded: false,
      });
    };

    const spawnBalloon = (fromBottom = true) => {
      if (!spawningActive || (fromBottom && document.hidden)) return;
      const color =
        BALLOON_PALETTE[Math.floor(Math.random() * BALLOON_PALETTE.length)];
      const radius = 16 + Math.random() * 10;
      balloons.push({
        x: canvas.width * (0.05 + Math.random() * 0.9),
        y: fromBottom
          ? canvas.height + radius * 2 + Math.random() * 60
          : canvas.height * (0.35 + Math.random() * 0.65),
        vy: -(1.25 + Math.random() * 1.15),
        swayPhase: Math.random() * Math.PI * 2,
        swaySpeed: 0.025 + Math.random() * 0.02,
        swayAmp: 0.45 + Math.random() * 0.5,
        radius,
        color,
      });
    };

    const spawnConfettiBatch = (count: number) => {
      if (!spawningActive || document.hidden) return;
      for (let i = 0; i < count; i++) {
        confetti.push({
          x: Math.random() * canvas.width,
          y: -15 - Math.random() * 120,
          vx: (Math.random() - 0.5) * 2.2,
          vy: 1.8 + Math.random() * 2.4,
          w: 6 + Math.random() * 5,
          h: 9 + Math.random() * 6,
          color:
            FIREWORK_PALETTE[Math.floor(Math.random() * FIREWORK_PALETTE.length)],
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 0.14,
        });
      }
    };

    // Grand opening salvo
    explodeAt(
      canvas.width * 0.22,
      canvas.height * 0.22,
      '#facc15',
      false
    );
    explodeAt(
      canvas.width * 0.78,
      canvas.height * 0.2,
      '#f43f5e',
      false
    );
    launchRocket();
    launchRocket();
    for (let i = 0; i < 12; i++) spawnBalloon(false);
    spawnConfettiBatch(45);

    const rocketInterval = window.setInterval(() => {
      launchRocket();
      if (Math.random() < 0.45) launchRocket();
    }, 850);

    const balloonInterval = window.setInterval(() => {
      if (balloons.length < 16) spawnBalloon(true);
    }, 700);

    const confettiInterval = window.setInterval(() => {
      if (confetti.length < 80) spawnConfettiBatch(16);
    }, 1100);

    const stopSpawnTimer = window.setTimeout(() => {
      spawningActive = false;
      window.clearInterval(rocketInterval);
      window.clearInterval(balloonInterval);
      window.clearInterval(confettiInterval);
    }, SPAWN_DURATION_MS);

    const stopEverything = () => {
      if (stopped) return;
      stopped = true;
      spawningActive = false;
      window.clearTimeout(stopSpawnTimer);
      window.clearInterval(rocketInterval);
      window.clearInterval(balloonInterval);
      window.clearInterval(confettiInterval);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      particles = [];
      rockets = [];
      balloons = [];
      confetti = [];
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopEverything();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const tick = () => {
      if (stopped || document.hidden) {
        stopEverything();
        return;
      }
      const elapsed = Date.now() - startedAt;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // 1. Confetti ribbons
      confetti = confetti.filter((c) => c.y < canvas.height + 24);
      for (const c of confetti) {
        c.x += c.vx + Math.sin(c.angle) * 0.35;
        c.y += c.vy;
        c.angle += c.spin;
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.angle);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = c.color;
        ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
        ctx.restore();
      }

      // 2. Floating party balloons with shine & wavy string
      balloons = balloons.filter((b) => b.y > -b.radius * 4);
      for (const b of balloons) {
        b.y += b.vy;
        b.swayPhase += b.swaySpeed;
        const bx = b.x + Math.sin(b.swayPhase) * 14 * b.swayAmp;
        const by = b.y;
        const rx = b.radius * 0.84;
        const ry = b.radius;

        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(bx, by + ry + 3);
        ctx.quadraticCurveTo(
          bx + Math.sin(b.swayPhase * 1.4) * 8,
          by + ry + 20,
          bx - Math.sin(b.swayPhase) * 5,
          by + ry + 38
        );
        ctx.stroke();

        ctx.globalAlpha = 0.9;
        ctx.fillStyle = b.color;
        ctx.beginPath();
        ctx.ellipse(bx, by, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(bx - 3, by + ry + 3);
        ctx.lineTo(bx + 3, by + ry + 3);
        ctx.lineTo(bx, by + ry - 1);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = 'rgba(255,255,255,0.45)';
        ctx.beginPath();
        ctx.ellipse(
          bx - rx * 0.34,
          by - ry * 0.32,
          rx * 0.22,
          ry * 0.36,
          -0.4,
          0,
          Math.PI * 2
        );
        ctx.fill();
        ctx.restore();
      }

      // 3. Rising firework rockets with sparkling exhaust trail
      rockets = rockets.filter((r) => !r.exploded);
      for (const r of rockets) {
        r.x += r.vx;
        r.y += r.vy;
        r.vy *= 0.988;

        particles.push({
          x: r.x + (Math.random() - 0.5) * 3,
          y: r.y + 8,
          vx: (Math.random() - 0.5) * 0.8,
          vy: 1.4 + Math.random() * 1.2,
          color: '#fde047',
          alpha: 0.95,
          size: 2.2,
          decay: 0.9,
          gravity: 0.04,
        });

        ctx.save();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(r.x, r.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = r.color;
        ctx.beginPath();
        ctx.arc(r.x, r.y + 3, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (r.y <= r.targetY || r.vy > -2.2) {
          r.exploded = true;
          explodeAt(r.x, r.y, r.color, true);
        }
      }

      // 4. Firework burst sparks
      particles = particles.filter((p) => p.alpha > 0.03);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += p.gravity;
        p.vx *= 0.985;
        p.alpha *= p.decay;
        ctx.globalAlpha = p.alpha;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      const isEmpty =
        !spawningActive &&
        particles.length === 0 &&
        rockets.length === 0 &&
        balloons.length === 0 &&
        confetti.length === 0;
      if (isEmpty || elapsed >= HARD_STOP_MS) {
        stopEverything();
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      stopEverything();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('resize', resize);
    };
  }, [active]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-[60] pointer-events-none"
    />
  );
};
