import { GoalStorageError, GoalValidationError } from './goal-errors.js'
import {
  validateGoalActivityEvents,
  validateGoalCollection,
} from './goal-validation.js'

export const GOALS_STORAGE_KEY = 'evolve.goals.v2'
export const LEGACY_GOALS_STORAGE_KEY = 'evolve.goals.v1'
export const GOALS_SCHEMA_VERSION = 2

function resolveStorage(storage) {
  if (storage !== undefined) {
    if (
      storage === null ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      throw new GoalStorageError('A compatible storage object is required.')
    }
    return storage
  }

  try {
    if (globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch (error) {
    throw new GoalStorageError('Browser storage is unavailable.', { cause: error })
  }

  throw new GoalStorageError('Browser storage is unavailable.')
}

export class GoalStorage {
  #storage
  #key
  #legacyKey

  constructor({ storage, key } = {}) {
    const useDefaultKey = key === undefined
    key ??= GOALS_STORAGE_KEY
    if (typeof key !== 'string' || !key.trim()) {
      throw new GoalStorageError('Goal storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
    this.#legacyKey = useDefaultKey ? LEGACY_GOALS_STORAGE_KEY : null
  }

  load() {
    const serialized = this.#read(this.#key)
    if (serialized !== null) {
      return this.#parseAndMigrate(serialized, this.#key)
    }

    if (this.#legacyKey) {
      const legacySerialized = this.#read(this.#legacyKey)
      if (legacySerialized !== null) {
        return this.#parseAndMigrate(legacySerialized, this.#legacyKey)
      }
    }

    return { goals: [], activityEvents: [] }
  }

  save(goals, activityEvents = []) {
    try {
      validateGoalCollection(goals)
      validateGoalActivityEvents(activityEvents)
    } catch (error) {
      if (!(error instanceof GoalValidationError)) {
        throw error
      }
      throw new GoalStorageError('Refusing to save invalid goal data.', { cause: error })
    }

    try {
      this.#storage.setItem(
        this.#key,
        JSON.stringify({
          schemaVersion: GOALS_SCHEMA_VERSION,
          goals,
          activityEvents,
        }),
      )
    } catch (error) {
      throw new GoalStorageError('Unable to save goals.', { cause: error })
    }
  }

  #read(key) {
    try {
      return this.#storage.getItem(key)
    } catch (error) {
      throw new GoalStorageError('Unable to read saved goals.', { cause: error })
    }
  }

  #parseAndMigrate(serialized, sourceKey) {
    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new GoalStorageError(
        'Saved goals contain invalid JSON and were left untouched.',
        { cause: error },
      )
    }

    const isRecord =
      envelope !== null &&
      typeof envelope === 'object' &&
      !Array.isArray(envelope)
    const isVersionOne =
      isRecord &&
      envelope.schemaVersion === 1 &&
      Array.isArray(envelope.goals) &&
      Object.keys(envelope).length === 2 &&
      Object.hasOwn(envelope, 'schemaVersion') &&
      Object.hasOwn(envelope, 'goals')
    const isVersionTwo =
      isRecord &&
      envelope.schemaVersion === GOALS_SCHEMA_VERSION &&
      Array.isArray(envelope.goals) &&
      Array.isArray(envelope.activityEvents) &&
      Object.keys(envelope).length === 3 &&
      Object.hasOwn(envelope, 'schemaVersion') &&
      Object.hasOwn(envelope, 'goals') &&
      Object.hasOwn(envelope, 'activityEvents')

    if (!isVersionOne && !isVersionTwo) {
      throw new GoalStorageError(
        'Saved goals have an unsupported or invalid format and were left untouched.',
      )
    }

    try {
      validateGoalCollection(envelope.goals)
      const activityEvents = isVersionTwo ? envelope.activityEvents : []
      validateGoalActivityEvents(activityEvents)

      if (isVersionOne) {
        const goals = envelope.goals.map((goal) => ({ ...goal }))
        this.save(goals, [])
        return { goals, activityEvents: [] }
      }

      return {
        goals: envelope.goals.map((goal) => ({ ...goal })),
        activityEvents: envelope.activityEvents.map((event) => ({ ...event })),
      }
    } catch (error) {
      if (error instanceof GoalStorageError) {
        throw error
      }
      if (!(error instanceof GoalValidationError)) {
        throw error
      }
      throw new GoalStorageError(
        `Saved goals in "${sourceKey}" contain invalid records and were left untouched.`,
        { cause: error },
      )
    }
  }
}
