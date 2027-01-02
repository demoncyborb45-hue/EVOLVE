import assert from 'node:assert/strict'
import test from 'node:test'

import { renderDashboard } from '../src/components/dashboard.js'
import { formatFocusTotal, formatTimerValue } from '../src/features/timer/timer-ui.js'

test('formats countdown, stopwatch, and focus totals for the timer panel', () => {
  assert.equal(formatTimerValue(0), '00:00')
  assert.equal(formatTimerValue(89_999), '01:29')
  assert.equal(formatTimerValue(3_661_000), '01:01:01')
  assert.equal(formatTimerValue(-10), '00:00')
  assert.equal(formatFocusTotal(3_599_999), '59m')
  assert.equal(formatFocusTotal(3_600_000), '1h 0m')
  assert.equal(formatFocusTotal(5_460_000), '1h 31m')
})

test('dashboard timer panel exposes mode, control, settings, status, and lap hooks', () => {
  const markup = renderDashboard({ displayName: 'Test User', initials: 'TU' })

  for (const selector of [
    'data-timer-panel',
    'data-timer-mode',
    'data-timer-display',
    'data-timer-ownership',
    'data-timer-persistence',
    'data-timer-action="start"',
    'data-timer-action="pause"',
    'data-timer-action="resume"',
    'data-timer-action="reset"',
    'data-timer-action="lap"',
    'data-timer-action="advance"',
    'data-pomodoro-form',
    'data-countdown-form',
    'name="hours"',
    'name="minutes"',
    'name="seconds"',
    'data-timer-laps',
  ]) {
    assert.ok(markup.includes(selector), `Expected timer UI hook ${selector}.`)
  }
})
