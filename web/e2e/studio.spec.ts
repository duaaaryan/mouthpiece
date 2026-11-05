import { readFile } from "node:fs/promises";
import { Midi } from "@tonejs/midi";
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

function sampleButton(page: Page, heading: string) {
  return page.locator("article", { hasText: heading }).getByRole("button", { name: "Use sample" });
}

function recordButton(page: Page, heading: string) {
  return page.locator("article", { hasText: heading }).getByRole("button", { name: "Record" });
}

test("sample takes become a loop that edits, plays and exports", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await shot(page, "01-empty");

  const started = Date.now();
  await sampleButton(page, "Hum a melody").click();
  const melody = page.getByTestId("layer-melody");
  await expect(melody.getByTestId("note").first()).toBeVisible();
  console.log(`melody loop ready in ${Date.now() - started} ms`);
  await expect(page.getByTestId("status")).toContainText("In key");

  await sampleButton(page, "Beatbox a beat").click();
  await expect(page.getByTestId("layer-drums").getByTestId("hit").first()).toBeVisible();
  await sampleButton(page, "Sing a bassline").click();
  await expect(page.getByTestId("layer-bass").getByTestId("note").first()).toBeVisible();
  await shot(page, "02-transcribed");

  await page.getByRole("button", { name: "add chords", exact: true }).click();
  await expect(page.getByTestId("layer-chords").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Describe an edit").fill("make it lo-fi");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByLabel("Edit history")).toContainText("Lo-fi");
  await expect(page.getByTestId("status")).toContainText("In key");
  await expect(page.getByLabel("Tempo")).toHaveValue("78");

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.waitForTimeout(1200);
  const left = await page.locator(".playhead").first().evaluate((el) => (el as HTMLElement).style.left);
  expect(parseFloat(left)).toBeGreaterThan(0);
  await shot(page, "03-edited-playing");
  await page.getByRole("button", { name: "Stop" }).click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export .mid" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("untitled-loop-78bpm.mid");
  const path = await download.path();
  const midi = new Midi(await readFile(path));
  expect(midi.tracks.map((track) => track.name)).toEqual(["melody", "chords", "bass", "drums"]);
  expect(midi.header.tempos[0].bpm).toBeCloseTo(78, 1);
  if (SHOTS) await download.saveAs(`${SHOTS}/export.mid`);
  expect(errors).toEqual([]);
});

test("the microphone path records on the grid and lands notes", async ({ page }) => {
  await page.goto("/");
  const started = Date.now();
  await recordButton(page, "Hum a melody").click();
  await expect(page.getByRole("status")).toContainText(/Get ready|Recording/);
  if (SHOTS) {
    await page.waitForTimeout(900);
    await shot(page, "04-recording");
  }
  await expect(page.getByTestId("layer-melody").getByTestId("note").first()).toBeVisible({ timeout: 30_000 });
  console.log(`mic take to playable loop in ${Date.now() - started} ms`);
});

test("hand edits work and undo restores them", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "Beatbox a beat").click();
  const hits = page.getByTestId("layer-drums").getByTestId("hit");
  await expect(hits.first()).toBeVisible();
  const before = await hits.count();
  await hits.first().click();
  await expect(hits).toHaveCount(before - 1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(hits).toHaveCount(before);
});

test("a rejected or unknown edit leaves the loop alone", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "Hum a melody").click();
  const notes = page.getByTestId("layer-melody").getByTestId("note");
  await expect(notes.first()).toBeVisible();
  const before = await notes.count();
  await page.getByLabel("Describe an edit").fill("order me a pizza");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByLabel("Edit history")).toContainText("I can change");
  await expect(notes).toHaveCount(before);
  await page.getByLabel("Describe an edit").fill("set the tempo to 9000 bpm");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByLabel("Edit history")).toContainText("Tempo must be");
  await expect(page.getByLabel("Tempo")).toHaveValue("100");
});

test("a saved loop can be reopened", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "Hum a melody").click();
  await expect(page.getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Loop name").fill("Bus stop idea");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".notice")).toContainText("Saved");
  await page.reload();
  await page.getByLabel("Open a saved loop").selectOption({ label: "Bus stop idea" });
  await expect(page.getByTestId("note").first()).toBeVisible();
});

test("a missing audio service gives a plain message", async ({ page }) => {
  await page.route("**/audio/transcribe/**", (route) => route.fulfill({ status: 502, body: "" }));
  await page.goto("/");
  await sampleButton(page, "Hum a melody").click();
  await expect(page.locator(".notice")).toContainText("audio service is not running");
});
