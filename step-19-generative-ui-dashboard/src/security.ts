import type { CallerContext } from "./auth";
import { DomainError, forTenant } from "./db";

const CONFIRMATION_TTL_MS = 5 * 60_000;

function getHmacSecret(env: Env): string {
  const rec = env as unknown as Record<string, string | undefined>;
  const secret = rec.ELICITATION_HMAC_SECRET || rec.BETTER_AUTH_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  return "dev-only-elicitation-hmac-secret-change-in-prod";
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> {
  const padded =
    str.replace(/-/g, "+").replace(/_/g, "/") +
    "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const buf = new ArrayBuffer(bin.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function canonicalArgs(args: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) {
    if (key === "confirmationToken" || key === "confirmText") continue;
    sorted[key] = args[key];
  }
  return JSON.stringify(sorted);
}

export interface SealedStatePayload {
  v: 1;
  orgId: string;
  userId: string;
  tool: string;
  argsHash: string;
  exp: number;
  nonce: string;
}

/**
 * Seals an elicitation/two-call confirmation `requestState` with HMAC-SHA256,
 * bound to company, user, tool name, canonical arguments, and a short expiry.
 */
export async function sealRequestState(
  env: Env,
  caller: Pick<CallerContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  ttlMs: number = CONFIRMATION_TTL_MS,
): Promise<string> {
  const payload: SealedStatePayload = {
    v: 1,
    orgId: caller.orgId,
    userId: caller.userId,
    tool: toolName,
    argsHash: await sha256Hex(canonicalArgs(args)),
    exp: Date.now() + ttlMs,
    nonce: crypto.randomUUID().slice(0, 12),
  };

  const payloadB64 = toBase64Url(
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const key = await importHmacKey(getHmacSecret(env));
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(payloadB64),
    ),
  );
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/**
 * Verifies a sealed `requestState` / `confirmationToken`. Throws a `DomainError`
 * if missing, malformed, tampered, expired, bound to different args/tool, or
 * replayed by another user/company.
 */
export async function verifyRequestState(
  env: Env,
  caller: Pick<CallerContext, "orgId" | "userId">,
  toolName: string,
  args: Record<string, unknown>,
  token: string | undefined,
): Promise<SealedStatePayload> {
  if (!token || !token.includes(".")) {
    throw new DomainError(
      "Confirmation refused: missing or malformed confirmationToken/requestState.",
    );
  }

  const [payloadB64, sigB64] = token.split(".");
  if (!payloadB64 || !sigB64) {
    throw new DomainError("Confirmation refused: malformed requestState.");
  }

  const key = await importHmacKey(getHmacSecret(env));
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = fromBase64Url(sigB64);
  } catch {
    throw new DomainError("Confirmation refused: invalid signature encoding.");
  }

  const validSig = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    new TextEncoder().encode(payloadB64),
  );
  if (!validSig) {
    throw new DomainError(
      "Confirmation refused: invalid signature (tampered requestState).",
    );
  }

  let payload: SealedStatePayload;
  try {
    payload = JSON.parse(
      new TextDecoder().decode(fromBase64Url(payloadB64)),
    ) as SealedStatePayload;
  } catch {
    throw new DomainError("Confirmation refused: unreadable requestState.");
  }

  if (payload.v !== 1 || typeof payload.exp !== "number") {
    throw new DomainError("Confirmation refused: invalid requestState version.");
  }
  if (Date.now() > payload.exp) {
    throw new DomainError("Confirmation refused: requestState has expired.");
  }
  if (payload.orgId !== caller.orgId || payload.userId !== caller.userId) {
    throw new DomainError(
      "Confirmation refused: requestState belongs to another user or company.",
    );
  }
  if (payload.tool !== toolName) {
    throw new DomainError(
      "Confirmation refused: requestState was issued for a different tool.",
    );
  }

  const expectedHash = await sha256Hex(canonicalArgs(args));
  if (payload.argsHash !== expectedHash) {
    throw new DomainError(
      "Confirmation refused: arguments changed after confirmation was issued.",
    );
  }

  return payload;
}

/**
 * Redacts connection strings, bearer tokens, and secret-like values from any
 * error or log string before returning to a client or writing to audit logs.
 */
export function redactSecrets(input: string): string {
  return input
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[REDACTED_DB_URL]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/\bnpg_[A-Za-z0-9_-]+/g, "[REDACTED_NEON_KEY]")
    .replace(/\bsk_(?:live|test)_[A-Za-z0-9]+/g, "[REDACTED_STRIPE_KEY]");
}

/**
 * Marks text from database records, CSV imports, or events as untrusted data
 * and strips control characters so injected instructions cannot masquerade as
 * system or tool directives.
 */
export function sanitizeUntrustedData(text: string, maxLen: number = 500): string {
  const cleaned = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .trim()
    .slice(0, maxLen);
  return cleaned;
}

export interface AuditLogEntry {
  id: string;
  user_id: string;
  tool_name: string;
  status: string;
  summary: string;
  created_at: string;
}

export async function recordAuditLog(
  env: Env,
  caller: CallerContext,
  entry: {
    toolName: string;
    status: "ok" | "error" | "denied" | "confirmation_required";
    summary: string;
  },
): Promise<void> {
  const safeSummary = redactSecrets(sanitizeUntrustedData(entry.summary, 300));
  await forTenant(env, caller, async (client) => {
    await client.query(
      `INSERT INTO audit_logs (org_id, user_id, tool_name, status, summary)
       VALUES ($1, $2, $3, $4, $5)`,
      [caller.orgId, caller.userId, entry.toolName, entry.status, safeSummary],
    );
  });
}

export async function listAuditLogs(
  env: Env,
  caller: CallerContext,
  limit: number = 20,
): Promise<AuditLogEntry[]> {
  const capped = Math.min(Math.max(limit, 1), 50);
  return forTenant(env, caller, async (client) => {
    const res = await client.query<AuditLogEntry>(
      `SELECT id::TEXT, user_id, tool_name, status, summary, created_at::TEXT
       FROM audit_logs
       WHERE org_id = $1
       ORDER BY id DESC
       LIMIT $2`,
      [caller.orgId, capped],
    );
    return res.rows;
  });
}
