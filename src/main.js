import './style.css'
import './features/timer/timer-ui.css'
import { renderDashboard, updateDashboardInsights } from './components/dashboard.js'
import { formatGoalError, mountGoalUI } from './components/goal-panel.js'
import { renderProfileSettings } from './components/profile-settings.js'
import { formatTaskError, mountTaskUI } from './components/task-panel.js'
import { loadProfile, saveDisplayName } from './features/profile/profile-service.js'
import { createGoalService } from './features/goals/index.js'
import {
  createDashboardDataBinding,
  createDashboardIntegration,
} from './features/dashboard/dashboard-integration.js'
import { createTaskService } from './features/tasks/index.js'
import { createTimerService } from './features/timer/index.js'
import { mountTimerUI } from './features/timer/timer-ui.js'
import { registerPwa } from './pwa/register-service-worker.js'
import { escapeHtml } from './utils/escape-html.js'
import { icon } from './components/icons.js'

const app = document.querySelector('#app')

if (!app) {
  throw new Error('The dashboard root element #app was not found.')
}

registerPwa({ baseUrl: import.meta.env.BASE_URL })

let profile
try {
  profile = loadProfile()
} catch (error) {
  const message = error instanceof Error ? error.message : 'Your profile could not be loaded.'
  app.innerHTML = `<main class="profile-storage-error" role="alert"><h1>Profile unavailable</h1><p>${escapeHtml(message)}</p></main>`
}

if (profile) {
  let taskService = null
  let tasks = []
  let taskError = ''
  let goalService = null
  let goals = []
  let goalError = ''

  try {
    taskService = createTaskService()
    tasks = taskService.getTasks()
  } catch (error) {
    taskService?.dispose()
    taskService = null
    taskError = `Tasks are unavailable. ${formatTaskError(error)}`
  }

  try {
    goalService = createGoalService()
    goals = goalService.getGoals()
  } catch (error) {
    goalService?.dispose()
    goalService = null
    goalError = `Goals are unavailable. ${formatGoalError(error)}`
  }

  const dashboardIntegration = createDashboardIntegration({
    taskService,
    goalService,
  })
  let selectedAnalyticsMetric = 'focusTimeMs'
  const initialInsights = dashboardIntegration.getSnapshot(
    null,
    selectedAnalyticsMetric,
  )
  const dashboardDataBinding = createDashboardDataBinding({
    streakService: dashboardIntegration.streakService,
  })
  app.innerHTML = `${renderDashboard(profile, {
    tasks,
    taskError,
    goals,
    goalError,
    insightsSnapshot: initialInsights,
  })}${renderProfileSettings()}`

  const settingsDialog = app.querySelector('#settings')
  const displayNameInput = app.querySelector('#display-name')
  const saveStatus = app.querySelector('#profile-save-status')
  const profileForm = app.querySelector('#profile-form')
  const searchInput = app.querySelector('[data-dashboard-search]')
  const searchStatus = app.querySelector('[data-dashboard-search-status]')
  const sidebar = app.querySelector('.sidebar')
  const sidebarToggle = app.querySelector('[data-sidebar-toggle]')

  sidebarToggle.addEventListener('click', () => {
    const isCollapsed = !app.classList.contains('sidebar-collapsed')
    app.classList.toggle('sidebar-collapsed', isCollapsed)
    sidebar.classList.toggle('is-collapsed', isCollapsed)
    sidebarToggle.setAttribute('aria-expanded', String(!isCollapsed))
    sidebarToggle.setAttribute(
      'aria-label',
      isCollapsed ? 'Expand sidebar' : 'Collapse sidebar',
    )
    sidebarToggle.setAttribute(
      'title',
      isCollapsed ? 'Expand sidebar' : 'Collapse sidebar',
    )
    sidebarToggle.innerHTML = isCollapsed
      ? icon('chevronRight')
      : icon('chevronLeft')
  })

  function setActiveNavigation(activeLink) {
    app.querySelectorAll('[data-nav]').forEach((link) => {
      const isActive = link === activeLink
      link.classList.toggle('is-active', isActive)
      if (isActive) {
        link.setAttribute('aria-current', 'page')
      } else {
        link.removeAttribute('aria-current')
      }
    })
  }

  function setActiveNavigationByTarget(target) {
    const link = [...app.querySelectorAll('[data-nav]')].find(
      (item) => item.dataset.nav === target,
    )
    if (link) {
      setActiveNavigation(link)
    }
  }

  function syncActiveNavigationFromScroll() {
    if (settingsDialog.open) {
      return
    }

    const marker = Math.min(window.innerHeight * 0.34, 190)
    let current = null
    let currentTop = Number.NEGATIVE_INFINITY
    for (const link of app.querySelectorAll('[data-nav]')) {
      if (link.dataset.nav === 'settings' || link.dataset.nav === 'dashboard') {
        continue
      }
      const section = document.getElementById(link.dataset.nav)
      if (!section) {
        continue
      }
      const bounds = section.getBoundingClientRect()
      if (bounds.top <= marker && bounds.bottom > marker && bounds.top > currentTop) {
        current = link
        currentTop = bounds.top
      }
    }

    if (current) {
      setActiveNavigation(current)
    } else if (window.scrollY < 80) {
      setActiveNavigationByTarget('dashboard')
    } else if (
      window.scrollY + window.innerHeight >=
      document.documentElement.scrollHeight - 2
    ) {
      setActiveNavigationByTarget('analytics')
    }
  }

  function openSettings() {
    setActiveNavigationByTarget('settings')
    displayNameInput.value = profile.displayName
    displayNameInput.removeAttribute('aria-invalid')
    saveStatus.textContent = ''
    saveStatus.classList.remove('is-error')
    settingsDialog.showModal()
    displayNameInput.focus()
  }

  function applyDashboardSearch() {
    const query = searchInput.value.trim().toLocaleLowerCase()
    let matches = 0
    for (const row of app.querySelectorAll('[data-task-row], [data-goal-row]')) {
      const matchesQuery = query === ''
        || row.textContent.toLocaleLowerCase().includes(query)
      row.hidden = !matchesQuery
      if (matchesQuery) {
        matches += 1
      }
    }

    searchStatus.hidden = query === ''
    searchStatus.textContent = query === ''
      ? ''
      : matches > 0
        ? `Found ${matches} matching task or goal item${matches === 1 ? '' : 's'}.`
        : 'No tasks or goals match your search.'
  }

  function onSearchShortcut(event) {
    if (
      (event.ctrlKey || event.metaKey)
      && !event.altKey
      && event.key.toLocaleLowerCase() === 'k'
    ) {
      event.preventDefault()
      searchInput.focus()
    }
  }

  app.addEventListener('input', (event) => {
    if (event.target === searchInput) {
      applyDashboardSearch()
    }
  })

  app.addEventListener('change', (event) => {
    if (event.target.matches('[data-analytics-metric]')) {
      selectedAnalyticsMetric = event.target.value
      refreshDashboardInsights()
    }
  })

  app.addEventListener('click', (event) => {
    const focusSettingsLink = event.target.closest('[data-open-focus-settings]')
    if (focusSettingsLink) {
      event.preventDefault()
      const timerSettings = app.querySelector('[data-timer-settings]')
      timerSettings.open = true
      settingsDialog.close()
      window.location.hash = 'focus'
      const focusPanel = app.querySelector('#focus')
      focusPanel?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      setActiveNavigationByTarget('focus')
      return
    }

    const closeButton = event.target.closest('[data-close-settings]')
    if (closeButton) {
      settingsDialog.close()
      return
    }

    const settingsTrigger = event.target.closest('[data-open-settings]')
    if (settingsTrigger) {
      openSettings()
      return
    }

    const navLink = event.target.closest('[data-nav]')
    if (!navLink) {
      return
    }

    if (navLink.dataset.nav === 'settings') {
      event.preventDefault()
      openSettings()
      return
    }

    setActiveNavigation(navLink)
  })

  window.addEventListener('keydown', onSearchShortcut)
  window.addEventListener('scroll', syncActiveNavigationFromScroll, { passive: true })
  window.addEventListener('resize', syncActiveNavigationFromScroll)
  window.addEventListener('hashchange', () => {
    const target = window.location.hash.slice(1)
    if (target && target !== 'settings') {
      setActiveNavigationByTarget(target)
    }
  })
  settingsDialog.addEventListener('close', syncActiveNavigationFromScroll)
  syncActiveNavigationFromScroll()

  profileForm.addEventListener('submit', (event) => {
    event.preventDefault()

    const result = saveDisplayName(displayNameInput.value)
    if (!result.ok) {
      displayNameInput.setAttribute('aria-invalid', 'true')
      saveStatus.classList.add('is-error')
      saveStatus.textContent = result.message
      return
    }

    profile = result.profile
    app.querySelectorAll('[data-profile-name]').forEach((element) => {
      element.textContent = profile.displayName
    })
    app.querySelectorAll('[data-profile-initials]').forEach((element) => {
      element.textContent = profile.initials
    })
    app.querySelector('.avatar-button').setAttribute(
      'aria-label',
      `${profile.displayName} profile settings`,
    )
    displayNameInput.removeAttribute('aria-invalid')
    saveStatus.classList.remove('is-error')
    saveStatus.textContent = 'Display name saved.'
  })

  let disposeTimerUI = null
  let disposeTaskUI = null
  let disposeGoalUI = null
  let timerService = null

  function refreshDashboardInsights() {
    updateDashboardInsights(
      app,
      dashboardIntegration.getSnapshot(timerService, selectedAnalyticsMetric),
    )
  }

  function requestDashboardRefresh() {
    applyDashboardSearch()
    dashboardDataBinding.refresh()
  }

  function setDashboardStatus(message) {
    const status = app.querySelector('[data-dashboard-status]')
    if (status) {
      status.textContent = message
    }
  }

  function mountDashboardFeatures() {
    if (taskService && !disposeTaskUI) {
      disposeTaskUI = mountTaskUI(app, taskService, {
        onDataChange: requestDashboardRefresh,
      })
    }
    if (goalService && !disposeGoalUI) {
      disposeGoalUI = mountGoalUI(app, goalService, {
        onDataChange: requestDashboardRefresh,
      })
    }
    if (!disposeTimerUI) {
      timerService = createTimerService()
      disposeTimerUI = mountTimerUI(app, timerService, {
        onReady() {
          try {
            dashboardDataBinding.start(refreshDashboardInsights)
            setDashboardStatus(
              'LOCAL DATA · HISTORY MAY BE INCOMPLETE · ACTIVITY CAPTURE DISABLED',
            )
          } catch (error) {
            setDashboardStatus(
              `Dashboard insights could not refresh: ${error instanceof Error ? error.message : String(error)}`,
            )
          }
        },
        onDataChange: requestDashboardRefresh,
      })
    }
  }

  function disposeDashboardFeatures(event) {
    dashboardDataBinding.stop()
    disposeTaskUI?.()
    disposeTaskUI = null
    disposeGoalUI?.()
    disposeGoalUI = null
    disposeTimerUI?.()
    disposeTimerUI = null
    timerService = null
    if (!event.persisted) {
      taskService?.dispose()
      goalService?.dispose()
      dashboardIntegration.streakService?.dispose()
    }
  }

  window.addEventListener('pagehide', disposeDashboardFeatures)
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      mountDashboardFeatures()
    }
  })
  mountDashboardFeatures()
}
