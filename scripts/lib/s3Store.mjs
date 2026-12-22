/**
 * The outside storage over the plain S3 API, path-style: any S3-compatible provider (versitygw in CI), with
 * a configurable endpoint and region and nothing provider-specific. Knows nothing about
 * what it stores. Errors name the action and the HTTP status only: keys and addresses stay out of logs.
 */
import { AwsClient } from "aws4fetch"
import { SafeError } from "./backupSettings.mjs"

const unescapeXml = (text) =>
  text.replace(/&(lt|gt|quot|apos|#39|#34|amp);/g, (_, name) =>
    ({ lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", "#34": '"', amp: "&" })[name])

const tag = (xml, name) => {
  const match = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))
  return match ? unescapeXml(match[1]) : null
}

export function storeFromEnv(env, options) {
  return createS3Store({
    endpoint: env.R2_ENDPOINT,
    bucket: env.R2_BUCKET,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    region: env.R2_REGION,
    ...options,
  })
}

export function createS3Store({ endpoint, bucket, accessKeyId, secretAccessKey, region, fetchImpl = fetch, retryDelayMs = 1000 }) {
  const signer = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: region || "auto" })
  const base = `${endpoint.replace(/\/+$/, "")}/${encodeURIComponent(bucket)}`
  const urlFor = (key) => `${base}/${key.split("/").map(encodeURIComponent).join("/")}`

  /** Retries network errors, 429 and 5xx. `read` runs inside the retry so a cut-off download is retried too. */
  async function send(action, url, init, read) {
    let status = "no answer"
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const response = await fetchImpl(await signer.sign(url, init))
        if (response.ok) return await read(response)
        status = `HTTP ${response.status}`
        if (response.status < 500 && response.status !== 429) break
      } catch {
        status = "no answer"
      }
      if (attempt < 4) await new Promise((done) => setTimeout(done, retryDelayMs * attempt))
    }
    throw new SafeError(`Storage ${action} failed (${status}).`)
  }

  return {
    put: (key, body) => send("upload", urlFor(key), { method: "PUT", body }, () => undefined),
    get: (key) => send("download", urlFor(key), {}, async (r) => Buffer.from(await r.arrayBuffer())),
    /** Every object under a prefix, following pages. */
    async list(prefix = "", { pageSize } = {}) {
      const objects = []
      let token = null
      do {
        const query = new URLSearchParams({ "list-type": "2", prefix })
        if (pageSize) query.set("max-keys", String(pageSize))
        if (token) query.set("continuation-token", token)
        const xml = await send("listing", `${base}?${query}`, {}, (r) => r.text())
        for (const [, entry] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          objects.push({ key: tag(entry, "Key"), size: Number(tag(entry, "Size")), lastModified: new Date(tag(entry, "LastModified")) })
        }
        token = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : null
        if (tag(xml, "IsTruncated") === "true" && !token) throw new SafeError("Storage listing was cut off.")
      } while (token)
      return objects
    },
  }
}
