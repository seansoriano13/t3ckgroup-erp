// Pure and runtime-agnostic: imported by the send-accreditation-email edge function
// (Deno) and by the frontend test runner. No Deno/Node/browser imports here.
//
// The database queues one row per email (accreditation_emails, #1551). The words are
// written here at send time, so the link's base address comes from each
// environment's own setting and every typed value is escaped in one place.

/** Resend's address that accepts mail and delivers it to nobody. */
export const TEST_SINK = "delivered@resend.dev";
export const SEND_BATCH = 10;

const SEND_URL = "https://api.resend.com/emails";
const SEND_TIMEOUT_MS = 10_000;
// The service allows a few requests a second.
const PAUSE_MS = 600;

export interface EmailRow {
  id: string;
  kind: string;
  to_email: string;
  company_name: string;
  token: string;
  detail: string | null;
  attempts: number;
}

export type SenderConfig =
  | { ready: false; reason: string }
  | { ready: true; mode: "test" | "live"; apiKey: string; from: string; appUrl: string; testTo: string };

/** Anything short of a complete "test" or "live" setup sends nothing. */
export function readSenderConfig(env: Record<string, string | undefined>): SenderConfig {
  const mode = (env.ACCREDITATION_EMAIL_MODE ?? "").trim();
  if (mode !== "test" && mode !== "live") return { ready: false, reason: "ACCREDITATION_EMAIL_MODE is not test or live" };
  const apiKey = (env.ACCREDITATION_EMAIL_API_KEY ?? "").trim();
  const from = oneLine(env.ACCREDITATION_EMAIL_FROM);
  const appUrl = (env.ACCREDITATION_APP_URL ?? "").trim();
  if (!apiKey) return { ready: false, reason: "ACCREDITATION_EMAIL_API_KEY is not set" };
  if (!from) return { ready: false, reason: "ACCREDITATION_EMAIL_FROM is not set" };
  if (!/^(https:\/\/|http:\/\/localhost[:/])\S+$/.test(appUrl)) {
    return { ready: false, reason: "ACCREDITATION_APP_URL is not set to an https address" };
  }
  return { ready: true, mode, apiKey, from, appUrl, testTo: oneLine(env.ACCREDITATION_EMAIL_TEST_TO) || TEST_SINK };
}

/** No line breaks or other control characters: nothing typed can add a mail header. */
function oneLine(value: string | null | undefined): string {
  // deno-lint-ignore no-control-regex
  return (value ?? "").replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface Words {
  subject: string;
  intro: string;
  detailLabel?: string;
  button: string;
}

function words(kind: string, company: string): Words {
  switch (kind) {
    case "invite":
      return {
        subject: `Supplier accreditation: you are invited (${company})`,
        intro: `${company} is invited to apply for supplier accreditation. Open your private link to fill in your details and send your papers. No account is needed.`,
        button: "Open your application",
      };
    case "submitted":
      return {
        subject: `Supplier accreditation: application received (${company})`,
        intro: `We received the accreditation application of ${company}. You can follow its status at any time with your private link.`,
        button: "Track your application",
      };
    case "returned":
      return {
        subject: `Supplier accreditation: please fix your application (${company})`,
        intro: `The accreditation application of ${company} was returned because something needs fixing. Open your private link, fix it and send it again.`,
        detailLabel: "What to fix",
        button: "Fix your application",
      };
    case "approved":
      return {
        subject: `Supplier accreditation: approved (${company})`,
        intro: `${company} is now accredited. Open your private link to see your Certificate of Accreditation.`,
        button: "See your certificate",
      };
    case "rejected":
      return {
        subject: `Supplier accreditation: not approved (${company})`,
        intro: `The accreditation application of ${company} was not approved.`,
        detailLabel: "Reason",
        button: "See your application",
      };
    case "expiry_reminder":
      return {
        subject: `Supplier accreditation: a paper expires soon (${company})`,
        intro: `A required paper in the accreditation of ${company} expires soon. Please get the renewed paper ready: once it expires, the accreditation turns Expired and your private link will ask for the new one.`,
        detailLabel: "Expiring",
        button: "See your application",
      };
    case "certificate_reminder":
      return {
        subject: `Supplier accreditation: your certificate ends soon (${company})`,
        intro: `The Certificate of Accreditation of ${company} ends soon. Once it ends, the accreditation turns Expired and your private link will ask you to renew it.`,
        detailLabel: "Valid until",
        button: "See your application",
      };
    case "expired":
      return {
        subject: `Supplier accreditation: expired (${company})`,
        intro: `The accreditation of ${company} has expired. To renew it, open your private link, send what is listed below and press Send for renewal.`,
        detailLabel: "What to send",
        button: "Renew your accreditation",
      };
    default:
      throw new Error(`No email is written for the kind "${kind}"`);
  }
}

const FOOTER = "This link is private to your company, so please do not forward it. This address does not receive replies.";

export function renderEmail(row: EmailRow, appUrl: string): { subject: string; text: string; html: string } {
  const company = oneLine(row.company_name);
  const { subject, intro, detailLabel, button } = words(row.kind, company);
  // The token sits after "#", so it reaches no server log.
  const link = `${appUrl.trim().replace(/\/+$/, "")}/accreditation#${encodeURIComponent(row.token)}`;
  const detail = detailLabel ? (row.detail ?? "").trim() : "";

  const text = [intro, ...(detail ? [`${detailLabel}:\n${detail}`] : []), `${button}:\n${link}`, FOOTER].join("\n\n");
  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    ...(detail ? [`<p><strong>${detailLabel}:</strong><br>${escapeHtml(detail).replace(/\r\n|\r|\n/g, "<br>")}</p>`] : []),
    `<p><a href="${escapeHtml(link)}">${button}</a></p>`,
    `<p>${FOOTER}</p>`,
  ].join("\n");
  return { subject: oneLine(subject), text, html };
}

interface Reply {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface SenderDeps {
  /** Takes queued rows for this run alone. */
  claim(limit: number): Promise<EmailRow[]>;
  /** Records the outcome. The database decides whether a failure is tried again. */
  done(row: EmailRow, outcome: { sentTo: string | null; error: string | null }): Promise<void>;
  post(url: string, init: RequestInit): Promise<Reply>;
  pause(ms: number): Promise<void>;
}

async function sendOne(row: EmailRow, config: Extract<SenderConfig, { ready: true }>, post: SenderDeps["post"]) {
  const test = config.mode === "test";
  const to = test ? config.testTo : row.to_email.trim();
  if (!/^[^@\s,;<>"]+@[^@\s,;<>"]+$/.test(to)) throw new Error("The recipient is not a single email address");
  const mail = renderEmail(row, config.appUrl);
  const reply = await post(SEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
      // A row retried after a lost answer is not delivered twice.
      "Idempotency-Key": row.id,
    },
    body: JSON.stringify({
      from: config.from,
      to: [to],
      subject: test ? `[Test] ${mail.subject}` : mail.subject,
      text: mail.text,
      html: mail.html,
    }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!reply.ok) throw new Error(`The email service answered ${reply.status}: ${(await reply.text()).slice(0, 300)}`);
  return to;
}

export async function sendQueued(
  env: Record<string, string | undefined>,
  deps: SenderDeps,
): Promise<{ sent: number; failed: number; skipped?: string }> {
  const config = readSenderConfig(env);
  // Nothing is claimed, so every row stays queued.
  if (config.ready === false) return { sent: 0, failed: 0, skipped: config.reason };

  const result = { sent: 0, failed: 0 };
  const rows = await deps.claim(SEND_BATCH);
  for (const [index, row] of rows.entries()) {
    if (index > 0) await deps.pause(PAUSE_MS);
    let sentTo: string | null = null;
    let error: string | null = null;
    try {
      sentTo = await sendOne(row, config, deps.post);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    if (error === null) result.sent += 1;
    else result.failed += 1;
    await deps.done(row, { sentTo, error });
  }
  return result;
}
