// Signs a Cloudinary upload for a signed-in employee (#1621).
//
// The browser used to upload with an unsigned preset whose name ships in the
// app code, so anyone could fill the company's storage. Now it asks this
// function for a short-lived signature first. The API secret stays on the
// server and is never returned. Kept free of Deno-only imports so vitest can
// run the refusals (src/test/scripts/cloudinarySign.test.js).

export const SIGNATURE_LIFETIME_SECONDS = 600;
// Videos are shrunk by Cloudinary as they arrive: at most 1280 px on the long
// side (720p for a 16:9 clip, either way up), automatic quality. Signed only
// when the app asks for it (`video: true`), because the preset also serves
// photos and documents. Cloudinary does this only for videos under about
// 40 MB on the current plan; the app asks for it below that size only.
export const VIDEO_INCOMING_TRANSFORMATION = "c_limit,w_1280,h_1280,q_auto";
const PRESET_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

type Caller = { id: string; email: string } | null;

export type SignDeps = {
  requireEmployee: (req: Request) => Promise<Caller>;
  apiKey: string;
  apiSecret: string;
  now?: () => number; // ms; injectable for tests
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });

async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Cloudinary's rule: sort the params by name, join as k=v with &, append the secret, SHA-1. */
export async function signParams(params: Record<string, string | number>, secret: string): Promise<string> {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return sha1Hex(toSign + secret);
}

export async function handleSignRequest(req: Request, deps: SignDeps, cors: Record<string, string>): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ success: false, message: "Method not allowed." }, 405, cors);

  if (!(await deps.requireEmployee(req))) {
    return json({ success: false, message: "Not signed in." }, 401, cors);
  }
  if (!deps.apiKey || !deps.apiSecret) {
    return json({ success: false, message: "Uploads are not configured on the server." }, 500, cors);
  }

  let uploadPreset = "";
  let video = false;
  try {
    ({ uploadPreset, video = false } = await req.json());
  } catch {
    return json({ success: false, message: "Invalid request body." }, 400, cors);
  }
  if (typeof uploadPreset !== "string" || !PRESET_PATTERN.test(uploadPreset)) {
    return json({ success: false, message: "Invalid upload preset." }, 400, cors);
  }

  const timestamp = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
  const params: Record<string, string | number> = { timestamp, upload_preset: uploadPreset };
  if (video === true) params.transformation = VIDEO_INCOMING_TRANSFORMATION;
  const signature = await signParams(params, deps.apiSecret);
  // The secret itself is never part of the answer.
  return json(
    {
      success: true,
      signature,
      timestamp,
      api_key: deps.apiKey,
      upload_preset: uploadPreset,
      ...(params.transformation ? { transformation: params.transformation } : {}),
      expires_in: SIGNATURE_LIFETIME_SECONDS,
    },
    200,
    cors,
  );
}
