import { Agent, EXTENSION_ID, expect, test } from "./fixtures.ts";

const overlay = (page: import("@playwright/test").Page) => page.locator("friction-overlay");

test.beforeEach(async ({ context, agent }) => {
  void context; // launches the browser with the extension
  await agent.waitForExtension();
});

test("an agent sees the tools, and the config round-trips through the extension", async ({ agent }) => {
  const names = await agent.toolNames();
  for (const t of ["friction_get_schema", "friction_set_config", "friction_upsert_rule", "friction_test", "friction_get_stats"])
    expect(names).toContain(t);

  const config = {
    version: 1,
    rules: [{ id: "slow-news", match: { sites: ["news.test"] }, do: [{ wait: { seconds: 5 } }], pass: { scope: "site", for: "10m" } }],
    counters: { news: { measure: "time", reset: "daily", match: { sites: ["news.test"] } } },
  };
  await agent.call("friction_set_config", { config });
  expect((await agent.call("friction_get_config")).config).toEqual(config);
});

test("invalid configs are rejected with errors the agent can act on", async ({ agent }) => {
  const bad = { version: 1, rules: [{ id: "x", match: { sites: ["a.test"] }, do: [{ redirect: { to: "b.test" } }] }] };
  await expect(agent.call("friction_set_config", { config: bad })).rejects.toThrow(/Invalid config:[\s\S]*\/rules\/0\/do\/0/);
  expect((await agent.call("friction_get_config")).config.rules).toEqual([]);
});

test("a rule added by the agent blocks an open page at once, without reloading it", async ({ context, agent, site }) => {
  const page = await context.newPage();
  await page.goto(site("social.test"));
  await expect(page.locator("#headline")).toBeVisible();
  const loadedAt = await page.evaluate(() => (window as any).loadedAt);

  await agent.call("friction_upsert_rule", { rule: { id: "no-social", match: { sites: ["social.test"] }, do: [{ block: { message: "Back to work." } }] } });
  await expect(overlay(page)).toBeVisible();
  await expect(page.getByText("Back to work.")).toBeVisible();
  expect(await page.evaluate(() => (window as any).loadedAt)).toBe(loadedAt);

  await agent.call("friction_delete_rule", { id: "no-social" });
  await expect(overlay(page)).toHaveCount(0);
});

test("a blocked page is covered from the first paint", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "no-social", match: { sites: ["social.test"] }, do: [{ block: {} }] } });
  const page = await context.newPage();
  await page.goto(site("social.test"));
  await expect(overlay(page)).toBeVisible();
  await expect(page.getByText("This site is blocked right now.")).toBeVisible();
});

test("hurdles run in order, and the pass keeps the site open across reloads", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", {
    rule: {
      id: "slow-video",
      match: { sites: ["video.test"] },
      do: [{ wait: { seconds: 1 } }, { ask: { prompt: "What are you here for?", min_chars: 5 } }, { type: { text: "let me in" } }],
      pass: { for: "10m" },
    },
  });
  const page = await context.newPage();
  await page.goto(site("video.test"));
  const next = page.getByRole("button", { name: "Continue" });

  await expect(page.getByText("Take a breath.")).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(next).toBeEnabled({ timeout: 5000 });
  await next.click();

  await page.getByRole("textbox").fill("abc");
  await expect(next).toBeDisabled();
  await page.getByRole("textbox").fill("a lecture");
  await next.click();

  await page.getByRole("textbox").fill("let me i");
  await expect(next).toBeDisabled();
  await page.getByRole("textbox").fill("let me in");
  await next.click();
  await expect(overlay(page)).toHaveCount(0);

  await page.reload();
  await expect(page.locator("#headline")).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);

  const stats = await agent.call("friction_get_stats");
  expect(stats.activePasses).toEqual([expect.objectContaining({ ruleId: "slow-video", host: "video.test", scope: "site" })]);
  expect(stats.recentEvents).toContainEqual(expect.objectContaining({ type: "hurdle-passed", ruleId: "slow-video", answers: ["a lecture"] }));
});

test("editing a rule cancels its passes", async ({ context, agent, site }) => {
  const rule = { id: "slow", match: { sites: ["video.test"] }, do: [{ type: { text: "ok" } }], pass: { for: "10m" } };
  await agent.call("friction_upsert_rule", { rule });
  const page = await context.newPage();
  await page.goto(site("video.test"));
  await page.getByRole("textbox").fill("ok");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(overlay(page)).toHaveCount(0);

  await agent.call("friction_upsert_rule", { rule: { ...rule, description: "same rule, new words" } });
  await page.waitForTimeout(500);
  await expect(overlay(page)).toHaveCount(0);

  await agent.call("friction_upsert_rule", { rule: { ...rule, do: [{ type: { text: "really ok" } }] } });
  await expect(page.getByText("really ok")).toBeVisible();
});

test("modifiers hide elements, including ones the page adds later", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "declutter", match: { sites: ["video.test"] }, do: [{ hide: { selectors: [".feed"] } }] } });
  const page = await context.newPage();
  await page.goto(site("video.test"));
  await expect(page.locator("#headline")).toBeVisible();
  await expect(page.locator(".feed")).toBeHidden();
  await page.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div class="feed" id="late">More feed</div>'));
  await expect(page.locator("#late")).toBeHidden();
});

test("a visits budget blocks once it is used up", async ({ context, agent, site }) => {
  await agent.call("friction_set_counter", { name: "news-visits", counter: { match: { sites: ["news.test"] }, measure: "visits", reset: "daily" } });
  await agent.call("friction_upsert_rule", {
    rule: { id: "news-budget", match: { sites: ["news.test"] }, when: { counter: { name: "news-visits", reached: 2 } }, do: [{ block: { message: "Enough news." } }] },
  });
  const page = await context.newPage();
  await page.goto(site("other.test"));
  await page.goto(site("news.test"));
  await expect(page.locator("#headline")).toBeVisible();
  await page.goto(site("news.test", "/another-story")); // same site: not a new visit
  await page.goto(site("other.test"));
  await page.goto(site("news.test"));
  await expect(page.getByText("Enough news.")).toBeVisible();
  expect((await agent.call("friction_get_stats")).counters["news-visits"]).toMatchObject({ value: 2, unit: "visits" });
});

test("starting a mode over MCP blocks matching pages until it is stopped", async ({ context, agent, site }) => {
  await agent.call("friction_set_mode", { name: "focus", mode: { description: "Deep work" } });
  await agent.call("friction_upsert_rule", {
    rule: { id: "focus-block", match: { sites: ["*"], except: ["docs.test"] }, when: { mode: "focus" }, do: [{ block: {} }] },
  });
  const page = await context.newPage();
  await page.goto(site("social.test"));
  await expect(overlay(page)).toHaveCount(0);

  await agent.call("friction_start_mode", { name: "focus", for: "1h" });
  await expect(overlay(page)).toBeVisible();
  const docs = await context.newPage();
  await docs.goto(site("docs.test"));
  await expect(docs.locator("#headline")).toBeVisible();
  await expect(overlay(docs)).toHaveCount(0);

  await agent.call("friction_stop_mode", { name: "focus" });
  await expect(overlay(page)).toHaveCount(0);
});

test("the extension reconnects on its own when the relay restarts", async ({ agent }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "keep-me", match: { sites: ["a.test"] }, do: [{ block: {} }] } });
  await agent.close();

  const restarted = await Agent.start();
  try {
    const started = Date.now();
    await restarted.waitForExtension(20_000);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect((await restarted.call("friction_get_config")).config.rules.map((r: { id: string }) => r.id)).toEqual(["keep-me"]);
  } finally {
    await restarted.close();
  }
});

async function sourceCount(agent: Agent): Promise<number> {
  const result = await agent.client.callTool({ name: "webmcp_list_sources", arguments: {} });
  return JSON.parse((result.content as { text: string }[])[0]!.text).count;
}

/** Stop the extension's service worker, as Chrome does when it has been idle. */
async function stopServiceWorker(context: import("@playwright/test").BrowserContext) {
  const page = context.pages()[0] ?? (await context.newPage());
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"));
  expect(worker).toBeDefined();
  await cdp.send("Target.closeTarget", { targetId: worker!.targetId });
  await cdp.detach();
}

test("after its service worker is stopped, the extension comes back on its own", async ({ context, agent }) => {
  test.setTimeout(90_000);
  await stopServiceWorker(context);
  await expect.poll(() => sourceCount(agent), { timeout: 5000 }).toBe(0);
  // Nothing wakes the worker but its alarm, which fires at least every 30 seconds.
  await expect.poll(() => sourceCount(agent), { timeout: 45_000, intervals: [500] }).toBe(1);
  await agent.waitForExtension();
});

test("pages stay blocked while the service worker is stopped, and a visit wakes it", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "no-social", match: { sites: ["social.test"] }, do: [{ block: { message: "Still blocked." } }] } });
  await stopServiceWorker(context);
  await expect.poll(() => sourceCount(agent), { timeout: 5000 }).toBe(0);

  const page = await context.newPage();
  await page.goto(site("social.test"));
  await expect(page.getByText("Still blocked.")).toBeVisible();
  await expect.poll(() => sourceCount(agent), { timeout: 10_000 }).toBe(1);
});

test("without pass.for, clearing the hurdles lets the visit continue in that tab only", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", {
    rule: { id: "pause", match: { sites: ["manga.test"] }, do: [{ wait: { seconds: 1 } }, { ask: { prompt: "Are you sure you want to proceed?" } }] },
  });
  const page = await context.newPage();
  await page.goto(site("manga.test"));
  const next = page.getByRole("button", { name: "Continue" });
  await expect(next).toBeEnabled({ timeout: 5000 });
  await next.click();
  await page.getByRole("textbox").fill("yes");
  await next.click();
  await expect(overlay(page)).toHaveCount(0);

  await page.goto(site("manga.test", "/chapter-2"));
  await expect(page.locator("#headline")).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);

  const other = await context.newPage();
  await other.goto(site("manga.test"));
  await expect(other.getByText("Take a breath.")).toBeVisible();
});

test("a rule applies when a page changes its address without reloading", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "no-shorts", match: { sites: ["video.test/shorts"] }, do: [{ block: { message: "No Shorts." } }] } });
  const page = await context.newPage();
  await page.goto(site("video.test"));
  await expect(page.locator("#headline")).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);

  await page.evaluate(() => history.pushState({}, "", "/shorts/abc"));
  await expect(page.getByText("No Shorts.")).toBeVisible();

  await page.evaluate(() => history.pushState({}, "", "/watch?v=1"));
  await expect(overlay(page)).toHaveCount(0);
});

test("the popup edits the config and starts and stops modes", async ({ context, agent }) => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html`);
  await expect(popup.getByText("No rules yet.")).toBeVisible();

  await popup.getByText("Edit config (JSON)").click();
  const editor = popup.locator("#editor");
  await editor.fill('{ "version": 1, "rules": [{ "id": "x", "match": {}, "do": [] }] }');
  await popup.getByRole("button", { name: "Save" }).click();
  await expect(popup.locator("#message")).toContainText("/rules/0");
  expect((await agent.call("friction_get_config")).config.rules).toEqual([]);

  const config = {
    version: 1,
    rules: [{ id: "focus-block", match: { sites: ["social.test"] }, when: { mode: "focus" }, do: [{ block: {} }] }],
    modes: { focus: {} },
  };
  await editor.fill(JSON.stringify(config));
  await popup.getByRole("button", { name: "Save" }).click();
  await expect(popup.locator("#message")).toHaveText("Saved.");
  expect((await agent.call("friction_get_config")).config).toEqual(config);
  await expect(popup.locator("#rules")).toContainText("focus-block");

  await popup.getByRole("button", { name: "Start" }).click();
  await expect.poll(async () => (await agent.call("friction_get_stats")).activeModes).toEqual(["focus"]);
  await popup.getByRole("button", { name: "Stop" }).click();
  await expect.poll(async () => (await agent.call("friction_get_stats")).activeModes).toEqual([]);
});

test("keyword rules apply when a page changes its title", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", { rule: { id: "no-breaking", match: { keywords: ["breaking"] }, do: [{ block: { message: "Not now." } }] } });
  const page = await context.newPage();
  await page.goto(site("news.test"));
  await expect(page.locator("#headline")).toBeVisible();
  await page.evaluate(() => (document.title = "BREAKING: something happened"));
  await expect(page.getByText("Not now.")).toBeVisible();
});

test("when a pass expires, the hurdles come back in the open tab without a reload", async ({ context, agent, site }) => {
  await agent.call("friction_upsert_rule", {
    rule: { id: "check-in", match: { sites: ["social.test"] }, do: [{ ask: { prompt: "Still worth it?" } }], pass: { for: "3s" } },
  });
  const page = await context.newPage();
  await page.goto(site("social.test"));
  await page.getByRole("textbox").fill("yes");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.getByText("Still worth it?")).toBeVisible({ timeout: 8000 });
});
