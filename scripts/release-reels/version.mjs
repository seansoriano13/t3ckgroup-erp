import { readFileSync } from "node:fs"

/** The newest version in the release notes, or ERP_VERSION when the ERP being filmed is another branch's. */
export const readChangelogVersion = () => process.env.ERP_VERSION ?? JSON.parse(readFileSync(new URL("../../src/data/changelog.json", import.meta.url), "utf8"))[0].version
