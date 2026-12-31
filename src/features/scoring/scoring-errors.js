export class ScoringError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class ScoringValidationError extends ScoringError {
  constructor(message, options) {
    super(message, 'SCORING_VALIDATION_ERROR', options)
  }
}

export class ScoringStorageError extends ScoringError {
  constructor(message, options) {
    super(message, 'SCORING_STORAGE_ERROR', options)
  }
}

export class ScoringSourceError extends ScoringError {
  constructor(source, message, options) {
    super(message, 'SCORING_SOURCE_ERROR', options)
    this.source = source
  }
}
