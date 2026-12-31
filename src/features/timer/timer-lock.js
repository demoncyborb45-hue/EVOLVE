export const TIMER_LOCK_NAME = 'evolve.timer.controller.v1'

export function createWebLockProvider(lockManager = globalThis.navigator?.locks) {
  return {
    acquire() {
      if (!lockManager || typeof lockManager.request !== 'function') {
        return Promise.resolve({ acquired: false, reason: 'unsupported' })
      }

      return new Promise((resolve, reject) => {
        let releaseLock
        let settled = false
        const held = new Promise((release) => {
          releaseLock = release
        })

        lockManager
          .request(TIMER_LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
            if (!lock) {
              settled = true
              resolve({ acquired: false, reason: 'busy' })
              return
            }

            settled = true
            resolve({
              acquired: true,
              release: releaseLock,
            })
            await held
          })
          .catch((error) => {
            if (!settled) {
              reject(error)
            }
          })
      })
    },
  }
}
