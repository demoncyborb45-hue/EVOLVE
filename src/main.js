import './style.css'
import { renderDashboard } from './components/dashboard.js'
import { renderProfileSettings } from './components/profile-settings.js'
import { loadProfile, saveDisplayName } from './features/profile/profile-service.js'
import { escapeHtml } from './utils/escape-html.js'

const app = document.querySelector('#app')

if (!app) {
  throw new Error('The dashboard root element #app was not found.')
}

let profile
try {
  profile = loadProfile()
} catch (error) {
  const message = error instanceof Error ? error.message : 'Your profile could not be loaded.'
  app.innerHTML = `<main class="profile-storage-error" role="alert"><h1>Profile unavailable</h1><p>${escapeHtml(message)}</p></main>`
}

if (profile) {
  app.innerHTML = `${renderDashboard(profile)}${renderProfileSettings()}`

  const settingsDialog = app.querySelector('#settings')
  const displayNameInput = app.querySelector('#display-name')
  const saveStatus = app.querySelector('#profile-save-status')
  const profileForm = app.querySelector('#profile-form')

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

  app.addEventListener('click', (event) => {
    const closeButton = event.target.closest('[data-close-settings]')
    if (closeButton) {
      settingsDialog.close()
      return
    }

    const navLink = event.target.closest('[data-nav]')
    if (!navLink) {
      return
    }

    if (navLink.dataset.nav === 'settings') {
      event.preventDefault()
      setActiveNavigation(navLink)
      displayNameInput.value = profile.displayName
      displayNameInput.removeAttribute('aria-invalid')
      saveStatus.textContent = ''
      saveStatus.classList.remove('is-error')
      settingsDialog.showModal()
      return
    }

    setActiveNavigation(navLink)
  })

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
    app.querySelector('.avatar-button').setAttribute('aria-label', `${profile.displayName} profile`)
    displayNameInput.removeAttribute('aria-invalid')
    saveStatus.classList.remove('is-error')
    saveStatus.textContent = 'Display name saved.'
  })
}
