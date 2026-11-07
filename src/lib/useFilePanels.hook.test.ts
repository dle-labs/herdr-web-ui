import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import type { Machine } from "../../shared/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { useFilePanels } from "./useFilePanels.ts";

const machines = [{ id: "local", snapshot: { panes: [
  { pane_id: "p1", cwd: "/one", foreground_cwd: "/one/project" },
  { pane_id: "p2", cwd: "/two" },
] } }, { id: "remote", snapshot: { panes: [{ pane_id: "p1", cwd: "/remote" }] } }] as unknown as Machine[];
let page: Page;
let hook: ReturnType<typeof useFilePanels>;
let dirty = false;
let mutation: (() => void) | undefined;
let savedObserver: PropertyDescriptor | undefined;
function Probe({ machine = "local", pane = "p1" }: { machine?: string; pane?: string | null }) {
  hook = useFilePanels({ machines, settings: DEFAULT_SETTINGS, filePanelAvailable: true, selectedMachineId: machine, selectedPaneId: pane });
  return null;
}
beforeEach(() => {
  dirty = false; mutation = undefined;
  page = openPage("http://fixture/");
  // Files' surface holds an unsaved editor while `dirty`; its changes reach the hook through the observer
  const field = { scrollIntoView() {}, focus() {}, closest() { return null; } };
  const surface = { querySelector: () => dirty ? field : null, ownerDocument: { querySelector: () => null } };
  Object.defineProperty(page.window.document, "querySelector", { configurable: true, value: (selector: string) => selector === ".files-dialog" ? surface : null });
  savedObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: class {
    constructor(callback: () => void) { mutation = callback; }
    observe() {}
    disconnect() { mutation = undefined; }
  } });
});
afterEach(async () => {
  await page.close();
  if (savedObserver) Object.defineProperty(globalThis, "MutationObserver", savedObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});
async function open() {
  await page.render(createElement(Probe));
  await act(async () => hook.openFilesFor("p1", "local", "browse"));
}
it("follows the selected pane's folder and remote PC while Files stays open", async () => {
  await open();
  expect(hook.filesTarget?.start).toBe("/one/project");
  await page.render(createElement(Probe, { pane: "p2" }));
  expect(hook.filesOpen).toBe(true);
  expect(hook.filesTarget).toEqual({ machineId: "local", paneId: "p2", start: "/two" });
  await page.render(createElement(Probe, { machine: "remote", pane: "p1" }));
  expect(hook.filesTarget).toEqual({ machineId: "remote", paneId: "p1", start: "/remote" });
});
it("keeps an unsaved editor until it is saved or discarded, then follows the latest selection", async () => {
  await open(); dirty = true;
  await page.render(createElement(Probe, { pane: "p2" }));
  expect(hook.filesTarget?.paneId).toBe("p1");
  await page.render(createElement(Probe, { machine: "remote", pane: "p1" }));
  dirty = false;
  await act(async () => mutation?.());
  expect(hook.filesTarget).toEqual({ machineId: "remote", paneId: "p1", start: "/remote" });
});
it("keeps an explicit file preview owned by its opening pane", async () => {
  await open();
  await act(async () => hook.viewFile("/one/project/readme.md"));
  await page.render(createElement(Probe, { pane: "p2" }));
  expect(hook.viewing).toMatchObject({ paneId: "p1", machineId: "local", path: "/one/project/readme.md" });
});
it("keeps a diff-comment preview owned by its pane, even when opened from another selection", async () => {
  await open();
  await page.render(createElement(Probe, { pane: "p2" }));
  const comment = { id: "comment-p1", diff: { repository: "/one/project" } } as Parameters<typeof hook.viewFileComment>[2];
  await act(async () => hook.viewFileComment("p1", "local", comment));
  expect(hook.diffCommentView?.comment.id).toBe("comment-p1");
  expect(hook.filesTarget?.paneId).toBe("p1");
  await page.render(createElement(Probe, { machine: "remote", pane: "p1" }));
  expect(hook.diffCommentView?.comment.id).toBe("comment-p1");
  expect(hook.filesTarget?.machineId).toBe("local");
});
