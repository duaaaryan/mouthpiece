import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { applyPlan } from "../src/lib/ops";

const SHOTS = process.env.SHOTS_DIR;

async function fakeClaude(page: Page) {
  await page.route("**/api/edit", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: { ready: true } });
    const { loop } = route.request().postDataJSON();
    const event = { type: "done", ...applyPlan(loop, [{ op: "add_chords", degrees: [0, 3] }]), explanation: "Am, then a lift to Dm.", searches: [], searchFailures: [] };
    route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(event)}\n` });
  });
}

async function fill(page: Page) {
  await fakeClaude(page);
  await page.getByTestId("track-melody").getByRole("button", { name: "Use sample take" }).click();
  await expect(page.getByTestId("note").first()).toBeVisible();
  await page.getByTestId("track-drums").getByRole("button", { name: "Use sample take" }).click();
  await expect(page.getByTestId("hit").first()).toBeVisible();
  await page.getByTestId("track-bass").getByRole("button", { name: "Use sample take" }).click();
  await expect(page.getByTestId("track-bass").getByTestId("note").first()).toBeVisible();
  await page.getByTestId("track-chords").getByRole("button", { name: "Add chords" }).click();
  await expect(page.getByTestId("track-chords").getByTestId("note").first()).toBeVisible();
  await expect(page.getByTestId("reply")).toBeVisible();
}

async function closeReply(page: Page) {
  const { violations } = await new AxeBuilder({ page }).include(".reply").withTags(["wcag2aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await page.getByRole("button", { name: "Close Claude's reply" }).click();
}

async function audit(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const summary = violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 90)} ${n.failureSummary?.slice(0, 110)}`));
  expect(summary).toEqual([]);
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(colorScheme, () => {
    test.use({ colorScheme });

    test("passes WCAG 2.2 AA when empty and when full", async ({ page }) => {
      await page.goto("/");
      await audit(page);
      await fill(page);
      await closeReply(page);
      await audit(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/full-${colorScheme}.png` });
    });
  });
}

test("the whole app fits a laptop screen with no page scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await fill(page);
  await closeReply(page);
  const sizes = await page.evaluate(() => ({
    pageHeight: document.documentElement.scrollHeight,
    pageWidth: document.documentElement.scrollWidth,
  }));
  expect(sizes.pageHeight).toBeLessThanOrEqual(800);
  expect(sizes.pageWidth).toBeLessThanOrEqual(1280);
  const timeline = await page.locator(".timeline").evaluate((el) => ({ inner: el.scrollHeight, outer: el.clientHeight }));
  expect(timeline.inner).toBeLessThanOrEqual(timeline.outer);
});

test("the Mixer passes WCAG 2.2 AA in both themes", async ({ page }) => {
  await page.goto("/");
  await fill(page);
  await closeReply(page);
  await page.getByRole("button", { name: "Mixer" }).click();
  await expect(page.getByTestId("mixer")).toBeVisible();
  await audit(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/mixer.png` });
  await page.emulateMedia({ colorScheme: "dark" });
  await audit(page);
});

test("every track shares one time axis", async ({ page }) => {
  await page.goto("/");
  await fill(page);
  const lefts = await page.locator(".lane").evaluateAll((lanes) =>
    lanes.map((lane) => {
      const box = lane.getBoundingClientRect();
      return [box.left, box.right];
    }),
  );
  expect(new Set(lefts.map(String)).size).toBe(1);
});

test("a phone never scrolls the page sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await fill(page);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(375);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/full-phone.png` });
});
