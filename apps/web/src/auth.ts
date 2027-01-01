import crypto from "crypto";

const COOKIE_NAME = "mcity_session";
const SESSION_DAYS = 30;

export interface AuthSecrets {
  AUTH_HASH?: string;
  SESSION_SECRET?: string;
}

/**
 * The browser turns email + password into a key with PBKDF2 and sends only that key.
 * The server stores the SHA-256 of the key, so neither the email nor the password ever reach it.
 */
export function isLoginKeyValid(secrets: AuthSecrets, key: unknown): boolean {
  if (!isConfigured(secrets) || typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) {
    return false;
  }
  const actual = crypto.createHash("sha256").update(key).digest();
  return crypto.timingSafeEqual(actual, Buffer.from(secrets.AUTH_HASH as string, "hex"));
}

export function isConfigured(secrets: AuthSecrets): boolean {
  return /^[a-f0-9]{64}$/.test(secrets.AUTH_HASH ?? "") && (secrets.SESSION_SECRET ?? "").length >= 32;
}

export function createSessionCookie(secrets: AuthSecrets, secure: boolean, now = Date.now()): string {
  const expires = String(now + SESSION_DAYS * 24 * 60 * 60 * 1000);
  return serializeCookie(`${expires}.${sign(secrets, expires)}`, SESSION_DAYS * 24 * 60 * 60, secure);
}

export function clearSessionCookie(secure: boolean): string {
  return serializeCookie("", 0, secure);
}

export function hasValidSession(secrets: AuthSecrets, cookieHeader: string | null, now = Date.now()): boolean {
  if (!isConfigured(secrets)) {
    return false;
  }
  const value = (cookieHeader ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  const match = value?.match(/^(\d{1,16})\.([a-f0-9]{64})$/);
  if (!match || Number(match[1]) <= now) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(match[2], "hex"), Buffer.from(sign(secrets, match[1]), "hex"));
}

function sign(secrets: AuthSecrets, value: string): string {
  // Including the password hash closes every open session when the password changes.
  return crypto
    .createHmac("sha256", `${secrets.SESSION_SECRET}:${secrets.AUTH_HASH}`)
    .update(`session:${value}`)
    .digest("hex");
}

function serializeCookie(value: string, maxAge: number, secure: boolean): string {
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}
