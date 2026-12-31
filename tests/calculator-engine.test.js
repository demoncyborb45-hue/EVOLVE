import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CalculatorCalculationError,
  CalculatorClockError,
  CalculatorStorageError,
  CalculatorValidationError,
  createCalculatorService,
  formatCalculatorResult,
} from '../src/features/calculator/index.js'

class MemoryStorage {
  #values = new Map()

  getItem(key) {
    return this.#values.has(key) ? this.#values.get(key) : null
  }

  setItem(key, value) {
    this.#values.set(key, String(value))
  }

  setRaw(key, value) {
    this.#values.set(key, value)
  }
}

function createHarness({ storage = new MemoryStorage(), config, clock } = {}) {
  let time = Date.parse('2026-12-31T12:00:00.000Z')
  let tick = 0
  const service = createCalculatorService({
    storage,
    config,
    clock: clock ?? (() => time + tick++),
  })
  return { service, storage, setTime: (value) => { time = value } }
}

test('evaluates arithmetic, remainder, decimals, signs, and operator precedence', () => {
  const { service } = createHarness()
  assert.equal(service.evaluate('1 + 2 * 3'), 7)
  assert.equal(service.evaluate('(1 + 2) * 3'), 9)
  assert.equal(service.evaluate('10 / 4'), 2.5)
  assert.equal(service.evaluate('10 % 4'), 2)
  assert.equal(service.evaluate('-5 % 2'), -1)
  assert.equal(service.evaluate('.5 + 1.25'), 1.75)
  assert.equal(service.evaluate('1e2 + 2.5e-1'), 100.25)
  assert.equal(service.evaluate('-2^2'), -4)
  assert.equal(service.evaluate('(-2)^2'), 4)
  assert.equal(service.evaluate('2^3^2'), 512)
  assert.equal(service.evaluate('2^-2'), 0.25)
  assert.equal(service.evaluate('--3'), 3)
})

test('supports scientific functions, constants, factorials, and real-valued results', () => {
  const { service } = createHarness()
  assert.equal(service.evaluate('square(3)'), 9)
  assert.equal(service.evaluate('sqrt(81)'), 9)
  assert.equal(service.evaluate('cube(-2)'), -8)
  assert.equal(service.evaluate('pow(2, 8)'), 256)
  assert.equal(service.evaluate('reciprocal(4)'), 0.25)
  assert.equal(service.evaluate('percent(25)'), 0.25)
  assert.equal(service.evaluate('abs(-3.5)'), 3.5)
  assert.equal(service.evaluate('5!'), 120)
  assert.equal(service.evaluate('factorial(0)'), 1)
  assert.equal(service.evaluate('ln(e)'), 1)
  assert.equal(service.evaluate('log10(1000)'), 3)
  assert.equal(service.evaluate('sin(pi / 2)'), 1)
  assert.equal(service.evaluate('cos(pi)'), -1)
  assert.ok(Math.abs(service.evaluate('tan(pi / 4)') - 1) < 1e-14)
  assert.equal(service.evaluate('π + pi'), 2 * Math.PI)
})

test('supports configurable radians and degrees and rejects tangent singularities', () => {
  const { service } = createHarness()
  assert.ok(Math.abs(service.evaluate('sin(pi / 2)') - 1) < 1e-14)
  service.updateSettings({ angleMode: 'degrees' })
  assert.ok(Math.abs(service.evaluate('sin(90)') - 1) < 1e-14)
  assert.equal(service.evaluate('cos(180)'), -1)
  const tangent = service.calculate('tan(90)')
  assert.equal(tangent.ok, false)
  assert.equal(tangent.error.code, 'CALCULATOR_DOMAIN_ERROR')
  service.updateSettings({ angleMode: 'radians' })
  assert.equal(service.getSettings().angleMode, 'radians')
})

test('preserves numerical precision while formatting a concise display result', () => {
  const { service } = createHarness()
  const result = service.calculate('0.1 + 0.2')
  assert.equal(result.ok, true)
  assert.equal(result.result, 0.30000000000000004)
  assert.equal(result.formattedResult, '0.3')
  assert.equal(formatCalculatorResult(1 / 3), '0.333333333333')
  assert.equal(formatCalculatorResult(-0), '0')
  service.updateSettings({ precision: 5 })
  assert.equal(service.calculate('1 / 3').formattedResult, '0.33333')
})

test('returns structured failures and never saves failed expressions', () => {
  const { service } = createHarness()
  const success = service.calculate('2 + 2')
  assert.equal(success.ok, true)
  const failure = service.calculate('1 / 0')
  assert.equal(failure.ok, false)
  assert.equal(failure.expression, '1 / 0')
  assert.equal(failure.error.code, 'CALCULATOR_DIVISION_BY_ZERO')
  assert.equal(Object.hasOwn(failure, 'timestamp'), false)
  assert.equal(service.getHistory().length, 1)
  assert.throws(
    () => service.evaluate('1 / 0'),
    (error) =>
      error instanceof CalculatorCalculationError &&
      error.code === 'CALCULATOR_DIVISION_BY_ZERO',
  )
})

test('rejects malformed expressions and arbitrary JavaScript-like input safely', () => {
  const { service } = createHarness()
  for (const expression of [
    '',
    '1 +',
    '(1 + 2',
    '1 + 2)',
    '2(3)',
    'unknown(1)',
    'sqrt()',
    'pow(1)',
    '1,2',
    'globalThis.process.exit()',
    '1; 2',
    '1 ** 2',
    '.',
  ]) {
    const result = service.calculate(expression)
    assert.equal(result.ok, false, expression)
    assert.equal(typeof result.error.code, 'string')
  }
})

test('rejects invalid domains, division by zero, exponent violations, and overflow', () => {
  const { service } = createHarness()
  const cases = [
    ['1 / 0', 'CALCULATOR_DIVISION_BY_ZERO'],
    ['1 % 0', 'CALCULATOR_DIVISION_BY_ZERO'],
    ['sqrt(-1)', 'CALCULATOR_DOMAIN_ERROR'],
    ['ln(0)', 'CALCULATOR_DOMAIN_ERROR'],
    ['log10(-1)', 'CALCULATOR_DOMAIN_ERROR'],
    ['reciprocal(0)', 'CALCULATOR_DIVISION_BY_ZERO'],
    ['(-2)^0.5', 'CALCULATOR_DOMAIN_ERROR'],
    ['0^0', 'CALCULATOR_DOMAIN_ERROR'],
    ['0^-1', 'CALCULATOR_DOMAIN_ERROR'],
    ['1e308 * 2', 'CALCULATOR_OVERFLOW'],
    ['1e999', 'CALCULATOR_OVERFLOW'],
    ['1e-324', 'CALCULATOR_UNDERFLOW'],
    ['2^10001', 'CALCULATOR_EXPONENT_LIMIT'],
    ['171!', 'CALCULATOR_DOMAIN_ERROR'],
    ['1.5!', 'CALCULATOR_DOMAIN_ERROR'],
  ]
  for (const [expression, code] of cases) {
    const result = service.calculate(expression)
    assert.equal(result.ok, false, expression)
    assert.equal(result.error.code, code, expression)
  }
  assert.equal(service.calculate('170!').ok, true)
})

test('enforces expression length and parser nesting limits', () => {
  const { service: short } = createHarness({
    config: { maxExpressionLength: 8 },
  })
  const tooLong = short.calculate('123456789')
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.error.code, 'CALCULATOR_EXPRESSION_TOO_LONG')

  const { service: shallow } = createHarness({
    config: { maxNestingDepth: 2 },
  })
  const tooDeep = shallow.calculate('(((1)))')
  assert.equal(tooDeep.ok, false)
  assert.equal(tooDeep.error.code, 'CALCULATOR_NESTING_LIMIT')
  assert.equal(shallow.evaluate('(1 + 2)'), 3)
})

test('persists successful calculations, reloads them newest-first, and enforces limits', () => {
  const { service, storage } = createHarness({ config: { historyLimit: 2 } })
  const first = service.calculate('1 + 1')
  const second = service.calculate('2 + 2')
  const third = service.calculate('3 + 3')
  assert.equal(first.timestamp < second.timestamp, true)
  assert.equal(third.ok, true)
  assert.deepEqual(
    service.getHistory().map(({ expression, result }) => [expression, result]),
    [['3 + 3', 6], ['2 + 2', 4]],
  )
  assert.equal(service.getHistory({ limit: 1 })[0].expression, '3 + 3')
  const stored = JSON.parse(storage.getItem('evolve.calculator.history.v1'))
  assert.equal(stored.schemaVersion, 1)
  assert.equal(stored.records.length, 2)

  const restored = createCalculatorService({
    storage,
    config: { historyLimit: 2 },
    clock: () => Date.parse('2027-01-01T00:00:00.000Z'),
  })
  assert.deepEqual(restored.getHistory(), service.getHistory())
})

test('injects clock and storage deterministically; evaluate does not create history', () => {
  let clockCalls = 0
  const storage = new MemoryStorage()
  const { service } = createHarness({
    storage,
    clock: () => {
      clockCalls += 1
      return 1_800_000_000_000
    },
  })
  assert.equal(service.evaluate('40 + 2'), 42)
  assert.equal(clockCalls, 0)
  assert.equal(service.calculate('bad(').ok, false)
  assert.equal(clockCalls, 0)
  const result = service.calculate('40 + 2')
  assert.equal(result.timestamp, 1_800_000_000_000)
  assert.equal(clockCalls, 1)
  assert.equal(service.getHistory().length, 1)
})

test('clearHistory preserves the versioned envelope and removes all successful records', () => {
  const { service, storage } = createHarness()
  service.calculate('1 + 2')
  assert.deepEqual(service.clearHistory(), { cleared: true })
  assert.deepEqual(service.getHistory(), [])
  assert.deepEqual(
    JSON.parse(storage.getItem('evolve.calculator.history.v1')),
    { schemaVersion: 1, records: [] },
  )
})

test('leaves malformed or semantically invalid stored history untouched', () => {
  const storage = new MemoryStorage()
  storage.setRaw('evolve.calculator.history.v1', '{broken json')
  assert.throws(
    () => createCalculatorService({ storage }),
    CalculatorStorageError,
  )
  assert.equal(storage.getItem('evolve.calculator.history.v1'), '{broken json')

  const invalid = JSON.stringify({
    schemaVersion: 1,
    records: [{ expression: '1', result: null, formattedResult: '1', timestamp: 1 }],
  })
  storage.setRaw('evolve.calculator.history.v1', invalid)
  assert.throws(
    () => createCalculatorService({ storage }),
    CalculatorStorageError,
  )
  assert.equal(storage.getItem('evolve.calculator.history.v1'), invalid)

  storage.setRaw('evolve.calculator.history.v1', JSON.stringify({
    schemaVersion: 99,
    records: [],
  }))
  assert.throws(
    () => createCalculatorService({ storage }),
    CalculatorStorageError,
  )
  assert.equal(
    JSON.parse(storage.getItem('evolve.calculator.history.v1')).schemaVersion,
    99,
  )
})

test('surfaces storage failures without returning an unpersisted successful calculation', () => {
  const readFailure = {
    getItem() { throw new Error('read failed') },
    setItem() {},
  }
  assert.throws(
    () => createCalculatorService({ storage: readFailure }),
    CalculatorStorageError,
  )

  const writeFailure = {
    getItem() { return null },
    setItem() { throw new Error('quota exceeded') },
  }
  const { service } = createHarness({ storage: writeFailure })
  assert.throws(() => service.calculate('2 + 2'), CalculatorStorageError)

  const corruptAfterInit = new MemoryStorage()
  const calculator = createCalculatorService({ storage: corruptAfterInit })
  corruptAfterInit.setRaw('evolve.calculator.history.v1', 'corrupt')
  assert.throws(() => calculator.calculate('3 + 3'), CalculatorStorageError)
  assert.equal(corruptAfterInit.getItem('evolve.calculator.history.v1'), 'corrupt')
})

test('updates settings atomically, trims history, and supports disabling history', () => {
  const { service, storage } = createHarness({ config: { historyLimit: 3 } })
  service.calculate('1')
  service.calculate('2')
  service.calculate('3')
  const settings = service.updateSettings({
    historyLimit: 2,
    angleMode: 'degrees',
  })
  assert.equal(settings.historyLimit, 2)
  assert.equal(settings.angleMode, 'degrees')
  assert.deepEqual(
    service.getHistory().map((record) => record.expression),
    ['3', '2'],
  )
  assert.equal(
    JSON.parse(storage.getItem('evolve.calculator.history.v1')).records.length,
    2,
  )

  service.updateSettings({ historyLimit: 0 })
  assert.deepEqual(service.getHistory(), [])
  assert.equal(service.calculate('90').ok, true)
  assert.equal(
    JSON.parse(storage.getItem('evolve.calculator.history.v1')).records.length,
    2,
  )
  service.updateSettings({ historyLimit: 4 })
  assert.equal(service.getHistory().length, 2)
})

test('validates configuration, updates, history queries, and clock failures', () => {
  for (const config of [
    { angleMode: 'turns' },
    { precision: 0 },
    { precision: 22 },
    { historyLimit: -1 },
    { historyLimit: 1001 },
    { maxExpressionLength: 0 },
    { maxExpressionLength: 4097 },
    { maxNestingDepth: 129 },
    { maxExponentMagnitude: 0 },
    { unexpected: true },
  ]) {
    assert.throws(
      () => createCalculatorService({ storage: new MemoryStorage(), config }),
      CalculatorValidationError,
    )
  }

  const { service } = createHarness()
  const before = service.getSettings()
  assert.throws(() => service.updateSettings(null), CalculatorValidationError)
  assert.throws(
    () => service.updateSettings({ precision: 99 }),
    CalculatorValidationError,
  )
  assert.deepEqual(service.getSettings(), before)
  assert.throws(() => service.getHistory({ limit: 0 }), CalculatorValidationError)
  assert.throws(
    () => createCalculatorService({
      storage: new MemoryStorage(),
      clock: () => { throw new Error('clock failed') },
    }).calculate('1 + 1'),
    CalculatorClockError,
  )
})

test('history limit zero disables persistence without requiring a storage implementation', () => {
  const service = createCalculatorService({
    config: { historyLimit: 0 },
    clock: () => 1,
  })
  assert.equal(service.calculate('2 + 2').result, 4)
  assert.deepEqual(service.getHistory(), [])
})
