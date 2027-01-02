export function getPomodoroDuration(phase, config) {
  if (phase === 'focus') {
    return config.focusDurationMs
  }

  if (phase === 'shortBreak') {
    return config.shortBreakDurationMs
  }

  if (phase === 'longBreak') {
    return config.longBreakDurationMs
  }

  throw new Error(`Unknown Pomodoro phase: ${phase}`)
}

export function getNextPomodoroPhase(phase, completedFocusSessions, sessionsUntilLongBreak) {
  if (phase === 'focus') {
    return completedFocusSessions % sessionsUntilLongBreak === 0 ? 'longBreak' : 'shortBreak'
  }

  return 'focus'
}

export function createPomodoroState(config, completedFocusSessions = 0) {
  return {
    mode: 'pomodoro',
    status: 'idle',
    phase: 'focus',
    durationMs: config.focusDurationMs,
    remainingMs: config.focusDurationMs,
    elapsedMs: 0,
    completedFocusSessions,
    nextPhase: null,
    sessionId: null,
    sessionStartedAtWallMs: null,
    laps: [],
  }
}
