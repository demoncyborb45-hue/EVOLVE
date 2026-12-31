import { dashboardData } from '../data/dashboard-data.js'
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

function renderSidebar(profile) {
  const navItems = dashboardData.navigation
    .map(
      (item, index) => `
        <a class="nav-link${index === 0 ? ' is-active' : ''}" href="#${item.target}" data-nav="${item.key ?? item.target}"${index === 0 ? ' aria-current="page"' : ''}>
          ${icon(item.icon)}
          <span>${item.label}</span>
          ${item.target === 'tasks' ? '<span class="nav-count">2</span>' : ''}
        </a>
      `,
    )
    .join('')

  return `
    <aside class="sidebar">
      <a class="brand" href="#dashboard" aria-label="EVOLVE dashboard">
        <span class="brand-mark">${icon('leaf')}</span>
        <span class="brand-copy"><strong>EVOLVE</strong><small>YOUR DAILY OS</small></span>
      </a>

      <div class="nav-group-label">WORKSPACE</div>
      <nav class="side-nav" aria-label="Main navigation">${navItems}</nav>

      <div class="sidebar-spacer"></div>

      <div class="sidebar-ritual">
        <span class="ritual-icon">${icon('sparkles')}</span>
        <p>Small steps.<br /><strong>Powerful shifts.</strong></p>
        <span class="ritual-dots" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>

      <div class="sidebar-profile">
        ${renderProfileAvatar(profile, 'avatar-small')}
        <div class="profile-copy"><strong data-profile-name>${escapeHtml(profile.displayName)}</strong><span>Personal space</span></div>
        <button class="icon-button profile-menu" type="button" aria-label="Profile options">${icon('more')}</button>
      </div>
    </aside>
  `
}

function renderMetric(metric) {
  return `
    <article class="metric-card metric-${metric.tone}">
      <div class="metric-topline">
        <span class="metric-icon">${icon(metric.icon)}</span>
        <span class="metric-trend">${icon(metric.icon === 'streak' ? 'streak' : 'trend')} ${metric.trend}</span>
      </div>
      <p class="metric-label">${metric.label}</p>
      <div class="metric-value-row"><strong>${metric.value}</strong><span>${metric.caption}</span></div>
      <div class="metric-track" role="progressbar" aria-label="${metric.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${metric.progress}">
        <span style="width: ${metric.progress}%"></span>
      </div>
    </article>
  `
}

function renderTask(task) {
  return `
    <li class="task-row${task.done ? ' is-complete' : ''}">
      <span class="task-check${task.done ? ' is-checked' : ''}" aria-hidden="true">${task.done ? icon('check') : ''}</span>
      <span class="task-copy"><strong>${task.title}</strong><small>${task.detail}</small></span>
      <button class="task-more" type="button" aria-label="More options for ${task.title}">${icon('more')}</button>
    </li>
  `
}

function renderTasks() {
  const completed = dashboardData.tasks.filter((task) => task.done).length
  const percent = Math.round((completed / dashboardData.tasks.length) * 100)

  return `
    <section class="panel tasks-panel" id="tasks" aria-labelledby="tasks-title">
      <div class="panel-heading">
        <div><span class="eyebrow">STAY IN RHYTHM</span><h2 id="tasks-title">Today’s tasks</h2></div>
        <button class="icon-button" type="button" aria-label="Add a task">${icon('plus')}</button>
      </div>
      <div class="task-progress">
        <div class="task-progress-copy"><span><strong>${completed} of ${dashboardData.tasks.length}</strong> completed</span><span>${percent}%</span></div>
        <div class="progress-track" role="progressbar" aria-label="Today’s task completion" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width: ${percent}%"></span></div>
      </div>
      <ul class="task-list">${dashboardData.tasks.map(renderTask).join('')}</ul>
      <a class="text-link" href="#tasks">Open task manager ${icon('arrowUpRight')}</a>
    </section>
  `
}

function chartPoints() {
  const todayIndex = (new Date().getDay() + 6) % 7

  return dashboardData.weeklyFocus.map((day, index) => ({
    ...day,
    x: 26 + index * 88,
    y: 150 - (day.hours / 8) * 112,
    today: index === todayIndex,
  }))
}

function renderWeeklyChart() {
  const points = chartPoints()
  const totalHours = dashboardData.weeklyFocus.reduce((total, day) => total + day.hours, 0)
  const line = points.map(({ x, y }) => `${x},${y}`).join(' ')
  const area = `M ${points[0].x} 166 L ${points.map(({ x, y }) => `${x} ${y}`).join(' L ')} L ${points.at(-1).x} 166 Z`

  return `
    <section class="panel chart-panel" id="analytics" aria-labelledby="chart-title">
      <div class="panel-heading">
        <div><span class="eyebrow">YOUR MOMENTUM</span><h2 id="chart-title">Weekly focus</h2></div>
        <button class="period-select" type="button">This week ${icon('chevronDown')}</button>
      </div>
      <div class="chart-summary"><strong>${totalHours.toFixed(1)}<span> hrs</span></strong><span class="chart-comparison">${icon('trend')} 14% <small>vs last week</small></span></div>
      <div class="chart-wrap">
        <div class="chart-y-labels" aria-hidden="true"><span>8h</span><span>6h</span><span>4h</span><span>2h</span></div>
        <svg class="focus-chart" viewBox="0 0 580 184" role="img" aria-label="Sample weekly focus time: ${dashboardData.weeklyFocus.map((day) => `${day.day} ${day.hours} hours`).join(', ')}">
          <defs>
            <linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stop-color="#7df5b5" stop-opacity=".2"/>
              <stop offset="100%" stop-color="#7df5b5" stop-opacity="0"/>
            </linearGradient>
          </defs>
          <path class="chart-gridline" d="M24 38H562M24 76H562M24 114H562M24 152H562"/>
          <path class="chart-area" d="${area}" />
          <polyline class="chart-line" points="${line}" />
          ${points
            .map(
              (point) => `
                <circle class="chart-point${point.today ? ' is-today' : ''}" cx="${point.x}" cy="${point.y}" r="${point.today ? 5.5 : 4}" />
              `,
            )
            .join('')}
        </svg>
      </div>
      <div class="chart-x-labels">${points.map((point) => `<span class="${point.today ? 'is-today' : ''}">${point.day}</span>`).join('')}</div>
      <div class="chart-footnote"><span><i class="legend-dot"></i> Focus hours</span><span>Sample weekly preview</span></div>
    </section>
  `
}

function renderGoals() {
  return `
    <section class="panel goals-panel" id="goals" aria-labelledby="goals-title">
      <div class="panel-heading">
        <div><span class="eyebrow">MAKE IT MEANINGFUL</span><h2 id="goals-title">Monthly goals</h2></div>
        <a class="icon-button" href="#goals" aria-label="View all monthly goals">${icon('arrowUpRight')}</a>
      </div>
      <div class="goal-list">
        ${dashboardData.goals
          .map(
            (goal) => `
              <article class="goal-item">
                <span class="goal-icon">${icon(goal.icon)}</span>
                <div class="goal-main">
                  <div class="goal-title-row"><strong>${goal.title}</strong><span>${goal.progress}%</span></div>
                  <div class="goal-meta">${goal.detail}</div>
                  <div class="progress-track goal-track" role="progressbar" aria-label="${goal.title}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${goal.progress}"><span style="width: ${goal.progress}%"></span></div>
                </div>
              </article>
            `,
          )
          .join('')}
      </div>
      <a class="text-link" href="#goals">Explore your goals ${icon('arrowUpRight')}</a>
    </section>
  `
}

function renderEvolution() {
  return `
    <section class="panel evolution-panel" aria-labelledby="evolution-title">
      <div class="evolution-orb" aria-hidden="true"><span class="orb-core"></span><span class="orb-ring orb-ring-one"></span><span class="orb-ring orb-ring-two"></span><span class="orb-spark">${icon('sparkles')}</span></div>
      <div class="evolution-copy">
        <span class="eyebrow">YOUR NEXT EVOLUTION</span>
        <h2 id="evolution-title">Consistency becomes <em>strength.</em></h2>
        <p>Every focused session moves you closer to your next form. Keep showing up for yourself.</p>
        <div class="evolution-progress-label"><span>FORM II <strong>· THE FOCUSED</strong></span><span>7,420 <small>/ 8,000 XP</small></span></div>
        <div class="evolution-track" role="progressbar" aria-label="Progress to the next evolution" aria-valuemin="0" aria-valuemax="8000" aria-valuenow="7420"><span></span></div>
        <div class="evolution-foot"><span>${icon('sparkles')} 580 XP to your next evolution</span><span>92%</span></div>
      </div>
      <div class="evolution-level"><span class="level-seal">${icon('leaf')}</span><span>LEVEL 08</span><strong>The Builder</strong><small>One day at a time.</small></div>
    </section>
  `
}

function renderFocus() {
  return `
    <section class="panel focus-panel" id="focus" aria-labelledby="focus-title">
      <div class="focus-glow" aria-hidden="true"></div>
      <div class="panel-heading focus-heading">
        <div><span class="eyebrow">MAKE SPACE TO DO YOUR BEST</span><h2 id="focus-title">Focus session</h2></div>
        <span class="sample-pill"><i></i> SAMPLE</span>
      </div>
      <div class="focus-body">
        <div class="timer-wrap">
          <div class="timer-ring" aria-hidden="true"><div class="timer-ring-inner"><span class="timer-mode">DEEP WORK</span><strong>25:00</strong><span class="timer-hint">SESSION PREVIEW</span></div></div>
        </div>
        <div class="focus-details">
          <span class="focus-label">A little more presence.</span>
          <h3>One thing at a time.</h3>
          <p>Your next break is in 25 minutes. Settle in, take a breath, and begin.</p>
          <div class="focus-goal">
            <div class="focus-goal-copy"><span>Daily focus goal</span><strong>2h 40m <small>/ 4h</small></strong></div>
            <div class="progress-track" role="progressbar" aria-label="Sample daily focus goal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="67"><span style="width: 67%"></span></div>
          </div>
          <div class="focus-actions"><button class="button-primary" type="button">${icon('play')} Start a session</button><button class="icon-button focus-more" type="button" aria-label="More focus options">${icon('more')}</button></div>
        </div>
      </div>
      <div class="focus-footer"><span>${icon('clock')} 4 sessions today</span><span class="footer-divider"></span><span>${icon('sparkles')} 1h 20m until your goal</span></div>
    </section>
  `
}

function renderHeader(profile) {
  const currentDate = new Date()
  const date = new Intl.DateTimeFormat('en', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(currentDate)

  return `
    <header class="topbar">
      <div class="greeting">
        <span class="eyebrow">YOUR DAILY RESET</span>
        <h1>Good evening, <em data-profile-name>${escapeHtml(profile.displayName)}</em></h1>
        <p>${date} <span>·</span> A little progress goes a long way.</p>
      </div>
      <div class="topbar-actions">
        <label class="search-field">${icon('search')}<input type="search" placeholder="Search anything..." aria-label="Search dashboard" /><kbd>⌘ K</kbd></label>
        <button class="icon-button notification-button" type="button" aria-label="Notifications">${icon('bell')}<i></i></button>
        <button class="avatar-button" type="button" aria-label="${escapeHtml(`${profile.displayName} profile`)}">${renderProfileAvatar(profile, 'avatar-large')}</button>
      </div>
    </header>
  `
}

function renderMetricSection() {
  return `
    <section class="metrics-grid" aria-label="Daily overview">
      <div class="sample-note">${icon('sparkles')} SAMPLE DASHBOARD DATA</div>
      ${dashboardData.metrics.map(renderMetric).join('')}
    </section>
  `
}

export function renderDashboard(profile) {
  return `
    ${renderSidebar(profile)}
    <main class="main-content" id="dashboard">
      ${renderHeader(profile)}
      ${renderMetricSection()}
      <div class="dashboard-grid">
        <div class="dashboard-column dashboard-column-main">${renderFocus()}${renderWeeklyChart()}</div>
        <div class="dashboard-column dashboard-column-side">${renderTasks()}${renderGoals()}</div>
      </div>
      ${renderEvolution()}
      <footer class="page-footer"><span>EVOLVE · Become better. Every day.</span><span>Designed for your next chapter.</span></footer>
    </main>
  `
}
