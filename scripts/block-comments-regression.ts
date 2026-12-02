/** Reply comments: create, edit, reload, delete and preserve native selection.
 * Fictional demo transport only; no herdr or existing dist required. Run:
 *   bun scripts/block-comments-regression.ts
 * HERDR_DEMO_BUILD reuses a demo build; BLOCK_COMMENTS_CASE=desktop|mobile filters devices.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { withDemoBrowser } from "./demo-browser.ts";

const TEXT = "The sync plan keeps every revision in order and never loses a write.";

/** Checks the copy event contract, including the app's Markdown copy handler; no OS clipboard permission required. */
async function copiedSelection(page: Page, expected?: string): Promise<void> {
  const copied = await page.evaluate(() => {
    const selection = window.getSelection()!;
    const before = selection.toString();
    const event = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    selection.anchorNode!.parentElement!.dispatchEvent(event);
    return { before, after: selection.toString(), copied: event.defaultPrevented ? event.clipboardData!.getData("text/plain") : before };
  });
  assert.ok(copied.before.trim(), "native selection contains text");
  if (expected !== undefined) assert.equal(copied.before, expected);
  assert.equal(copied.after, copied.before, "copy preserves the selection");
  assert.equal(copied.copied, copied.before, "ordinary text copies unchanged");

}

async function selectParagraph(part: Locator, touch: boolean): Promise<void> {
  await part.evaluate((node, touch) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    // Chromium emulation cannot long-press native iOS selection handles. Exercise the
    // resulting browser selection and the same touch-release/keyboard completion event.
    const rect = range.getBoundingClientRect();
    if (touch) node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", clientX: rect.right, clientY: rect.bottom - 2 }));
    else node.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Shift" }));
  }, touch);
}

await withDemoBrowser({ tempPrefix: "chat-reply-comments-", prefix: "/", afterTransport: '\n<script src="./chat-fixture.js"></script>' }, async ({ app, newContext, baseUrl }) => {
  writeFileSync(join(app, "chat-fixture.js"), `(() => {
    const demoFetch = window.fetch;
    window.fetch = async (input, init) => {
      const response = await demoFetch(input, init);
      const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
      if (url.pathname.endsWith("/pane/conversation") && response.ok) {
        const data = await response.json();
        data.turns = [
          { role: "user", parts: [{ kind: "text", text: "Show me the sync plan." }] },
          { role: "assistant", parts: [{ kind: "text", text: ${JSON.stringify(`${TEXT}\n\n- Keep the newest revision\n- Retry a conflict\n\n\`\`\`ts\nconst revision = 3;\n\`\`\``)} }] }
          , { role: "user", parts: [{ kind: "text", text: "I am reviewing the answer." }] }
        ];
        return Response.json(data);
      }
      return response;
    };
  })();`);
  for (const mobile of [false, true]) {
    const name = mobile ? "mobile" : "desktop";
    if (process.env.BLOCK_COMMENTS_CASE && !process.env.BLOCK_COMMENTS_CASE.split(",").includes(name)) continue;
    const context = await newContext({ viewport: { width: mobile ? 390 : 1280, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile });
    try {
      // Enable reply comments for both pointer and touch layouts.
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", comments: true, view: "chat", theme: "dark" })));
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}index.html`);
      await page.locator(".conn-live").waitFor({ state: "attached" });
      const chat = page.locator(".pane-frame.is-current .chat-view");
      const paragraph = chat.locator("p").filter({ hasText: TEXT }).first();
      await paragraph.waitFor();
      await paragraph.scrollIntoViewIfNeeded();
      assert.ok(await paragraph.evaluate((node) => node.classList.contains("is-commentable")));
      if (mobile) await paragraph.tap(); else await paragraph.click();
      const field = page.locator(".comment-popover textarea");
      await field.fill("Keep the retry explicit.");
      await page.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.locator(".composer-comments-bar").waitFor();
      assert.equal(await chat.locator(".comment-pin").count(), 1);
      await page.reload();
      await paragraph.waitFor();
      await page.locator(".composer-comments-walk").click();
      await field.fill("Explain the retry limit.");
      await page.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.locator(".composer-comments-walk").click();
      assert.equal(await field.inputValue(), "Explain the retry limit.");
      await page.getByRole("button", { name: "Delete comment", exact: true }).click();
      await page.locator(".composer-comments-bar").waitFor({ state: "detached" });
      await selectParagraph(paragraph, mobile);
      await copiedSelection(page, TEXT);
      await page.locator(".reply-comment-offer").click();
      await field.fill("Comment on this selection.");
      await page.getByRole("button", { name: "Save comment", exact: true }).click();
      await page.locator(".composer-comments-bar").waitFor();
      const saved = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("ovis:block-comments:")).flatMap((key) => JSON.parse(localStorage.getItem(key)!).comments));
      assert.equal(saved.length, 1);
      assert.equal(saved[0].quote, TEXT);
      assert.equal(saved[0].comment, "Comment on this selection.");
      // An older reply outside rendered history remains editable from the composer.
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.startsWith("ovis:block-comments:"))!;
        const data = JSON.parse(localStorage.getItem(key)!);
        data.comments[0].anchor = "not-loaded:0:0";
        localStorage.setItem(key, JSON.stringify(data));
      });
      await page.reload();
      await page.locator(".composer-comments-walk").click();
      await field.fill("An unsaved edit.");
      // Simulate another tab editing that same note while our draft stays open.
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.startsWith("ovis:block-comments:"))!;
        const oldValue = localStorage.getItem(key)!;
        const data = JSON.parse(oldValue);
        data.comments[0].id = "changed-in-other-tab";
        data.comments[0].comment = "Another tab's edit.";
        const newValue = JSON.stringify(data);
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
      });
      await page.getByRole("button", { name: "Delete comment", exact: true }).click();
      await page.locator(".composer-comments-bar").waitFor({ state: "detached" });
      assert.deepEqual(errors, [], "no browser exceptions");
      console.log(`PASS Reply comments: ${name} create, reload, edit, delete and selection/copy`);
    } finally { await context.close(); }
  }
});
