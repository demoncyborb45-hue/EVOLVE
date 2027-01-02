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

function listFiles(directory) {
  if (!statSync(directory).isDirectory()) {
    return [directory]
  }

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    listFiles(resolve(directory, entry.name)),
  )
}

function createPrecacheManifestPlugin(releaseId) {
  return {
    name: 'evolve-precache-manifest',
    apply: 'build',
    writeBundle(outputOptions) {
      const outputDirectory = resolve(
        projectRoot,
        outputOptions.dir || 'dist',
      )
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
          return `/${fileName}`
        })
        .sort()

      if (!assets.includes('/index.html') || !assets.includes('/manifest.webmanifest')) {
        throw new Error('The offline shell is missing its HTML or web manifest.')
      }

      writeFileSync(
        resolve(outputDirectory, 'precache-manifest.json'),
        `${JSON.stringify({ releaseId, assets }, null, 2)}\n`,
      )
    },
  }
}

export default defineConfig(() => {
  const releaseId = getReleaseId()

  return {
    define: {
      __EVOLVE_APP_RELEASE_ID__: JSON.stringify(releaseId),
      __EVOLVE_PWA_ENABLED__: 'true',
    },
    plugins: [createPrecacheManifestPlugin(releaseId)],
  }
})
