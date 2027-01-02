import { expect, type Locator, test } from "@playwright/test";

// A sticky title can obscure text that still has a visible bounding box.
async function unobscured(item: Locator) {
  await expect
    .poll(() =>
      item.evaluate((element) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        const x = (left + right) / 2;
        return [top + 1, (top + bottom) / 2, bottom - 1].every((y) =>
          element.contains(document.elementFromPoint(x, y)),
        );
      }),
    )
    .toBe(true);
}

for (const expanded of [false, true]) {
  test(`AI permission retry with large text and details ${expanded ? "open" : "closed"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/v1/features", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), journeys_v2: true },
      });
    });
    await page.route("**/v1/auth/me", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: { ...(await response.json()), ai_sharing_allowed: false },
      });
    });
    let saves = 0;
    await page.route("**/v1/users/preferences", async (route) => {
      expect(route.request().postDataJSON()).toEqual({
        ai_sharing_allowed: false,
      });
      await route.fulfill({ status: ++saves === 1 ? 503 : 204 });
    });
    await page.goto("/trips/settings");
    const opener = page.getByRole("button", { name: /^AI Assistant/ });
    await expect(opener).toBeVisible();
    await page.evaluate(() =>
      document.documentElement.style.setProperty(
        "font-size",
        "200%",
        "important",
      ),
    );
    await opener.click();
    const sheet = page.getByRole("dialog");
    const details = sheet.locator("summary");
    await details.focus();
    if (expanded) await page.keyboard.press("Enter");
    const choice = sheet.getByRole("button", { name: "Not now" });
    await choice.focus();
    await page.keyboard.press("Enter");
    const alert = sheet.getByRole("alert");
    await expect(alert).toContainText("Please try again");
    await unobscured(alert);
    await expect(choice).toBeFocused();
    await unobscured(choice);
    await page.keyboard.press("Enter");
    await expect(opener).toBeFocused();
    expect(saves).toBe(2);
  });
}
