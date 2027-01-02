export const TIMER_SYNC_CHANNEL_NAME = 'evolve.timer.sync.v1'
export const TIMER_SYNC_GENERATION_KEY = 'evolve.timer.syncGeneration.v1'
export const TIMER_SYNC_GENERATION_COUNTER_KEY = 'evolve.timer.syncGenerationCounter.v1'

function createGeneration() {
  const cryptoProvider = globalThis.crypto
  if (typeof cryptoProvider?.randomUUID === 'function') {
    return cryptoProvider.randomUUID()
  }
  if (typeof cryptoProvider?.getRandomValues === 'function') {
    const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
    return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  throw new Error('Secure randomness is unavailable for timer ownership generation.')
}

function resolveStorage(storage) {
  if (storage !== undefined) {
    return storage
  }
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function createTimerSyncProvider({
  channelFactory,
  storage,
  generationFactory = createGeneration,
} = {}) {
  let channel = null
  let initializationError = null
  let disposed = false
  let ownershipClaimed = false
  let ownedGeneration = null
  const sharedStorage = resolveStorage(storage)

  const createChannel = channelFactory ??
    (typeof globalThis.window !== 'undefined' && typeof globalThis.BroadcastChannel === 'function'
      ? (name) => new globalThis.BroadcastChannel(name)
      : null)

  if (createChannel) {
    try {
      channel = createChannel(TIMER_SYNC_CHANNEL_NAME)
    } catch (error) {
      initializationError = error
    }
  }

  return {
    get supported() {
      return channel !== null
    },
    get error() {
      return initializationError
    },
    claimOwnership() {
      if (!sharedStorage) {
        throw new Error('Timer synchronization generation storage is unavailable.')
      }
      if (ownershipClaimed) {
        throw new Error('This synchronization provider has already claimed an ownership generation.')
      }

      const storedCounter = sharedStorage.getItem(TIMER_SYNC_GENERATION_COUNTER_KEY)
      const currentCounter = storedCounter === null ? 0 : Number(storedCounter)
      if (!Number.isSafeInteger(currentCounter) || currentCounter < 0 || currentCounter === Number.MAX_SAFE_INTEGER) {
        throw new Error('The timer ownership generation counter is invalid or exhausted.')
      }
      const nextCounter = String(currentCounter + 1)
      sharedStorage.setItem(TIMER_SYNC_GENERATION_COUNTER_KEY, nextCounter)
      if (sharedStorage.getItem(TIMER_SYNC_GENERATION_COUNTER_KEY) !== nextCounter) {
        throw new Error('Could not advance the timer ownership generation counter.')
      }

      const entropy = generationFactory()
      if (typeof entropy !== 'string' || entropy.length === 0) {
        throw new Error('The timer ownership generation factory must return a non-empty string.')
      }
      const generation = `${nextCounter}:${entropy}`
      sharedStorage.setItem(TIMER_SYNC_GENERATION_KEY, generation)
      ownershipClaimed = true
      ownedGeneration = generation
      if (sharedStorage.getItem(TIMER_SYNC_GENERATION_KEY) !== generation) {
        throw new Error('Could not establish a timer synchronization generation.')
      }
      return generation
    },
    getCurrentGeneration() {
      if (!sharedStorage) {
        throw new Error('Timer synchronization generation storage is unavailable.')
      }
      const generation = sharedStorage.getItem(TIMER_SYNC_GENERATION_KEY)
      return typeof generation === 'string' && generation.length > 0 ? generation : null
    },
    isCurrentGeneration(generation) {
      if (!sharedStorage) {
        throw new Error('Timer synchronization generation storage is unavailable.')
      }
      return typeof generation === 'string' &&
        generation.length > 0 &&
        sharedStorage.getItem(TIMER_SYNC_GENERATION_KEY) === generation
    },
    releaseOwnership(generation) {
      if (!sharedStorage) {
        throw new Error('Timer synchronization generation storage is unavailable.')
      }
      if (generation === ownedGeneration && sharedStorage.getItem(TIMER_SYNC_GENERATION_KEY) === generation) {
        sharedStorage.removeItem(TIMER_SYNC_GENERATION_KEY)
      }
    },
    subscribe(listener, onError = () => {}) {
      if (typeof listener !== 'function') {
        throw new TypeError('subscribe(listener) requires a function.')
      }
      if (!channel || disposed) {
        return () => {}
      }

      const onMessage = (event) => listener(event.data)
      const onMessageError = (event) => onError(event)
      channel.addEventListener('message', onMessage)
      channel.addEventListener('messageerror', onMessageError)
      return () => {
        channel?.removeEventListener('message', onMessage)
        channel?.removeEventListener('messageerror', onMessageError)
      }
    },
    publish(message) {
      if (channel && !disposed) {
        channel.postMessage(message)
      }
    },
    dispose() {
      if (disposed) {
        return
      }
      disposed = true
      channel?.close()
      channel = null
    },
  }
}
