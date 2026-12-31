import { GoalStorageError, GoalValidationError } from './goal-errors.js'
import { validateGoalCollection } from './goal-validation.js'

export const GOALS_STORAGE_KEY = 'evolve.goals.v1'
export const GOALS_SCHEMA_VERSION = 1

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

  constructor({ storage, key = GOALS_STORAGE_KEY } = {}) {
    if (typeof key !== 'string' || !key.trim()) {
      throw new GoalStorageError('Goal storage key must be a non-empty string.')
    }
    this.#storage = resolveStorage(storage)
    this.#key = key
  }

  load() {
    let serialized
    try {
      serialized = this.#storage.getItem(this.#key)
    } catch (error) {
      throw new GoalStorageError('Unable to read saved goals.', { cause: error })
    }

    if (serialized === null) {
      return []
    }

    let envelope
    try {
      envelope = JSON.parse(serialized)
    } catch (error) {
      throw new GoalStorageError(
        'Saved goals contain invalid JSON and were left untouched.',
        { cause: error },
      )
    }

    if (
      envelope === null ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      envelope.schemaVersion !== GOALS_SCHEMA_VERSION ||
      !Array.isArray(envelope.goals) ||
      Object.keys(envelope).length !== 2 ||
      !Object.hasOwn(envelope, 'schemaVersion') ||
      !Object.hasOwn(envelope, 'goals')
    ) {
      throw new GoalStorageError(
        'Saved goals have an unsupported or invalid format and were left untouched.',
      )
    }

    try {
      validateGoalCollection(envelope.goals)
    } catch (error) {
      if (!(error instanceof GoalValidationError)) {
        throw error
      }
      throw new GoalStorageError(
        'Saved goals contain invalid records and were left untouched.',
        { cause: error },
      )
    }

    return envelope.goals.map((goal) => ({ ...goal }))
  }

  save(goals) {
    try {
      validateGoalCollection(goals)
    } catch (error) {
      if (!(error instanceof GoalValidationError)) {
        throw error
      }
      throw new GoalStorageError('Refusing to save invalid goal data.', { cause: error })
    }

    try {
      this.#storage.setItem(
        this.#key,
        JSON.stringify({ schemaVersion: GOALS_SCHEMA_VERSION, goals }),
      )
    } catch (error) {
      throw new GoalStorageError('Unable to save goals.', { cause: error })
    }
  }
}
