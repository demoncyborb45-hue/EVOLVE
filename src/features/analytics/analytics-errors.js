export class AnalyticsValidationError extends Error {
  constructor(message, options = {}) {
    super(message, options)
    this.name = 'AnalyticsValidationError'
    this.code = 'ANALYTICS_VALIDATION_ERROR'
  }
}

export class AnalyticsSourceError extends Error {
  constructor(source, message, options = {}) {
    super(message, options)
    this.name = 'AnalyticsSourceError'
    this.code = 'ANALYTICS_SOURCE_ERROR'
    this.source = source
  }
}
