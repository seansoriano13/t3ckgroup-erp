// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import { createS3Store } from "../../../scripts/lib/s3Store.mjs"

describe("the storage client", () => {
  const options = { endpoint: "https://storage.example.test/", bucket: "b", accessKeyId: "a", secretAccessKey: "s", retryDelayMs: 0 }
  const page = (key, more) => new Response(
    `<ListBucketResult><IsTruncated>${more}</IsTruncated>` +
    (more ? "<NextContinuationToken>n&amp;1</NextContinuationToken>" : "") +
    `<Contents><Key>${key}</Key><LastModified>2027-01-01T00:00:00.000Z</LastModified><Size>5</Size></Contents></ListBucketResult>`)

  it("follows every page of a listing", async () => {
    const urls = []
    const fetchImpl = async (request) => {
      urls.push(request.url)
      return urls.length === 1 ? page("daily/a", true) : page("daily/b", false)
    }
    const objects = await createS3Store({ ...options, fetchImpl }).list("daily/")
    expect(objects.map((o) => o.key)).toEqual(["daily/a", "daily/b"])
    expect(urls[1]).toContain("continuation-token=n%261")
  })

  it("retries a server error, and gives up on a refusal without naming the address", async () => {
    const flaky = vi.fn().mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValue(new Response("ok"))
    expect((await createS3Store({ ...options, fetchImpl: flaky }).get("k")).toString()).toBe("ok")
    const refused = vi.fn().mockResolvedValue(new Response("", { status: 403 }))
    await expect(createS3Store({ ...options, fetchImpl: refused }).put("k", "x")).rejects.toThrow(/^Storage upload failed \(HTTP 403\)\.$/)
    expect(refused).toHaveBeenCalledTimes(1)
  })
})
