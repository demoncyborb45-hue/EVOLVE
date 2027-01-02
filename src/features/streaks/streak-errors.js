export class StreakError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class StreakValidationError extends StreakError {
  constructor(message, options) {
    super(message, 'STREAK_VALIDATION_ERROR', options)
  }
}

export class StreakIdentifierError extends StreakError {
  constructor(message, options) {
    super(message, 'STREAK_IDENTIFIER_ERROR', options)
  }
}

export class StreakStorageError extends StreakError {
  constructor(message, options) {
    super(message, 'STREAK_STORAGE_ERROR', options)
  }
}

export class StreakServiceDisposedError extends StreakError {
  constructor() {
    super('This streak service has been disposed.', 'STREAK_SERVICE_DISPOSED')
  }
}
