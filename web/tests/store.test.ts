import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { melodyLoop } from "./fixtures";

describe("loop store", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.LOOP_STORE_FILE = path.join(mkdtempSync(path.join(tmpdir(), "mp-")), "loops.json");
  });

  it("saves with an id and createdAt, then reads back", async () => {
    const { saveLoop, getLoop, listLoops } = await import("@/lib/store");
    const saved = await saveLoop(melodyLoop());
    expect(saved.id).toBeTruthy();
    expect(saved.createdAt).toBeTruthy();
    expect(await getLoop(saved.id!)).toEqual(saved);
    expect(await listLoops()).toHaveLength(1);
  });

  it("updates in place when the id already exists", async () => {
    const { saveLoop, listLoops } = await import("@/lib/store");
    const saved = await saveLoop(melodyLoop());
    await saveLoop({ ...saved, name: "Renamed" });
    const loops = await listLoops();
    expect(loops).toHaveLength(1);
    expect(loops[0].name).toBe("Renamed");
  });
});
