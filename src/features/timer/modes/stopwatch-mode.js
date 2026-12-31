export function createStopwatchState(completedFocusSessions = 0) {
  return {
    mode: 'stopwatch',
    status: 'idle',
    phase: null,
    durationMs: null,
    remainingMs: null,
    elapsedMs: 0,
    completedFocusSessions,
    nextPhase: null,
    sessionId: null,
    sessionStartedAtWallMs: null,
    laps: [],
  }
}

export function createLap(elapsedMs, previousLapElapsedMs, wallTimeMs, index) {
  return {
    index,
    elapsedMs,
    splitMs: elapsedMs - previousLapElapsedMs,
    recordedAtWallMs: wallTimeMs,
  }
}
