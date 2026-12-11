import { readFile } from "node:fs/promises";
import { Midi } from "@tonejs/midi";
import { expect, test, type Page } from "@playwright/test";
import { applyPlan, type EditOp } from "../src/lib/ops";

const SHOTS = process.env.SHOTS_DIR;

// The browser never sees Claude, so these stand in for its replies. The server route has its
// own tests, and the plan still runs through the real validator here.
type Plan = { ops: EditOp[]; explanation: string };

async function fakeClaude(page: Page, plans: Record<string, Plan>) {
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
    const { loop, instruction } = route.request().postDataJSON();
    const match = Object.entries(plans).find(([text]) => instruction.toLowerCase().includes(text.toLowerCase()));
    const reply = (event: object) => route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(event)}\n` });
    if (!match) return reply({ type: "done", loop, ops: [], searches: [], searchFailures: [], explanation: "That is outside what I can do to a loop." });
    try {
      return reply({ type: "done", ...applyPlan(loop, match[1].ops), explanation: match[1].explanation, searches: [], searchFailures: [] });
    } catch (error) {
      return reply({ type: "error", error: (error as Error).message });
    }
  });
}

const LICK = [
  { pitch: 76, start: 1, duration: 0.5, velocity: 0.8 },
  { pitch: 74, start: 1.5, duration: 0.5, velocity: 0.7 },
  { pitch: 72, start: 3, duration: 1, velocity: 0.8 },
  { pitch: 81, start: 5, duration: 0.75, velocity: 0.9 },
  { pitch: 79, start: 5.75, duration: 0.25, velocity: 0.6 },
  { pitch: 76, start: 6, duration: 1.5, velocity: 0.7 },
];

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

function sampleButton(page: Page, kind: string) {
  return page.getByTestId(`track-${kind}`).getByRole("button", { name: "Use sample take" });
}

function recordButton(page: Page, kind: string) {
  return page.getByTestId(`track-${kind}`).getByRole("button", { name: "Record" });
}

test("sample takes become a loop that edits, plays and exports", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fakeClaude(page, {
    "Add chords": { ops: [{ op: "add_chords", degrees: [0, 3] }], explanation: "Am under the opening, then a lift to Dm." },
    "Improvise": { ops: [{ op: "write_notes", layer: "improv", notes: LICK }], explanation: "Answered each phrase in the gaps." },
    "lo-fi": { ops: [{ op: "set_style", style: "lofi" }, { op: "set_tempo", bpm: 78 }], explanation: "Slowed it down and moved to keys." },
  });
  await page.goto("/");
  await shot(page, "01-empty");

  const started = Date.now();
  await sampleButton(page, "melody").click();
  const melody = page.getByTestId("track-melody");
  await expect(melody.getByTestId("note").first()).toBeVisible();
  console.log(`melody loop ready in ${Date.now() - started} ms`);
  await expect(page.getByTestId("key-warning")).toHaveCount(0);

  await sampleButton(page, "drums").click();
  await expect(page.getByTestId("track-drums").getByTestId("hit").first()).toBeVisible();
  await sampleButton(page, "bass").click();
  await expect(page.getByTestId("track-bass").getByTestId("note").first()).toBeVisible();
  await shot(page, "02-transcribed");

  await page.getByTestId("track-chords").getByRole("button", { name: "Add chords" }).click();
  await expect(page.getByTestId("track-chords").getByTestId("note").first()).toBeVisible();
  await expect(page.getByTestId("track-chords")).toContainText("Am");
  await page.getByTestId("track-improv").getByRole("button", { name: "Improvise" }).click();
  await expect(page.getByTestId("track-improv").getByTestId("note")).toHaveCount(LICK.length);
  await page.getByLabel("Describe an edit").fill("make it lo-fi");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("moved to keys");
  await expect(page.getByTestId("key-warning")).toHaveCount(0);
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
  expect(midi.tracks.map((track) => track.name)).toEqual(["melody", "improv", "chords", "bass", "drums"]);
  expect(midi.header.tempos[0].bpm).toBeCloseTo(78, 1);
  if (SHOTS) await download.saveAs(`${SHOTS}/export.mid`);
  expect(errors).toEqual([]);
});

const TAP = () => {
  const connect = AudioNode.prototype.connect as (...args: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    // Only live contexts reach the speakers. Tone renders the reverb in an offline one, which must be skipped.
    if (args[0] === this.context.destination && this.context instanceof AudioContext) {
      const tap = window as never as { __analyser?: AnalyserNode };
      if (tap.__analyser?.context !== this.context) {
        tap.__analyser = Object.assign(this.context.createAnalyser(), { fftSize: 2048 });
      }
      connect.call(this, tap.__analyser);
    }
    return connect.apply(this, args);
  } as never;
};

const peakOver = (page: Page, milliseconds: number) =>
  page.evaluate(async (duration) => {
    const { __analyser: analyser } = window as never as { __analyser: AnalyserNode };
    const data = new Float32Array(analyser.fftSize);
    let loudest = 0;
    const end = performance.now() + duration;
    while (performance.now() < end) {
      analyser.getFloatTimeDomainData(data);
      loudest = Math.max(loudest, ...data.map(Math.abs));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return loudest;
  }, milliseconds);

test("a full loop stays under clipping at the speakers", async ({ page }) => {
  await page.addInitScript(TAP);
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await sampleButton(page, "drums").click();
  await expect(page.getByTestId("track-drums").getByTestId("hit").first()).toBeVisible();
  await sampleButton(page, "bass").click();
  await expect(page.getByTestId("track-bass").getByTestId("note").first()).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 20000 });
  const peak = await peakOver(page, 3500);
  console.log(`output peak ${peak.toFixed(3)}`);
  expect(peak).toBeGreaterThan(0.1);
  expect(peak).toBeLessThan(0.95);
});

test("a dense full-volume arrangement never reaches clipping", async ({ page }) => {
  await page.addInitScript(TAP);
  const dense = (pitch: number) =>
    Array.from({ length: 32 }, (_, step) => ({ pitch: pitch + (step % 3) * 2, start: step * 0.25, duration: 0.5, velocity: 1 }));
  const drums = Array.from({ length: 32 }, (_, step) => ({ pitch: [36, 38, 42, 49][step % 4], start: step * 0.25, duration: 0.25, velocity: 1 }));
  await fakeClaude(page, {
    "wall of sound": {
      ops: [
        { op: "write_notes", layer: "drums", notes: drums },
        { op: "write_notes", layer: "bass", notes: dense(40) },
        ...["strings", "horns", "piano", "guitar", "organ", "voices"].map((layer, index) => ({ op: "write_notes" as const, layer, notes: dense(57 + index * 3) })),
      ],
      explanation: "Everything at once.",
    },
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Describe an edit").fill("wall of sound");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("Everything at once");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 30000 });
  const peak = await peakOver(page, 5000);
  console.log(`dense output peak ${peak.toFixed(3)}`);
  expect(peak).toBeGreaterThan(0.3);
  expect(peak).toBeLessThan(0.98);
});

test("sends are real: with reverb and delay down, the sound stops when it stops", async ({ page }) => {
  await page.addInitScript(TAP);
  await page.goto("/");
  await sampleButton(page, "drums").click();
  await expect(page.getByTestId("track-drums").getByTestId("hit").first()).toBeVisible();
  await page.getByRole("button", { name: "Mixer" }).click();
  await page.getByLabel("Drums Reverb").fill("0");
  await page.getByLabel("Drums Delay").fill("0");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Stop" }).click();
  await page.waitForTimeout(1200); // past the longest drum sample
  const tail = await peakOver(page, 300);
  console.log(`tail after stop ${tail.toFixed(4)}`);
  expect(tail).toBeLessThan(0.01);
});

test("real sound reaches the speakers from the sampled instruments and both kits", async ({ page }) => {
  await page.addInitScript(TAP);
  const failed: string[] = [];
  const samples = new Set<string>();
  page.on("response", (response) => {
    if (!response.url().includes("/instruments/")) return;
    samples.add(response.url().split("/instruments/")[1].split("/")[0]);
    if (!response.ok()) failed.push(response.url());
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await sampleButton(page, "drums").click();
  await expect(page.getByTestId("track-drums").getByTestId("hit").first()).toBeVisible();
  await page.getByLabel("Melody instrument").selectOption({ label: "Grand piano" });

  const peak = () => peakOver(page, 2000);

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 20000 });
  expect(await peak()).toBeGreaterThan(0.05);
  await page.getByRole("button", { name: "Stop" }).click();

  await page.getByLabel("Drums instrument").selectOption({ label: "Electronic kit" });
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({ timeout: 20000 });
  expect(await peak()).toBeGreaterThan(0.05);

  expect(failed).toEqual([]);
  expect([...samples]).toEqual(expect.arrayContaining(["piano", "kit"]));
});

test("waiting on Claude shows the sequencer at the loop's tempo", async ({ page }) => {
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
    const { loop } = route.request().postDataJSON();
    await new Promise((resolve) => setTimeout(resolve, 900));
    return route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "done", loop, ops: [], searches: [], searchFailures: [], explanation: "Done." })}\n` });
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Describe an edit").fill("make it lo-fi");
  await page.getByRole("button", { name: "Apply" }).click();
  const working = page.getByTestId("working");
  await expect(working).toContainText("Claude is working on make it lo-fi");
  await expect(working.locator(".sequencer i")).toHaveCount(16);
  const bar = await working.locator(".sequencer").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--bar"));
  expect(bar).toBe("2.4s");
  await expect(page.locator(".listening")).toBeVisible();
  await expect(working).toHaveCount(0);
  await expect(page.locator(".listening")).toHaveCount(0);
});

test("you can add your own tracks, name them and export them", async ({ page }) => {
  await fakeClaude(page, {
    "Write a part": {
      ops: [{ op: "write_notes", layer: "track-1", notes: [{ pitch: 76, start: 0, duration: 2, velocity: 0.8 }] }],
      explanation: "Added a held line.",
    },
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByRole("button", { name: "Add track" }).click();
  await page.getByRole("button", { name: "Add track" }).click();
  await expect(page.getByTestId("track-track-2")).toBeVisible();
  await page.getByTestId("track-track-1").getByRole("button", { name: "Ask Claude" }).click();
  await expect(page.getByTestId("track-track-1").getByTestId("note")).toHaveCount(1);
  await page.getByLabel("Track name").first().fill("Horns");
  await page.getByLabel("Horns instrument").selectOption({ label: "French horn" });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export .mid" }).click(),
  ]);
  const midi = new Midi(await readFile(await download.path()));
  expect(midi.tracks.map((track) => track.name)).toContain("Horns");
  await page.getByRole("button", { name: "Clear Track 2" }).click();
  await expect(page.getByTestId("track-track-2")).toHaveCount(0);
});

test("notes land while Claude writes, and its reply appears when it finishes", async ({ page }) => {
  const note = (pitch: number, start: number) => ({ pitch, start, duration: 1, velocity: 0.8 });
  const notes = [note(76, 1), note(74, 2), note(72, 3)];
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
    const { loop } = route.request().postDataJSON();
    const ops = [{ op: "write_notes" as const, layer: "horns", notes }];
    const events = [
      { type: "partial", ops: [{ op: "write_notes", layer: "horns", notes: notes.slice(0, 2) }] },
      { type: "done", ...applyPlan(loop, ops), explanation: "Horns answer in the gaps.", searches: ["big band horn stabs"], searchFailures: [] },
    ];
    return route.fulfill({ contentType: "application/x-ndjson", body: events.map((e) => JSON.stringify(e)).join("\n") + "\n" });
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Describe an edit").fill("add horns");
  await page.getByRole("button", { name: "Apply" }).click();
  const reply = page.getByTestId("reply");
  await expect(reply).toContainText("Horns answer in the gaps.");
  await expect(reply.locator(".reply-time i")).toHaveCount(16);
  await expect(reply).toContainText("Searched the web for big band horn stabs");
  await expect(page.getByTestId("track-horns").getByTestId("note")).toHaveCount(3);
  await reply.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("track-horns")).toHaveCount(0);
  await expect(reply).toHaveCount(0);
});

test("a failed edit drops the preview and explains why", async ({ page }) => {
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
    const events = [
      { type: "partial", ops: [{ op: "write_notes", layer: "horns", notes: [{ pitch: 76, start: 1, duration: 1, velocity: 0.8 }] }] },
      { type: "error", error: "That edit was too long. Try a smaller request." },
    ];
    return route.fulfill({ contentType: "application/x-ndjson", body: events.map((e) => JSON.stringify(e)).join("\n") + "\n" });
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Describe an edit").fill("add horns");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("too long");
  await expect(page.getByTestId("track-horns")).toHaveCount(0);
});

test("extending the loop repeats it, up to 16 bars, and undo shortens it again", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "melody").click();
  const notes = page.getByTestId("track-melody").getByTestId("note");
  await expect(notes.first()).toBeVisible();
  const before = await notes.count();
  await page.getByRole("button", { name: "16 bars" }).click();
  await expect(notes).toHaveCount(before * 8);
  await expect(page.locator(".ruler span")).toHaveCount(16);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(1280);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(notes).toHaveCount(before);
});

test("the volume sliders change the sound, and solo isolates a track", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Melody volume").fill("-12");
  await page.getByRole("button", { name: "Mixer" }).click();
  await expect(page.getByLabel("Melody volume")).toHaveValue("-12");
  await page.getByLabel("Melody Reverb").fill("0.4");
  await page.getByRole("button", { name: "Solo Melody" }).click();
  await expect(page.getByRole("button", { name: "Solo Melody" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Solo Melody" })).toHaveAttribute("aria-pressed", "false");
});

test("the mix engineer measures real audio, adjusts over rounds, and leaves notes alone", async ({ page }) => {
  const bodies: { readings: { stems: Record<string, { rmsDb: number; bandsDb: number[] }> }; rounds: unknown[]; focus?: string; goal: string }[] = [];
  await page.route("**/api/mix", async (route) => {
    const body = route.request().postDataJSON();
    bodies.push(body);
    const done = bodies.length === 2;
    const move = { track: "melody", gainDb: done ? -4 : -3, pan: null, lowCutHz: 120, lowDb: null, midDb: null, midHz: null, highDb: null, comp: null, reverb: null, delay: null, why: "test" };
    const plan = { moves: [move], masterGainDb: null, masterGlue: null, done, summary: "Cleaned the low end." };
    const layers = body.loop.layers.map((l: { id: string }) => (l.id === "melody" ? { ...l, mix: { gainDb: move.gainDb, pan: 0, lowCutHz: 120, lowDb: 0, midDb: 0, midHz: 1000, highDb: 0, comp: 0, reverb: 0.1, delay: 0 } } : l));
    return route.fulfill({ json: { plan, loop: { ...body.loop, layers } } });
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  const notes = page.getByTestId("track-melody").getByTestId("note");
  await expect(notes.first()).toBeVisible();
  const before = await notes.count();
  await page.getByRole("button", { name: "Mixer" }).click();
  await page.getByRole("button", { name: "Auto mix" }).click();
  const reply = page.getByTestId("reply");
  await expect(reply).toContainText("Cleaned the low end.", { timeout: 30000 });
  await expect(reply).toContainText("Mix engineer");
  await expect(reply).toContainText("2 passes");
  expect(bodies).toHaveLength(2);
  expect(bodies[0].readings.stems.melody.rmsDb).toBeGreaterThan(-60);
  expect(bodies[0].readings.stems.melody.bandsDb).toHaveLength(10);
  expect(bodies[1].rounds).toHaveLength(1);
  await expect(page.getByLabel("Melody volume")).toHaveValue("-4");
  await page.getByRole("button", { name: "Arrange" }).click();
  await expect(notes).toHaveCount(before);
});

test("Improve sends the mix engineer to one track", async ({ page }) => {
  const focus: string[] = [];
  await page.route("**/api/mix", async (route) => {
    const body = route.request().postDataJSON();
    focus.push(body.focus);
    return route.fulfill({ json: { plan: { moves: [], masterGainDb: null, masterGlue: null, done: true, summary: "Already sits well." }, loop: body.loop } });
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByRole("button", { name: "Mixer" }).click();
  await page.getByTestId("strip-melody").getByRole("button", { name: "Improve" }).click();
  await expect(page.getByTestId("reply")).toContainText("Already sits well.", { timeout: 30000 });
  expect(focus).toEqual(["melody"]);
});

test("New variation asks Claude for a fresh arrangement, and undo brings the old one back", async ({ page }) => {
  await fakeClaude(page, {
    "new variation": {
      ops: [{ op: "set_instrument", layer: "melody", instrument: "cello" }],
      explanation: "Moved the melody to cello.",
    },
  });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible();
  await page.getByRole("button", { name: "New variation" }).click();
  await expect(page.getByTestId("reply")).toContainText("cello");
  await expect(page.getByLabel("Melody instrument")).toHaveValue("cello");
  await page.getByTestId("reply").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Melody instrument")).toHaveValue("voices");
});

test("the microphone path records on the grid and lands notes", async ({ page }) => {
  await page.goto("/");
  const started = Date.now();
  await recordButton(page, "melody").click();
  await expect(page.getByTestId("track-melody").getByRole("status")).toContainText(/Count-in|Recording/);
  if (SHOTS) {
    await page.waitForTimeout(900);
    await shot(page, "04-recording");
  }
  await expect(page.getByTestId("track-melody").getByTestId("note").first()).toBeVisible({ timeout: 30_000 });
  console.log(`mic take to playable loop in ${Date.now() - started} ms`);
});

test("hand edits work and undo restores them", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "drums").click();
  const hits = page.getByTestId("track-drums").getByTestId("hit");
  await expect(hits.first()).toBeVisible();
  const before = await hits.count();
  await hits.first().click();
  await expect(hits).toHaveCount(before - 1);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(hits).toHaveCount(before);
});

test("a rejected or unknown edit leaves the loop alone", async ({ page }) => {
  await fakeClaude(page, { "9000": { ops: [{ op: "set_tempo", bpm: 9000 }], explanation: "Very fast." } });
  await page.goto("/");
  await sampleButton(page, "melody").click();
  const notes = page.getByTestId("track-melody").getByTestId("note");
  await expect(notes.first()).toBeVisible();
  const before = await notes.count();
  await page.getByLabel("Describe an edit").fill("order me a pizza");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("outside what I can do");
  await expect(notes).toHaveCount(before);
  await page.getByLabel("Describe an edit").fill("set the tempo to 9000 bpm");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("Tempo must be");
  await expect(page.getByLabel("Tempo")).toHaveValue("100");
});

test("with no API key the app says how to turn AI on", async ({ page }) => {
  await page.route("**/api/edit", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ready: false } })
      : route.fulfill({ status: 503, json: { error: "AI edits are off. Add ANTHROPIC_API_KEY to web/.env.local and restart the app." } }),
  );
  await page.goto("/");
  await expect(page.getByTestId("ai-status")).toContainText("no API key");
  await page.getByLabel("Describe an edit").fill("improvise something");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByTestId("reply")).toContainText("ANTHROPIC_API_KEY");
});

test("a saved loop can be reopened", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("note").first()).toBeVisible();
  await page.getByLabel("Loop name").fill("Bus stop idea");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("result")).toContainText("Saved");
  await page.reload();
  await page.getByLabel("Open a saved loop").selectOption({ label: "Bus stop idea" });
  await expect(page.getByTestId("note").first()).toBeVisible();
});

test("a missing audio service gives a plain message", async ({ page }) => {
  await page.route("**/audio/transcribe/**", (route) => route.fulfill({ status: 502, body: "" }));
  await page.goto("/");
  await sampleButton(page, "melody").click();
  await expect(page.getByTestId("result")).toContainText("audio service is not running");
});

test("a note can be dragged to move it and resized from its end", async ({ page }) => {
  await page.goto("/");
  await sampleButton(page, "melody").click();
  const notes = page.getByTestId("track-melody").getByTestId("note");
  await expect(notes.first()).toBeVisible();
  const count = await notes.count();
  const note = notes.first();
  const before = await note.boundingBox();
  if (!before) throw new Error("no note");
  await page.mouse.move(before.x + 3, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + 63, before.y + before.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(notes).toHaveCount(count);
  const moved = await page.getByTestId("track-melody").getByTestId("note").evaluateAll((all) => all.map((n) => (n as HTMLElement).getBoundingClientRect().x));
  expect(moved.some((x) => Math.abs(x - (before.x + 60)) < 25)).toBe(true);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(notes).toHaveCount(count);
});

test("an account can be created, signed out of and signed back into", async ({ page }) => {
  const name = `e2e-${Date.now().toString(36)}`;
  const password = "test-password-123";
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in" }).click();
  const form = page.getByRole("form", { name: "Sign in" });
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("button", { name: `Sign out ${name}` })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: `Sign out ${name}` })).toBeVisible();
  await page.getByRole("button", { name: `Sign out ${name}` }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click();
  await form.getByLabel("Name").fill(name);
  await form.getByLabel("Password").fill("wrong-password");
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByTestId("result")).toContainText("do not match");
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: `Sign out ${name}` })).toBeVisible();
});
