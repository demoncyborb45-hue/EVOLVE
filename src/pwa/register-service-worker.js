const RELEASE_ID =
  typeof __EVOLVE_APP_RELEASE_ID__ === 'string'
    ? __EVOLVE_APP_RELEASE_ID__
    : 'development'
const PWA_ENABLED =
  typeof __EVOLVE_PWA_ENABLED__ !== 'undefined' && __EVOLVE_PWA_ENABLED__

function setStatus(element, message, state) {
  if (!element) {
    return
  }
  element.textContent = message
  element.dataset.state = state
  element.hidden = false
}

function requestShellStatus(worker, MessageChannelConstructor) {
  if (typeof MessageChannelConstructor !== 'function') {
    return Promise.resolve(null)
  }

  return new Promise((resolve) => {
    const channel = new MessageChannelConstructor()
    const timeout = setTimeout(() => {
      channel.port1.close()
      resolve(null)
    }, 5000)

    channel.port1.onmessage = (event) => {
      clearTimeout(timeout)
      channel.port1.close()
      resolve(event.data)
    }
    worker.postMessage(
      { type: 'EVOLVE_GET_SHELL_STATUS' },
      [channel.port2],
    )
  })
}

export async function registerPwa({
  serviceWorkerContainer = globalThis.navigator?.serviceWorker,
  location = globalThis.location,
  navigatorObject = globalThis.navigator,
  statusElement = globalThis.document?.querySelector('#pwa-status'),
  MessageChannelConstructor = globalThis.MessageChannel,
  releaseId = RELEASE_ID,
  enabled = PWA_ENABLED,
  baseUrl = '/',
} = {}) {
  if (!enabled) {
    return { registered: false, reason: 'development' }
  }

  if (!serviceWorkerContainer || !location?.href) {
    setStatus(
      statusElement,
      'Offline support is unavailable in this browser. EVOLVE can continue online, but offline launch is not guaranteed.',
      'warning',
    )
    return { registered: false, reason: 'unsupported' }
  }

  let shellReady = false
  let updateReady = false
  const renderStatus = () => {
    if (updateReady) {
      setStatus(
        statusElement,
        'A verified EVOLVE update is ready. Close all EVOLVE tabs and reopen the app to apply it safely.',
        'update',
      )
      return
    }

    if (navigatorObject?.onLine === false) {
      setStatus(
        statusElement,
        shellReady
          ? 'Offline. The cached EVOLVE application shell is ready.'
          : 'Offline, and the EVOLVE application shell is not verified. Reconnect before relying on offline access.',
        shellReady ? 'ready' : 'warning',
      )
      return
    }

    setStatus(
      statusElement,
      shellReady
        ? 'Online. The EVOLVE application shell is cached for offline use.'
        : 'Preparing offline support. Do not rely on offline launch until setup completes.',
      shellReady ? 'ready' : 'pending',
    )
  }

  const updateShellStatus = async (worker) => {
    if (!worker) {
      shellReady = false
      renderStatus()
      return
    }

    const status = await requestShellStatus(worker, MessageChannelConstructor)
    shellReady =
      status?.type === 'EVOLVE_SHELL_STATUS' &&
      status.complete === true &&
      status.releaseId === releaseId
    renderStatus()
  }

  renderStatus()
  try {
    const serviceWorkerUrl = new URL(`${baseUrl}sw.js`, location.href)
    const scope = new URL(baseUrl, location.href).pathname
    const registration = await serviceWorkerContainer.register(
      serviceWorkerUrl.href,
      { scope, updateViaCache: 'none' },
    )

    const checkForWaitingUpdate = () => {
      if (registration.waiting && registration.waiting !== registration.active) {
        updateReady = true
        renderStatus()
      }
    }
    const monitorInstallingWorker = () => {
      const installing = registration.installing
      if (!installing) {
        return
      }
      installing.addEventListener('statechange', () => {
        if (
          installing.state === 'installed' &&
          serviceWorkerContainer.controller
        ) {
          checkForWaitingUpdate()
        }
        if (installing.state === 'activated') {
          updateShellStatus(installing)
        }
      })
    }

    registration.addEventListener('updatefound', monitorInstallingWorker)
    monitorInstallingWorker()
    checkForWaitingUpdate()

    serviceWorkerContainer.addEventListener('controllerchange', () => {
      updateReady = false
      updateShellStatus(registration.active)
    })

    if (registration.active) {
      await updateShellStatus(registration.active)
    }

    const updateNetworkStatus = () => renderStatus()
    globalThis.addEventListener?.('online', updateNetworkStatus)
    globalThis.addEventListener?.('offline', updateNetworkStatus)

    return { registered: true, registration, releaseId }
  } catch (error) {
    setStatus(
      statusElement,
      `Offline setup failed (${error instanceof Error ? error.message : String(error)}). EVOLVE can continue in this session, but offline launch is not guaranteed.`,
      'warning',
    )
    return { registered: false, reason: 'registration-failed', error }
  }
}
