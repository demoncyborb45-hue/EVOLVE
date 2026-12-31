import { icon } from './icons.js'

export function renderProfileSettings() {
  return `
    <dialog class="settings-dialog" id="settings" aria-labelledby="settings-title">
      <div class="settings-dialog-header">
        <div>
          <span class="eyebrow">MAKE EVOLVE YOURS</span>
          <h2 id="settings-title">Settings</h2>
        </div>
        <button class="icon-button" type="button" data-close-settings aria-label="Close settings">${icon('close')}</button>
      </div>
      <div class="settings-layout">
        <nav class="settings-nav" aria-label="Settings sections">
          <span class="settings-nav-label">YOUR SPACE</span>
          <button class="settings-tab is-active" type="button" aria-current="page">${icon('profile')} Profile</button>
        </nav>
        <section class="settings-section" aria-labelledby="profile-settings-title">
          <span class="eyebrow">PROFILE</span>
          <h3 id="profile-settings-title">Personal details</h3>
          <p class="settings-description">A few details to make your space feel like yours.</p>
          <form id="profile-form">
            <label class="settings-field" for="display-name">
              <span>Display name</span>
              <input id="display-name" name="displayName" type="text" maxlength="60" autocomplete="name" required aria-describedby="display-name-hint profile-save-status" />
            </label>
            <p class="field-hint" id="display-name-hint">This name appears in your greeting and beside your profile avatar.</p>
            <p class="form-message" id="profile-save-status" role="status" aria-live="polite"></p>
            <div class="settings-actions">
              <button class="button-secondary" type="button" data-close-settings>Cancel</button>
              <button class="button-primary" type="submit">${icon('check')} Save changes</button>
            </div>
          </form>
        </section>
      </div>
    </dialog>
  `
}
