import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_DISPLAY_NAME, loadProfile, saveDisplayName } from '../src/features/profile/profile-service.js'

function createStorage(initialValue = null) {
  let value = initialValue

  return {
    getItem(key) {
      assert.equal(key, 'evolve.profile')
      return value
    },
    setItem(key, nextValue) {
      assert.equal(key, 'evolve.profile')
      value = nextValue
    },
    get value() {
      return value
    },
  }
}

test('uses the default profile only when no saved profile exists', () => {
  assert.deepEqual(loadProfile(createStorage()), {
    displayName: DEFAULT_DISPLAY_NAME,
    initials: 'EU',
  })
})

test('trims, saves, reloads, and derives initials from the display name', () => {
  const storage = createStorage()
  const result = saveDisplayName('  Maya Chen  ', storage)

  assert.equal(result.ok, true)
  assert.deepEqual(result.profile, { displayName: 'Maya Chen', initials: 'MC' })
  assert.deepEqual(loadProfile(storage), result.profile)
})

test('rejects blank names and preserves other saved profile settings', () => {
  const storage = createStorage(JSON.stringify({ displayName: 'Maya Chen', theme: 'forest' }))
  const invalidResult = saveDisplayName('   ', storage)

  assert.deepEqual(invalidResult, { ok: false, message: 'Enter a display name before saving.' })
  assert.equal(saveDisplayName('Noah Kim', storage).ok, true)
  assert.deepEqual(JSON.parse(storage.value), { displayName: 'Noah Kim', theme: 'forest' })
})
