import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/edit/route";
import { melodyLoop } from "./fixtures";

const post = (body: unknown) =>
  POST(new Request("http://test/api/edit", { method: "POST", body: JSON.stringify(body) }));

describe("edit route", () => {
  beforeEach(() => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reports that AI is off with no key", async () => {
    expect(await GET().json()).toEqual({ ready: false });
  });

  it("explains how to turn AI on instead of faking an edit", async () => {
    const response = await post({ loop: melodyLoop(), instruction: "improvise" });
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("ANTHROPIC_API_KEY");
  });

  it("puts no limit on how long an instruction can be", async () => {
    const response = await post({ loop: melodyLoop(), instruction: "more strings ".repeat(2000) });
    expect(response.status).toBe(503); // past validation, stopped only by the missing key
  });

  it("asks for an instruction when there is none", async () => {
    const response = await post({ loop: melodyLoop(), instruction: "   " });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("Type what you want");
  });

  it("says when the loop itself is the problem", async () => {
    const response = await post({ loop: { name: "broken" }, instruction: "improvise" });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain("loop could not be read");
  });
});
