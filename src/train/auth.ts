import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";

export const DEFAULT_TRAIN_BASE_URL = "https://optimizemyllm.com";
export const WORKOS_AUTH_BASE = "https://api.workos.com/user_management";
export const TRAIN_WORKOS_CLIENT_ID = "client_01M98W67A1HYQXA9CZAF26BPP6";
export const TRAIN_WORKOS_ORG_ID = "org_01M2H94ER7S0TR6PC8A9QQZMKA";
export const TRAIN_CALLBACK_HOST = "127.0.0.1";
export const TRAIN_CALLBACK_PORT = 47892;
export const TRAIN_REDIRECT_URI = `http://${TRAIN_CALLBACK_HOST}:${TRAIN_CALLBACK_PORT}/callback`;

export interface TrainCredentials {
  access_token: string;
  refresh_token: string;
}

export interface TrainAuthConfig {
  baseUrl?: string;
  credentialsPath?: string;
  clientId?: string;
  orgId?: string;
  fetchImpl?: typeof fetch;
}

export class TrainAuthError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TrainAuthError";
    this.status = status;
  }
}

export function defaultCredentialsPath(): string {
  return join(homedir(), ".config", "orchestra-train", "credentials.json");
}

export function resolveTrainBaseUrl(override?: string): string {
  const raw = (override ?? process.env.ORCHESTRA_TRAIN_URL ?? DEFAULT_TRAIN_BASE_URL).trim();
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new TrainAuthError(`Unsupported Train URL protocol: ${parsed.protocol}`);
  }
  if (parsed.origin !== DEFAULT_TRAIN_BASE_URL && !isLocalTrainBaseUrl(parsed.origin)) {
    throw new TrainAuthError("Use the production Train origin or a local development server.");
  }
  return parsed.origin;
}

export function isLocalTrainBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

export function validateTrainApiPath(path: string): string {
  if (!path.startsWith("/api/train/") || path.includes("#") || path.startsWith("//")) {
    throw new TrainAuthError("Use a Train API path under /api/train/.");
  }
  const parsed = new URL(path, "https://train.invalid");
  if (parsed.origin !== "https://train.invalid" || !parsed.pathname.startsWith("/api/train/")) {
    throw new TrainAuthError("Use a Train API path under /api/train/.");
  }
  return `${parsed.pathname}${parsed.search}`;
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function loadTrainCredentials(storePath = defaultCredentialsPath()): TrainCredentials | null {
  if (!existsSync(storePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(storePath, "utf8")) as Partial<TrainCredentials>;
    if (typeof raw.access_token === "string" && typeof raw.refresh_token === "string") {
      return { access_token: raw.access_token, refresh_token: raw.refresh_token };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveTrainCredentials(tokens: TrainCredentials, storePath = defaultCredentialsPath()): void {
  const dir = dirname(storePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = join(dir, `.credentials.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(
    tmpPath,
    JSON.stringify({ access_token: tokens.access_token, refresh_token: tokens.refresh_token }),
    { encoding: "utf8", mode: 0o600 },
  );
  renameSync(tmpPath, storePath);
}

export function logoutTrain(storePath = defaultCredentialsPath()): boolean {
  if (!existsSync(storePath)) return false;
  unlinkSync(storePath);
  return true;
}

async function exchangeWorkosToken(
  fields: Record<string, string>,
  opts: { clientId?: string; fetchImpl?: typeof fetch } = {},
): Promise<TrainCredentials> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const clientId = opts.clientId ?? process.env.ORCHESTRA_TRAIN_CLIENT_ID ?? TRAIN_WORKOS_CLIENT_ID;
  const res = await fetchFn(`${WORKOS_AUTH_BASE}/authenticate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...fields, client_id: clientId }),
    redirect: "manual",
  });
  if (!res.ok) {
    throw new TrainAuthError(`WorkOS token exchange failed (HTTP ${res.status}).`, res.status);
  }
  const data = (await res.json()) as Partial<TrainCredentials>;
  if (!data.access_token || !data.refresh_token) {
    throw new TrainAuthError("WorkOS token response was missing access_token or refresh_token.");
  }
  return { access_token: data.access_token, refresh_token: data.refresh_token };
}

function openBrowser(url: string): boolean {
  try {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function loginTrain(config: TrainAuthConfig = {}): Promise<{ whoami: unknown; credentialsPath: string }> {
  if (resolveTrainBaseUrl(config.baseUrl) !== DEFAULT_TRAIN_BASE_URL) {
    throw new TrainAuthError("Local development uses TRAIN_DEV_AUTH and requires no Train login.");
  }
  const storePath = config.credentialsPath ?? defaultCredentialsPath();
  const clientId = config.clientId ?? process.env.ORCHESTRA_TRAIN_CLIENT_ID ?? TRAIN_WORKOS_CLIENT_ID;
  const orgId = config.orgId ?? process.env.ORCHESTRA_TRAIN_ORG_ID ?? TRAIN_WORKOS_ORG_ID;
  const state = randomBytes(32).toString("base64url");
  const { verifier, challenge } = createPkcePair();

  const code = await new Promise<string>((resolveCode, rejectCode) => {
    const expectedState = Buffer.from(state);
    let settled = false;
    const finish = (err: Error | null, authCode?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      if (err) rejectCode(err);
      else resolveCode(authCode!);
    };

    const server = createServer((req, res) => {
      const parsed = new URL(req.url ?? "/", `http://${TRAIN_CALLBACK_HOST}:${TRAIN_CALLBACK_PORT}`);
      const gotState = parsed.searchParams.get("state") ?? "";
      const gotCode = parsed.searchParams.get("code") ?? "";
      const stateBuf = Buffer.from(gotState);
      const stateOk =
        parsed.pathname === "/callback" &&
        stateBuf.length === expectedState.length &&
        timingSafeEqual(stateBuf, expectedState);
      if (!stateOk || !gotCode) {
        res.statusCode = 400;
        res.end("Invalid sign-in callback.");
        return;
      }
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Orchestra Train sign-in complete. Return to your terminal.");
      finish(null, gotCode);
    });

    const timer = setTimeout(() => {
      finish(new TrainAuthError("Sign-in timed out after 5 minutes."));
    }, 5 * 60 * 1000);

    server.on("error", (err) => {
      finish(new TrainAuthError(`Could not bind callback server on ${TRAIN_CALLBACK_HOST}:${TRAIN_CALLBACK_PORT}: ${err.message}`));
    });

    server.listen(TRAIN_CALLBACK_PORT, TRAIN_CALLBACK_HOST, () => {
      const authUrl = new URL(`${WORKOS_AUTH_BASE}/authorize`);
      authUrl.searchParams.set("provider", "authkit");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("organization_id", orgId);
      authUrl.searchParams.set("redirect_uri", TRAIN_REDIRECT_URI);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");

      process.stderr.write("Complete Orchestra Train sign-in in your browser.\n");
      if (!openBrowser(authUrl.toString())) {
        process.stderr.write(`${authUrl.toString()}\n`);
      }
    });
  });

  const tokens = await exchangeWorkosToken(
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: TRAIN_REDIRECT_URI,
      code_verifier: verifier,
    },
    { clientId, fetchImpl: config.fetchImpl },
  );

  saveTrainCredentials(tokens, storePath);
  const whoami = await trainRequestJson("/api/train/whoami", { method: "GET" }, { ...config, credentialsPath: storePath });
  return { whoami, credentialsPath: storePath };
}

export async function trainRequestJson<T = unknown>(
  path: string,
  init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown } = {},
  config: TrainAuthConfig = {},
): Promise<T> {
  const safePath = validateTrainApiPath(path);
  const baseUrl = resolveTrainBaseUrl(config.baseUrl);
  const storePath = config.credentialsPath ?? defaultCredentialsPath();
  const fetchFn = config.fetchImpl ?? fetch;
  const orgId = config.orgId ?? process.env.ORCHESTRA_TRAIN_ORG_ID ?? TRAIN_WORKOS_ORG_ID;
  const allowNoAuth = isLocalTrainBaseUrl(baseUrl);

  let creds = allowNoAuth ? null : loadTrainCredentials(storePath);
  if (!creds && !allowNoAuth) {
    throw new TrainAuthError("Not signed in to Orchestra Train. Run `understudy train login` first.", 401);
  }

  const doFetch = async (token?: string): Promise<Response> => {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    let bodyStr: string | undefined;
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
      bodyStr = JSON.stringify(init.body);
    }
    return fetchFn(`${baseUrl}${safePath}`, {
      method: init.method ?? "GET",
      headers,
      body: bodyStr,
      redirect: "manual",
    });
  };

  let res = await doFetch(creds?.access_token);
  if (res.status === 401 && creds?.refresh_token) {
    creds = await exchangeWorkosToken(
      { grant_type: "refresh_token", refresh_token: creds.refresh_token, organization_id: orgId },
      { clientId: config.clientId, fetchImpl: fetchFn },
    );
    saveTrainCredentials(creds, storePath);
    res = await doFetch(creds.access_token);
  }

  if (res.status >= 300 && res.status < 400) {
    throw new TrainAuthError(`Refused redirect (HTTP ${res.status}) for ${safePath}; verify your Train sign-in.`, res.status);
  }

  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (typeof parsed.error === "string") detail = parsed.error;
    } catch {
      // keep raw snippet
    }
    throw new TrainAuthError(`Train API ${init.method ?? "GET"} ${safePath} failed (HTTP ${res.status}): ${detail}`, res.status);
  }

  return (text ? JSON.parse(text) : {}) as T;
}
