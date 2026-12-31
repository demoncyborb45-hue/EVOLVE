export function createCountdownState(durationMs) {
  return {
    mode: 'countdown',
    status: 'idle',
    phase: null,
    durationMs,
    remainingMs: durationMs,
    elapsedMs: 0,
    completedFocusSessions: 0,
    nextPhase: null,
    sessionId: null,
    sessionStartedAtWallMs: null,
    laps: [],
  }
}
