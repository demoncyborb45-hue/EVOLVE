import { dashboardData } from '../data/dashboard-data.js'
import { renderGoalPanel } from './goal-panel.js'
import { renderTaskPanel, summarizeTasks } from './task-panel.js'
import { escapeHtml } from '../utils/escape-html.js'
import { icon } from './icons.js'

function renderProfileAvatar(profile, className) {
  return `
    <span class="avatar ${className}" aria-hidden="true">
      <span data-profile-initials>${escapeHtml(profile.initials)}</span>
      <span class="avatar-status"></span>
    </span>
  `
}

function renderSidebar(profile, taskSummary) {
  const navItems = dashboardData.navigation
    .map(
      (item, index) => `
        <a class="nav-link${index === 0 ? ' is-active' : ''}" href="#${item.target}" data-nav="${item.key ?? item.target}" title="${item.label}" aria-label="${item.label}"${index === 0 ? ' aria-current="page"' : ''}>
          ${icon(item.icon)}
          <span>${item.label}</span>
          ${item.target === 'tasks' ? `<span class="nav-count" data-task-nav-count${taskSummary.remaining === 0 ? ' hidden' : ''}>${taskSummary.remaining}</span>` : ''}
        </a>
      `,
    )
    .join('')

  return `
    <aside class="sidebar">
      <div class="sidebar-brand-row">
        <a class="brand" href="#dashboard" aria-label="EVOLVE dashboard">
          <span class="brand-mark">${icon('leaf')}</span>
          <span class="brand-copy"><strong>EVOLVE</strong><small>YOUR DAILY OS</small></span>
        </a>
        <button class="sidebar-collapse-button" type="button" data-sidebar-toggle aria-controls="main-navigation" aria-expanded="true" aria-label="Collapse sidebar" title="Collapse sidebar">${icon('chevronLeft')}</button>
      </div>

      <div class="nav-group-label">WORKSPACE</div>
      <nav class="side-nav" id="main-navigation" aria-label="Main navigation">${navItems}</nav>

      <div class="sidebar-spacer"></div>

      <div class="sidebar-ritual">
        <span class="ritual-icon">${icon('sparkles')}</span>
        <p>Small steps.<br /><strong>Powerful shifts.</strong></p>
        <span class="ritual-dots" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>

      <div class="sidebar-profile">
        ${renderProfileAvatar(profile, 'avatar-small')}
        <div class="profile-copy"><strong data-profile-name>${escapeHtml(profile.displayName)}</strong><span>Personal space</span></div>
        <button class="icon-button profile-menu" type="button" data-open-settings aria-label="Open profile settings">${icon('more')}</button>
      </div>
    </aside>
  `
}

function formatFocusTime(milliseconds) {
  const minutes = Math.floor(Math.max(0, milliseconds) / 60_000)
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  return hours > 0 ? `${hours}h ${remainingMinutes}m` : `${minutes}m`
}

function metricPresentation(metric, taskSummary, snapshot) {
  if (metric.key === 'tasks') {
    return {
      available: true,
      value: `${taskSummary.completed} of ${taskSummary.total}`,
      caption: taskSummary.total === 0
        ? 'No tasks yet'
        : taskSummary.remaining === 0
          ? 'All tasks complete'
          : `${taskSummary.remaining} remaining`,
      status: `${taskSummary.percent}%`,
      progress: taskSummary.percent,
      note: '',
    }
  }

  const source = snapshot?.[metric.key]
  if (!source?.available) {
    return {
      available: false,
      value: '—',
      caption: source?.error ?? 'Waiting for local data',
      status: 'UNAVAILABLE',
      progress: null,
      note: '',
    }
  }

  if (metric.key === 'focus') {
    return {
      available: true,
      value: formatFocusTime(source.totalCompletedFocusTimeMs),
      caption: source.hasData
        ? `${source.completedSessionCount} completed session${source.completedSessionCount === 1 ? '' : 's'} today`
        : 'No completed focus sessions today',
      status: 'TODAY',
      progress: source.focusTargetAchievementPercentage,
      note: 'Focus target: 90m. History may be incomplete.',
    }
  }

  if (metric.key === 'streak') {
    return {
      available: true,
      value: `${source.currentStreak} day${source.currentStreak === 1 ? '' : 's'}`,
      caption: `Best recorded: ${source.longestStreak} day${source.longestStreak === 1 ? '' : 's'}`,
      status: 'RECORDED',
      progress: null,
      note: 'Stored history only; automatic activity capture is disabled.',
    }
  }

  const missingData = source.missingData
  return {
    available: true,
    value: String(Math.round(source.value)),
    caption: source.completeness === 'complete'
      ? 'Today’s score'
      : `Partial · unavailable: ${missingData.join(', ')}`,
    status: source.completeness === 'complete' ? 'TODAY' : 'PARTIAL',
    progress: source.value,
    note: source.completeness === 'complete'
      ? 'Score uses current local records.'
      : 'Task/Goal history is incomplete; consistency is not scored.',
  }
}

function renderMetric(metric, taskSummary, snapshot) {
  const presentation = metricPresentation(metric, taskSummary, snapshot)
  const taskAttributes = metric.key === 'tasks'
    ? ' data-task-metric-value'
    : ''
  const taskCaptionAttributes = metric.key === 'tasks'
    ? ' data-task-metric-caption'
    : ''
  const taskStatusAttributes = metric.key === 'tasks'
    ? ' data-task-metric-trend'
    : ''
  const taskProgressAttributes = metric.key === 'tasks'
    ? ' data-task-metric-progress'
    : ''
  const taskProgressFillAttributes = metric.key === 'tasks'
    ? ' data-task-metric-progress-fill'
    : ''
  const progressMarkup = presentation.progress === null
    ? ''
    : `<div class="metric-track" role="progressbar" aria-label="${metric.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.max(0, Math.min(100, presentation.progress))}" data-metric-progress="${metric.key}"${taskProgressAttributes}>
        <span data-metric-progress-fill="${metric.key}" style="width: ${Math.max(0, Math.min(100, presentation.progress))}%"${taskProgressFillAttributes}></span>
      </div>`
  return `
    <article class="metric-card metric-${metric.tone}">
      <div class="metric-topline">
        <span class="metric-icon">${icon(metric.icon)}</span>
        <span class="metric-trend">${icon(metric.icon === 'streak' ? 'streak' : 'trend')} <span data-metric-status="${metric.key}"${taskStatusAttributes}>${escapeHtml(presentation.status)}</span></span>
      </div>
      <p class="metric-label">${metric.label}</p>
      <div class="metric-value-row"><strong data-metric-value="${metric.key}"${taskAttributes}>${escapeHtml(presentation.value)}</strong><span data-metric-caption="${metric.key}"${taskCaptionAttributes}>${escapeHtml(presentation.caption)}</span></div>
      ${progressMarkup}
      <p class="metric-note" data-metric-note="${metric.key}">${escapeHtml(presentation.note)}</p>
    </article>
  `
}

function formatChartDate(date) {
  return new Intl.DateTimeFormat('en', {
    weekday: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00.000Z`))
}

const analyticsMetrics = Object.freeze({
  focusTimeMs: {
    title: 'Focus time',
    unit: 'hours',
    shortUnit: 'hrs',
    historyNote: 'Recorded completed sessions only; up to 500 recent sessions.',
  },
  score: {
    title: 'Daily score',
    unit: 'points',
    shortUnit: 'pts',
    historyNote: 'Saved daily scores only; source history may be incomplete.',
  },
  tasksCompleted: {
    title: 'Tasks completed',
    unit: 'tasks',
    shortUnit: 'tasks',
    historyNote: 'Current task records only; deleted and reopened history is unavailable.',
  },
  activeDays: {
    title: 'Recorded active days',
    unit: 'days',
    shortUnit: 'days',
    historyNote: 'Recorded Streak history only; automatic activity capture is disabled.',
  },
})

function analyticsSummaryCards(summary = {}) {
  summary ??= {}
  const cards = [
    {
      key: 'focus',
      label: 'Focus time',
      source: summary.focus,
      value(source) {
        return formatFocusTime(source.totalCompletedFocusTimeMs)
      },
      note(source) {
        return `${source.completedSessionCount} recorded session${source.completedSessionCount === 1 ? '' : 's'} · history may be incomplete`
      },
    },
    {
      key: 'tasks',
      label: 'Current task state',
      source: summary.tasks,
      value(source) {
        return source.stateAvailable
          ? `${source.completedTasks} / ${source.totalTasks}`
          : '—'
      },
      note(source) {
        return source.stateAvailable
          ? `Completed / current tasks · as of ${source.stateAsOfDate}; history is incomplete`
          : 'Current task state is unavailable.'
      },
    },
    {
      key: 'goals',
      label: 'Current goal progress',
      source: summary.goals,
      value(source) {
        return source.stateAvailable
          ? source.totalActiveGoals === 0
            ? 'No active goals'
            : `${Math.round(source.overallProgressPercentage)}%`
          : '—'
      },
      note(source) {
        return source.stateAvailable
          ? source.totalActiveGoals === 0
            ? `No goals are active as of ${source.stateAsOfDate}.`
            : `${source.completedGoals} complete of ${source.totalActiveGoals} active · as of ${source.stateAsOfDate}; progress history is not tracked`
          : 'Current goal state is unavailable.'
      },
    },
    {
      key: 'productivity',
      label: 'Saved productivity score',
      source: summary.productivity,
      value(source) {
        if (!source.available) {
          return '—'
        }
        return source.hasData ? `${source.averageScore.toFixed(1)} / 100` : 'No saved scores'
      },
      note(source) {
        if (!source.available) {
          return source.reason ?? 'Score data is unavailable.'
        }
        return source.hasData
          ? `${source.completeScoreCount} complete · ${source.partialScoreCount} partial · ${source.unknownScoreCount} unknown`
          : 'No score records exist for this period.'
      },
    },
    {
      key: 'streak',
      label: 'Recorded Streak activity',
      source: summary.streak,
      value(source) {
        return source.available ? `${source.periodActiveDayCount} active days` : '—'
      },
      note(source) {
        return source.available
          ? `Current streak: ${source.currentStreak} days · stored history only`
          : 'Streak history is unavailable.'
      },
    },
  ]

  return cards.map(({ key, label, source, value, note }) => {
    const available = source?.available === true
    const cardValue = available ? value(source) : '—'
    const cardNote = available
      ? note(source)
      : source?.error
        ?? `${label} data is unavailable${source?.reason ? ` (${source.reason})` : ''}.`
    return `
      <article class="analytics-summary-card" data-analytics-summary-card="${key}">
        <span>${label}</span>
        <strong>${escapeHtml(cardValue)}</strong>
        <small>${escapeHtml(cardNote)}</small>
      </article>
    `
  }).join('')
}

function formatSeriesValue(value, metric, precision = 1) {
  if (metric === 'focusTimeMs') {
    return (value / 3_600_000).toFixed(precision)
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(precision)
}

function renderWeeklyChart(series = null, summary = null) {
  const metric = analyticsMetrics[series?.metric] ? series.metric : 'focusTimeMs'
  const metadata = analyticsMetrics[metric]
  const available = series?.available === true
  const sourcePoints = available && Array.isArray(series.points) ? series.points : []
  const values = sourcePoints
    .map((point) => point.value)
    .filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
  const plottedValues = metric === 'focusTimeMs'
    ? values.map((value) => value / 3_600_000)
    : values
  const maxValue = metric === 'score'
    ? 100
    : Math.max(
      metric === 'focusTimeMs' ? 2 : 1,
      metric === 'focusTimeMs'
        ? Math.ceil(Math.max(0, ...plottedValues) / 2) * 2
        : Math.ceil(Math.max(0, ...plottedValues)),
    )
  const points = sourcePoints.map((point, index) => {
    const isValid = typeof point.value === 'number'
      && Number.isFinite(point.value)
      && point.value >= 0
    const value = isValid && metric === 'focusTimeMs'
      ? point.value / 3_600_000
      : isValid
        ? point.value
        : null
    return {
      key: point.key,
      value,
      label: formatChartDate(point.key),
      x: sourcePoints.length < 2
        ? 294
        : 26 + (index * 536) / (sourcePoints.length - 1),
      y: value === null ? null : 150 - (value / maxValue) * 112,
      today: index === sourcePoints.length - 1,
    }
  })
  const segments = []
  let segment = []
  for (const point of points) {
    if (point.y === null) {
      if (segment.length > 0) {
        segments.push(segment)
        segment = []
      }
    } else {
      segment.push(point)
    }
  }
  if (segment.length > 0) {
    segments.push(segment)
  }
  const validPoints = segments.flat()
  const line = segments
    .filter((items) => items.length > 1)
    .map((items) => `<polyline class="chart-line" points="${items.map(({ x, y }) => `${x},${y}`).join(' ')}" />`)
    .join('')
  const area = segments
    .filter((items) => items.length > 1)
    .map((items) => `M ${items[0].x} 166 L ${items.map(({ x, y }) => `${x} ${y}`).join(' L ')} L ${items.at(-1).x} 166 Z`)
    .join(' ')
  const total = values.reduce((sum, value) => sum + value, 0)
  const average = values.length > 0 ? total / values.length : null
  let summaryValue = '—'
  let summaryCaption = available ? 'No records for this period' : `${metadata.title} data unavailable`
  if (available && metric === 'focusTimeMs') {
    summaryValue = `${(total / 3_600_000).toFixed(1)}`
    summaryCaption = 'Recorded focus hours · last 7 days'
  } else if (available && metric === 'score' && average !== null) {
    summaryValue = average.toFixed(1)
    summaryCaption = `Average of ${values.length} saved day${values.length === 1 ? '' : 's'} · last 7 days`
  } else if (available && metric === 'tasksCompleted') {
    summaryValue = String(total)
    summaryCaption = 'Recorded task completions · last 7 days'
  } else if (available && metric === 'activeDays') {
    summaryValue = String(total)
    summaryCaption = 'Recorded active days · last 7 days'
  }
  const chartLabels = [maxValue, maxValue * (2 / 3), maxValue / 3, 0]
  const chartDescription = available && validPoints.length > 0
    ? `${metadata.title} for the last 7 days: ${points.map((point) =>
      `${point.label} ${point.value === null ? 'no saved score' : `${formatSeriesValue(point.value, metric)} ${metadata.unit}`}`,
    ).join(', ')}`
    : available
      ? `No ${metadata.title.toLowerCase()} records are available for the last 7 days.`
      : `${metadata.title} data is unavailable.`
  const emptyMessage = available
    ? `No ${metadata.title.toLowerCase()} records were saved for the last 7 days.`
    : series?.error
      ?? (series?.reason === 'source-unavailable'
        ? `Local ${metadata.title.toLowerCase()} data is unavailable.`
        : `${metadata.title} data is unavailable${series?.reason ? ` (${series.reason})` : ''}.`)

  return `
    <section class="panel chart-panel" id="analytics" data-dashboard-chart aria-labelledby="chart-title">
      <div class="panel-heading">
        <div><span class="eyebrow">YOUR MOMENTUM</span><h2 id="chart-title">${metadata.title} · last 7 days</h2></div>
        <label class="analytics-metric-control">
          <span class="visually-hidden">Analytics chart metric</span>
          <select data-analytics-metric aria-label="Analytics chart metric">
            <option value="focusTimeMs"${metric === 'focusTimeMs' ? ' selected' : ''}>Focus time</option>
            <option value="score"${metric === 'score' ? ' selected' : ''}>Daily score</option>
            <option value="tasksCompleted"${metric === 'tasksCompleted' ? ' selected' : ''}>Tasks completed</option>
            <option value="activeDays"${metric === 'activeDays' ? ' selected' : ''}>Recorded active days</option>
          </select>
        </label>
      </div>
      <div class="chart-summary"><strong>${escapeHtml(summaryValue)}<span>${metric === 'focusTimeMs' ? ' hrs' : ` ${metadata.shortUnit}`}</span></strong><span class="chart-comparison">${escapeHtml(summaryCaption)}</span></div>
      ${available && validPoints.length > 0
        ? `
          <div class="chart-wrap">
            <div class="chart-y-labels" aria-hidden="true">${chartLabels.map((value) => `<span>${escapeHtml(formatSeriesValue(value, metric, 0))}${metric === 'focusTimeMs' ? 'h' : ''}</span>`).join('')}</div>
            <svg class="focus-chart" viewBox="0 0 580 184" role="img" aria-label="${escapeHtml(chartDescription)}">
              <defs>
                <linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stop-color="#7df5b5" stop-opacity=".2"/>
                  <stop offset="100%" stop-color="#7df5b5" stop-opacity="0"/>
                </linearGradient>
              </defs>
              <path class="chart-gridline" d="M24 38H562M24 76H562M24 114H562M24 152H562"/>
              <path class="chart-area" d="${area}" />
              ${line}
              ${validPoints
                .map(
                  (point) => `
                    <circle class="chart-point${point.today ? ' is-today' : ''}" cx="${point.x}" cy="${point.y}" r="${point.today ? 5.5 : 4}" />
                  `,
                )
                .join('')}
            </svg>
          </div>
          <div class="chart-x-labels">${points.map((point) => `<span class="${point.today ? 'is-today' : ''}">${escapeHtml(point.label)}</span>`).join('')}</div>
        `
        : `<p class="chart-empty" role="status">${escapeHtml(emptyMessage)}</p>`
      }
      <div class="chart-footnote"><span><i class="legend-dot"></i> ${metadata.title}</span><span>${metadata.historyNote}</span></div>
      <section class="analytics-summary" aria-labelledby="analytics-summary-title">
        <div class="analytics-summary-heading"><h3 id="analytics-summary-title">Local data snapshot</h3><span>Saved period history plus current Task/Goal state</span></div>
        <div class="analytics-summary-grid" data-analytics-summary>${analyticsSummaryCards(summary)}</div>
      </section>
    </section>
  `
}

function renderEvolution() {
  return `
    <section class="panel evolution-panel" aria-labelledby="evolution-title">
      <div class="evolution-orb" aria-hidden="true"><span class="orb-core"></span><span class="orb-ring orb-ring-one"></span><span class="orb-ring orb-ring-two"></span><span class="orb-spark">${icon('sparkles')}</span></div>
      <div class="evolution-copy">
        <span class="eyebrow">PROGRESSION PREVIEW · NOT ACTIVE</span>
        <h2 id="evolution-title">Consistency becomes <em>strength.</em></h2>
        <p>Progression rewards are not enabled. Your productivity data is not converted into levels or points.</p>
      </div>
      <div class="evolution-level"><span class="level-seal">${icon('leaf')}</span><span>PREVIEW</span><strong>Not active</strong><small>No progression data is stored.</small></div>
    </section>
  `
}

function renderFocus() {
  return `
    <section class="panel focus-panel" id="focus" data-timer-panel aria-labelledby="focus-title">
      <div class="focus-glow" aria-hidden="true"></div>
      <div class="panel-heading focus-heading">
        <div><span class="eyebrow">MAKE SPACE TO DO YOUR BEST</span><h2 id="focus-title">Focus session</h2></div>
        <div class="timer-heading-actions">
          <label class="timer-mode-label">Timer mode
            <select class="timer-mode-select" data-timer-mode>
              <option value="pomodoro">Pomodoro</option>
              <option value="countdown">Countdown</option>
              <option value="stopwatch">Stopwatch</option>
            </select>
          </label>
          <span class="sample-pill timer-ownership" data-timer-ownership>CONNECTING</span>
        </div>
      </div>
      <div class="focus-body">
        <div class="timer-wrap">
          <div class="timer-ring" data-timer-ring style="--timer-progress: 0%" role="timer" aria-label="Timer" aria-live="off">
            <div class="timer-ring-inner">
              <span class="timer-mode" data-timer-phase>CONNECTING</span>
              <strong data-timer-display>--:--</strong>
              <span class="timer-hint" data-timer-status>CONNECTING</span>
            </div>
          </div>
        </div>
        <div class="focus-details">
          <span class="focus-label" data-timer-context>Make space for what matters.</span>
          <h3 data-timer-headline>One thing at a time.</h3>
          <p data-timer-description>Choose a timer and settle into your next focused moment.</p>
          <div class="timer-today-summary">
            <div><span>Focus today</span><strong data-today-focus>0m</strong></div>
            <div><span>Sessions</span><strong data-today-sessions>0</strong></div>
          </div>
          <div class="focus-actions timer-actions">
            <button class="button-primary" type="button" data-timer-action="start" disabled>${icon('play')} <span data-start-label>Start</span></button>
            <button class="timer-button-secondary" type="button" data-timer-action="pause" hidden>${icon('pause')} Pause</button>
            <button class="timer-button-secondary" type="button" data-timer-action="resume" hidden>${icon('play')} Resume</button>
            <button class="timer-button-secondary" type="button" data-timer-action="reset" disabled>Reset</button>
            <button class="timer-button-secondary" type="button" data-timer-action="lap" hidden>Lap</button>
            <button class="button-primary" type="button" data-timer-action="advance" hidden>Continue</button>
          </div>
          <ol class="timer-laps" data-timer-laps aria-label="Stopwatch laps" hidden></ol>
          <p class="timer-message" data-timer-message role="status" aria-live="polite"></p>
          <p class="timer-history-hint" data-timer-history-hint role="status" hidden></p>
        </div>
      </div>
      <details class="timer-settings" data-timer-settings>
        <summary>Timer settings</summary>
        <div class="timer-settings-content">
          <form class="timer-settings-form" data-pomodoro-form>
            <div class="timer-settings-grid">
              <label>Focus <span><input name="focus" type="number" min="1" max="1440" step="1" required /> min</span></label>
              <label>Short break <span><input name="shortBreak" type="number" min="1" max="1440" step="1" required /> min</span></label>
              <label>Long break <span><input name="longBreak" type="number" min="1" max="1440" step="1" required /> min</span></label>
              <label>Focus sessions before long break
                <input name="sessionsUntilLongBreak" type="number" min="1" max="20" step="1" required />
              </label>
              <label>Phase transition
                <select name="transitionMode">
                  <option value="manual">Manual</option>
                  <option value="automatic">Automatic</option>
                </select>
              </label>
            </div>
            <button class="timer-button-secondary" type="submit">Save Pomodoro settings</button>
          </form>
          <form class="timer-settings-form" data-countdown-form hidden>
            <label>Countdown duration
              <span class="timer-countdown-fields">
                <span><input name="hours" type="number" min="0" max="24" step="1" required aria-label="Hours" /> h</span>
                <span><input name="minutes" type="number" min="0" max="59" step="1" required aria-label="Minutes" /> m</span>
                <span><input name="seconds" type="number" min="0" max="59" step="1" required aria-label="Seconds" /> s</span>
              </span>
            </label>
            <button class="timer-button-secondary" type="submit">Save countdown</button>
          </form>
          <p class="timer-settings-note" data-stopwatch-settings hidden>Stopwatch has no duration settings. Record laps while it is running or paused.</p>
        </div>
      </details>
      <div class="focus-footer">
        <span>${icon('clock')} <span data-timer-persistence>Checking local storage...</span></span>
        <span class="footer-divider"></span>
        <span>${icon('sparkles')} Focus sessions stay yours</span>
      </div>
    </section>
  `
}

function renderHeader(profile) {
  const currentDate = new Date()
  const hour = currentDate.getHours()
  const greeting = hour < 12
    ? 'Good morning'
    : hour < 17
      ? 'Good afternoon'
      : 'Good evening'
  const date = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(currentDate)

  return `
    <header class="topbar">
      <div class="greeting">
        <span class="eyebrow">YOUR DAILY RESET</span>
        <h1>${greeting}, <em data-profile-name>${escapeHtml(profile.displayName)}</em></h1>
        <p>${date} <span>·</span> A little progress goes a long way.</p>
      </div>
      <div class="topbar-actions">
        <label class="search-field">${icon('search')}<input type="search" data-dashboard-search placeholder="Search tasks and goals..." aria-label="Search tasks and goals" aria-describedby="dashboard-search-status" /><kbd>Ctrl/⌘ K</kbd></label>
        <button class="avatar-button" type="button" data-open-settings aria-label="${escapeHtml(`${profile.displayName} profile settings`)}">${renderProfileAvatar(profile, 'avatar-large')}</button>
      </div>
    </header>
    <p class="search-status" id="dashboard-search-status" data-dashboard-search-status role="status" aria-live="polite" hidden></p>
  `
}

function renderMetricSection(taskSummary, snapshot) {
  return `
    <section class="metrics-grid" aria-label="Daily overview" data-dashboard-metrics>
      <div class="sample-note" data-dashboard-status>${icon('sparkles')} LOCAL DATA · HISTORY MAY BE INCOMPLETE · ACTIVITY CAPTURE DISABLED</div>
      ${dashboardData.metrics.map((metric) => renderMetric(metric, taskSummary, snapshot)).join('')}
    </section>
  `
}

export function renderDashboard(
  profile,
  {
    tasks = [],
    taskError = '',
    goals = [],
    goalError = '',
    insightsSnapshot = null,
  } = {},
) {
  const taskSummary = summarizeTasks(tasks)

  return `
    <a class="skip-link" href="#dashboard">Skip to main content</a>
    ${renderSidebar(profile, taskSummary)}
    <main class="main-content" id="dashboard" data-dashboard-main tabindex="-1">
      ${renderHeader(profile)}
      ${renderMetricSection(taskSummary, insightsSnapshot)}
      <div class="dashboard-grid">
        <div class="dashboard-column dashboard-column-main">${renderFocus()}${renderWeeklyChart(insightsSnapshot?.analyticsSeries, insightsSnapshot?.analyticsSummary)}</div>
        <div class="dashboard-column dashboard-column-side">${renderTaskPanel(tasks, taskError)}${renderGoalPanel(goals, goalError)}</div>
      </div>
      ${renderEvolution()}
      <footer class="page-footer"><span>EVOLVE · Become better. Every day.</span><span>Designed for your next chapter.</span></footer>
    </main>
  `
}

export function updateDashboardInsights(root, snapshot) {
  for (const metric of dashboardData.metrics) {
    if (metric.key === 'tasks') {
      continue
    }
    const presentation = metricPresentation(metric, { completed: 0, total: 0, remaining: 0, percent: 0 }, snapshot)
    const value = root.querySelector(`[data-metric-value="${metric.key}"]`)
    const caption = root.querySelector(`[data-metric-caption="${metric.key}"]`)
    const status = root.querySelector(`[data-metric-status="${metric.key}"]`)
    const note = root.querySelector(`[data-metric-note="${metric.key}"]`)
    if (!value || !caption || !status || !note) {
      continue
    }
    value.textContent = presentation.value
    caption.textContent = presentation.caption
    status.textContent = presentation.status
    note.textContent = presentation.note

    let progress = root.querySelector(`[data-metric-progress="${metric.key}"]`)
    if (presentation.progress === null) {
      progress?.remove()
      continue
    }
    if (!progress) {
      progress = root.ownerDocument.createElement('div')
      progress.className = 'metric-track'
      progress.setAttribute('role', 'progressbar')
      progress.setAttribute('aria-label', metric.label)
      progress.setAttribute('aria-valuemin', '0')
      progress.setAttribute('aria-valuemax', '100')
      progress.dataset.metricProgress = metric.key
      const fill = root.ownerDocument.createElement('span')
      fill.dataset.metricProgressFill = metric.key
      progress.append(fill)
      note.before(progress)
    }
    const boundedProgress = Math.max(0, Math.min(100, presentation.progress))
    progress.setAttribute('aria-valuenow', String(boundedProgress))
    const fill = progress.querySelector(`[data-metric-progress-fill="${metric.key}"]`)
    if (fill) {
      fill.style.width = `${boundedProgress}%`
    }
  }

  const chart = root.querySelector('[data-dashboard-chart]')
  if (chart) {
    chart.outerHTML = renderWeeklyChart(
      snapshot?.analyticsSeries,
      snapshot?.analyticsSummary,
    )
  }
}
