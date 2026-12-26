let serverClockOffsetMs = 0;
let serverClockCalibrated = false;

export function calibrateServerClockOffset(
  serverTimeMs: number,
  localReferenceMs = Date.now()
) {
  if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) return;
  const nextOffset = serverTimeMs - localReferenceMs;
  if (!serverClockCalibrated) {
    serverClockOffsetMs = nextOffset;
    serverClockCalibrated = true;
    return;
  }
  // Smooth small jitter, snap on noticeable device clock drift
  if (Math.abs(nextOffset - serverClockOffsetMs) > 2500) {
    serverClockOffsetMs = nextOffset;
  } else {
    serverClockOffsetMs = serverClockOffsetMs * 0.6 + nextOffset * 0.4;
  }
}

export function getEstimatedServerNowMs(localNowMs = Date.now()): number {
  return localNowMs + serverClockOffsetMs;
}

export function isServerClockCalibrated(): boolean {
  return serverClockCalibrated;
}

export function getServerClockOffsetMs(): number {
  return serverClockOffsetMs;
}

export function resetServerClockForTests() {
  serverClockOffsetMs = 0;
  serverClockCalibrated = false;
}
