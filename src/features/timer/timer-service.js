import { TimerEngine } from './timer-engine.js'

export function createTimerService(options) {
  return new TimerEngine(options)
}
