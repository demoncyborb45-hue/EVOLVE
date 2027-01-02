import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'

import {
  normalizeBasePath,
  projectAssetPath,
  rewriteManifestForBase,
} from '../vite.config.js'

const serviceWorkerSource = await readFile(
  new URL('../public/sw.js', import.meta.url),
  'utf8',
)
const manifest = JSON.parse(
  await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'),
)

function createCacheStorage() {
  const storage = new Map()
  return {
    async open(name) {
      if (!storage.has(name)) {
        const entries = new Map()
        storage.set(name, {
          async addAll(urls) {
            for (const url of urls) {
              const response = await storage.fetcher(url)
              if (!response.ok) {
                throw new TypeError(`Failed to execute 'addAll' for ${url}.`)
              }
              entries.set(url, response)
            }
          },
          async match(request) {
            const key = typeof request === 'string' ? request : request.url
            return entries.get(key)?.clone()
          },
          async put(request, response) {
            const key = typeof request === 'string' ? request : request.url
            entries.set(key, response.clone())
          },
          async delete(request) {
            const key = typeof request === 'string' ? request : request.url
            return entries.delete(key)
          },
        })
      }
      return storage.get(name)
    },
    async keys() {
      return [...storage.keys()]
    },
    async delete(name) {
      return storage.delete(name)
    },
    setFetcher(fetcher) {
      storage.fetcher = fetcher
    },
    storage,
  }
}

function createWorker({
  releaseId,
  assets = ['/index.html', '/manifest.webmanifest', '/assets/app.js'],
  caches = createCacheStorage(),
  failAsset,
} = {}) {
  const listeners = new Map()
  const scopeUrl = 'http://evolve.test/'
  let networkAvailable = true
  const fetch = async (request) => {
    if (!networkAvailable) {
      throw new TypeError('Network unavailable')
    }

    const url = new URL(typeof request === 'string' ? request : request.url)
    if (url.pathname === '/precache-manifest.json') {
      return new Response(JSON.stringify({ releaseId, assets }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.pathname === failAsset) {
      return new Response('asset missing', { status: 404 })
    }
    return new Response(`cached:${url.pathname}`)
  }
  caches.setFetcher(fetch)
  const source = serviceWorkerSource.replace(
    "'__EVOLVE_APP_RELEASE_ID__'",
    JSON.stringify(releaseId),
  )
  const self = {
    location: { href: `${scopeUrl}sw.js` },
    registration: { scope: scopeUrl, active: null },
    addEventListener(type, listener) {
      listeners.set(type, listener)
    },
  }
  vm.runInNewContext(source, {
    self,
    caches,
    fetch,
    URL,
    Response,
    Date,
    encodeURIComponent,
  })

  async function dispatch(type, event = {}) {
    let lifetime
    let response
    event.waitUntil = (promise) => {
      lifetime = promise
    }
    event.respondWith = (promise) => {
      response = promise
    }
    listeners.get(type)?.(event)
    if (lifetime) {
      await lifetime
    }
    if (response) {
      return response
    }
  }

  return {
    caches,
    dispatch,
    setNetworkAvailable(value) {
      networkAvailable = value
    },
  }
}

async function install(worker) {
  await worker.dispatch('install')
}

async function activate(worker) {
  await worker.dispatch('activate')
}

test('web manifest declares a valid application shell and existing icon', async () => {
  assert.equal(manifest.name, 'EVOLVE')
  assert.equal(manifest.start_url, './')
  assert.equal(manifest.scope, './')
  assert.equal(manifest.id, './')
  assert.ok(manifest.icons.length > 0)
  for (const icon of manifest.icons) {
    assert.match(icon.type, /^image\//)
    await readFile(new URL(`../public/${icon.src}`, import.meta.url))
  }
})

test('GitHub Pages base and manifest paths remain inside the EVOLVE scope', () => {
  const base = normalizeBasePath('/EVOLVE/')
  assert.equal(base, '/EVOLVE/')
  assert.equal(projectAssetPath(base, 'index.html'), '/EVOLVE/index.html')
  assert.equal(projectAssetPath(base, 'manifest.webmanifest'), '/EVOLVE/manifest.webmanifest')
  assert.equal(projectAssetPath(base, 'assets/app.js'), '/EVOLVE/assets/app.js')
  assert.equal(projectAssetPath('/', 'assets/app.js'), '/assets/app.js')

  const productionManifest = rewriteManifestForBase(manifest, base)
  assert.equal(productionManifest.id, '/EVOLVE/')
  assert.equal(productionManifest.start_url, '/EVOLVE/')
  assert.equal(productionManifest.scope, '/EVOLVE/')
  assert.equal(productionManifest.icons[0].src, '/EVOLVE/icons/evolve.svg')
  assert.ok(
    ['/EVOLVE/index.html', '/EVOLVE/manifest.webmanifest', '/EVOLVE/assets/app.js']
      .every((asset) => asset.startsWith('/EVOLVE/')),
  )
})

test('installation verifies and caches the full shell before activation', async () => {
  const worker = createWorker({ releaseId: 'release-1' })
  await install(worker)

  const cache = worker.caches.storage.get('evolve-shell-release-1')
  assert.ok(cache)
  assert.ok(await cache.match('http://evolve.test/index.html'))
  assert.ok(await cache.match('http://evolve.test/manifest.webmanifest'))
  assert.ok(await cache.match('http://evolve.test/__evolve_shell_complete__'))

  assert.equal(worker.caches.storage.has('evolve-control'), false)
  await activate(worker)
  const control = worker.caches.storage.get('evolve-control')
  assert.equal(
    await (await control.match('http://evolve.test/__evolve_active_release__')).text(),
    'release-1',
  )
})

test('failed update preserves the previously active release cache', async () => {
  const caches = createCacheStorage()
  const oldWorker = createWorker({ releaseId: 'release-1', caches })
  await install(oldWorker)
  await activate(oldWorker)
  const oldCache = caches.storage.get('evolve-shell-release-1')

  const updateWorker = createWorker({
    releaseId: 'release-2',
    caches,
    failAsset: '/assets/app.js',
  })
  await assert.rejects(install(updateWorker), /Failed to execute 'addAll'/)
  assert.equal(caches.storage.get('evolve-shell-release-1'), oldCache)
  assert.equal(caches.storage.has('evolve-shell-release-2'), false)
  assert.equal(
    await (await caches.storage.get('evolve-control').match('http://evolve.test/__evolve_active_release__')).text(),
    'release-1',
  )
})

test('an installed update stays staged until activation and keeps release caches separate', async () => {
  const caches = createCacheStorage()
  const oldWorker = createWorker({ releaseId: 'release-1', caches })
  await install(oldWorker)
  await activate(oldWorker)
  const updateWorker = createWorker({ releaseId: 'release-2', caches })

  await install(updateWorker)
  assert.equal(caches.storage.has('evolve-shell-release-1'), true)
  assert.equal(caches.storage.has('evolve-shell-release-2'), true)
  assert.equal(
    await (await caches.storage.get('evolve-control').match('http://evolve.test/__evolve_active_release__')).text(),
    'release-1',
  )

  await activate(updateWorker)
  assert.equal(
    await (await caches.storage.get('evolve-control').match('http://evolve.test/__evolve_active_release__')).text(),
    'release-2',
  )
})

test('offline navigation loads from a complete shell and reports missing assets explicitly', async () => {
  const worker = createWorker({ releaseId: 'release-1' })
  await install(worker)
  worker.setNetworkAvailable(false)

  const navigationResponse = await worker.dispatch('fetch', {
    request: {
      method: 'GET',
      mode: 'navigate',
      url: 'http://evolve.test/',
    },
  })
  assert.equal(navigationResponse.status, 200)
  assert.equal(await navigationResponse.text(), 'cached:/index.html')

  const cache = worker.caches.storage.get('evolve-shell-release-1')
  await cache.delete('http://evolve.test/assets/app.js')
  const missingNavigation = await worker.dispatch('fetch', {
    request: {
      method: 'GET',
      mode: 'navigate',
      url: 'http://evolve.test/',
    },
  })
  assert.equal(missingNavigation.status, 503)
  assert.match(await missingNavigation.text(), /cached application is incomplete/i)

  const missingAsset = await worker.dispatch('fetch', {
    request: {
      method: 'GET',
      mode: 'no-cors',
      url: 'http://evolve.test/assets/app.js',
    },
  })
  assert.equal(missingAsset.status, 503)
})

test('incomplete cache from interrupted installation is replaced on retry', async () => {
  const caches = createCacheStorage()
  caches.storage.set('evolve-shell-release-1', {
    async match() {
      return undefined
    },
    async addAll() {
      throw new Error('Unexpected reuse of incomplete cache')
    },
  })

  const worker = createWorker({ releaseId: 'release-1', caches })
  await install(worker)
  assert.ok(
    await caches.storage
      .get('evolve-shell-release-1')
      .match('http://evolve.test/__evolve_shell_complete__'),
  )
})

test('service worker never accesses or mutates application data stores', () => {
  assert.equal(/\b(?:indexedDB|localStorage)\b/.test(serviceWorkerSource), false)
})
