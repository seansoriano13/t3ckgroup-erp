import { describe, it, expect, vi } from "vitest";
import {
  TEST_SINK,
  readSenderConfig,
  renderEmail,
  sendQueued,
} from "../../supabase/functions/_shared/accreditationEmail.ts";

// Spec #1547, ticket #1551: the words of each supplier email, and the sender's rules.
// The email service is never called here: `post` and the database calls are fakes.
const ENV = {
  ACCREDITATION_EMAIL_MODE: "live",
  ACCREDITATION_EMAIL_API_KEY: "test-key",
  ACCREDITATION_EMAIL_FROM: "Accreditation <no-reply@company.example>",
  ACCREDITATION_APP_URL: "https://app.company.example/",
};
const row = (over = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  kind: "invite",
  to_email: "hello@harbor.example",
  company_name: "Harbor Trading",
  token: "ab".repeat(32),
  detail: null,
  attempts: 1,
  ...over,
});
const LINK = `https://app.company.example/accreditation#${"ab".repeat(32)}`;

describe("renderEmail", () => {
  it.each([
    ["invite", "invited"],
    ["submitted", "received"],
    ["returned", "needs fixing"],
    ["approved", "Certificate of Accreditation"],
    ["rejected", "not approved"],
  ])("%s carries the private link and says so", (kind, words) => {
    const mail = renderEmail(row({ kind }), "https://app.company.example/");
    expect(mail.text).toContain(LINK);
    expect(mail.html).toContain(`href="${LINK}"`);
    expect(mail.text).toContain(words);
    expect(mail.subject).toContain("Harbor Trading");
  });

  it("lists what to fix, one line each, and gives the reason for a rejection", () => {
    const fix = renderEmail(row({ kind: "returned", detail: "Mayor's Permit: blurry\nITR: wrong year" }), ENV.ACCREDITATION_APP_URL);
    expect(fix.text).toContain("Mayor's Permit: blurry\nITR: wrong year");
    expect(fix.html).toContain("Mayor&#39;s Permit: blurry<br>ITR: wrong year");
    const no = renderEmail(row({ kind: "rejected", detail: "The permit is not yours" }), ENV.ACCREDITATION_APP_URL);
    expect(no.text).toContain("The permit is not yours");
  });

  it("escapes typed values in the HTML and keeps the subject on one line", () => {
    const mail = renderEmail(
      row({ kind: "rejected", company_name: 'A <b>&"Co"\r\nBcc: x@y.example', detail: "<script>x</script>" }),
      ENV.ACCREDITATION_APP_URL,
    );
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).not.toContain("<b>");
    expect(mail.html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(mail.html).toContain("A &lt;b&gt;&amp;&quot;Co&quot;");
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });

  it("names the paper and its date in an expiry reminder", () => {
    const mail = renderEmail(row({ kind: "expiry_reminder", detail: "Mayor's Permit: Jan 5, 2027" }), ENV.ACCREDITATION_APP_URL);
    expect(mail.subject).toContain("expires soon");
    expect(mail.text).toContain("Mayor's Permit: Jan 5, 2027");
    expect(mail.text).toContain("/accreditation#");
  });

  it("refuses a kind it has no words for", () => {
    expect(() => renderEmail(row({ kind: "farewell" }), ENV.ACCREDITATION_APP_URL)).toThrow(/farewell/);
  });
});

describe("readSenderConfig", () => {
  it.each([
    ["nothing set", {}],
    ["mode off", { ...ENV, ACCREDITATION_EMAIL_MODE: "off" }],
    ["a mistyped mode", { ...ENV, ACCREDITATION_EMAIL_MODE: "Live!" }],
    ["no key", { ...ENV, ACCREDITATION_EMAIL_API_KEY: "" }],
    ["no sender", { ...ENV, ACCREDITATION_EMAIL_FROM: undefined }],
    ["no app address", { ...ENV, ACCREDITATION_APP_URL: "" }],
    ["an app address that is not https", { ...ENV, ACCREDITATION_APP_URL: "http://app.company.example" }],
  ])("is not ready with %s", (_name, env) => {
    expect(readSenderConfig(env).ready).toBe(false);
  });

  it("is ready when everything is set", () => {
    expect(readSenderConfig(ENV)).toMatchObject({ ready: true, mode: "live" });
  });
});

function fakes(rows, answer = () => ({ ok: true, status: 200, text: async () => "" })) {
  return {
    claim: vi.fn(async () => rows),
    done: vi.fn(async () => {}),
    post: vi.fn(async () => answer()),
    pause: vi.fn(async () => {}),
  };
}
const body = (post, n = 0) => JSON.parse(post.mock.calls[n][1].body);

describe("sendQueued", () => {
  it("claims nothing when it is not set up, so rows stay queued", async () => {
    const deps = fakes([row()]);
    expect(await sendQueued({}, deps)).toMatchObject({ skipped: expect.any(String), sent: 0 });
    expect(deps.claim).not.toHaveBeenCalled();
    expect(deps.post).not.toHaveBeenCalled();
  });

  it("sends each claimed row once, keyed by the row, and marks it sent", async () => {
    const deps = fakes([row()]);
    expect(await sendQueued(ENV, deps)).toMatchObject({ sent: 1, failed: 0 });
    expect(deps.post).toHaveBeenCalledTimes(1);
    const [, init] = deps.post.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer test-key");
    expect(init.headers["Idempotency-Key"]).toBe(row().id);
    expect(body(deps.post)).toMatchObject({ from: ENV.ACCREDITATION_EMAIL_FROM, to: ["hello@harbor.example"] });
    expect(deps.done).toHaveBeenCalledWith(row(), { sentTo: "hello@harbor.example", error: null });
  });

  it("never writes to the supplier in test mode", async () => {
    const env = { ...ENV, ACCREDITATION_EMAIL_MODE: "test" };
    const deps = fakes([row()]);
    await sendQueued(env, deps);
    expect(body(deps.post).to).toEqual([TEST_SINK]);
    expect(body(deps.post).subject).toMatch(/^\[Test\] /);
    const own = fakes([row()]);
    await sendQueued({ ...env, ACCREDITATION_EMAIL_TEST_TO: "tester@company.example" }, own);
    expect(body(own.post).to).toEqual(["tester@company.example"]);
  });

  it("marks a refused or broken send as failed and carries on", async () => {
    let calls = 0;
    const deps = fakes([row(), row({ id: "22222222-2222-4222-8222-222222222222" })], () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 422, text: async () => "domain not verified" };
      throw new Error("network down");
    });
    expect(await sendQueued(ENV, deps)).toMatchObject({ sent: 0, failed: 2 });
    expect(deps.done.mock.calls[0][1].error).toContain("422");
    expect(deps.done.mock.calls[1][1].error).toContain("network down");
  });

  it("does not hand a recipient holding more than one address to the service", async () => {
    const deps = fakes([row({ to_email: "a@b.example\r\n,c@d.example" })]);
    expect(await sendQueued(ENV, deps)).toMatchObject({ failed: 1 });
    expect(deps.post).not.toHaveBeenCalled();
  });
});
