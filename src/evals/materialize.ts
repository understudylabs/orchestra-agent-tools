const MAX_PORTABLE_FILE_NAME_BYTES = 240;
const CAPTURE_FILE_EXTENSION = ".jsonl";
const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

export function allowedCaptureUrl(raw: string, gatewayUrl: string): string {
  const url = new URL(raw);
  if (url.username || url.password) throw new Error("Capture download URL must not contain credentials.");
  const trustedR2 = url.protocol === "https:" && (url.port === "" || url.port === "443") && /^[a-z0-9-]+\.r2\.cloudflarestorage\.com$/i.test(url.hostname);
  if (trustedR2) return url.toString();
  const gateway = new URL(gatewayUrl);
  const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(gateway.hostname);
  if (loopback && url.origin === gateway.origin && ["http:", "https:"].includes(url.protocol)) return url.toString();
  throw new Error(`Refusing capture download from untrusted origin ${url.origin}.`);
}

export function portableCaptureFileName(requestId: string, suffix = ""): string {
  const tail = `${suffix}${CAPTURE_FILE_EXTENSION}`;
  const stemBytes = MAX_PORTABLE_FILE_NAME_BYTES - Buffer.byteLength(tail);
  if (stemBytes < 1) throw new Error(`Capture filename suffix is too long for request ${requestId}.`);
  return `${safeFileStem(requestId, stemBytes)}${tail}`;
}

function safeFileStem(value: string, maxBytes: number): string {
  let safe = value.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/[. ]+$/g, "");
  if (!safe || safe === "." || safe === "..") safe = "request";
  if (WINDOWS_RESERVED_BASENAME.test(safe)) safe = `_${safe}`;

  // The replacement above guarantees ASCII, so code units and UTF-8 bytes
  // have the same length. Trim again in case truncation lands on a dot.
  safe = safe.slice(0, maxBytes).replace(/[. ]+$/g, "");
  if (!safe) safe = "request".slice(0, maxBytes);
  if (WINDOWS_RESERVED_BASENAME.test(safe)) safe = `_${safe}`.slice(0, maxBytes);
  return safe;
}
