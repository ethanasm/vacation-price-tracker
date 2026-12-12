import { test, expect, type Page } from "@playwright/test";

/**
 * Wayfinding theme expectations (apps/web/src/app/globals.css):
 *   body background = var(--wf-bg)
 *   Light: #EEF0F2 = rgb(238, 240, 242)
 *   Dark:  #111316 = rgb(17, 19, 22)
 *
 * html.dark is detected by the `.dark` class on <html>.
 */
const LIGHT_BODY_BG = "rgb(238, 240, 242)";
const DARK_BODY_BG = "rgb(17, 19, 22)";

type Mode = "light" | "dark";

function modeFor(testInfo: { project: { name: string } }): Mode {
  return testInfo.project.name === "dark" ? "dark" : "light";
}

async function assertLightMode(page: Page) {
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await expect(page.locator("body")).toHaveCSS("background-color", LIGHT_BODY_BG);
}

async function assertDarkMode(page: Page) {
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("body")).toHaveCSS("background-color", DARK_BODY_BG);
}

async function assertModeMatches(page: Page, mode: Mode) {
  if (mode === "dark") {
    await assertDarkMode(page);
  } else {
    await assertLightMode(page);
  }
}

async function openThemeMenu(page: Page) {
  const toggle = page.getByRole("button", { name: /^theme:/i });
  await expect(toggle).toBeVisible({ timeout: 5_000 });
  await toggle.click();
}

async function toggleToDark(page: Page) {
  await openThemeMenu(page);
  await page.getByRole("menuitemradio", { name: /^dark$/i }).click();
  await expect(page.locator("html")).toHaveClass(/dark/, { timeout: 5_000 });
}

async function toggleToLight(page: Page) {
  await openThemeMenu(page);
  await page.getByRole("menuitemradio", { name: /^light$/i }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/, { timeout: 5_000 });
}

test.describe("Theme Validation", () => {
  // Each Playwright project (light/dark) runs every test below in that mode.
  // The app's "system" theme is time-based (dark 6pm–8am) and would make tests
  // flaky depending on wall-clock, so we explicitly seed `theme-mode` per project.
  test.beforeEach(async ({ context }, testInfo) => {
    const mode = modeFor(testInfo);
    await context.addInitScript((m) => {
      try {
        localStorage.setItem("theme-mode", m);
      } catch {}
    }, mode);
  });

  test("dashboard renders in the project's mode", async ({ page }, testInfo) => {
    await page.goto("/trips");
    await assertModeMatches(page, modeFor(testInfo));
  });

  test("create trip page renders in the project's mode", async ({ page }, testInfo) => {
    await page.goto("/trips/new");
    await assertModeMatches(page, modeFor(testInfo));

    // Form inputs should be visible regardless of theme
    await expect(page.locator("#name")).toBeVisible();
  });

  test("trip detail page respects the project's mode", async ({ page }, testInfo) => {
    const mode = modeFor(testInfo);
    // Navigate to trips list to find an existing trip detail link (UUID path,
    // excluding the "New Trip" button which links to /trips/new).
    await page.goto("/trips");
    const tripLink = page
      .locator("a[href*='/trips/']")
      .and(page.locator("a:not([href$='/new'])"))
      .first();
    if ((await tripLink.count()) > 0 && (await tripLink.isVisible())) {
      await tripLink.click();
      await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+/);
      await assertModeMatches(page, mode);
    }
    // If no trips exist, the test is a no-op — the page-level mode is verified
    // by the other tests against /trips and /trips/new.
  });

  test("first paint is already dark when theme-mode is dark", async ({ browser }) => {
    // Fresh context so the per-project init script above does not apply.
    const context = await browser.newContext();
    await context.addInitScript(() => {
      try {
        localStorage.setItem("theme-mode", "dark");
      } catch {}
    });
    const page = await context.newPage();
    // The FOUC script in <head> must add .dark before first paint: sample the
    // class and background as soon as the document element exists.
    await page.addInitScript(() => {
      const w = window as unknown as { __firstPaint?: { dark: boolean; bg: string } };
      const sample = () => {
        if (w.__firstPaint || !document.body) return;
        w.__firstPaint = {
          dark: document.documentElement.classList.contains("dark"),
          bg: getComputedStyle(document.body).backgroundColor,
        };
      };
      document.addEventListener("readystatechange", sample);
      document.addEventListener("DOMContentLoaded", sample);
    });
    await page.goto("/trips");
    const first = await page.evaluate(
      () =>
        (window as unknown as { __firstPaint?: { dark: boolean; bg: string } }).__firstPaint,
    );
    expect(first?.dark).toBe(true);
    expect(first?.bg).toBe(DARK_BODY_BG);
    await assertDarkMode(page);
    await context.close();
  });

  test("toggling theme switches modes correctly", async ({ page }, testInfo) => {
    const startingMode = modeFor(testInfo);
    await page.goto("/trips");
    await assertModeMatches(page, startingMode);

    // Toggle to the opposite mode and back, confirming each transition.
    if (startingMode === "light") {
      await toggleToDark(page);
      await assertDarkMode(page);
      await toggleToLight(page);
      await assertLightMode(page);
    } else {
      await toggleToLight(page);
      await assertLightMode(page);
      await toggleToDark(page);
      await assertDarkMode(page);
    }
  });

  test("css variables resolve to Wayfinding colors in the project's mode", async ({
    page,
  }, testInfo) => {
    const mode = modeFor(testInfo);
    await page.goto("/trips");
    await assertModeMatches(page, mode);

    const readVar = (name: string) =>
      page.evaluate(
        (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
        name,
      );

    expect((await readVar("--wf-bg")).toUpperCase()).toBe(mode === "dark" ? "#111316" : "#EEF0F2");
    expect((await readVar("--wf-primary")).toUpperCase()).toBe(
      mode === "dark" ? "#FFCE00" : "#1B1D21",
    );
    // The sign band keeps its light value in dark.
    expect((await readVar("--wf-sign")).toUpperCase()).toBe("#FFCE00");
  });

  test("toggling between modes changes css variables", async ({ page }, testInfo) => {
    const startingMode = modeFor(testInfo);
    await page.goto("/trips");
    await assertModeMatches(page, startingMode);

    const readVar = (name: string) =>
      page.evaluate(
        (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
        name,
      );

    const startBg = await readVar("--wf-bg");
    const startPrimary = await readVar("--wf-primary");

    if (startingMode === "light") {
      await toggleToDark(page);
    } else {
      await toggleToLight(page);
    }

    expect(await readVar("--wf-bg")).not.toBe(startBg);
    expect(await readVar("--wf-primary")).not.toBe(startPrimary);
  });
});
