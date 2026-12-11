import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

let auth: typeof import("@/lib/auth");

beforeAll(async () => {
  process.env.AUTH_DIR = await mkdtemp(path.join(tmpdir(), "mp-auth-"));
  process.env.AUTH_SECRET = "test-secret";
  auth = await import("@/lib/auth");
});

describe("accounts", () => {
  it("creates an account and signs in only with the right password", async () => {
    await auth.createAccount("Tester_1", "correct horse");
    expect(await auth.checkAccount("tester_1", "correct horse")).toBe("tester_1");
    await expect(auth.checkAccount("tester_1", "wrong pass")).rejects.toThrow(auth.AuthError);
    await expect(auth.checkAccount("nobody", "correct horse")).rejects.toThrow(auth.AuthError);
  });

  it("refuses bad names, short passwords and taken names", async () => {
    await expect(auth.createAccount("a b", "long enough")).rejects.toThrow(auth.AuthError);
    await expect(auth.createAccount("someone", "short")).rejects.toThrow(auth.AuthError);
    await expect(auth.createAccount("tester_1", "another one")).rejects.toThrow(auth.AuthError);
  });
});

describe("sessions", () => {
  it("accepts its own cookie and refuses forged or expired ones", async () => {
    const now = Date.now();
    const token = await auth.sessionFor("tester_1", now);
    expect(await auth.nameFromSession(token, now)).toBe("tester_1");
    expect(await auth.nameFromSession(token.replace("tester_1", "admin"), now)).toBeNull();
    expect(await auth.nameFromSession(token, now + 31 * 86_400_000)).toBeNull();
    expect(await auth.nameFromSession(undefined)).toBeNull();
  });
});
