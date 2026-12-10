import { createHash } from "crypto";
import { describe, expect, it } from "vitest";
import { handleSignRequest, signParams, VIDEO_INCOMING_TRANSFORMATION } from "../../../supabase/functions/_shared/cloudinarySign.ts";

// #1621: only a signed-in employee gets a signature, and the secret is never returned.
const SECRET = "s3cret-value-for-tests";
const employee = async () => ({ id: "e1", email: "a@b.test" });
const nobody = async () => null;
const deps = (over = {}) => ({
  requireEmployee: employee,
  apiKey: "key-123",
  apiSecret: SECRET,
  now: () => 1_767_225_600_000,
  ...over,
});
const post = (body, raw) =>
  new Request("http://x.test/", { method: "POST", body: raw ?? JSON.stringify(body) });

describe("cloudinary-upload-sign", () => {
  it("refuses a caller who is not a signed-in employee", async () => {
    const res = await handleSignRequest(post({ uploadPreset: "p" }), deps({ requireEmployee: nobody }), {});
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(SECRET);
  });

  it("refuses before reading the body", async () => {
    const res = await handleSignRequest(post(null, "not json"), deps({ requireEmployee: nobody }), {});
    expect(res.status).toBe(401);
  });

  it("refuses a bad body and a bad preset name", async () => {
    expect((await handleSignRequest(post(null, "not json"), deps(), {})).status).toBe(400);
    expect((await handleSignRequest(post({}), deps(), {})).status).toBe(400);
    expect((await handleSignRequest(post({ uploadPreset: "a&b=c" }), deps(), {})).status).toBe(400);
  });

  it("refuses non-POST requests and fails closed without the server secrets", async () => {
    const get = new Request("http://x.test/", { method: "GET" });
    expect((await handleSignRequest(get, deps(), {})).status).toBe(405);
    const res = await handleSignRequest(post({ uploadPreset: "p" }), deps({ apiSecret: "" }), {});
    expect(res.status).toBe(500);
  });

  it("returns a correct Cloudinary signature and never the secret", async () => {
    const res = await handleSignRequest(post({ uploadPreset: "my_preset" }), deps(), {});
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(SECRET);
    const body = JSON.parse(text);
    const expected = createHash("sha1")
      .update(`timestamp=1767225600&upload_preset=my_preset${SECRET}`)
      .digest("hex");
    expect(body).toMatchObject({ success: true, signature: expected, timestamp: 1767225600, api_key: "key-123" });
  });

  it("signs the 720p rule into a video upload, and only when asked", async () => {
    const res = await handleSignRequest(post({ uploadPreset: "my_preset", video: true }), deps(), {});
    const body = await res.json();
    expect(body.transformation).toBe(VIDEO_INCOMING_TRANSFORMATION);
    const expected = createHash("sha1")
      .update(`timestamp=1767225600&transformation=${VIDEO_INCOMING_TRANSFORMATION}&upload_preset=my_preset${SECRET}`)
      .digest("hex");
    expect(body.signature).toBe(expected);

    for (const video of [undefined, false, "true", 1]) {
      const plain = await (await handleSignRequest(post({ uploadPreset: "my_preset", video }), deps(), {})).json();
      expect(plain.transformation).toBeUndefined();
    }
  });

  it("signs params in sorted order", async () => {
    const a = await signParams({ upload_preset: "p", timestamp: 1 }, SECRET);
    const b = await signParams({ timestamp: 1, upload_preset: "p" }, SECRET);
    expect(a).toBe(b);
  });
});
