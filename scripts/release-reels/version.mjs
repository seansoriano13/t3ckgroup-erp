import { readFileSync } from "node:fs"

/** The newest version in What's New, staging-only entries included. */
export const readChangelogVersion = () => JSON.parse(readFileSync(new URL("../../src/data/changelog.json", import.meta.url), "utf8"))[0].version
