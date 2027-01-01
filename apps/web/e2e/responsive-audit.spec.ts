import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { AUDIT_ROUTES, AUDIT_TRIP_ID } from "./audit-routes";

/**
 * Responsive audit for the Wayfinding redesign.
 *
 * Every route in AUDIT_ROUTES is loaded at 390 / 700 / 820 / 1100 / 1180 / 1440
 * in light and dark and checked for horizontal overflow (the page's, and a
 * trip row's past its own list, which scrolls by itself from 1100), the trip
 * flights column's height against the panels on its left, touch targets under 44px high and
 * bare icon buttons, and visible controls whose text is under 4.5:1 against its
 * effective background. Extra passes: chat open at 1100 and 1400 (signed-in routes)
 * and 390 at 200% zoom check overflow and layout only.
 * Any finding fails the run. `redesign-fixmes.json` held the known failures
 * while the redesign was built; it is now empty, and a row in it fails too.
 *
 * Self-contained: no Docker stack, no auth.setup. It needs a dev server started
 * from this checkout and nothing else:
 *
 *   cd apps/web
 *   SECRET_KEY=audit-throwaway-secret \
 *   NEXT_PUBLIC_API_URL=http://audit-api.localhost:8999 \
 *     pnpm exec next dev -p 3210
 *   # then, in another shell:
 *   AUDIT_BASE_URL=http://localhost:3210 pnpm exec playwright test --project=audit
 *
 * Note: `next dev` rewrites `next-env.d.ts` in apps/web; revert it before
 * committing.
 *
 * `NEXT_PUBLIC_API_URL` points at an origin that never answers: every request
 * to it is served by `page.route` from `e2e/fixtures/audit/<fixture>.json`.
 * The middleware verifies an HS256 cookie with SECRET_KEY, so the spec mints
 * its own tokens with the same secret (AUDIT_SECRET_KEY overrides the default).
 */

// 700 and 1100 are where the trip list is narrowest (the 1100 frame adds side columns).
const WIDTHS = [390, 700, 820, 1100, 1180, 1440] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];
type Kind = "overflow" | "layout" | "target" | "bare-icon" | "contrast";

const API_ORIGIN = process.env.AUDIT_API_ORIGIN ?? "http://audit-api.localhost:8999";
const SECRET = process.env.AUDIT_SECRET_KEY ?? "audit-throwaway-secret";
const SHOT_DIR = path.join("test-results", "audit");
const FIXTURE_DIR = path.join(__dirname, "fixtures", "audit");

interface Failure {
  kind: Kind;
  route: string;
  width: number;
  theme: Theme;
  detail: string;
  /** Found by the 200% zoom pass. */
  zoom?: boolean;
}

interface MockEntry {
  method: string;
  path: string;
  status: number;
  body: unknown;
  hold?: boolean;
}

interface Fixture {
  session: boolean;
  mocks: MockEntry[];
}

function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, `${name}.json`), "utf8"));
}

function loadFixmes(): unknown[] {
  return JSON.parse(readFileSync(path.join(__dirname, "..", "redesign-fixmes.json"), "utf8"));
}

function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function mintJwt(type: "access" | "refresh"): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const exp = Math.floor(Date.now() / 1000) + 60 * 60;
  const payload = b64url(JSON.stringify({ sub: "audit-user", type, exp }));
  const signature = createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

async function newAuditContext(
  browser: Browser,
  opts: {
    fixture: Fixture;
    theme: Theme;
    viewport: { width: number; height: number };
    deviceScaleFactor?: number;
    baseURL: string;
  },
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: opts.baseURL,
    viewport: opts.viewport,
    deviceScaleFactor: opts.deviceScaleFactor ?? 1,
    colorScheme: opts.theme,
    reducedMotion: "reduce",
  });
  await context.addInitScript((mode) => {
    localStorage.setItem("theme-mode", mode);
  }, opts.theme);
  if (opts.fixture.session) {
    const host = new URL(opts.baseURL).hostname;
    const base = { domain: host, path: "/", httpOnly: false, secure: false, sameSite: "Lax" as const };
    await context.addCookies([
      { ...base, name: "access_token_cookie", value: mintJwt("access") },
      { ...base, name: "refresh_token_cookie", value: mintJwt("refresh") },
      { ...base, name: "csrf_token", value: "audit-csrf" },
    ]);
  }

  // Every request to the (unreachable) API origin is answered here.
  await context.route(
    (url) => url.origin === new URL(API_ORIGIN).origin,
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname.startsWith("/v1/sse/updates")) {
        await route.abort();
        return;
      }
      if (url.pathname === "/v1/telemetry/client") {
        await route.fulfill({ status: 204, body: "" });
        return;
      }
      const mock = opts.fixture.mocks.find(
        (m) => m.method === request.method() && m.path === url.pathname,
      );
      if (mock?.hold) {
        // Never answered: the page stays in its loading state.
        return;
      }
      if (mock) {
        await route.fulfill({
          status: mock.status,
          contentType: "application/json",
          body: JSON.stringify(mock.body),
        });
        return;
      }
      if (url.pathname === "/v1/sse/status") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ connected: false }) });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ data: [], meta: null }),
      });
    },
  );
  return context;
}

async function settle(page: Page, hold: boolean): Promise<void> {
  if (!hold) {
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(hold ? 1_200 : 600);
}

interface RawFinding {
  kind: Kind;
  detail: string;
}

/** Runs in the page: returns the audit findings for the current document. */
function collectFindings(checks: { overflow: boolean; controls: boolean }): RawFinding[] {
  const findings: RawFinding[] = [];
  const describe = (el: Element): string => {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const label = el.getAttribute("aria-label");
    const cls = (el.getAttribute("class") ?? "").split(/\s+/)[0]?.slice(0, 40) ?? "";
    return `<${el.tagName.toLowerCase()}${el.getAttribute("role") ? ` role=${el.getAttribute("role")}` : ""}${cls ? ` .${cls}` : ""}> ${label ? `aria-label="${label}"` : text ? `"${text}"` : "(no text)"}`;
  };

  if (checks.overflow) {
    // The app frame scrolls inside <main> (overflow-y: auto makes it scroll
    // sideways too), so the root alone never sees content wider than the page.
    for (const box of [document.documentElement, ...Array.from(document.querySelectorAll("main"))]) {
      if (box.scrollWidth > box.clientWidth + 1) {
        // Name the outermost element that runs past the box's right edge.
        const edge = box.getBoundingClientRect().left + box.clientWidth;
        const culprit = Array.from(box.querySelectorAll("*")).find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right > edge + 1 && el.parentElement && el.parentElement.getBoundingClientRect().right <= edge + 1;
        });
        findings.push({
          kind: "overflow",
          detail: `<${box.tagName.toLowerCase()}> scrollWidth ${box.scrollWidth} > clientWidth ${box.clientWidth}${culprit ? `; ${describe(culprit)} ends at ${Math.round(culprit.getBoundingClientRect().right)}` : ""}`,
        });
      }
    }
    // A list that scrolls inside its own box hides a row wider than the list
    // from the page check above. The header rowgroup is visually hidden.
    for (const list of Array.from(document.querySelectorAll('[role="rowgroup"]'))) {
      const box = list.getBoundingClientRect();
      if (getComputedStyle(list).clip !== "auto" || getComputedStyle(list).position === "absolute") continue;
      for (const row of Array.from(list.querySelectorAll('[role="row"]'))) {
        const rect = row.getBoundingClientRect();
        if (rect.right > box.right + 1 || rect.left < box.left - 1) {
          const id = row.getAttribute("data-testid") ?? "row";
          findings.push({
            kind: "overflow",
            detail: `${id} spans ${Math.round(rect.left)}-${Math.round(rect.right)}, past its list's ${Math.round(box.left)}-${Math.round(box.right)}`,
          });
        }
      }
    }
  }

  // From 1100 the trip flights column ends where the panels on its left end,
  // or at the page's visible height, less the slim bar it sticks under, when
  // they are taller. With the chat open it sits below them instead.
  const offers = document.querySelector('section[aria-label="Offers"]');
  const offersStyle = offers ? getComputedStyle(offers) : null;
  if (offers && offersStyle?.position === "sticky" && window.innerWidth >= 1100 && offers.parentElement) {
    const left = Array.from(offers.parentElement.children).filter((el) => el !== offers);
    let page: Element | null = offers.parentElement;
    while (page && getComputedStyle(page).overflowY !== "auto") page = page.parentElement;
    // The column is sticky: measured on a scrolled page its top has moved.
    for (let node: Element | null = page; node; node = node.parentElement) node.scrollTop = 0;
    if (!page) {
      findings.push({ kind: "layout", detail: "flights column has no scrolling page above it" });
    } else if (left.length > 0) {
      const rect = offers.getBoundingClientRect();
      const leftBottom = Math.max(...left.map((el) => el.getBoundingClientRect().bottom));
      const style = getComputedStyle(page);
      const cap =
        page.clientHeight -
        Number.parseFloat(style.paddingTop) -
        Number.parseFloat(style.paddingBottom) -
        Number.parseFloat(offersStyle.top);
      const expected = Math.min(leftBottom - rect.top, cap);
      if (Math.abs(rect.height - expected) > 1) {
        findings.push({
          kind: "layout",
          detail: `flights column is ${Math.round(rect.height)}px tall, expected ${Math.round(expected)}px (left panels end at ${Math.round(leftBottom)}, cap ${Math.round(cap)})`,
        });
      }
    }
  }
  if (!checks.controls) {
    return findings;
  }

  const SELECTOR = 'button, a[role="button"], [role="switch"], [role="tab"]';
  const CONTRAST_SELECTOR = 'button, a[role="button"], [role="tab"], [role="switch"], [role="checkbox"]';

  const isVisible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    if (el.closest("nextjs-portal, [data-nextjs-dialog-overlay], [hidden], [inert], [aria-hidden='true']")) return false;
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      if (node === el && Number.parseFloat(style.opacity) === 0) return false;
    }
    return true;
  };

  const hitHeight = (el: Element): number => {
    const own = el.getBoundingClientRect().height;
    const before = getComputedStyle(el, "::before");
    if (before.position === "absolute" && before.content !== "none") {
      const h = Number.parseFloat(before.height);
      if (Number.isFinite(h)) return Math.max(own, h);
    }
    return own;
  };

  const accessibleName = (el: Element): string => {
    const aria = el.getAttribute("aria-label")?.trim();
    if (aria) return aria;
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim();
      if (text) return text;
    }
    const text = (el.textContent ?? "").trim();
    if (text) return text;
    const img = el.querySelector("img[alt]")?.getAttribute("alt")?.trim();
    if (img) return img;
    const svgTitle = el.querySelector("svg title")?.textContent?.trim();
    if (svgTitle) return svgTitle;
    return el.getAttribute("title")?.trim() ?? "";
  };

  const hasVisibleText = (el: Element): boolean => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n.textContent ?? "").trim()) continue;
      const parent = n.parentElement;
      if (!parent) continue;
      const rect = parent.getBoundingClientRect();
      if (rect.width > 2 && rect.height > 2) return true;
    }
    return false;
  };

  for (const el of Array.from(document.querySelectorAll(SELECTOR))) {
    if (!isVisible(el)) continue;
    const height = hitHeight(el);
    if (height < 44) {
      findings.push({ kind: "target", detail: `${describe(el)} is ${Math.round(height * 10) / 10}px high` });
    }
    if (!accessibleName(el)) {
      findings.push({ kind: "bare-icon", detail: `${describe(el)} has no accessible name` });
    } else if (!hasVisibleText(el) && !["switch", "checkbox"].includes(el.getAttribute("role") ?? "")) {
      // Switches and checkboxes are named by aria-label and never carry text.
      findings.push({ kind: "bare-icon", detail: `${describe(el)} is icon-only (no visible text)` });
    }
  }
  // Any CSS colour (rgb, color-mix, oklab, color(srgb)...) resolved to sRGB by a
  // 1x1 canvas, so no colour maths is hand-rolled for modern colour functions.
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  type Rgba = [number, number, number, number];
  const toRgba = (css: string): Rgba => {
    if (!ctx) return [0, 0, 0, 0];
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000";
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top: Rgba, under: Rgba): Rgba => {
    const a = top[3] + under[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    const mix = (i: number) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  const lum = ([r, g, b]: Rgba): number => {
    const [R, G, B] = [r, g, b].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  const ratio = (a: Rgba, b: Rgba): number => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  /** Backgrounds from `el` up to the first opaque one, composited; the page canvas is the base. */
  const effectiveBackground = (el: Element): Rgba | null => {
    const layers: Rgba[] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null; // gradients/images: not computable
      const bg = toRgba(style.backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 0.999) break;
    }
    let result: Rgba = toRgba(getComputedStyle(document.documentElement).backgroundColor);
    if (result[3] < 1) result = over(result, [255, 255, 255, 1]);
    for (let i = layers.length - 1; i >= 0; i--) result = over(layers[i], result);
    return result;
  };
  const opacityOf = (el: Element): number => {
    let o = 1;
    for (let node: Element | null = el; node; node = node.parentElement) {
      o *= Number.parseFloat(getComputedStyle(node).opacity);
    }
    return o;
  };

  for (const el of Array.from(document.querySelectorAll(CONTRAST_SELECTOR))) {
    if (!isVisible(el)) continue;
    if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
    let worst: { ratio: number; text: string } | null = null;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? "").trim();
      const parent = n.parentElement;
      if (!text || !parent) continue;
      const rect = parent.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) continue;
      const bg = effectiveBackground(parent);
      if (!bg) continue;
      let fg = toRgba(getComputedStyle(parent).color);
      fg = [fg[0], fg[1], fg[2], fg[3] * opacityOf(parent)];
      const r = ratio(over(fg, bg), bg);
      if (!worst || r < worst.ratio) worst = { ratio: r, text: text.slice(0, 30) };
    }
    if (worst && worst.ratio < 4.5) {
      findings.push({ kind: "contrast", detail: `${describe(el)} text "${worst.text}" is ${Math.round(worst.ratio * 100) / 100}:1` });
    }
  }
  return findings;
}

/** Fails the pass if navigation ended on a different page than the route asks for. */
async function assertLanded(page: Page, route: { id: string; path: string }): Promise<void> {
  const landed = new URL(page.url()).pathname;
  expect(landed, `route ${route.id} landed on ${landed}, expected ${route.path}`).toBe(route.path);
  // Ready marker: every audited page (loading states included) draws a SignBand or page heading.
  await expect(page.locator("h1").first(), `route ${route.id} has no heading`).toBeVisible({ timeout: 10_000 });
}

function hasHeldRequest(fixture: Fixture): boolean {
  return fixture.mocks.some((m) => m.hold);
}

test("audit: fixme registry is empty", () => {
  const rows = loadFixmes();
  expect(rows, `redesign-fixmes.json must stay []: fix the failure instead of registering it\n${JSON.stringify(rows)}`).toEqual([]);
});

for (const theme of THEMES) {
  test(`audit: floating chat leaves keyboard focus clear in ${theme}`, async ({ browser, baseURL }) => {
    const context = await newAuditContext(browser, {
      fixture: loadFixture("trip-round"),
      theme,
      viewport: { width: 390, height: 844 },
      baseURL: baseURL ?? "http://localhost:3210",
    });
    try {
      const page = await context.newPage();
      await page.goto(`/trips/${AUDIT_TRIP_ID}`);
      const chat = page.locator("[data-floating-chat-toggle]");
      const price = page.getByRole("button", { name: "Price", exact: true });
      await expect(chat).toBeVisible();
      await expect(price).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("button", { name: "Stops", exact: true }).focus();
      // Put the sort row at the bottom edge, where Chat can cover Price.
      await price.evaluate((button) => window.scrollBy(0, button.getBoundingClientRect().bottom - innerHeight));
      await page.keyboard.press("Tab");
      await expect(price).toBeFocused();
      await page.screenshot({ path: path.join(SHOT_DIR, `price-focus-${theme}.png`) });
      const chatTop = await chat.evaluate((button) => button.getBoundingClientRect().top);
      expect(await price.evaluate((button) => button.getBoundingClientRect().bottom)).toBeLessThanOrEqual(chatTop);
    } finally {
      await context.close();
    }
  });
}

for (const route of AUDIT_ROUTES) {
  test(`audit: ${route.id}`, async ({ browser, baseURL }) => {
    test.setTimeout(300_000);
    const base = baseURL ?? "http://localhost:3210";
    const fixture = loadFixture(route.fixture);
    const failures: Failure[] = [];
    mkdirSync(SHOT_DIR, { recursive: true });

    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const context = await newAuditContext(browser, {
          fixture,
          theme,
          viewport: { width, height: 900 },
          baseURL: base,
        });
        const page = await context.newPage();
        try {
          await page.goto(route.path, { waitUntil: "domcontentloaded" });
          await settle(page, hasHeldRequest(fixture));
          await assertLanded(page, route);
          const found = await page.evaluate(collectFindings, { overflow: true, controls: true });
          for (const f of found) {
            failures.push({ kind: f.kind, route: route.id, width, theme, detail: f.detail });
          }
          await page.screenshot({
            path: path.join(SHOT_DIR, `${route.id}-${width}-${theme}.png`),
            fullPage: true,
          });
        } finally {
          await context.close();
        }
      }
    }

    // Chat open at 1100 and 1400: the chat column takes the most width from the
    // trip list and the trip page. Overflow and layout only.
    if (fixture.session) {
      for (const width of [1100, 1400]) {
        const chatContext = await newAuditContext(browser, {
          fixture,
          theme: "light",
          viewport: { width, height: 900 },
          baseURL: base,
        });
        await chatContext.addInitScript(() => {
          // The home page and the trip page remember it apart.
          sessionStorage.setItem("vacation-tracker-chat-expanded", "true");
          sessionStorage.setItem("vacation-tracker-trip-chat-expanded", "true");
        });
        try {
          const page = await chatContext.newPage();
          await page.goto(route.path, { waitUntil: "domcontentloaded" });
          await settle(page, hasHeldRequest(fixture));
          await assertLanded(page, route);
          const found = await page.evaluate(collectFindings, { overflow: true, controls: false });
          for (const f of found) {
            failures.push({ kind: f.kind, route: route.id, width, theme: "light", detail: `chat open: ${f.detail}` });
          }
          await page.screenshot({ path: path.join(SHOT_DIR, `${route.id}-${width}-chat.png`), fullPage: true });
        } finally {
          await chatContext.close();
        }
      }
    }

    // 200% zoom at 390: a 195 CSS-px viewport at 2x device pixels, overflow only.
    const zoomContext = await newAuditContext(browser, {
      fixture,
      theme: "light",
      viewport: { width: 195, height: 450 },
      deviceScaleFactor: 2,
      baseURL: base,
    });
    try {
      const page = await zoomContext.newPage();
      await page.goto(route.path, { waitUntil: "domcontentloaded" });
      await settle(page, hasHeldRequest(fixture));
      await assertLanded(page, route);
      const found = await page.evaluate(collectFindings, { overflow: true, controls: false });
      for (const f of found) {
        failures.push({ kind: f.kind, route: route.id, width: 390, theme: "light", detail: `zoom200: ${f.detail}`, zoom: true });
      }
    } finally {
      await zoomContext.close();
    }

    const lines = failures.map(
      (f) => `${f.kind} @ ${f.width}${f.zoom ? " zoom" : ""} ${f.theme} on ${f.route}: ${f.detail}`,
    );
    // Always print the raw findings so a failure can be read from the output.
    // eslint-disable-next-line no-console
    console.log(`AUDIT_FINDINGS ${JSON.stringify(failures)}`);
    expect(lines, lines.join("\n")).toEqual([]);
  });
}
