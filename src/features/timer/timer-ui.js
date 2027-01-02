import { icon } from '../../components/icons.js'

const phaseNames = {
  focus: 'Focus',
  shortBreak: 'Short break',
  longBreak: 'Long break',
}

const modeNames = {
  pomodoro: 'Pomodoro',
  countdown: 'Countdown',
  stopwatch: 'Stopwatch',
}

function requiredElement(root, selector) {
  const element = root.querySelector(selector)
  if (!element) {
    throw new Error(`Timer UI is missing ${selector}.`)
  }
  return element
}

export function formatTimerValue(milliseconds) {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1_000)
  const hours = Math.floor(totalSeconds / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const seconds = totalSeconds % 60

  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatFocusTotal(milliseconds) {
  const totalMinutes = Math.floor(Math.max(0, milliseconds) / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return hours > 0 ? `${hours}h ${minutes}m` : `${totalMinutes}m`
}

function getLocalDayStart(wallMs = Date.now()) {
  const date = new Date(wallMs)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function phaseLabel(snapshot) {
  return snapshot.mode === 'pomodoro'
    ? phaseNames[snapshot.phase] ?? 'Focus'
    : modeNames[snapshot.mode]
}

function updateModeCopy(snapshot, refs) {
  const currentPhase = phaseLabel(snapshot)
  refs.phase.textContent = snapshot.mode === 'pomodoro' ? currentPhase.toUpperCase() : snapshot.mode.toUpperCase()

  if (snapshot.mode === 'pomodoro') {
    refs.context.textContent = `${currentPhase} phase`
    if (snapshot.status === 'completed' && snapshot.nextPhase) {
      refs.headline.textContent = `${currentPhase} complete.`
      refs.description.textContent = `Continue when you are ready for the ${phaseNames[snapshot.nextPhase]}.`
    } else if (snapshot.phase === 'focus') {
      refs.headline.textContent = 'One thing at a time.'
      refs.description.textContent = snapshot.status === 'paused'
        ? 'Your focus is paused. Resume when you are ready.'
        : 'Settle in, take a breath, and begin.'
    } else {
      refs.headline.textContent = 'Make room to reset.'
      refs.description.textContent = snapshot.status === 'paused'
        ? 'Your break is paused. Resume whenever you are ready.'
        : 'Step away for a moment. Your next focus phase is waiting.'
    }
    return
  }

  refs.context.textContent = snapshot.mode === 'countdown' ? 'Custom countdown' : 'Open-ended timer'
  refs.headline.textContent = snapshot.mode === 'countdown' ? 'Give this moment a boundary.' : 'Stay with your rhythm.'
  refs.description.textContent = snapshot.mode === 'countdown'
    ? 'Choose a duration in timer settings, then start when you are ready.'
    : 'Record laps as you go. The stopwatch keeps running until you pause or reset.'
}

function setHidden(element, hidden) {
  element.hidden = hidden
}

export function mountTimerUI(
  root,
  timerService,
  { onReady = () => {}, onDataChange = () => {} } = {},
) {
  if (typeof onReady !== 'function') {
    throw new TypeError('Timer UI onReady must be a function.')
  }
  if (typeof onDataChange !== 'function') {
    throw new TypeError('Timer UI onDataChange must be a function.')
  }
  const panel = requiredElement(root, '[data-timer-panel]')
  const refs = {
    mode: requiredElement(panel, '[data-timer-mode]'),
    ring: requiredElement(panel, '[data-timer-ring]'),
    phase: requiredElement(panel, '[data-timer-phase]'),
    display: requiredElement(panel, '[data-timer-display]'),
    status: requiredElement(panel, '[data-timer-status]'),
    context: requiredElement(panel, '[data-timer-context]'),
    headline: requiredElement(panel, '[data-timer-headline]'),
    description: requiredElement(panel, '[data-timer-description]'),
    ownership: requiredElement(panel, '[data-timer-ownership]'),
    persistence: requiredElement(panel, '[data-timer-persistence]'),
    todayFocus: requiredElement(panel, '[data-today-focus]'),
    todaySessions: requiredElement(panel, '[data-today-sessions]'),
    historyHint: requiredElement(panel, '[data-timer-history-hint]'),
    message: requiredElement(panel, '[data-timer-message]'),
    startLabel: requiredElement(panel, '[data-start-label]'),
    start: requiredElement(panel, '[data-timer-action="start"]'),
    pause: requiredElement(panel, '[data-timer-action="pause"]'),
    resume: requiredElement(panel, '[data-timer-action="resume"]'),
    reset: requiredElement(panel, '[data-timer-action="reset"]'),
    lap: requiredElement(panel, '[data-timer-action="lap"]'),
    advance: requiredElement(panel, '[data-timer-action="advance"]'),
    laps: requiredElement(panel, '[data-timer-laps]'),
    pomodoroForm: requiredElement(panel, '[data-pomodoro-form]'),
    countdownForm: requiredElement(panel, '[data-countdown-form]'),
    stopwatchSettings: requiredElement(panel, '[data-stopwatch-settings]'),
  }
  let disposed = false
  let unsubscribe = null
  let renderedLapSignature = ''

  function showMessage(message) {
    refs.message.textContent = message
  }

  function clearMessage() {
    refs.message.textContent = ''
  }

  function renderLaps(laps) {
    const lapSignature = laps
      .map((lap) => `${lap.index}:${lap.elapsedMs}:${lap.splitMs}`)
      .join('|')
    if (lapSignature === renderedLapSignature) {
      return
    }
    renderedLapSignature = lapSignature

    const items = laps.map((lap) => {
      const item = panel.ownerDocument.createElement('li')
      const label = panel.ownerDocument.createElement('span')
      const elapsed = panel.ownerDocument.createElement('time')
      const split = panel.ownerDocument.createElement('span')
      label.textContent = `Lap ${lap.index}`
      elapsed.textContent = formatTimerValue(lap.elapsedMs)
      split.textContent = `+${formatTimerValue(lap.splitMs)}`
      item.append(label, elapsed, split)
      return item
    })
    refs.laps.replaceChildren(...items)
  }

  function updateSettings(snapshot) {
    const activeElement = panel.ownerDocument.activeElement
    const editingSettings = activeElement?.matches('input, select') ?? false
    if (!editingSettings) {
      refs.pomodoroForm.elements.focus.value = String(snapshot.config.pomodoro.focusDurationMs / 60_000)
      refs.pomodoroForm.elements.shortBreak.value = String(snapshot.config.pomodoro.shortBreakDurationMs / 60_000)
      refs.pomodoroForm.elements.longBreak.value = String(snapshot.config.pomodoro.longBreakDurationMs / 60_000)
      refs.pomodoroForm.elements.sessionsUntilLongBreak.value = String(snapshot.config.pomodoro.sessionsUntilLongBreak)
      refs.pomodoroForm.elements.transitionMode.value = snapshot.config.pomodoro.transitionMode
      const countdownDurationMs = snapshot.config.countdownDurationMs
      refs.countdownForm.elements.hours.value = String(Math.floor(countdownDurationMs / 3_600_000))
      refs.countdownForm.elements.minutes.value = String(Math.floor((countdownDurationMs % 3_600_000) / 60_000))
      refs.countdownForm.elements.seconds.value = String(Math.floor((countdownDurationMs % 60_000) / 1_000))
    }

    setHidden(refs.pomodoroForm, snapshot.mode !== 'pomodoro')
    setHidden(refs.countdownForm, snapshot.mode !== 'countdown')
    setHidden(refs.stopwatchSettings, snapshot.mode !== 'stopwatch')

    const settingsEnabled = snapshot.canControl && !['running', 'paused'].includes(snapshot.status)
    panel.querySelectorAll('.timer-settings-form input, .timer-settings-form select, .timer-settings-form button')
      .forEach((element) => {
        element.disabled = !settingsEnabled
      })
  }

  function render(snapshot) {
    if (!snapshot || disposed) {
      return
    }

    const phaseDuration = snapshot.durationMs ?? 0
    const progress = snapshot.mode === 'stopwatch'
      ? (snapshot.elapsedMs % 60_000) / 60_000
      : phaseDuration > 0
        ? Math.min(1, Math.max(0, snapshot.elapsedMs / phaseDuration))
        : 0
    const phaseText = phaseLabel(snapshot)
    const runningOrPaused = ['running', 'paused'].includes(snapshot.status)
    const canControl = snapshot.canControl

    refs.mode.value = snapshot.mode
    refs.mode.disabled = !canControl || runningOrPaused
    refs.display.textContent = formatTimerValue(
      snapshot.mode === 'stopwatch' ? snapshot.elapsedMs : snapshot.remainingMs,
    )
    refs.status.textContent = snapshot.status === 'idle'
      ? 'READY'
      : snapshot.status === 'running'
        ? 'IN PROGRESS'
        : snapshot.status.toUpperCase()
    refs.ring.style.setProperty('--timer-progress', `${(progress * 100).toFixed(2)}%`)
    refs.ring.setAttribute('aria-label', `${modeNames[snapshot.mode]}${snapshot.mode === 'pomodoro' ? ` ${phaseText}` : ''}, ${refs.display.textContent}`)

    updateModeCopy(snapshot, refs)

    const ownershipText = !canControl
      ? snapshot.syncStatus === 'available'
        ? 'VIEW ONLY · LIVE SYNC'
        : snapshot.syncStatus === 'unsupported'
          ? 'VIEW ONLY · NO SYNC'
          : 'VIEW ONLY · SYNC OFFLINE'
      : snapshot.syncStatus === 'degraded'
        ? 'CONTROL ACTIVE · SYNC ISSUE'
        : snapshot.syncStatus === 'unsupported'
          ? 'CONTROL ACTIVE · NO SYNC'
          : 'CONTROLLING THIS TAB'
    refs.ownership.textContent = ownershipText
    refs.ownership.classList.toggle('is-warning', !canControl || snapshot.syncStatus === 'degraded')
    refs.persistence.textContent = snapshot.persistenceStatus === 'degraded'
      ? 'Local saving is unavailable'
      : 'Progress saved on this device'

    setHidden(refs.start, snapshot.status !== 'idle')
    setHidden(refs.pause, snapshot.status !== 'running')
    setHidden(refs.resume, snapshot.status !== 'paused')
    setHidden(refs.reset, snapshot.status === 'idle')
    setHidden(refs.lap, snapshot.mode !== 'stopwatch' || !runningOrPaused)
    setHidden(
      refs.advance,
      !(snapshot.mode === 'pomodoro' && snapshot.status === 'completed' && snapshot.nextPhase),
    )
    refs.start.disabled = !canControl
    refs.pause.disabled = !canControl
    refs.resume.disabled = !canControl
    refs.reset.disabled = !canControl
    refs.lap.disabled = !canControl
    refs.advance.disabled = !canControl
    refs.startLabel.textContent = snapshot.mode === 'pomodoro'
      ? `Start ${phaseText.toLowerCase()}`
      : `Start ${modeNames[snapshot.mode].toLowerCase()}`
    refs.advance.textContent = `Continue to ${phaseNames[snapshot.nextPhase] ?? 'next phase'}`

    renderLaps(snapshot.laps ?? [])
    setHidden(refs.laps, snapshot.mode !== 'stopwatch' || !snapshot.laps?.length)
    updateSettings(snapshot)

    if (!canControl) {
      showMessage(
        snapshot.syncStatus === 'available'
          ? 'Another tab controls this timer. This view follows its updates.'
          : snapshot.syncStatus === 'unsupported'
            ? 'This browser cannot synchronize timer updates. This tab remains read-only.'
            : 'This tab is read-only while timer synchronization is unavailable.',
      )
    }
  }

  function refreshTodaySummary() {
    const result = timerService.getCompletedFocusSessions({ sinceWallMs: getLocalDayStart() })
    const sessions = result.sessions ?? []
    const totalMs = sessions.reduce((total, session) => total + session.actualDurationMs, 0)
    refs.todayFocus.textContent = formatFocusTotal(totalMs)
    refs.todaySessions.textContent = String(sessions.length)
    refs.historyHint.textContent = result.ok ? '' : 'Focus history may be incomplete on this device.'
    setHidden(refs.historyHint, result.ok)
  }

  function onTimerEvent(event) {
    render(event.snapshot)
    if (
      event.type === 'focusSessionCompleted' ||
      event.reason === 'snapshot' ||
      event.reason === 'remoteUpdate' ||
      event.reason === 'initialized'
    ) {
      refreshTodaySummary()
      onDataChange()
    }
    if (event.type === 'persistenceerror') {
      showMessage(event.message)
    } else if (event.type === 'clockadjusted') {
      showMessage('A system clock adjustment was detected; timer progress remains based on elapsed time.')
    } else if (event.type === 'syncerror' && !event.snapshot.canControl) {
      showMessage('Timer synchronization is unavailable. This tab remains read-only.')
    } else if (event.type === 'ownershiperror') {
      showMessage(event.message)
    }
  }

  function runAction(action) {
    clearMessage()
    try {
      if (action === 'start') timerService.start()
      else if (action === 'pause') timerService.pause()
      else if (action === 'resume') timerService.resume()
      else if (action === 'reset') timerService.reset()
      else if (action === 'lap') timerService.recordLap()
      else if (action === 'advance') timerService.advancePhase()
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'The timer action could not be completed.')
    }
  }

  function onClick(event) {
    const button = event.target.closest('[data-timer-action]')
    if (button && panel.contains(button)) {
      runAction(button.dataset.timerAction)
    }
  }

  function onModeChange() {
    clearMessage()
    try {
      timerService.setMode(refs.mode.value)
    } catch (error) {
      refs.mode.value = timerService.getSnapshot().mode
      showMessage(error instanceof Error ? error.message : 'The timer mode could not be changed.')
    }
  }

  function onPomodoroSubmit(event) {
    event.preventDefault()
    const fields = refs.pomodoroForm.elements
    clearMessage()
    try {
      timerService.configurePomodoro({
        focusDurationMs: Number(fields.focus.value) * 60_000,
        shortBreakDurationMs: Number(fields.shortBreak.value) * 60_000,
        longBreakDurationMs: Number(fields.longBreak.value) * 60_000,
        sessionsUntilLongBreak: Number(fields.sessionsUntilLongBreak.value),
        transitionMode: fields.transitionMode.value,
      })
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'Pomodoro settings could not be saved.')
    }
  }

  function onCountdownSubmit(event) {
    event.preventDefault()
    clearMessage()
    try {
      const fields = refs.countdownForm.elements
      const durationMs = (
        Number(fields.hours.value) * 3_600 +
        Number(fields.minutes.value) * 60 +
        Number(fields.seconds.value)
      ) * 1_000
      timerService.setCountdownDuration(durationMs)
    } catch (error) {
      showMessage(error instanceof Error ? error.message : 'Countdown settings could not be saved.')
    }
  }

  panel.addEventListener('click', onClick)
  refs.mode.addEventListener('change', onModeChange)
  refs.pomodoroForm.addEventListener('submit', onPomodoroSubmit)
  refs.countdownForm.addEventListener('submit', onCountdownSubmit)

  panel.querySelectorAll('button, input, select').forEach((element) => {
    element.disabled = true
  })

  timerService.initialize()
    .then((snapshot) => {
      if (disposed || !snapshot) {
        return
      }
      render(snapshot)
      unsubscribe = timerService.subscribe(onTimerEvent)
      onReady()
    })
    .catch((error) => {
      if (!disposed) {
        showMessage(error instanceof Error ? error.message : 'The timer could not be initialized.')
      }
    })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    unsubscribe?.()
    panel.removeEventListener('click', onClick)
    refs.mode.removeEventListener('change', onModeChange)
    refs.pomodoroForm.removeEventListener('submit', onPomodoroSubmit)
    refs.countdownForm.removeEventListener('submit', onCountdownSubmit)
    timerService.dispose()
  }
}
