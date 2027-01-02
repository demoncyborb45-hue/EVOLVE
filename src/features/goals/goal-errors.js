export class GoalError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class GoalValidationError extends GoalError {
  constructor(message, options) {
    super(message, 'GOAL_VALIDATION_ERROR', options)
  }
}

export class GoalIdentifierError extends GoalError {
  constructor(message, options) {
    super(message, 'GOAL_IDENTIFIER_ERROR', options)
  }
}

export class GoalNotFoundError extends GoalError {
  constructor(id) {
    super(`Goal "${id}" was not found.`, 'GOAL_NOT_FOUND')
    this.goalId = id
  }
}

export class GoalStorageError extends GoalError {
  constructor(message, options) {
    super(message, 'GOAL_STORAGE_ERROR', options)
  }
}

export class GoalServiceDisposedError extends GoalError {
  constructor() {
    super('This goal service has been disposed.', 'GOAL_SERVICE_DISPOSED')
  }
}
