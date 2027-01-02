const CACHE_PREFIX = 'evolve-shell-'
const RELEASE_ID = '__EVOLVE_APP_RELEASE_ID__'
const CACHE_NAME = `${CACHE_PREFIX}${encodeURIComponent(RELEASE_ID || 'missing')}`
const CONTROL_CACHE_NAME = 'evolve-control'
const SCOPE_URL = new URL(self.registration.scope)
const COMPLETION_MARKER_URL = new URL('__evolve_shell_complete__', SCOPE_URL).href
const ACTIVE_RELEASE_URL = new URL('__evolve_active_release__', SCOPE_URL).href

function unavailableResponse(isNavigation) {
  if (isNavigation) {
    return new Response(
      '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EVOLVE unavailable offline</title><main><h1>EVOLVE is not ready offline</h1><p>The cached application is incomplete. Reconnect to the internet and reload EVOLVE to restore a complete application shell. Your saved data has not been changed.</p></main></html>',
      {
        status: 503,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    )
  }

  return new Response(
    'EVOLVE could not load a required cached asset. Reconnect and reload to restore the application shell.',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  )
}

function normalizeAssets(assets) {
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error('The precache manifest has no application assets.')
  }

  const urls = assets.map((asset) => {
    if (typeof asset !== 'string') {
      throw new Error('The precache manifest contains an invalid asset URL.')
    }
    const url = new URL(asset, SCOPE_URL)
    if (
      url.origin !== SCOPE_URL.origin ||
      !url.pathname.startsWith(SCOPE_URL.pathname) ||
      url.search
    ) {
      throw new Error('The precache manifest contains an out-of-scope asset URL.')
    }
    return url.href
  })

  if (
    new Set(urls).size !== urls.length ||
    !urls.includes(new URL('index.html', SCOPE_URL).href) ||
    !urls.includes(new URL('manifest.webmanifest', SCOPE_URL).href)
  ) {
    throw new Error('The precache manifest is incomplete or contains duplicate assets.')
  }
  return urls
}

async function readCompleteCache(cache) {
  const marker = await cache.match(COMPLETION_MARKER_URL)
  if (!marker) {
    return null
  }

  let metadata
  try {
    metadata = await marker.json()
  } catch {
    return null
  }

  if (
    metadata.releaseId !== RELEASE_ID ||
    !Array.isArray(metadata.assets) ||
    metadata.assets.length === 0
  ) {
    return null
  }

  let assets
  try {
    assets = normalizeAssets(metadata.assets)
  } catch {
    return null
  }

  for (const asset of assets) {
    if (!(await cache.match(asset))) {
      return null
    }
  }
  return { ...metadata, assets }
}

async function loadPrecacheManifest() {
  if (!RELEASE_ID || RELEASE_ID === '__EVOLVE_APP_RELEASE_ID__') {
    throw new Error('The application release identity is missing.')
  }

  const manifestUrl = new URL('precache-manifest.json', SCOPE_URL)
  manifestUrl.searchParams.set('release', RELEASE_ID)
  const response = await fetch(manifestUrl.href, { cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`Could not load the precache manifest (${response.status}).`)
  }

  const manifest = await response.json()
  if (manifest.releaseId !== RELEASE_ID) {
    throw new Error('The precache manifest does not match this application release.')
  }

  return {
    releaseId: manifest.releaseId,
    assets: normalizeAssets(manifest.assets),
  }
}

async function installRelease() {
  const names = await caches.keys()
  const cacheAlreadyExists = names.includes(CACHE_NAME)

  if (cacheAlreadyExists) {
    const existingCache = await caches.open(CACHE_NAME)
    const complete = await readCompleteCache(existingCache)
    if (complete) {
      return
    }

    const controlCache = await caches.open(CONTROL_CACHE_NAME)
    const activeReleaseResponse = await controlCache.match(ACTIVE_RELEASE_URL)
    const activeRelease = activeReleaseResponse
      ? await activeReleaseResponse.text()
      : null
    if (activeRelease === RELEASE_ID) {
      throw new Error(
        'The active release cache is incomplete; it was preserved and will not be overwritten.',
      )
    }

    await caches.delete(CACHE_NAME)
  }

  const manifest = await loadPrecacheManifest()
  const cache = await caches.open(CACHE_NAME)

  try {
    await cache.addAll(manifest.assets)
    await cache.put(
      COMPLETION_MARKER_URL,
      new Response(
        JSON.stringify({
          releaseId: manifest.releaseId,
          assets: manifest.assets,
          installedAt: Date.now(),
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    )
  } catch (error) {
    await caches.delete(CACHE_NAME)
    throw error
  }

  if (!(await readCompleteCache(cache))) {
    await caches.delete(CACHE_NAME)
    throw new Error('The application shell did not pass its post-cache verification.')
  }
}

async function cleanupOldShellCaches() {
  const names = (await caches.keys()).filter(
    (name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME,
  )
  const validCaches = []

  for (const name of names) {
    const cache = await caches.open(name)
    const marker = await cache.match(COMPLETION_MARKER_URL)
    if (!marker) {
      await caches.delete(name)
      continue
    }

    try {
      const metadata = await marker.json()
      if (Array.isArray(metadata.assets) && metadata.assets.length > 0) {
        validCaches.push({ name, installedAt: metadata.installedAt || 0 })
      } else {
        await caches.delete(name)
      }
    } catch {
      await caches.delete(name)
    }
  }

  validCaches.sort((left, right) => right.installedAt - left.installedAt)
  for (const cache of validCaches.slice(1)) {
    await caches.delete(cache.name)
  }
}

async function shellStatus() {
  const cache = await caches.open(CACHE_NAME)
  const metadata = await readCompleteCache(cache)
  return {
    type: 'EVOLVE_SHELL_STATUS',
    releaseId: RELEASE_ID,
    complete: metadata !== null,
    assetCount: metadata?.assets.length || 0,
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(installRelease())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      if (!(await readCompleteCache(cache))) {
        throw new Error('The new release cache is incomplete; activation was stopped.')
      }
      const controlCache = await caches.open(CONTROL_CACHE_NAME)
      await controlCache.put(
        ACTIVE_RELEASE_URL,
        new Response(RELEASE_ID, {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      )
      try {
        await cleanupOldShellCaches()
      } catch (error) {
        console.error('EVOLVE could not clean up old application caches.', error)
      }
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'EVOLVE_GET_SHELL_STATUS' || !event.ports?.[0]) {
    return
  }

  event.waitUntil(
    shellStatus()
      .then((status) => event.ports[0].postMessage(status))
      .catch((error) =>
        event.ports[0].postMessage({
          type: 'EVOLVE_SHELL_STATUS',
          releaseId: RELEASE_ID,
          complete: false,
          error: error.message,
        }),
      ),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const requestUrl = new URL(request.url)
  if (
    request.method !== 'GET' ||
    requestUrl.origin !== SCOPE_URL.origin ||
    !requestUrl.pathname.startsWith(SCOPE_URL.pathname)
  ) {
    return
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME)
        const metadata = await readCompleteCache(cache)
        if (!metadata) {
          return unavailableResponse(true)
        }
        return (
          (await cache.match(new URL('index.html', SCOPE_URL).href)) ||
          unavailableResponse(true)
        )
      })(),
    )
    return
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME)
      const marker = await cache.match(COMPLETION_MARKER_URL)
      if (!marker) {
        return fetch(request)
      }

      const metadata = await marker.json()
      const assetUrl = new URL(request.url)
      assetUrl.search = ''
      assetUrl.hash = ''
      if (!metadata.assets.includes(assetUrl.href)) {
        return fetch(request)
      }

      return (
        (await cache.match(assetUrl.href)) ||
        unavailableResponse(false)
      )
    })(),
  )
})
