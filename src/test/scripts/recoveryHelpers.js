/** Shared by the recovery copy's tests (spec #1829). */
import { spawnSync } from "node:child_process"
import { vi } from "vitest"

export const hasOpenssl = spawnSync("openssl", ["version"]).status === 0

/** The outside storage, held in memory. `lastModified` is when the object was put, by `clock`. */
export function memoryStore({ clock = () => new Date() } = {}) {
  const objects = new Map()
  const written = new Map()
  return {
    objects,
    written,
    put: vi.fn(async (key, body) => {
      objects.set(key, Buffer.from(body))
      written.set(key, clock())
    }),
    get: async (key) => objects.get(key),
    list: async (prefix = "") =>
      [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length, lastModified: written.get(key) })),
  }
}
