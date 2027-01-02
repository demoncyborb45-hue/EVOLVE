import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, relative, sep } from 'node:path'
import process from 'node:process'
import { defineConfig } from 'vite'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))
const packageMetadata = JSON.parse(
  readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
)

function getReleaseId() {
  const configuredRelease = process.env.VITE_APP_RELEASE_ID?.trim()
  return configuredRelease || `${packageMetadata.version}-${Date.now()}`
}

export function normalizeBasePath(base) {
  if (base === undefined || base === null || base === '') {
    return '/'
  }
  const withLeadingSlash = base.startsWith('/') ? base : `/${base}`
  return withLeadingSlash.endsWith('/') ? withLeadingSlash : `${withLeadingSlash}/`
}

export function projectAssetPath(base, fileName) {
    const normalizedBase = normalizeBasePath(base)
  const normalizedFileName = fileName
    .replace(/^\.?\//, '')
    .replace(/^\/+/, '')
  return normalizedBase === '/'
    ? `/${normalizedFileName}`
    : `${normalizedBase}${normalizedFileName}`
}

export function rewriteManifestForBase(manifest, base) {
  const normalizedBase = normalizeBasePath(base)
  return {
    ...manifest,
    id: normalizedBase,
    start_url: normalizedBase,
    scope: normalizedBase,
    icons: Array.isArray(manifest.icons)
      ? manifest.icons.map((icon) => ({
          ...icon,
          src: projectAssetPath(normalizedBase, icon.src),
        }))
      : [],
  }
}

function listFiles(directory) {
  if (!statSync(directory).isDirectory()) {
    return [directory]
  }

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    listFiles(resolve(directory, entry.name)),
  )
}

function createPrecacheManifestPlugin(releaseId, base) {
  return {
    name: 'evolve-precache-manifest',
    apply: 'build',
    writeBundle(outputOptions) {
      const outputDirectory = resolve(
        projectRoot,
        outputOptions.dir || 'dist',
      )
    const normalizedBase = normalizeBasePath(base)
      const serviceWorkerPath = resolve(outputDirectory, 'sw.js')
      const serviceWorker = readFileSync(serviceWorkerPath, 'utf8')
      const releasePlaceholder = "'__EVOLVE_APP_RELEASE_ID__'"
      if (!serviceWorker.includes(releasePlaceholder)) {
        throw new Error('The service worker is missing its release identity placeholder.')
      }
      writeFileSync(
        serviceWorkerPath,
        serviceWorker.replace(releasePlaceholder, JSON.stringify(releaseId)),
      )

      const assets = listFiles(outputDirectory)
        .filter((filePath) => {
          const fileName = relative(outputDirectory, filePath)
            .split(sep)
            .join('/')
          return (
            fileName !== 'sw.js' &&
            fileName !== 'precache-manifest.json' &&
            !fileName.endsWith('.map')
          )
        })
        .map((filePath) => {
          const fileName = relative(outputDirectory, filePath)
            .split(sep)
            .join('/')
          return projectAssetPath(normalizedBase, fileName)
        })
        .sort()

      const indexPath = projectAssetPath(normalizedBase, 'index.html')
      const manifestPath = projectAssetPath(normalizedBase, 'manifest.webmanifest')
      if (!assets.includes(indexPath) || !assets.includes(manifestPath)) {
        throw new Error('The offline shell is missing its HTML or web manifest.')
      }

      const manifestFilePath = resolve(outputDirectory, 'manifest.webmanifest')
      const sourceManifest = JSON.parse(readFileSync(manifestFilePath, 'utf8'))
      writeFileSync(
        manifestFilePath,
        `${JSON.stringify(rewriteManifestForBase(sourceManifest, normalizedBase), null, 2)}\n`,
      )

      const rewrittenAssets = assets.map((asset) =>
        asset === manifestPath
          ? manifestPath
          : asset,
      )
      writeFileSync(
        resolve(outputDirectory, 'precache-manifest.json'),
        `${JSON.stringify({ releaseId, assets: rewrittenAssets }, null, 2)}\n`,
      )
    },
  }
}

export default defineConfig(() => {
  const releaseId = getReleaseId()
  const base = process.env.npm_lifecycle_event === 'dev' ? '/' : '/EVOLVE/'

  return {
    base,
    define: {
      __EVOLVE_APP_RELEASE_ID__: JSON.stringify(releaseId),
      __EVOLVE_PWA_ENABLED__: 'true',
    },
    plugins: [createPrecacheManifestPlugin(releaseId, base)],
  }
})
