import { Visualization } from "./Visualization.tsx";
import "./BlockComments.css";
import { BlockCommentContext, partAnchor, replyParts, usePartTouched, type PartLookup } from "../lib/blockComments.ts";
import { forgetCommentPart, rememberCommentPart } from "../lib/commentSelection.ts";
import { createContext, forwardRef, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { BookOpen, Check, CircleDot, Copy, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, Globe, ImageOff, Info, Lightbulb, Maximize2, MessageSquareWarning, OctagonAlert, TriangleAlert, WrapText } from "lucide-react";

import { foldCode, healStreamingMarkdown, mathNestsTooDeep, parseInline, parseMarkdown, type InlineNode, LIST_NUMBER_LIMIT, type ListBlock, type MarkdownBlock, type SourceLines } from "../../shared/markdown.ts";
import { parseCachedMarkdown } from "../lib/markdownCache.ts";
import { splitStreamingMarkdownBlocks } from "../lib/markdownStreamBlocks.ts";
import "./MarkdownStream.css";
import { tableToCsv, tableToMarkdown } from "../lib/tableCopy.ts";
import { classifyExternalLink, isBareUrlLink, linkHasVisibleText, type ExternalLinkKind } from "../lib/linkMeta.ts";
import { extractMarkdownAlert, type MarkdownAlertKind } from "../lib/markdownAlerts.ts";
import { codeIsFilePath, OpenFileContext, splitFilePaths } from "../lib/filePaths.ts";
import { CodeFileName, FilePathLink, linkFilePaths } from "./FilePathLink.tsx";
import { fileUriPath } from "../../shared/fileUri.ts";
import { shouldOpenWebPage, WebPanelContext } from "../lib/webPanel.ts";
import { MachineContext, MachineRosterContext } from "../lib/machineContext.tsx";
import { CHAT_HIGHLIGHT_LIMIT, languageForFence } from "../lib/highlight.ts";
import { HighlightedCode } from "./HighlightedCode.tsx";
import { showFoldedBlock, useFindableTail } from "../lib/textFold.ts";
import { useT } from "../lib/i18n.ts";
import { useResourceUrlState } from "../lib/useResourceUrl.ts";
import { type MarkdownImagePreview } from "../lib/markdownImages.ts";
import { imageSlotStyle, standaloneImage } from "../lib/imageBox.ts";
import { formatBytes } from "../lib/bridgeProgress.ts";
import { MermaidLightbox } from "./MermaidLightbox.tsx";
import { drawnMermaid } from "../lib/mermaidCache.ts";
import { useDarkTheme, useThemeKey } from "../lib/documentTheme.ts";
import { svgFigurePalette, svgFigureUrl } from "../lib/svgFigure.ts";
import { copyText } from "../lib/clipboard.ts";
import { lazyChunk } from "../lib/lazyChunk.ts";
import type { SkillMatcher } from "../lib/skillMentions.ts";
import type { ImageMention, ImageTokens } from "../lib/chatImages.ts";
import { previewChunks } from "../lib/textPreview.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { useSettingsRef } from "../lib/settings.ts";
import { ExternalLink, isWebLink, openExternal, openRemoteLoopbackLink } from "../lib/externalLink.ts";

const SkillMatcherContext = createContext<SkillMatcher | null>(null);

/**
 * The images a user message's words (`text`) name, held as tokens through the parse (lib/chatImages.ts):
 * each is drawn as its chip, which opens it.
 */
export interface InlineImages extends ImageTokens { text: string; open: (mention: ImageMention) => void }
export const InlineImagesContext = createContext<InlineImages | null>(null);

/** An image a message names, labelled in its place as Claude Code labels a pasted one. */
export function ImageChip({ mention, onOpen }: { mention: ImageMention; onOpen?: (mention: ImageMention) => void }) {
  const t = useT();
  const label = t("[Image #{n}]", { n: mention.n });
  if (onOpen === undefined) return <span className="markdown-image-chip">{label}</span>;
  // focused first, so the viewer gives the focus back here on close, as a thumbnail does (ChatWork.tsx)
  return <button type="button" className="markdown-image-chip" title={t("Open image")} onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onOpen(mention); }}>{label}</button>;
}

/**
 * True inside a quoted block (the comment editor's, `MarkdownBlocks quoted`): the block is shown
 * as context, not used. A code block has no header, copy or fold, and a link reads as its text.
 * They are not rendered, so they are neither in the tab order nor in the accessibility tree.
 */
const QuotedContext = createContext(false);
const ReplyPartsContext = createContext<PartLookup | null>(null);

type Katex = typeof import("katex").default;
/** KaTeX is a fifth of the app's script: the first expression loads it (lib/katex.ts), and every later one has it at once. */
let katexModule: Katex | null = null;

export const loadKatex: () => Promise<Katex> = lazyChunk(() => import("../lib/katex.ts").then((module) => (katexModule = module.default)));

function useKatex(): Katex | null {
  const [katex, setKatex] = useState(katexModule);
  useEffect(() => {
    if (katex) return;
    let live = true;
    loadKatex().then((loaded) => { if (live) setKatex(loaded); }, () => {});
    return () => { live = false; };
  }, [katex]);
  return katex;
}

const KATEX_CACHE_LIMIT = 512;
const KATEX_CACHE_CHAR_BUDGET = 2_000_000;
const katexCache = new Map<string, string>();
let katexCacheChars = 0;

function renderCachedKatex(katex: Katex, tex: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}:${tex}`;
  const hit = katexCache.get(key);
  if (hit !== undefined) {
    katexCache.delete(key);
    katexCache.set(key, hit);
    return hit;
  }
  const html = katex.renderToString(tex, { displayMode, strict: "ignore" });
  const chars = key.length + html.length;
  if (chars > KATEX_CACHE_CHAR_BUDGET) return html;
  while (katexCache.size >= KATEX_CACHE_LIMIT || katexCacheChars + chars > KATEX_CACHE_CHAR_BUDGET) {
    const oldest = katexCache.entries().next();
    if (oldest.done) break;
    const [oldKey, oldHtml] = oldest.value;
    katexCache.delete(oldKey);
    katexCacheChars -= oldKey.length + oldHtml.length;
  }
  katexCache.set(key, html);
  katexCacheChars += chars;
  return html;
}

function MathExpression({ value, displayMode = false, dollar = false, oneLine = false, fallback }: { value: string; displayMode?: boolean; dollar?: boolean; oneLine?: boolean; fallback?: ReactNode }) {
  const katex = useKatex();
  const source = fallback ?? (dollar && displayMode
    ? <span className="markdown-math-source">{oneLine ? `$$${value}$$` : `$$\n${value}\n$$`}</span>
    : <span>{dollar ? `$${value}$` : displayMode ? `\\[${value}\\]` : `\\(${value}\\)`}</span>);
  if (!katex || mathNestsTooDeep(value)) return source;
  try {
    // KaTeX escapes text and rejects untrusted commands by default, and an unknown command
    // throws - the catch below then draws the source form. `trust` stays at its default, which
    // is what keeps \href and \includegraphics refused. `strict` only governs input LaTeX would
    // not accept: "ignore" draws Korean, Japanese or Chinese text inside an expression, which
    // `strict: true` throws on.
    const html = renderCachedKatex(katex, value, displayMode);
    return <span className={displayMode ? "markdown-math-display" : "markdown-math"} dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return source;
  }
}

type MermaidRender = typeof import("../lib/mermaid.ts").renderMermaid;

const loadMermaid: () => Promise<MermaidRender> = lazyChunk(() => import("../lib/mermaid.ts").then((module) => module.renderMermaid));

function MermaidDiagram({ value, source }: { value: string; source?: SourceLines }) {
  const t = useT();
  const dark = useDarkTheme();
  // a diagram drawn before is drawn at once, so the chat list mounting it again keeps its height
  const [shown, setShown] = useState<{ value: string; dark: boolean; svg: string | null; failed?: true }>(() => ({ value, dark, svg: drawnMermaid(value, dark) }));
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    // runs again when what is shown changes too: a render for another source that lands late is replaced
    if (shown.value === value && shown.dark === dark && (shown.svg !== null || shown.failed)) return;
    const drawn = drawnMermaid(value, dark);
    if (drawn !== null) {
      setShown({ value, dark, svg: drawn });
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      loadMermaid().then((render) => render(value, dark)).then(
        (markup) => { if (live) setShown({ value, dark, svg: markup }); },
        () => { if (live) setShown({ value, dark, svg: null, failed: true }); },
      );
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [value, dark, shown]);
  const { svg } = shown;
  if (svg === null) return <CodeBlock language="mermaid" value={value} firstLine={source === undefined ? undefined : source[0] + 1} />;
  return (
    <div className="markdown-mermaid-frame">
      <div className="markdown-mermaid" {...sourceAttributes(source)} onClick={(event) => { event.stopPropagation(); setZoomed(true); }} dangerouslySetInnerHTML={{ __html: svg }} />
      <button type="button" className="icon-button markdown-mermaid-zoom" onClick={() => setZoomed(true)} aria-label={t("Enlarge diagram")} title={t("Enlarge diagram")}>
        <Maximize2 aria-hidden="true" />
      </button>
      {zoomed && <MermaidLightbox svg={svg} onClose={() => setZoomed(false)} />}
    </div>
  );
}

/**
 * A ```svg fence drawn as the figure it is (lib/svgFigure.ts), as an image so its markup never
 * joins the page. Until it is a whole figure (a reply still streaming) or when it does not draw,
 * it shows as the code block it is.
 */
function sameSvgPalette(a: Record<string, string | undefined>, b: Record<string, string | undefined>): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function SvgFigure({ value }: { value: string }) {
  const t = useT();
  const theme = useThemeKey();
  const [zoomed, setZoomed] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const nextPalette = useMemo(() => svgFigurePalette((property) => getComputedStyle(document.documentElement).getPropertyValue(property)), [theme]);
  const stablePalette = useRef(nextPalette);
  if (!sameSvgPalette(stablePalette.current, nextPalette)) stablePalette.current = nextPalette;
  const palette = stablePalette.current;
  const src = useMemo(() => svgFigureUrl(value, palette), [value, palette]);
  if (src === null || failed === src) return <CodeBlock language="svg" value={value} />;
  return (
    <div className="markdown-mermaid-frame">
      <div className="markdown-mermaid" onClick={() => setZoomed(true)}>
        <img src={src} alt={t("Diagram")} draggable={false} onError={() => setFailed(src)} />
      </div>
      <button type="button" className="icon-button markdown-mermaid-zoom" onClick={() => setZoomed(true)} aria-label={t("Enlarge diagram")} title={t("Enlarge diagram")}>
        <Maximize2 aria-hidden="true" />
      </button>
      {zoomed && <MermaidLightbox src={src} onClose={() => setZoomed(false)} />}
    </div>
  );
}

export type ImageSize = { width: number; height: number };
/**
 * Stats an image before it can load; null context keeps image references as links. `size` gives
 * the size an image of this source decoded at before, and `remember` keeps it, so a reopened image
 * holds that box, not 16:9, while it is stat'ed and loaded again. Nothing else is reused: its
 * bytes wait for the new stat.
 */
export type MarkdownImageResolver = ((src: string) => Promise<MarkdownImagePreview | null>) & {
  size?: (src: string) => ImageSize | undefined; remember?: (src: string, size: ImageSize) => void;
};
export const MarkdownImageContext = createContext<MarkdownImageResolver | null>(null);
export const MarkdownImageOpenContext = createContext<((image: GalleryImage) => void) | null>(null);
export const MarkdownImageRetryContext = createContext(0);

export function ReservedImage({ src: address, alt, width, className, slot, slotStyle, fallback, onError, retry = 0, renderImage, size, onDecoded }: {
  src: string | null; alt: string; width?: number; className?: string; slot: boolean; slotStyle?: CSSProperties; fallback?: ReactNode; onError?: () => void; retry?: number;
  renderImage?: (image: ReactNode) => ReactNode; size?: ImageSize; onDecoded?: (size: ImageSize) => void;
}) {
  const t = useT();
  const resource = useResourceUrlState(address, retry);
  const src = resource.url;
  useEffect(() => { if (resource.error !== null) onError?.(); }, [resource.error, onError]);
  const [settled, setSettled] = useState<{ src: string; failed: boolean; attempt?: number } | null>(null);
  const phase = resource.error !== null ? "failed" : src !== null && settled?.src === src && (!settled.failed || settled.attempt === retry) ? (settled.failed ? "failed" : "decoded") : "loading";
  // a cached image is complete before `onLoad` can fire
  const element = useRef<HTMLImageElement | null>(null);
  const decoded = useRef(onDecoded);
  decoded.current = onDecoded;
  const report = (image: HTMLImageElement | null) => {
    if (image !== null && image.naturalWidth > 0 && image.naturalHeight > 0) decoded.current?.({ width: image.naturalWidth, height: image.naturalHeight });
  };
  const complete = useCallback((image: HTMLImageElement | null) => {
    element.current = image;
    if (image === null || src === null || !image.complete || image.naturalWidth <= 0) return;
    report(image);
    setSettled({ src, failed: false });
  }, [src]);
  if (phase === "failed" && !slot) return <>{fallback}</>;
  const image = src === null ? null : <img ref={complete} className={className} src={src} alt={alt} width={width} loading="lazy"
    onLoad={() => { report(element.current); setSettled({ src, failed: false }); }}
    onError={() => { setSettled({ src, failed: true, attempt: retry }); onError?.(); }} />;
  const sized = size === undefined ? slotStyle : {
    "--image-width": `${width !== undefined && Number.isFinite(width) && width > 0 ? Math.round(width) : size.width}px`,
    "--image-ratio": `${size.width} / ${size.height}`,
    "--image-aspect": String(size.width / size.height),
  } as CSSProperties;
  const content = !slot ? image : phase === "failed"
    ? <span className="image-slot is-failed" style={slotStyle}>
      <span className="image-slot-note"><ImageOff aria-hidden="true" /><span>{t("Image unavailable")}</span>{alt !== "" && <span>{alt}</span>}</span>
    </span>
    : phase === "loading"
      ? <span className={`image-slot is-loading${size === undefined ? "" : " is-sized"}`} style={sized} role="status" aria-label={t("Loading image")}>{image}</span>
      : <span className="image-slot">{image}</span>;
  return content !== null && renderImage ? renderImage(content) : content;
}

function MarkdownImage({ src, alt, width, fallback, resolve, interactive, standalone }: { src: string; alt: string; width?: number; fallback: ReactNode; resolve: MarkdownImageResolver; interactive: boolean; standalone: boolean }) {
  const t = useT();
  const openImage = useContext(MarkdownImageOpenContext);
  const retry = useContext(MarkdownImageRetryContext);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [loaded, setLoaded] = useState<{ src: string; resolve: MarkdownImageResolver; preview: MarkdownImagePreview | null; retry: number } | null>(null);
  const request = useRef<{ src: string; resolve: MarkdownImageResolver; failed: boolean; pending: boolean } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => () => { request.current = null; }, [src, resolve]);
  useEffect(() => {
    if (request.current?.src === src && request.current.resolve === resolve && (request.current.pending || !request.current.failed)) return;
    const current = { src, resolve, failed: false, pending: true };
    request.current = current;
    setPending(true);
    const finish = (preview: MarkdownImagePreview | null, failed = preview?.kind === "unavailable") => {
      if (request.current !== current) return;
      current.pending = false;
      current.failed = failed;
      setPending(false);
      setFailedUrl(null);
      setLoaded({ src, resolve, preview, retry: retry + attempt });
    };
    resolve(src).then(
      (preview) => finish(preview),
      () => finish(null, true),
    );
  }, [src, resolve, retry, attempt]);
  const preview = loaded?.src === src && loaded.resolve === resolve ? loaded.preview : undefined;
  if (preview === null) return <>{fallback}</>;
  if (preview?.kind === "unavailable") return <span className="markdown-image-unavailable" role="group" aria-label={alt || src}>
    {fallback}
    {interactive && <button type="button" className="btn markdown-image-retry" disabled={pending} onClick={() => {
      if (request.current?.pending || !request.current?.failed) return;
      setPending(true);
      setAttempt((value) => value + 1);
    }}>{t("Try again")}</button>}
  </span>;
  if (preview?.kind === "too-large") {
    const message = t("This image is {size}; download it to view.", { size: formatBytes(preview.size) });
    return interactive ? <a href={preview.downloadUrl} download>{message}</a> : <span>{message}</span>;
  }
  if (preview === undefined && !standalone) return <span>{alt}</span>;
  if (!standalone && preview?.url === failedUrl) return <>{fallback}</>;
  // A failed byte load retries only after the new stat has passed the same size/type checks.
  return <ReservedImage src={preview?.url ?? null} alt={alt} width={width} className="markdown-image" slot={standalone} size={standalone ? resolve.size?.(src) : undefined} onDecoded={standalone ? (size) => resolve.remember?.(src, size) : undefined} slotStyle={standalone ? imageSlotStyle(width) : undefined} fallback={fallback} retry={loaded?.retry ?? 0} renderImage={preview === undefined || !interactive || openImage === null ? undefined : (image) =>
    <button type="button" className={`markdown-image-open${standalone ? " is-standalone" : ""}`} aria-label={alt || preview.name} title={t("Open image")} onClick={(event) => {
      event.currentTarget.focus({ preventScroll: true });
      openImage({ src: preview.url, name: alt || preview.name, file: preview.name });
    }}>{image}</button>
  } onError={() => {
    if (request.current?.src === src && request.current.resolve === resolve && !request.current.pending) request.current.failed = true;
    setFailedUrl(preview?.url ?? null);
  }} />;
}

/** Isolated so ordinary `<Inline>` text/links do not subscribe to `SettingsContext` via `useT()`. */
function MarkdownFileButton({ path, open, children }: { path: string; open: (path: string) => void; children: ReactNode }) {
  const t = useT();
  return <button type="button" className="markdown-file" title={t("Open {path}", { path })} onClick={() => open(path)}>{children}</button>;
}

/**
 * `interactive` is false inside a link or file label: nothing clickable nests in another.
 */
function Inline({ nodes, interactive = true, standalone = false }: { nodes: InlineNode[]; interactive?: boolean; standalone?: boolean }) {
  const context = useContext(OpenFileContext);
  const open = interactive ? context : null;
  const quoted = useContext(QuotedContext);
  const imageResolver = useContext(MarkdownImageContext);
  const skillMatcher = useContext(SkillMatcherContext);
  const images = useContext(InlineImagesContext);
  const openWebPage = useContext(WebPanelContext);
  const machineId = useContext(MachineContext);
  const roster = useContext(MachineRosterContext);
  const settingsRef = useSettingsRef();
  const webClick = (href: string) => (event: MouseEvent<HTMLAnchorElement>): void => {
    if (shouldOpenWebPage(event, href, openWebPage, machineId)) event.preventDefault();
    else if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && isWebLink(href)) {
      const machine = roster?.current.find((candidate) => candidate.id === machineId);
      const forwarded = openRemoteLoopbackLink(href, machine);
      if (forwarded) event.preventDefault();
      else if (settingsRef.current.reuseExternalLinkTab) {
        event.preventDefault();
        openExternal(href, "link", true);
      }
    }
  };
  return <>{nodes.map((node, index) => {
    const key = `${node.type}-${index}`;
    switch (node.type) {
      case "text": {
        const words = (value: string) => (interactive && skillMatcher !== null ? skillMatcher(value) : [value]).map((piece, p) => {
          if (typeof piece !== "string") return <span key={p} className="markdown-skill"><BookOpen aria-hidden="true" />{piece.raw}</span>;
          if (open === null) return piece;
          return <Fragment key={p}>{splitFilePaths(piece).map((part, n) => typeof part === "string" ? part : <FilePathLink key={n} path={part.path} code={false} open={open} />)}</Fragment>;
        });
        return <span key={key}>{images === null ? words(node.value) : images.split(node.value).map((piece, i) => typeof piece === "string"
          ? <Fragment key={i}>{words(piece)}</Fragment>
          : <ImageChip key={i} mention={piece} onOpen={interactive ? images.open : undefined} />)}</span>;
      }
      case "code": {
        const file = fileUriPath(node.value);
        if (open !== null && file !== null) return <FilePathLink key={key} path={file} code open={open} />;
        if (interactive && !quoted && /^https?:\/\/\S+$/i.test(node.value)) return <ExternalLink kind="link" key={key} className="markdown-code-link" href={node.value} onClick={webClick(node.value)}><code>{node.value}</code></ExternalLink>;
        if (open === null || !codeIsFilePath(node.value)) return <code key={key}>{node.value}</code>;
        return node.value.includes("/") ? <FilePathLink key={key} path={node.value} code open={open} /> : <CodeFileName key={key} name={node.value} open={open} />;
      }
      case "math": return <MathExpression key={key} value={node.value} dollar={node.dollar} />;
      case "image": {
        return <span key={key} data-markdown-copy={`![${node.alt}](${node.src})`}>{quoted || imageResolver === null
          ? <Inline key={key} nodes={node.fallback} interactive={interactive} />
          : <MarkdownImage src={node.src} alt={node.alt} width={node.width} resolve={imageResolver} interactive={interactive} standalone={standalone} fallback={<Inline nodes={node.fallback} interactive={interactive} />} />}</span>;
      }
      case "strong": return <strong key={key}><Inline nodes={node.children} interactive={interactive} /></strong>;
      case "em": return <em key={key}><Inline nodes={node.children} interactive={interactive} /></em>;
      case "del": return <del key={key}><Inline nodes={node.children} interactive={interactive} /></del>;
      case "link": {
        const meta = linkHasVisibleText(node.children) ? classifyExternalLink(node.href) : null;
        const compact = meta !== null && meta.shortLabel !== null && isBareUrlLink(node.children, node.href);
        const className = meta === null ? undefined : `markdown-ext-link is-${meta.kind}${compact ? " is-chip" : ""}`;
        const title = node.title ?? (compact ? node.href : undefined);
        return quoted
        ? <span key={key}><Inline nodes={node.children} interactive={false} standalone={standalone} /></span>
        : <ExternalLink kind="link" key={key} className={className} href={node.href} title={title} onClick={webClick(node.href)}>
          {meta === null ? <Inline nodes={node.children} interactive={false} standalone={standalone} />
            : compact ? <><ExternalLinkIcon kind={meta.kind} /><span className="markdown-ext-label" data-raw-path={node.href}>{meta.shortLabel}</span></>
            : <ExternalLinkBody kind={meta.kind} nodes={node.children} standalone={standalone} />}
        </ExternalLink>;
      }
      case "file": {
        const label = <Inline nodes={node.children} interactive={false} />;
        return open !== null
          ? <MarkdownFileButton key={key} path={node.path} open={open}>{label}</MarkdownFileButton>
          : <span key={key}>{label} (<code>{node.path}</code>)</span>;
      }
    }
  })}</>;
}

/** The source lines an element was drawn from, for the file viewer's comments (lib/fileCommentDom.ts); none for the chat's blocks, which carry no `source`. */
function sourceAttributes(source: SourceLines | undefined): { "data-source-line"?: number; "data-source-end"?: number } {
  if (source === undefined) return {};
  return source[1] > source[0] ? { "data-source-line": source[0], "data-source-end": source[1] } : { "data-source-line": source[0] };
}

/** A task item's box stands in for its bullet. */
function List({ block, path, commentable }: { block: ListBlock; path: number[]; commentable: boolean }) {
  const Tag = block.ordered ? "ol" : "ul";
  // the widest number's digits: its marker sets the list's indent (ChatView.css). The browser counts
  // from 1 when `start` is past a 32-bit integer, so such a start sets no wider indent
  const first = block.start !== undefined && block.start <= LIST_NUMBER_LIMIT ? block.start : 1;
  // an item may keep the number it was written with (shared/markdown.ts ListItem.number); a loop,
  // not a spread into Math.max, which throws past some tens of thousands of arguments
  let widest = first + block.items.length - 1;
  if (block.ordered) for (const item of block.items) if (item.number !== undefined && item.number > widest) widest = item.number;
  const digits = block.ordered ? String(widest).length : 1;
  // a task's box hangs in the indent too, so a list holding one is indented for it (ChatView.css)
  const tasks = block.items.some((item) => item.checked !== undefined);
  return (
    <Tag className={tasks ? "markdown-list markdown-task-list" : "markdown-list"} start={block.ordered ? block.start : undefined} style={digits > 1 ? { "--markdown-list-digits": digits } as CSSProperties : undefined}>
      {block.items.map((_, index) => <ItemView key={index} list={block} index={index} path={[...path, index]} commentable={commentable} />)}
    </Tag>
  );
}

const PLAIN_FENCE = /^(?:|text|txt|plain|plaintext|log|console|output|shell-session)$/i;

function parseFenceInfo(info: string): { lang: string; title: string | null } {
  const trimmed = info.trim();
  if (!trimmed) return { lang: "", title: null };
  const first = /^\S+/.exec(trimmed)![0];
  const leadingAttr = /^(?:title|filename)=/i.test(first);
  const lang = leadingAttr ? "" : first;
  const rest = leadingAttr ? trimmed : trimmed.slice(first.length).trim();
  if (!rest) return { lang, title: null };
  const titled = /(?:^|\s)(?:title|filename)=(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(rest);
  if (titled !== null) {
    const value = (titled[1] ?? titled[2] ?? titled[3] ?? "").trim();
    return { lang, title: value || null };
  }
  if (!/[={}]/.test(rest)) return { lang, title: rest };
  return { lang, title: null };
}

/** One list item, with its own source lines separate from any nested blocks. */
function ItemView({ list, index, path, commentable }: { list: ListBlock; index: number; path: number[]; commentable: boolean }) {
  const item = list.items[index]!;
  const comment = useCommentable(path, commentable);
  const id = useId();
  const t = useT();
  // `list-style` only works on the <li>, so the task class stays there; the comment's classes go on the wrapper
  return (
    <li value={list.ordered ? item.number : undefined} className={item.checked === undefined ? undefined : "markdown-task"}>
      <div ref={comment.ref} className={comment.className === undefined ? "markdown-item" : `markdown-item ${comment.className}`} {...sourceAttributes(item.source)}>
        {/* a task's box shows its state; the agent's text owns it, so it cannot be ticked here. Drawn,
            not an <input>: a disabled checkbox is greyed by the browser and ignores the accent.
            An item without text is named as an empty task instead of referencing an empty label */}
        {item.checked !== undefined && <span className="markdown-task-box" role="checkbox" aria-checked={item.checked} aria-disabled="true" aria-labelledby={item.content.length === 0 ? undefined : id} aria-label={item.content.length === 0 ? t("Empty task") : undefined}>{item.checked && <Check aria-hidden="true" />}</span>}
        {item.checked === undefined ? <Inline nodes={item.content} /> : <span id={id}><Inline nodes={item.content} /></span>}
      </div>
      {item.blocks !== undefined && <Blocks blocks={item.blocks} path={path} commentable={commentable} />}
    </li>
  );
}

/**
 * `firstLine`: the file line of the block's first line, in the file viewer's preview (its `.hl-line`s carry their
 * lines). There a folded block's "Show all" names the block's last line (`data-fold-end`), so the viewer's walk can
 * unfold the block that hides a comment's lines (`unfoldAt`); not as `data-source-line`, which would make the button a
 * line element of its own.
 */
function CodeBlock({ language, value, firstLine }: { language: string; value: string; firstLine?: number }) {
  const t = useT();
  const quoted = useContext(QuotedContext);
  const open = useContext(OpenFileContext);
  const { lang: parsedLang, title: fenceTitle } = parseFenceInfo(language);
  const grammar = languageForFence(parsedLang);
  const plain = PLAIN_FENCE.test(parsedLang);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const fold = useMemo(() => foldCode(value), [value]);
  const folded = fold !== null && !expanded;
  const tail = useFindableTail<HTMLSpanElement>(folded, setExpanded);
  // a user message's image named here is its chip, and the block plain text around it (InlineImages)
  const images = useContext(InlineImagesContext);
  const typed = (code: string): string => images === null ? code : images.restore(code);
  const shown = folded ? fold.head : value;
  const named = images?.split(shown) ?? [];
  /** Copies the whole block, folded lines included, and flips the button to "copied" for a moment. */
  const copy = async (): Promise<void> => {
    const ok = await copyText(typed(value));
    setCopied(ok);
    setCopyFailed(!ok);
    if (ok) window.setTimeout(() => setCopied(false), 1500);
  };
  const folding = useRef(false);
  /** Shows all lines or folds them again; after folding, the block's top is brought back into view. */
  const toggle = (): void => {
    folding.current = expanded;
    setExpanded(!expanded);
  };
  useLayoutEffect(() => {
    if (!folding.current) return;
    folding.current = false;
    showFoldedBlock(block.current);
  }, [expanded]);
  const [wrapped, setWrapped] = useState(false);
  const fenceLang = parsedLang || "text";
  const lineCount = value.length === 0 ? 0 : value.replace(/\n$/, "").split("\n").length;
  // quoted: the whole block, without header, copy or fold
  if (quoted) return <div className="markdown-code" data-language={language || "text"}><pre><code>{value}</code></pre></div>;
  return (
    <div className={`markdown-code${wrapped ? " is-wrapped" : ""}`} data-language={language || "text"} ref={block}>
      <div className="markdown-code-header">
        <span className="markdown-code-meta">
          <span>{fenceTitle ?? fenceLang}</span>
          {fenceTitle !== null && parsedLang !== "" && parsedLang !== "text" && <span className="markdown-code-lang">{parsedLang}</span>}
          {lineCount >= 6 && <span className="markdown-code-lines">· {t("{n} lines", { n: lineCount })}</span>}
        </span>
        <div className="markdown-code-actions">
          <button type="button" className={`icon-button markdown-code-wrap${wrapped ? " is-active" : ""}`} aria-pressed={wrapped} onClick={() => setWrapped(!wrapped)} aria-label={t(wrapped ? "Disable line wrap" : "Wrap lines")} title={t(wrapped ? "Disable line wrap" : "Wrap lines")}>
            <WrapText aria-hidden="true" />
          </button>
          <button type="button" className={`icon-button markdown-code-copy${copied ? " is-copied" : ""}`} onClick={() => void copy()} aria-label={t(copied ? "Code copied" : "Copy code")} title={t(copied ? "Code copied" : "Copy code")}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span className="markdown-code-copy-label" aria-hidden="true">{t(copied ? "Copied" : "Copy")}</span>
          </button>
        </div>
      </div>
      {copyFailed && <p className="markdown-code-error" role="alert">{t("Couldn't copy. Select the text and copy it manually.")}</p>}
      {images !== null && named.some((piece) => typeof piece !== "string")
        ? <pre className="hl-code"><code>{named.map((piece, index) => typeof piece === "string" ? <Fragment key={index}>{linkFilePaths(piece, plain ? open : null)}</Fragment> : <ImageChip key={index} mention={piece} onOpen={images.open} />)}</code></pre>
        : <HighlightedCode code={shown} language={grammar} limit={CHAT_HIGHLIGHT_LIMIT} firstLine={firstLine} open={plain ? open : null} />}
      {folded && tail.findable && <span ref={tail.ref} className="markdown-code-tail">{typed(value.slice(fold.head.length))}</span>}
      {fold !== null && (
        <button type="button" className="markdown-code-more" aria-expanded={expanded} data-fold-end={firstLine === undefined ? undefined : firstLine + fold.lines - 1} onClick={toggle}>
          {expanded ? t("Show less") : t("Show all {n} lines", { n: fold.lines })}
        </button>
      )}
    </div>
  );
}

/** `rowLine`: a row's file line in a file's Preview (the header row is 0), for comments on it */
function TableBlock({ block, rowLine = () => ({}) }: { block: Extract<MarkdownBlock, { type: "table" }>; rowLine?: (row: number) => { "data-source-line"?: number } }) {
  const t = useT();
  const [copied, setCopied] = useState<"md" | "csv" | null>(null);
  const copy = async (format: "md" | "csv"): Promise<void> => {
    const text = format === "md" ? tableToMarkdown(block.header, block.rows) : tableToCsv(block.header, block.rows);
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(format);
    window.setTimeout(() => setCopied((current) => current === format ? null : current), 1500);
  };
  return (
    <div className="markdown-table-card">
      <div className="markdown-table-wrap">
        <table><thead><tr {...rowLine(0)}>{block.header.map((cell, cellIndex) => <th key={cellIndex}><Inline nodes={cell} /></th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex} {...rowLine(rowIndex + 1)}>{row.map((cell, cellIndex) => <td key={cellIndex}><Inline nodes={cell} /></td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="markdown-table-bar">
        <button type="button" className={`markdown-table-copy${copied === "md" ? " is-copied" : ""}`} onClick={() => void copy("md")} aria-label={t("Copy table as Markdown")} title={t("Copy table as Markdown")}>
          {copied === "md" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied === "md" ? t("Copied") : "MD"}</span>
        </button>
        <button type="button" className={`markdown-table-copy${copied === "csv" ? " is-copied" : ""}`} onClick={() => void copy("csv")} aria-label={t("Copy table as CSV")} title={t("Copy table as CSV")}>
          {copied === "csv" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied === "csv" ? t("Copied") : "CSV"}</span>
        </button>
      </div>
    </div>
  );
}

function GitHubMark() {
  return <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8a8.01 8.01 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>;
}

function leadingLinkPrefixLength(text: string): number {
  const protocol = /^https?:\/\//i.exec(text)?.[0];
  if (protocol !== undefined) return protocol.length;
  return Array.from(text.slice(0, 2))[0]?.length ?? 0;
}

function ExternalLinkBody({ kind, nodes, standalone }: { kind: ExternalLinkKind; nodes: InlineNode[]; standalone: boolean }) {
  const first = nodes[0];
  if (first !== undefined && first.type === "text" && first.value.length > 0) {
    const cut = leadingLinkPrefixLength(first.value);
    const lead = first.value.slice(0, cut);
    const tail = first.value.slice(cut);
    const rest: InlineNode[] = tail.length > 0 ? [{ type: "text", value: tail }, ...nodes.slice(1)] : nodes.slice(1);
    return <>
      <span className="markdown-link-lead"><ExternalLinkIcon kind={kind} />{lead}</span>
      {rest.length > 0 && <Inline nodes={rest} interactive={false} standalone={standalone} />}
    </>;
  }
  return <><ExternalLinkIcon kind={kind} /><Inline nodes={nodes} interactive={false} standalone={standalone} /></>;
}

function ExternalLinkIcon({ kind }: { kind: ExternalLinkKind }) {
  const glyph = kind === "github-pr" ? <GitPullRequest aria-hidden="true" />
    : kind === "github-issue" || kind === "gitlab-issue" ? <CircleDot aria-hidden="true" />
    : kind === "github-commit" ? <GitCommitHorizontal aria-hidden="true" />
    : kind === "github" ? <GitHubMark />
    : kind === "gitlab-mr" ? <GitMerge aria-hidden="true" />
    : kind === "gitlab" || kind === "git" ? <GitBranch aria-hidden="true" />
    : <Globe aria-hidden="true" />;
  return <span className={`markdown-link-icon is-${kind}`} aria-hidden="true">{glyph}</span>;
}

const ALERT_ICONS: Record<MarkdownAlertKind, typeof Info> = {
  note: Info,
  tip: Lightbulb,
  important: MessageSquareWarning,
  warning: TriangleAlert,
  caution: OctagonAlert,
};

/** A quote, or a GitHub alert (`> [!NOTE]`); commentable as one block (`commentRef`, `className`), nothing in it on its own. */
function BlockquoteBlock({ blocks, path = NO_PATH, commentRef, className }: { blocks: MarkdownBlock[]; path?: number[]; commentRef?: (node: HTMLElement | null) => void; className?: string }) {
  const t = useT();
  const alert = useMemo(() => extractMarkdownAlert(blocks), [blocks]);
  if (alert === null) return <blockquote ref={commentRef} className={className}><Blocks blocks={blocks} path={path} commentable={false} /></blockquote>;
  const Icon = ALERT_ICONS[alert.kind];
  const label = alert.kind === "note" ? t("Note|markdown alert")
    : alert.kind === "tip" ? t("Tip")
    : alert.kind === "important" ? t("Important")
    : alert.kind === "warning" ? t("Warning")
    : t("Caution");
  return (
    <div ref={commentRef} role="note" className={`markdown-alert is-${alert.kind}${className ? ` ${className}` : ""}`} data-markdown-alert={alert.kind}>
      <p className="markdown-alert-title"><Icon aria-hidden="true" /><span>{label}</span></p>
      {alert.blocks.length > 0 && <Blocks blocks={alert.blocks} path={path} commentable={false} />}
    </div>
  );
}

const NO_PATH: number[] = [];

/**
 * `path` locates the blocks inside the reply part (a list item's index is part of it), which is
 * how a comment finds its block again. Inside a blockquote nothing is commentable on its own:
 * the quote is one block.
 */
function Blocks({ blocks, path = NO_PATH, commentable = true }: { blocks: MarkdownBlock[]; path?: number[]; commentable?: boolean }) {
  return <>{blocks.map((block, index) => <BlockView key={`${block.type}-${index}`} block={block} path={[...path, index]} commentable={commentable} />)}</>;
}

/**
 * One block at `path`, commentable unless it is a rule; a list carries its comments on its items.
 * A block of the file viewer's preview (one with `source`)
 * writes its source lines on the elements a selection maps to lines: a heading, each line of a
 * paragraph, each table row, each code line, a formula. The viewer draws nothing in it of the comments: their text is
 * highlighted and their pins lie in its pin layer (FileComments.tsx).
 */
function BlockView({ block, path, commentable }: { block: MarkdownBlock; path: number[]; commentable: boolean }): ReactNode {
  const quoted = useContext(QuotedContext);
  const images = useContext(InlineImagesContext);
  // a visualization card is a button to the file viewer, not text a comment could quote
  const comment = useCommentable(path, commentable && block.type !== "hr" && block.type !== "list" && block.type !== "visualization");
  const { className, ref } = comment;
  switch (block.type) {
    case "heading": {
      // agent headings are h3 whatever the agent wrote: the app's own h1/h2 (Brand, the dialog
      // titles) stay the outline above them. The level rides on a class, so the stylesheet
      // keeps drawing each level as it did (ChatView.css `.markdown-h1`...`.markdown-h6`), and on
      // aria-level, so a screen reader keeps the text's own levels apart below the app's: its # is
      // level 3, its ## level 4, on to the deepest level there is
      const level = `markdown-h${block.level}${block.align ? " markdown-center" : ""}`;
      return <h3 ref={ref} data-markdown-heading={block.level} className={className ? `${level} ${className}` : level} aria-level={Math.min(block.level + 2, 6)} {...sourceAttributes(block.source)}><Inline nodes={block.content} /></h3>;
    }
    case "paragraph": {
      const lineNumbers = block.lineNumbers;
      const paragraphClass = [className, block.align ? "markdown-center" : undefined].filter(Boolean).join(" ") || undefined;
      // Exact Markdown lines live on their spans; annotating the paragraph too would
      // make a selection on one line also intersect the whole paragraph's range.
      return <p ref={ref} className={paragraphClass} {...sourceAttributes(lineNumbers === undefined ? block.source : undefined)}>{block.lines.map((line, lineIndex) => {
        const fileLine = lineNumbers?.[lineIndex];
        return <span key={lineIndex} {...sourceAttributes(fileLine === undefined ? undefined : [fileLine, fileLine])}><Inline nodes={line} standalone={standaloneImage(line)} />{lineIndex < block.lines.length - 1 && <br />}</span>;
      })}</p>;
    }
    case "list": return <List block={block} path={path} commentable={commentable} />;
    case "blockquote": return <BlockquoteBlock blocks={block.blocks} path={path} commentRef={ref} className={className} />;
    case "hr": return <hr />;
    case "visualization": return <Visualization {...block} />;
    default: {
      const rowLine = (row: number): { "data-source-line"?: number } => {
        const line = block.type === "table" ? block.rowLines?.[row] : undefined;
        return line === undefined ? {} : { "data-source-line": line };
      };
      // a block naming a user message's image shows it as its chip in a code block, whatever its language
      const namingImage = (block.type === "code" || block.type === "math") && images !== null && images.split(block.value).some((piece) => typeof piece !== "string") ? block : null;
      // a fence's language is its info string's first word: `ts title="app.ts"` is TypeScript with a title
      const fenceLang = block.type === "code" ? parseFenceInfo(block.language).lang : "";
      const firstLine = block.type !== "table" && block.source !== undefined ? block.source[0] + 1 : undefined;
      const body = namingImage !== null ? <CodeBlock language={namingImage.type === "math" ? "math" : namingImage.language} value={namingImage.value} />
        : block.type === "code" ? (fenceLang === "mermaid" && !quoted
        ? <MermaidDiagram value={block.value} source={block.source} />
        : fenceLang.toLowerCase() === "svg" && !quoted
          ? <SvgFigure value={block.value} />
          : fenceLang === "math" && !quoted
            ? <MathExpression value={block.value} displayMode fallback={<CodeBlock language={block.language} value={block.value} firstLine={firstLine} />} />
            : <CodeBlock language={block.language} value={block.value} firstLine={firstLine} />)
        : block.type === "math" ? <MathExpression value={block.value} displayMode dollar={block.dollar} oneLine={block.oneLine} />
        : <TableBlock block={block} rowLine={rowLine} />;
      // a code block, a table or a formula is commentable on a host around it. The
      // host is there whether or not the block is commentable, so a reply turning final (or live
      // again) keeps the same element, and a code block the reader unfolded stays unfolded.
      // A formula's host carries its range. Diagrams carry theirs only once rendered;
      // fallback code and tables instead expose their individual source lines.
      if (block.type === "code" && block.source !== undefined) return body;
      return <div ref={ref} className={className === undefined ? "markdown-block" : `markdown-block ${className}`} {...(block.type === "math" ? sourceAttributes(block.source) : {})}>{body}</div>;
    }
  }
}

interface Commentable {
  /** undefined where the block is not commentable */
  className: string | undefined;
  /** on the block's element: where it is commentable, the selection and click handlers find its target from it */
  ref: (node: HTMLElement | null) => void;
}

/**
 * What makes the block at `path` commentable; nothing where it is not (outside a final answer,
 * inside a blockquote, a rule). Its target is the reply's part at `path` (`ReplyPartsContext`; a
 * list item's path ends in its index). A comment is made by selecting text in the block or by
 * clicking it (ChatView), which finds the block's target through the element `ref` registers. The
 * block draws nothing of its comments: their text is highlighted (lib/commentHighlight.ts), which
 * looks for the parts some comment covers (`is-commented`), and their pins lie in the chat's pin
 * layer (CommentPins.tsx). With comments turned off no part is commented, whatever is stored (`BlockCommentStore.setEnabled`).
 */
function useCommentable(path: number[], enabled: boolean): Commentable {
  const reply = useContext(BlockCommentContext);
  const parts = useContext(ReplyPartsContext);
  const target = enabled && reply !== null ? parts?.get(partAnchor(reply, path))?.target ?? null : null;
  const touched = usePartTouched(reply?.owner ?? "", target, parts);
  // registered while mounted and commentable, and taken out when either ends
  const registered = useRef<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    if (registered.current !== null) forgetCommentPart(registered.current);
    registered.current = node;
    if (node !== null && target !== null && reply !== null && parts !== null) rememberCommentPart(node, { owner: reply.owner, target, parts });
  }, [reply, target, parts]);
  if (target === null || reply === null) return { className: undefined, ref };
  // commented: some comment covers some of its text
  return { className: `is-commentable${touched ? " is-commented" : ""}`, ref };
}

/**
 * Blocks already parsed, as the chat shows them: a comment's block in the comment editor. With
 * `quoted` they show as a quote, without anything to press: no code header, copy or fold, links
 * as their text, file paths as plain text or code.
 */
export function MarkdownBlocks({ blocks, quoted = false }: { blocks: MarkdownBlock[]; quoted?: boolean }) {
  // the editor is portalled out of a reply but inherits its context: nothing commentable inside it
  const content = <div className="markdown"><Blocks blocks={blocks} /></div>;
  return (
    <BlockCommentContext.Provider value={null}><ReplyPartsContext.Provider value={null}>
      {quoted ? <QuotedContext.Provider value><OpenFileContext.Provider value={null}>{content}</OpenFileContext.Provider></QuotedContext.Provider> : content}
    </ReplyPartsContext.Provider></BlockCommentContext.Provider>
  );
}

/**
 * Memoized block slice for streaming replies: settled prefix blocks use `parseCachedMarkdown` so
 * they never re-parse or remount while the trailing active block streams with `healStreamingMarkdown`.
 * Using one component type keyed by block index keeps each block's DOM node intact when it promotes
 * from active to settled, preserving text selection and avoiding a duplicate fade-in.
 */
const SettledMarkdownBlock = memo(function SettledMarkdownBlock({
  source,
  html,
  visualizations,
  active = false,
}: {
  source: string;
  html: boolean;
  visualizations: boolean;
  active?: boolean;
}) {
  const blocks = useMemo(
    () => (active
      ? parseMarkdown(healStreamingMarkdown(source), 0, html, visualizations)
      : parseCachedMarkdown(source, html, visualizations)),
    [source, html, visualizations, active],
  );
  return <Blocks blocks={blocks} />;
});

/**
 * `streaming`: the text is a reply still arriving, its last line drawn as it will read once whole
 * (healStreamingMarkdown), and each block fades in as it is first drawn (MarkdownStream.css).
 * `seen`: the reader has already seen the text this mounts with (a chat opened mid-reply, a row the
 * list draws again), so those blocks stay still and only what streams in after them fades.
 */
export const Markdown = memo(function Markdown({ children, className, html = false, skills = null, visualizations = false, streaming = false, seen = false }: {
  children: string; className?: string; html?: boolean; skills?: SkillMatcher | null;
  visualizations?: boolean; streaming?: boolean; seen?: boolean;
}) {
  const images = useContext(InlineImagesContext);
  const held = images !== null && images.text === children ? images : null;
  const seenText = useRef(seen ? children : null);
  if (seenText.current !== null && seenText.current !== children) seenText.current = null;

  // Once a mounted instance renders via block-splitting while streaming, keep that tree shape
  // when streaming finishes so settled text nodes never unmount and drop an active selection.
  const keepSplitTree = useRef(false);
  // a final reply that takes comments is drawn whole (ParsedMarkdown): its parts are found from all its blocks
  const commenting = useContext(BlockCommentContext) !== null;
  // Render each snapshot or socket update in its own commit. A timer revealing more words later
  // grows the row outside the transcript's layout pass and can paint new text below the fold.
  const splitBlocks = useMemo(
    () => ((streaming || keepSplitTree.current) && held === null && !commenting ? splitStreamingMarkdownBlocks(children) : null),
    [streaming, held, children, commenting],
  );
  const useIncremental = (streaming || keepSplitTree.current) && held === null && !commenting && splitBlocks !== null && splitBlocks.length >= 1;
  if (streaming && useIncremental) keepSplitTree.current = true;
  const blocks = useMemo(() => {
    if (useIncremental) return null;
    return held === null
      ? (streaming
        ? parseMarkdown(healStreamingMarkdown(children), 0, html, visualizations)
        : parseCachedMarkdown(children, html, visualizations))
      : imagesOutOfCode(streaming ? parseMarkdown(held.source, 0, html, visualizations) : parseCachedMarkdown(held.source, html, visualizations), held);
  }, [useIncremental, children, held, html, visualizations, streaming]);
  // always a provider, which passes on the names around it when it has none of its own: the pane's skill names
  // load after its text, and a tree that changed shape then would mount every message again, a decoded image
  // dropping back to its loading slot
  const around = useContext(SkillMatcherContext);
  const animateStreaming = streaming && seenText.current === null;
  const wrapperClass = className === undefined ? "markdown" : `markdown ${className}`;
  return (
    <SkillMatcherContext.Provider value={skills ?? around}>
      {useIncremental ? (
        <div className={wrapperClass} data-streaming={animateStreaming ? "true" : undefined}>
          {splitBlocks.map((blockSource, index) => (
            <SettledMarkdownBlock
              key={index}
              source={blockSource}
              html={html}
              visualizations={visualizations}
              active={streaming && index === splitBlocks.length - 1}
            />
          ))}
        </div>
      ) : (
        <ParsedMarkdown blocks={blocks!} className={className} streaming={animateStreaming} />
      )}
    </SkillMatcherContext.Provider>
  );
});

/**
 * An image held as a token (InlineImages) that landed in inline code, math or a link's words leaves it for a text node of its own,
 * which draws its chip, as the sent words' plain copy does (SentWaiting.tsx); a code block or display math keeps it for CodeBlock.
 */
function imagesOutOfCode(blocks: MarkdownBlock[], held: ImageTokens): MarkdownBlock[] {
  const inline = (nodes: InlineNode[]): InlineNode[] => nodes.flatMap((node): InlineNode[] => {
    switch (node.type) {
      case "code": case "math": return held.split(node.value).map((piece): InlineNode => typeof piece !== "string" ? { type: "text", value: held.token(piece) }
        : piece.trim() === "" && piece !== node.value ? { type: "text", value: piece } : { ...node, value: piece });
      case "link": case "file": return runs(inline(node.children)).map((run): InlineNode => "token" in run ? { type: "text", value: run.token }
        : run.nodes.every((child) => child.type === "text" && child.value.trim() === "") ? { type: "text", value: run.nodes.map((child) => child.type === "text" ? child.value : "").join("") }
        : { ...node, children: run.nodes });
      case "strong": case "em": case "del": return [{ ...node, children: inline(node.children) }];
      case "image": return [{ ...node, fallback: inline(node.fallback) }];
      default: return [node];
    }
  });
  // a link's words cut around the images they name, so each chip opens its image and not the link
  type Run = { token: string } | { nodes: InlineNode[] };
  const runs = (nodes: InlineNode[]): Run[] => {
    const out: Run[] = [];
    const add = (node: InlineNode) => {
      const last = out.at(-1);
      if (last !== undefined && "nodes" in last) last.nodes.push(node); else out.push({ nodes: [node] });
    };
    for (const node of nodes) {
      if (node.type === "text") {
        for (const piece of held.split(node.value)) {
          if (typeof piece !== "string") out.push({ token: held.token(piece) }); else if (piece !== "") add({ type: "text", value: piece });
        }
      } else if (node.type === "strong" || node.type === "em" || node.type === "del") {
        for (const run of runs(node.children)) {
          if ("token" in run) out.push(run); else add({ ...node, children: run.nodes });
        }
      } else add(node);
    }
    return out;
  };
  return blocks.map((block): MarkdownBlock => {
    switch (block.type) {
      case "heading": return { ...block, content: inline(block.content) };
      case "paragraph": return { ...block, lines: block.lines.map(inline) };
      case "list": return { ...block, items: block.items.map((item) => ({ ...item, content: inline(item.content), ...(item.blocks && { blocks: imagesOutOfCode(item.blocks, held) }) })) };
      case "blockquote": return { ...block, blocks: imagesOutOfCode(block.blocks, held) };
      case "table": return { ...block, header: block.header.map(inline), rows: block.rows.map((row) => row.map(inline)) };
      default: return block;
    }
  });
}

function withoutLinks(nodes: InlineNode[]): InlineNode[] {
  return nodes.flatMap((node): InlineNode[] => {
    switch (node.type) {
      case "link": case "file": return withoutLinks(node.children);
      case "image": return node.alt === "" ? [] : [{ type: "text", value: node.alt }];
      case "strong": case "em": case "del": return [{ ...node, children: withoutLinks(node.children) }];
      default: return [node];
    }
  });
}

export const InlineMarkdown = memo(function InlineMarkdown({ children }: { children: string }) {
  const nodes = useMemo(() => withoutLinks(parseInline(children, false)), [children]);
  return <Inline nodes={nodes} interactive={false} />;
});

/**
 * Markdown parsed elsewhere, rendered as `Markdown` renders its text: the file viewer parses a file
 * in a worker, so a file the parser is slow on cannot hold the page. Blocks with their `source`
 * (`parseMarkdownWithLines`, as the file viewer's are) write the lines they come from on their
 * elements, where a file comment finds the lines it is on; the chat's blocks carry none, so its DOM stays as it was. The ref is the `.markdown` root: the file viewer's
 * comments measure selections in it.
 */
const BlockChunk = memo(function BlockChunk({ blocks }: { blocks: MarkdownBlock[] }) {
  return <Blocks blocks={blocks} />;
});

/**
 * `ParsedMarkdown` drawn a chunk of blocks per task (previewChunks), for a whole file's Preview: up
 * to PREVIEW_ELEMENT_LIMIT elements drawn and laid out in one task held a slow page past a second.
 */
export const ProgressiveMarkdown = memo(forwardRef<HTMLDivElement, { blocks: MarkdownBlock[]; className?: string }>(function ProgressiveMarkdown({ blocks, className }, ref) {
  const chunks = useMemo(() => previewChunks(blocks), [blocks]);
  const [drawn, setDrawn] = useState<{ blocks: MarkdownBlock[]; count: number }>({ blocks, count: 1 });
  const count = drawn.blocks === blocks ? drawn.count : 1;
  useEffect(() => {
    if (count >= chunks.length) return;
    const timer = setTimeout(() => setDrawn({ blocks, count: count + 1 }), 0);
    return () => clearTimeout(timer);
  }, [blocks, chunks.length, count]);
  return <div ref={ref} className={className === undefined ? "markdown" : `markdown ${className}`} data-drawn={count >= chunks.length ? "complete" : "partial"}>
    {chunks.slice(0, count).map((chunk, index) => <BlockChunk key={index} blocks={chunk} />)}
  </div>;
}));
export const ParsedMarkdown = memo(forwardRef<HTMLDivElement, { blocks: MarkdownBlock[]; className?: string; streaming?: boolean }>(function ParsedMarkdown({ blocks, className, streaming = false }, ref) {
  // a final reply part: a selection that comments stays inside one (lib/commentSelection.ts)
  const reply = useContext(BlockCommentContext);
  // the same targets across renders while the reply and its text stay: a part re-renders only for its own comments
  const parts = useMemo(() => reply === null ? null : replyParts(reply, blocks), [reply, blocks]);
  return <ReplyPartsContext.Provider value={parts}>
    <div ref={ref} className={className === undefined ? "markdown" : `markdown ${className}`} data-comment-root={reply === null ? undefined : ""} data-streaming={streaming ? "true" : undefined}><Blocks blocks={blocks} /></div>
  </ReplyPartsContext.Provider>;
}));
