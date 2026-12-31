import { StreakStorageError, StreakValidationError } from './streak-errors.js'
import {
  STREAK_SCHEMA_VERSION,
  STREAK_STORAGE_KEY,
  validateActivityCollection,
} from './streak-validation.js'

function resolveStorage(storage) {
  if (storage !== undefined) {
    if (
      storage === null ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      throw new StreakStorageError('A compatible storage object is required.')
    }
    return storage
  }

  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch (error) {
    throw new StreakStorageError('Browser storage is unavailable.', { cause: error })
  }

  throw new StreakStorageError('Browser storage is unavailable.')
}

export class StreakStorage {
  #storage
  #key

  constructor({ storage, key = STREAK_STORAGE_KEY } = {}) {
    if (typeof key !== 'string' || !key.trim()) {
      throw new StreakStorageError('Streak storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
  }

  load() {
    let serialized
    try {
      serialized = this.#storage.getItem(this.#key)
    } catch (error) {
      throw new StreakStorageError('Unable to read saved activity history.', {
        cause: error,
      })
    }

    if (serialized === null) {
      return []
    }

    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new StreakStorageError(
        'Saved activity history contains invalid JSON and was left untouched.',
        { cause: error },
      )
    }

    if (
      envelope === null ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      envelope.schemaVersion !== STREAK_SCHEMA_VERSION ||
      !Array.isArray(envelope.activities) ||
      Object.keys(envelope).length !== 2 ||
      !Object.hasOwn(envelope, 'schemaVersion') ||
      !Object.hasOwn(envelope, 'activities')
    ) {
      throw new StreakStorageError(
        'Saved activity history has an unsupported or invalid format and was left untouched.',
      )
    }

    try {
      validateActivityCollection(envelope.activities)
    } catch (error) {
      if (!(error instanceof StreakValidationError)) {
        throw error
      }
      throw new StreakStorageError(
        'Saved activity history contains invalid records and was left untouched.',
        { cause: error },
      )
    }

    return envelope.activities.map((activity) => ({ ...activity }))
  }

  save(activities) {
    try {
      validateActivityCollection(activities)
    } catch (error) {
      if (!(error instanceof StreakValidationError)) {
        throw error
      }
      throw new StreakStorageError('Refusing to save invalid activity data.', {
        cause: error,
      })
    }

    try {
      this.#storage.setItem(
        this.#key,
        JSON.stringify({
          schemaVersion: STREAK_SCHEMA_VERSION,
          activities,
        }),
      )
    } catch (error) {
      throw new StreakStorageError('Unable to save activity history.', {
        cause: error,
      })
    }
  }
}
