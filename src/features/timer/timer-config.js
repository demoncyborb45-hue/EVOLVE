import { TimerConfigurationError } from './timer-errors.js'

export const TIMER_MODES = Object.freeze(['pomodoro', 'countdown', 'stopwatch'])
export const POMODORO_TRANSITION_MODES = Object.freeze(['automatic', 'manual'])
export const MIN_DURATION_MS = 1_000
export const MAX_DURATION_MS = 24 * 60 * 60 * 1_000

export const DEFAULT_TIMER_CONFIG = Object.freeze({
  initialMode: 'pomodoro',
  countdownDurationMs: 25 * 60 * 1_000,
  pomodoro: Object.freeze({
    focusDurationMs: 25 * 60 * 1_000,
    shortBreakDurationMs: 5 * 60 * 1_000,
    longBreakDurationMs: 15 * 60 * 1_000,
    sessionsUntilLongBreak: 4,
    transitionMode: 'manual',
  }),
})

function assertDuration(value, label) {
  if (!Number.isSafeInteger(value) || value < MIN_DURATION_MS || value > MAX_DURATION_MS) {
    throw new TimerConfigurationError(
      `${label} must be an integer between ${MIN_DURATION_MS} and ${MAX_DURATION_MS} milliseconds.`,
    )
  }
}

export function normalizeTimerConfig(config = {}) {
  const pomodoro = { ...DEFAULT_TIMER_CONFIG.pomodoro, ...config.pomodoro }
  const normalized = {
    initialMode: config.initialMode ?? DEFAULT_TIMER_CONFIG.initialMode,
    countdownDurationMs: config.countdownDurationMs ?? DEFAULT_TIMER_CONFIG.countdownDurationMs,
    pomodoro,
  }

  if (!TIMER_MODES.includes(normalized.initialMode)) {
    throw new TimerConfigurationError(`Unknown timer mode: ${normalized.initialMode}`)
  }

  assertDuration(normalized.countdownDurationMs, 'Countdown duration')
  assertDuration(pomodoro.focusDurationMs, 'Pomodoro focus duration')
  assertDuration(pomodoro.shortBreakDurationMs, 'Pomodoro short break duration')
  assertDuration(pomodoro.longBreakDurationMs, 'Pomodoro long break duration')

  if (!Number.isSafeInteger(pomodoro.sessionsUntilLongBreak) || pomodoro.sessionsUntilLongBreak < 1 || pomodoro.sessionsUntilLongBreak > 20) {
    throw new TimerConfigurationError('Pomodoro sessionsUntilLongBreak must be an integer between 1 and 20.')
  }

  if (!POMODORO_TRANSITION_MODES.includes(pomodoro.transitionMode)) {
    throw new TimerConfigurationError(`Unknown Pomodoro transition mode: ${pomodoro.transitionMode}`)
  }

  return normalized
}

export function validateDuration(durationMs, label = 'Duration') {
  assertDuration(durationMs, label)
  return durationMs
}
