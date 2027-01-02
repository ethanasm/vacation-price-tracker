import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

/**
 * README gallery capture, web and mobile. Opt-in: the `readme` project is only
 * registered when README_SCREENSHOTS_DIR is set, so CI and normal e2e runs
 * never see this file. Run it through `pnpm screenshots:readme`
 * (scripts/readme-screenshots.sh), which:
 *
 *   - seeds a throwaway `vpt_readme` database with a made-up traveler
 *     (scripts/readme-screenshots/seed.py, legs.py, comparisons.py) and starts a real API on it,
 *   - starts `next dev` against that API, and serves an Expo web export of the
 *     mobile app built with the e2e sign-in bypass and a token for that user,
 *   - runs this spec, then converts the PNGs to WebP in docs/screenshots/.
 *
 * Every screen reads the real API, so insights, verdicts and charts are what
 * the app computes from the seeded history. The one exception is the
 * assistant's reply in the chat shots: the run has no Groq key, so
 * `/v1/chat/messages` is answered with a scripted stream in the API's chunk
 * format. Its figures match the seeded data.
 */

const OUT_DIR = process.env.README_SCREENSHOTS_DIR ?? "";
const WEB_URL = process.env.README_WEB_URL ?? "http://localhost:3211";
const MOBILE_URL = process.env.README_MOBILE_URL ?? "http://localhost:3212";
const API_URL = process.env.README_API_URL ?? "http://localhost:8011";
const SECRET = process.env.README_SECRET_KEY ?? "";
const SEED = OUT_DIR
  ? (JSON.parse(readFileSync(process.env.README_SEED_FILE ?? "", "utf8")) as {
      ids: Record<string, string>;
    })
  : { ids: {} as Record<string, string> };

const QUESTION = "Which of my trips should I book this week?";
const ANSWER = [
  "Lisbon & Porto. $3,166 is the lowest total in the 21 days you've tracked it.",
  "Mexico City long weekend is close: the hotel is $17 above its low.",
  "Maui with the family is $116 above its low. A good price, but there's time.",
  "Tokyo in the spring: wait. It's $670 above its low.",
  "Chicago to see family: $843 and above the usual fares. Book it only if the dates are fixed.",
].join("\n\n");

/** Hides dev-only chrome: the Next.js dev badge and scrollbars. */
const HIDE_CHROME = `
  nextjs-portal { display: none !important; }
  ::-webkit-scrollbar { display: none !important; }
  * { scrollbar-width: none !important; caret-color: transparent !important; }
`;

function b64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function mintJwt(type: "access" | "refresh", user = SEED.ids.user): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const exp = Math.floor(Date.now() / 1000) + 60 * 60;
  const payload = b64url(JSON.stringify({ sub: user, type, exp }));
  const signature = createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** The scripted assistant reply, streamed in the API's `ChatChunk` format. */
function chatStream(): string {
  const threadId = "8d3f6a2e-1c4b-4f7e-9a0d-5b2c7e1f4a90";
  const words = ANSWER.split(/(?<= )/);
  const chunks = [];
  for (let i = 0; i < words.length; i += 6) {
    chunks.push({ type: "content", content: words.slice(i, i + 6).join(""), thread_id: threadId });
  }
  chunks.push({ type: "done", thread_id: threadId });
  return chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("");
}

async function stubChat(target: Page | BrowserContext) {
  await target.route(`${API_URL}/v1/chat/messages`, (route) => {
    if (route.request().method() === "OPTIONS") return route.continue();
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "access-control-allow-origin": new URL(route.request().headers().origin ?? WEB_URL).origin,
        "access-control-allow-credentials": "true",
      },
      body: chatStream(),
    });
  });
}

async function webContext(browser: Browser, theme: "light" | "dark", { height = 900, user = SEED.ids.user } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height },
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  await context.addInitScript((mode) => localStorage.setItem("theme-mode", mode), theme);
  const base = { domain: "localhost", path: "/", httpOnly: false, secure: false, sameSite: "Lax" as const };
  await context.addCookies([
    { ...base, name: "access_token_cookie", value: mintJwt("access", user) },
    { ...base, name: "refresh_token_cookie", value: mintJwt("refresh", user) },
    { ...base, name: "csrf_token", value: "readme-csrf" },
  ]);
  // Live price pushes aren't needed for a still, and they keep the network busy.
  await context.route(`${API_URL}/v1/sse/updates**`, (route) => route.abort());
  await stubChat(context);
  return context;
}

async function mobileContext(browser: Browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    colorScheme: "dark",
    isMobile: true,
    hasTouch: true,
  });
  await context.route(`${API_URL}/v1/sse/updates**`, (route) => route.abort());
  await stubChat(context);
  return context;
}

/** Waits for every visible image to finish, and fails on any that broke. */
async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.addStyleTag({ content: HIDE_CHROME });
  await page.evaluate(() =>
    Promise.all(
      Array.from(document.images)
        .filter((img) => !img.complete)
        .map(
          (img) =>
            new Promise<void>((resolve) => {
              img.addEventListener("load", () => resolve(), { once: true });
              img.addEventListener("error", () => resolve(), { once: true });
            }),
        ),
    ),
  );
  const broken = await page.evaluate(() =>
    Array.from(document.images)
      .filter((img) => img.getBoundingClientRect().width > 0 && img.naturalWidth === 0)
      .map((img) => img.currentSrc || img.src),
  );
  expect(broken, "broken images").toEqual([]);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
}

async function shoot(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), animations: "disabled" });
}

/** Two flight sets on the Lisbon chart beside the tracked one: another airline, and one that missed a few days. */
const COMPARED = [/^UA\s1925.*UA\s65/, /^LH\s455.*LH\s1173/];

/** The scripted reply quotes these totals and gaps, so a change in them stops the run. Its other claims aren't checked. */
async function checkQuotedPrices(context: BrowserContext) {
  const response = await context.request.get(`${API_URL}/v1/insights`);
  expect(response.ok()).toBe(true);
  const { data } = (await response.json()) as {
    data: { trips: { trip_id: string; verdict: { current: string; low: string } }[] };
  };
  const quoted = [
    { trip: "lisbon", current: 3166, aboveLow: 0 },
    { trip: "cdmx", current: 749, aboveLow: 17 },
    { trip: "maui", current: 5750, aboveLow: 116 },
    { trip: "tokyo", current: 4687, aboveLow: 670 },
  ];
  const found = quoted.map(({ trip }) => {
    const verdict = data.trips.find((each) => each.trip_id === SEED.ids[trip])?.verdict;
    const current = Number(verdict?.current);
    return { trip, current, aboveLow: current - Number(verdict?.low) };
  });
  expect(found).toEqual(quoted);
}

async function sendQuestion(page: Page, input: Locator, send: () => Promise<void>) {
  await input.fill(QUESTION);
  await send();
  await expect(page.getByText("Chicago to see family: $843 and above the usual")).toBeVisible({ timeout: 20_000 });
}

test.describe("README screenshots", () => {
  test.skip(!OUT_DIR, "Run through pnpm screenshots:readme");
  test.describe.configure({ mode: "serial" });
  test.setTimeout(180_000);

  test.beforeAll(() => mkdirSync(OUT_DIR, { recursive: true }));

  test("web: trips", async ({ browser }) => {
    const context = await webContext(browser, "dark");
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips`);
    await expect(page.getByText("Lisbon & Porto", { exact: true }).first()).toBeVisible({ timeout: 90_000 });
    for (const figure of ["$3,166", "$843"]) {
      await expect(page.getByText(figure).first()).toBeVisible();
    }
    await checkQuotedPrices(context);
    await shoot(page, "web-trips-dark");
    await context.close();
  });

  test("web: trip detail", async ({ browser }) => {
    const context = await webContext(browser, "dark");
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips/${SEED.ids.lisbon}`);
    await expect(page.getByTestId("price-history")).toBeVisible({ timeout: 90_000 });
    await shoot(page, "web-trip-detail-dark");
    await context.close();
  });

  test("web: compare flights", async ({ browser }) => {
    const context = await webContext(browser, "dark", { height: 1180 });
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips/${SEED.ids.lisbon}`);
    await page.getByRole("button", { name: "Add flights to the chart" }).click({ timeout: 90_000 });
    await page.getByRole("button", { name: /^Show all/ }).click();
    for (const name of COMPARED) {
      const option = page.getByTestId("add-flights").getByRole("button", { name });
      await option.click();
      await expect(option).toHaveAttribute("aria-pressed", "true");
    }
    await page.getByRole("button", { name: "Done" }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shoot(page, "web-compare-flights-dark");
    // The phone shots start without them.
    const removes = page.getByRole("button", { name: /^Remove .* from the chart$/ });
    for (let left = COMPARED.length; left > 0; left -= 1) {
      await removes.first().click();
      await expect(removes).toHaveCount(left - 1);
    }
    await context.close();
  });

  test("web: Best Week Finder", async ({ browser }) => {
    const context = await webContext(browser, "dark", { height: 960, user: SEED.ids.finder });
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips/compare`);
    await expect(page.getByRole("heading", { name: "Best Week Finder" })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("3 verified")).toBeVisible();
    await shoot(page, "web-best-week-dark");
    await context.close();
  });

  test("web: Nearby Dates", async ({ browser }) => {
    const context = await webContext(browser, "light");
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips/${SEED.ids.maui}/nearby`);
    await expect(page.getByText("3 verified")).toBeVisible({ timeout: 90_000 });
    // `next dev` mounts twice, and the first round opens the search sheet over the results.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.getByRole("button", { name: "Change dates" }).blur();
    await shoot(page, "web-nearby-dates-light");
    await context.close();
  });

  test("web: hotels", async ({ browser }) => {
    const context = await webContext(browser, "light");
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips/${SEED.ids.maui}`);
    await expect(page.getByTestId("price-history")).toBeVisible({ timeout: 90_000 });
    // The flights come first, so the last Compare button is the hotel's.
    await page.getByRole("button", { name: /^Compare/ }).last().click();
    await expect(page.getByText("Wailea Beach Resort - Marriott, Maui")).toBeVisible();
    await shoot(page, "web-trip-hotels-light");
    await context.close();
  });

  test("web: chat", async ({ browser }) => {
    const context = await webContext(browser, "dark");
    const page = await context.newPage();
    await page.goto(`${WEB_URL}/trips`);
    await expect(page.getByText("Lisbon & Porto", { exact: true }).first()).toBeVisible({ timeout: 90_000 });
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    const input = page.getByPlaceholder("Ask me to track a trip...");
    await sendQuestion(page, input, () => page.getByRole("button", { name: "Send message" }).click());
    await shoot(page, "web-chat-dark");
    await context.close();
  });

  test("mobile", async ({ browser }) => {
    const context = await mobileContext(browser);
    const page = await context.newPage();
    await page.goto(MOBILE_URL);
    // The e2e build signs in with the baked session instead of Google.
    await page.getByTestId("sign-in-google-button").click();
    await expect(page.getByText("5 active")).toBeVisible({ timeout: 30_000 });
    await shoot(page, "mobile-trips");

    await page.getByText("Lisbon & Porto", { exact: true }).click();
    await expect(page.getByText("Round-trip flights")).toBeVisible({ timeout: 30_000 });
    await shoot(page, "mobile-trip-detail");

    await page.getByTestId("compare-add").click();
    await page.getByTestId("compare-all").click();
    for (const [i, name] of COMPARED.entries()) {
      await page.getByTestId("add-flights").getByLabel(name).click();
      await expect(page.getByTestId(`line-${"AB"[i]}`)).toBeVisible();
    }
    await page.getByTestId("compare-done").click();
    await page.getByTestId("price-history").click();
    await expect(page.getByTestId("reading")).toBeVisible();
    await shoot(page, "mobile-compare-flights");
    await page.goBack();

    await page.getByText("Maui with the family", { exact: true }).click();
    await page.getByText("Compare nearby dates").click();
    await expect(page.getByText("3 verified")).toBeVisible({ timeout: 30_000 });
    await shoot(page, "mobile-nearby-dates");
    await page.goBack();

    await page.goBack();
    await page.getByText("Chat", { exact: true }).last().click();
    const input = page.getByTestId("chat-input");
    await sendQuestion(page, input, () => page.getByTestId("chat-send").click());
    await shoot(page, "mobile-chat");
    await context.close();
  });
});
