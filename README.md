# EVOLVE
A personal productivity and focus management application.

Tagline: Become better. Every day.

## Features

- Dashboard with live Task, Goal, Focus, Streak and productivity-score summaries.
- Pomodoro, countdown and stopwatch Timer modes.
- Task creation, completion, reopening, editing and deletion.
- Goal creation, progress updates, editing and deletion.
- Local profile display-name settings.
- Analytics charts for recorded focus time, saved scores, retained Task completions
  and recorded Streak active days.
- Responsive desktop, tablet and mobile navigation.
- Production PWA manifest, service-worker registration and application-shell caching.

## Technology

- Vite.
- Vanilla JavaScript, HTML and CSS.
- Node.js built-in test runner.
- LocalStorage-backed Task and Goal services.
- PWA and service-worker foundation.

## Requirements

- Node.js 20 or newer.
- A browser with ES modules, service-worker and local-storage support.

## Installation

```powershell
Set-Location C:\Projects\EVOLVE-RELEASE
npm.cmd install
```

## Local development

```powershell
npm.cmd run dev
```

Development builds do not register the production service worker.

## Tests

Run the complete integrated suite:

```powershell
npm.cmd test
```

Run PWA-only tests:

```powershell
npm.cmd run test:pwa
```

Run JavaScript syntax and diff checks:

```powershell
node --check src\main.js
node --check src\pwa\register-service-worker.js
node --check public\sw.js
git diff --check
```

## Production build

```powershell
npm.cmd run build
npm.cmd run preview
```

The preview command starts the local production build. Production PWA behavior
requires an HTTP(S) origin and a browser that supports service workers.
`file://` pages are not a supported service-worker deployment.

When testing the production build locally, open
`http://127.0.0.1:4173/EVOLVE/` for the project-base preview.

## GitHub Pages deployment

The repository includes `.github/workflows/deploy.yml` for the project site:
`https://demoncyborb45-hue.github.io/EVOLVE/`.

Production builds use the `/EVOLVE/` Vite base path. Local `npm.cmd run dev`
continues to use `/`, while `npm.cmd run build` produces project-scoped asset,
manifest and precache paths.

The workflow runs tests and builds before uploading `dist` to GitHub Pages.
It deploys only after a successful build and test run. The repository Settings
must enable Pages with GitHub Actions as the deployment source. This
configuration does not deploy or publish anything automatically until changes
are merged into `main` and the workflow is authorized to run.

## Offline and PWA behavior

EVOLVE caches the production application shell and required static assets after
a successful online load. The first visit must be online. Browser cache eviction,
private browsing behavior, storage limits and browser-specific service-worker
policies can affect offline availability. EVOLVE does not guarantee offline
availability in every situation.

New application caches are staged before activation. A waiting update remains
waiting while older EVOLVE clients may still be active. The application does
not force-refresh, skip waiting or claim every open tab. Installation and
updates do not delete application user data.

## Storage and deferred functionality

Task and Goal services remain LocalStorage-backed. IndexedDB preparation and
migration are not activated for production. Task/Goal storage-authority
cutover remains blocked until a separate controlled release boundary exists.

Activity Coordinator processing is disabled because the browser-only
architecture does not establish a safe shared cross-tab Streak write fence.

The initial release does not include Daily Journal, Arena, EXP or levels,
Achievement Gallery, Daily Quiz, Daily Puzzle, cloud synchronization,
authentication, notifications delivery or a Calendar backend.
