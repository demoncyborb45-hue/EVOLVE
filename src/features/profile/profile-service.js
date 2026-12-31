export const DEFAULT_DISPLAY_NAME = 'Evolve User'

const PROFILE_STORAGE_KEY = 'evolve.profile'
const MAX_DISPLAY_NAME_LENGTH = 60

function resolveStorage(storage) {
  if (storage) {
    return storage
  }

  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    throw new Error('EVOLVE cannot access this browser’s local storage.')
  }

  throw new Error('EVOLVE cannot access this browser’s local storage.')
}

function makeProfile(displayName) {
  const words = displayName.trim().split(/\s+/)
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0].toLocaleUpperCase())
    .join('')

  return { displayName, initials }
}

function parseStoredProfile(serialized) {
  let storedProfile

  try {
    storedProfile = JSON.parse(serialized)
  } catch {
    throw new Error('The saved profile is unreadable. Clear the EVOLVE profile data in local storage to continue.')
  }

  if (
    !storedProfile ||
    typeof storedProfile !== 'object' ||
    Array.isArray(storedProfile) ||
    typeof storedProfile.displayName !== 'string' ||
    !storedProfile.displayName.trim() ||
    storedProfile.displayName.trim().length > MAX_DISPLAY_NAME_LENGTH
  ) {
    throw new Error('The saved profile is invalid. Clear the EVOLVE profile data in local storage to continue.')
  }

  return storedProfile
}

export function loadProfile(storage) {
  const profileStorage = resolveStorage(storage)
  let serialized

  try {
    serialized = profileStorage.getItem(PROFILE_STORAGE_KEY)
  } catch {
    throw new Error('EVOLVE could not read your profile from local storage.')
  }

  if (serialized === null) {
    return makeProfile(DEFAULT_DISPLAY_NAME)
  }

  const storedProfile = parseStoredProfile(serialized)
  return makeProfile(storedProfile.displayName.trim())
}

export function saveDisplayName(value, storage) {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, message: 'Enter a display name before saving.' }
  }

  const displayName = value.trim()
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH) {
    return { ok: false, message: `Display names must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.` }
  }

  let profileStorage
  let storedProfile = {}

  try {
    profileStorage = resolveStorage(storage)
    const serialized = profileStorage.getItem(PROFILE_STORAGE_KEY)
    if (serialized !== null) {
      storedProfile = parseStoredProfile(serialized)
    }
  } catch {
    return { ok: false, message: 'Your saved profile could not be read, so the display name was not changed.' }
  }

  const profile = makeProfile(displayName)
  try {
    profileStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ ...storedProfile, displayName }))
  } catch {
    return { ok: false, message: 'The display name could not be saved in this browser. Check local storage and try again.' }
  }

  return { ok: true, profile }
}
