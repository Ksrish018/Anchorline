import { test, expect } from "@playwright/test";

/**
 * C6 smoke test: the three public links open without login ("a link that does
 * not open scores zero"), answer their reader's first question above the fold,
 * and leak nothing. Runs against BASE_URL (defaults to the production URL).
 */
const pages = [
  { path: "/desk", must: ["Running and inside the rules?", "Limits", "Exceptions first", "Completed"] },
  { path: "/family", must: ["Family 07", "Your family's share", "How your money is protected", "Sample family"] },
  { path: "/brief", must: ["Board brief", "Not all in on the hottest stock", "Versus SPY", "Today's hottest news and what we did"] },
  { path: "/", must: ["Every paper trade is traced to one news item", "What it will not do", "Audit desk", "Family 07", "Board brief"] },
  { path: "/desk/trades", must: ["Why was each trade made?"] },
  { path: "/desk/signals", must: ["What did it skip?"] },
  { path: "/desk/rules", must: ["Live rules", "Did it follow my email?"] },
  { path: "/desk/sources", must: ["Which sources mislead it?"] },
  { path: "/desk/health", must: ["Is anything stuck?", "What does it cost?"] },
  { path: "/desk?demo=1", must: ["DEMO DATA", "Running and inside the rules?"] },
  { path: "/family?demo=1", must: ["DEMO DATA", "Your family's share"] },
  { path: "/brief?demo=1", must: ["DEMO DATA", "Board brief"] },
  { path: "/demo", must: ["Demo mode", "Run a demo day"] },
  { path: "/tour", must: ["Stop 1 of 7", "Two analyst-hours before every US open", "Next →"] },
];

for (const p of pages) {
  test(`${p.path} opens without login and answers its first question`, async ({ page }) => {
    const res = await page.goto(p.path);
    expect(res?.status(), `${p.path} status`).toBeLessThan(400);
    for (const text of p.must) await expect(page.getByText(text, { exact: false }).first()).toBeVisible();
    const html = await page.content();
    expect(html).not.toMatch(/sk-lf-|PK[A-Z0-9]{18}|GOCSPX-|AQ\.Ab|postgresql:\/\//); // K11: no secret shapes in any page
  });
}

test("the evidence card opens from the trades blotter when a trade exists", async ({ page }) => {
  await page.goto("/desk/trades?demo=1");
  const link = page.locator('a[href^="/desk/trades/AL-"]').first();
  if ((await link.count()) === 0) test.skip(true, "no demo trades yet");
  await link.click();
  await expect(page.getByText("Score breakdown (R12)")).toBeVisible();
  await expect(page.getByText("Every rule check, in gate order")).toBeVisible();
  await expect(page.getByText("Open the news item")).toBeVisible();
});

test("the family page fits a phone screen", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/family");
  await expect(page.getByText("Your family's share")).toBeInViewport();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the guided tour walks all seven stops with a live preview", async ({ page }) => {
  await page.goto("/tour");
  for (let n = 1; n <= 7; n++) {
    await expect(page.getByText(`Stop ${n} of 7`)).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(1);
    if (n < 7) await page.getByRole("button", { name: "Next →" }).click();
  }
  await expect(page.getByRole("link", { name: "Replay a demo day →" })).toBeVisible();
});
