import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Machine } from "../../shared/protocol.ts";
import { CHANGED_ATTR, changedField, revealField } from "./commentDom.ts";
import { openPresentation } from "./filePresentation.ts";
import type { FileComment } from "./fileComments.ts";
import type { Settings } from "./settings.ts";
import { LOCAL_MACHINE } from "../../shared/machines.ts";
import type { RepoDiffTarget } from "./repoDiff.ts";
import { useFocusReturn } from "./useFocusTrap.ts";
import { useFileViewer } from "./useFileViewer.ts";
import { useRepoDiffViewer } from "./useRepoDiffViewer.ts";
import { useWebPanel } from "./useWebPanel.ts";
import type { WorkspaceFileIntent } from "./workspaceBrowser.ts";

interface FilePanelsParams {
  machines: readonly Machine[];
  settings: Settings;
  filePanelAvailable: boolean;
  selectedPaneId: string | null;
  selectedMachineId: string;
}

type Preview = Parameters<ReturnType<typeof useFileViewer>["openFile"]>[0];
const LEFT_FILES_KEPT = 10;
const CLOSED_PANELS_KEPT = 10;
const paneKey = (machineId: string, paneId: string): string => `${machineId}\n${paneId}`;

type ClosedPanel =
  | { readonly kind: "file"; readonly preview: Preview }
  | { readonly kind: "diff"; readonly target: RepoDiffTarget }
  | { readonly kind: "web"; readonly uri: string };

function sameClosedPanel(a: ClosedPanel, b: ClosedPanel): boolean {
  switch (a.kind) {
    case "file": return b.kind === "file" && a.preview === b.preview;
    case "diff": return b.kind === "diff" && a.target === b.target;
    case "web": return b.kind === "web" && a.uri === b.uri;
  }
}

export function useFilePanels({ machines, settings, filePanelAvailable, selectedPaneId, selectedMachineId }: FilePanelsParams) {
  // One Files browser, whether opened from its button, a path link or a comment.
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesTarget, setFilesTarget] = useState<{ machineId: string; paneId: string; start: string } | null>(null);
  // a same-host web page shares the place beside the pane with Files on wide windows, a popup on narrow ones
  const { webPage, openWebPage: openWebPanel, closeWebPage: closeWebPanel, yieldEntry } = useWebPanel({ settings, filePanelAvailable });
  // the panels closed most recently, newest last, for Reopen closed panel
  const [canReopenPanel, setCanReopenPanel] = useState(false);
  const closedPanels = useRef<ClosedPanel[]>([]);
  const rememberClosedPanel = useCallback((panel: ClosedPanel) => {
    const stack = closedPanels.current;
    const last = stack.at(-1);
    if (last !== undefined && sameClosedPanel(last, panel)) return;
    stack.push(panel);
    if (stack.length > CLOSED_PANELS_KEPT) stack.shift();
    setCanReopenPanel(true);
  }, []);
  const closeWebPage = useCallback((replace = false) => {
    if (!replace && webPage !== null) rememberClosedPanel({ kind: "web", uri: webPage });
    closeWebPanel(replace);
  }, [webPage, rememberClosedPanel, closeWebPanel]);
  // Files beside the pane (opt-in, wide windows): the browser is a panel on the right of the pane, not a
  // dialog over it, and a web page opened there covers it until it closes
  const filesDocked = filePanelAvailable && settings.filesPanel;
  const canLeaveFiles = useCallback(() => {
    const field = changedField(document.querySelector(".files-dialog"));
    if (field === null) return true;
    revealField(field);
    return false;
  }, []);
  const openFilesFor = useCallback((paneId: string, machineId: string, intent: WorkspaceFileIntent) => {
    if (!canLeaveFiles()) return;
    const pane = machines.find((machine) => machine.id === machineId)?.snapshot?.panes.find((pane) => pane.pane_id === paneId);
    setFilesTarget({ machineId, paneId, start: pane?.foreground_cwd ?? pane?.cwd ?? "" });
    setDiffCommentView(null);
    setFilesIntent(intent);
    setFilesOpen(true);
    // opening Files again (its button, the palette) brings it out from under a web page beside the pane
    if (filesDocked && webPage !== null) closeWebPage();
  }, [machines, canLeaveFiles, filesDocked, webPage, closeWebPage]);
  const [filesIntent, setFilesIntent] = useState<WorkspaceFileIntent>("browse");
  const [diffCommentView, setDiffCommentView] = useState<{ paneId: string; machineId: string; comment: FileComment } | null>(null);
  const { viewing, openFile: openPreview, closeFile: closePreview, releaseFile, hideFile, fileFromPop } = useFileViewer(canLeaveFiles);
  const closeFile = useCallback(() => {
    if (viewing !== null) rememberClosedPanel({ kind: "file", preview: viewing });
    closePreview();
  }, [viewing, rememberClosedPanel, closePreview]);
  /** Whether a file opens in the browser beside the pane: Files beside the pane, or Open files beside the pane for its kind. */
  const docks = useCallback((path: string) => filePanelAvailable && (settings.filesPanel || openPresentation(path, settings.fileOpen) === "panel"), [filePanelAvailable, settings.filesPanel, settings.fileOpen]);
  // the browser is beside the pane for a file that docks, or for Files beside the pane
  const browserDocked = viewing !== null ? docks(viewing.path) : filesDocked;
  // a docked file taking the place of a web page takes over its history entry in place, and a web page
  // opened over a docked file takes the file's: no push over it, no Back to wait on
  const openFile = useCallback((preview: Parameters<typeof openPreview>[0], replace = false) => {
    openPreview(preview, (docks(preview.path) && webPage !== null && yieldEntry()) || replace);
  }, [openPreview, docks, webPage, yieldEntry]);
  const openWebPage = useCallback((uri: string, shiftKey: boolean, machineId: string, reopening = false) =>
    openWebPanel(uri, shiftKey, machineId, viewing !== null && browserDocked ? releaseFile : undefined, reopening),
  [openWebPanel, viewing, browserDocked, releaseFile]);
  useEffect(() => {
    if (viewing !== null && browserDocked && webPage !== null) closeWebPage(true);
  }, [viewing, browserDocked, webPage, closeWebPage]);
  // the panel is no dialog, so no trap gives the focus back when it closes: what opened it gets it
  useFocusReturn((filesOpen || viewing !== null) && browserDocked);
  // Files closes with the dock it lived in when the window narrows: a dialog mounted then would come up
  // under a popup web page already open and take its focus and Escape
  const wasDocked = useRef(filesDocked);
  useEffect(() => {
    if (wasDocked.current && !filesDocked) setFilesOpen(false);
    wasDocked.current = filesDocked;
  }, [filesDocked]);
  // Match upstream's Files list: a pane/PC switch starts at the newly selected pane.
  // An explicit preview retains its own history owner. A dirty editor must finish before
  // its browser can be replaced; observe the editor so saving/discarding catches up at once.
  useLayoutEffect(() => {
    if (!filesOpen || viewing !== null || diffCommentView !== null) return;
    if (filesTarget?.machineId === selectedMachineId && filesTarget.paneId === selectedPaneId) return;
    const follow = (): boolean => {
      if (changedField(document.querySelector(".files-dialog")) !== null) return false;
      const pane = machines.find((machine) => machine.id === selectedMachineId)?.snapshot?.panes.find((pane) => pane.pane_id === selectedPaneId);
      setFilesTarget(pane ? { machineId: selectedMachineId, paneId: pane.pane_id, start: pane.foreground_cwd ?? pane.cwd ?? "" } : null);
      setDiffCommentView(null);
      setFilesIntent("browse");
      return true;
    };
    if (follow()) return;
    const surface = document.querySelector(".files-dialog");
    if (surface === null) return;
    const observer = new MutationObserver(() => { if (follow()) observer.disconnect(); });
    observer.observe(surface, { childList: true, subtree: true, attributes: true, attributeFilter: [CHANGED_ATTR] });
    return () => observer.disconnect();
  }, [filesOpen, filesTarget, viewing, diffCommentView, selectedMachineId, selectedPaneId, machines]);
  // Settings > Files > Reopen files on return (#3179): the file a tab switch left behind, by its
  // pane, shown again when an in-app switch comes back to that pane. Back needs none of it: the file's
  // own entry stays under the switch and shows the file again.
  const leftFiles = useRef(new Map<string, Preview>());
  useEffect(() => {
    if (viewing?.paneId) leftFiles.current.delete(paneKey(viewing.machineId, viewing.paneId));
  }, [viewing]);
  const forgetLeftFiles = useCallback((paneLive: (machineId: string, paneId: string) => boolean) => {
    const left = leftFiles.current;
    for (const [key, file] of left) if (file.paneId !== null && !paneLive(file.machineId, file.paneId)) left.delete(key);
  }, []);
  const leaveFile = useCallback((paneLive: (machineId: string, paneId: string) => boolean = () => true, wasShown = true) => {
    if (!settings.reopenFileOnReturn || viewing?.paneId == null || !wasShown || !paneLive(viewing.machineId, viewing.paneId)) {
      releaseFile();
      return false;
    }
    const left = leftFiles.current;
    forgetLeftFiles(paneLive);
    const key = paneKey(viewing.machineId, viewing.paneId);
    // the oldest left beyond the cap is forgotten (a Map keeps insertion order)
    left.delete(key);
    left.set(key, viewing);
    for (const oldest of left.keys()) if (left.size > LEFT_FILES_KEPT) left.delete(oldest);
    hideFile();
    return true;
  }, [settings.reopenFileOnReturn, viewing, releaseFile, hideFile, forgetLeftFiles]);
  const restoreFile = useCallback((machineId: string, paneId: string) => {
    if (!settings.reopenFileOnReturn) return;
    const key = paneKey(machineId, paneId);
    const left = leftFiles.current.get(key);
    if (left === undefined) return;
    leftFiles.current.delete(key);
    openFile(left);
  }, [settings.reopenFileOnReturn, openFile]);
  const viewFile = useCallback((path: string) => {
    openFile({ path, paneId: selectedPaneId, machineId: selectedMachineId });
  }, [openFile, selectedPaneId, selectedMachineId]);
  // Chat turn change links retain their repository comparison and history entry.
  const { viewing: diffViewing, openDiff, closeDiff: closeRepoDiff } = useRepoDiffViewer();
  const closeDiff = useCallback(() => {
    if (diffViewing !== null) rememberClosedPanel({ kind: "diff", target: diffViewing });
    closeRepoDiff();
  }, [diffViewing, rememberClosedPanel, closeRepoDiff]);
  // the composer's walk stops at a file comment: its file opens in the viewer, at that comment
  const viewFileComment = useCallback((paneId: string, machineId: string, comment: FileComment) => {
    if (!canLeaveFiles()) return;
    if (comment.diff !== undefined) {
      setFilesTarget({ paneId, machineId, start: comment.diff.repository });
      setDiffCommentView({ paneId, machineId, comment });
      setFilesIntent("changes");
      setFilesOpen(true);
      return;
    }
    openFile({ path: comment.path, paneId, machineId, comment: comment.id });
  }, [openFile, canLeaveFiles]);
  const [paneRole, setPaneRole] = useState<{ machineId: string; paneId: string; mode: "observe" | "interact" } | null>(null);
  const reopenClosedPanel = useCallback(() => {
    const stack = closedPanels.current;
    const entry = stack.at(-1);
    if (entry === undefined) return;
    switch (entry.kind) {
      case "file":
        openFile(entry.preview);
        break;
      case "diff":
        openDiff(entry.target);
        break;
      case "web":
        // Restore a panel even if the original click had to override the normal tab preference.
        if (!openWebPage(entry.uri, false, LOCAL_MACHINE, true)) return;
        // The web popup cannot take focus while the Files dialog is also open.
        if (!filesDocked) setFilesOpen(false);
        break;
    }
    stack.pop();
    setCanReopenPanel(stack.length > 0);
  }, [openFile, openDiff, openWebPage, filesDocked]);
  return { canReopenPanel, reopenClosedPanel, filesOpen, filesDocked, browserDocked, setFilesOpen, filesTarget, filesIntent, diffCommentView, setDiffCommentView, canLeaveFiles, openFilesFor, viewing, openFile, closeFile, releaseFile, hideFile, leaveFile, restoreFile, fileFromPop, forgetLeftFiles, viewFile, diffViewing, openDiff, closeDiff, viewFileComment, paneRole, setPaneRole, webPage, closeWebPage, openWebPage };
}
