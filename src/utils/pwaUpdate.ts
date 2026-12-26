export interface PwaUpdateState {
  updateAvailable: boolean;
  isUpdating: boolean;
  error: string | null;
  isMatchActive: boolean;
}

type Listener = (state: PwaUpdateState) => void;

const RELOAD_GUARD_KEY = 'ludo_pwa_last_reload_at';
const MIN_RELOAD_INTERVAL_MS = 15_000;

let state: PwaUpdateState = {
  updateAvailable: false,
  isUpdating: false,
  error: null,
  isMatchActive: false,
};

let applyUpdateImpl: (() => Promise<void>) | null = null;
const listeners = new Set<Listener>();

function notify() {
  for (const l of listeners) {
    l(state);
  }
}

export function getPwaUpdateState(): PwaUpdateState {
  return state;
}

export function subscribePwaUpdate(listener: Listener): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function registerPwaUpdateExecutor(executor: (() => Promise<void>) | null) {
  applyUpdateImpl = executor;
}

export function markPwaUpdateAvailable() {
  state = {
    ...state,
    updateAvailable: true,
    error: null,
  };
  notify();
}

export function setPwaMatchActive(active: boolean) {
  if (state.isMatchActive === active) return;
  state = {
    ...state,
    isMatchActive: active,
  };
  notify();
}

export function dismissPwaUpdateError() {
  if (!state.error) return;
  state = { ...state, error: null };
  notify();
}

export function canTriggerReloadNow(nowMs = Date.now()): boolean {
  try {
    const raw = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    if (raw) {
      const prev = Number(raw);
      if (Number.isFinite(prev) && nowMs - prev < MIN_RELOAD_INTERVAL_MS) {
        return false;
      }
    }
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(nowMs));
    return true;
  } catch {
    return true;
  }
}

export async function applySafePwaUpdate(): Promise<{
  applied: boolean;
  reason?: string;
}> {
  if (!state.updateAvailable) {
    return { applied: false, reason: 'no_update' };
  }
  if (state.isMatchActive) {
    return { applied: false, reason: 'match_active' };
  }
  if (state.isUpdating) {
    return { applied: false, reason: 'already_updating' };
  }
  if (!applyUpdateImpl) {
    state = {
      ...state,
      error: 'Update handler is not ready. Refresh manually when convenient.',
    };
    notify();
    return { applied: false, reason: 'missing_executor' };
  }

  state = { ...state, isUpdating: true, error: null };
  notify();
  try {
    await applyUpdateImpl();
    state = { ...state, isUpdating: false, updateAvailable: false };
    notify();
    return { applied: true };
  } catch (err) {
    state = {
      ...state,
      isUpdating: false,
      error:
        err instanceof Error && err.message
          ? err.message
          : 'Could not apply update right now.',
    };
    notify();
    return { applied: false, reason: 'error' };
  }
}

export function resetPwaUpdateStateForTests() {
  state = {
    updateAvailable: false,
    isUpdating: false,
    error: null,
    isMatchActive: false,
  };
  applyUpdateImpl = null;
}
