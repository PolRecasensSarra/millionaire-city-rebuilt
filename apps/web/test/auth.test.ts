import crypto from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import { createSessionCookie, hasValidSession, isLoginKeyValid } from "../src/auth";

const { deriveAuthHash } = createRequire(import.meta.url)("../scripts/setPassword.cjs") as {
  deriveAuthHash(email: string, password: string): string;
};
const secrets = {
  AUTH_HASH: deriveAuthHash("Player@Example.com ", "correct horse battery"),
  SESSION_SECRET: "s".repeat(64)
};

function browserKey(email: string, password: string): string {
  return crypto.pbkdf2Sync(password, `mcity-web:${email}`, 600_000, 32, "sha256").toString("hex");
}

describe("login", () => {
  test("accepts only the configured email and password", () => {
    expect(isLoginKeyValid(secrets, browserKey("player@example.com", "correct horse battery"))).toBe(true);
    expect(isLoginKeyValid(secrets, browserKey("player@example.com", "wrong"))).toBe(false);
    expect(isLoginKeyValid(secrets, browserKey("other@example.com", "correct horse battery"))).toBe(false);
    expect(isLoginKeyValid(secrets, secrets.AUTH_HASH)).toBe(false);
    expect(isLoginKeyValid(secrets, undefined)).toBe(false);
  });

  test("lets nobody in while no password is configured", () => {
    expect(isLoginKeyValid({}, "0".repeat(64))).toBe(false);
    expect(hasValidSession({}, "mcity_session=9999999999999." + "0".repeat(64))).toBe(false);
  });

  test("sessions expire, cannot be forged and end when the password changes", () => {
    const cookie = createSessionCookie(secrets, true, 1000).split(";")[0];
    expect(hasValidSession(secrets, `a=b; ${cookie}`, 2000)).toBe(true);
    expect(hasValidSession(secrets, cookie, 1000 + 31 * 86_400_000)).toBe(false);
    expect(hasValidSession(secrets, cookie.replace("=2", "=3"), 2000)).toBe(false);
    expect(hasValidSession({ ...secrets, AUTH_HASH: "a".repeat(64) }, cookie, 2000)).toBe(false);
    expect(hasValidSession(secrets, null)).toBe(false);
  });
});
