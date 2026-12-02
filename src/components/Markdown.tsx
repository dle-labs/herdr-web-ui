import { Visualization } from "./Visualization.tsx";
import "./BlockComments.css";
import { BlockCommentContext, partAnchor, replyParts, usePartTouched, type PartLookup } from "../lib/blockComments.ts";
import { forgetCommentPart, rememberCommentPart } from "../lib/commentSelection.ts";
import { createContext, forwardRef, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { BookOpen, Check, Copy, ImageOff, Maximize2 } from "lucide-react";

import { foldCode, mathNestsTooDeep, parseInline, parseMarkdown, type InlineNode, LIST_NUMBER_LIMIT, type ListBlock, type MarkdownBlock, type SourceLines } from "../../shared/markdown.ts";
import { codeIsFilePath, OpenFileContext, splitFilePaths } from "../lib/filePaths.ts";
import { CodeFileName, FilePathLink } from "./FilePathLink.tsx";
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
import { svgFigurePalette, svgFigureUrl } from "../lib/svgFigure.ts";
import { copyText } from "../lib/clipboard.ts";
import { lazyChunk } from "../lib/lazyChunk.ts";
import type { SkillMatcher } from "../lib/skillMentions.ts";
import { previewChunks } from "../lib/textPreview.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { useSettings } from "../lib/settings.ts";
import { ExternalLink, isWebLink, openExternal, openRemoteLoopbackLink } from "../lib/externalLink.ts";

const SkillMatcherContext = createContext<SkillMatcher | null>(null);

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
    const html = katex.renderToString(value, { displayMode, strict: "ignore" });
    return <span className={displayMode ? "markdown-math-display" : "markdown-math"} dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return source;
  }
}

type MermaidRender = typeof import("../lib/mermaid.ts").renderMermaid;

const loadMermaid: () => Promise<MermaidRender> = lazyChunk(() => import("../lib/mermaid.ts").then((module) => module.renderMermaid));

function useDarkTheme(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== "light");
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setDark(root.dataset.theme !== "light"));
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

function MermaidDiagram({ value, source }: { value: string; source?: SourceLines }) {
  const t = useT();
  const [svg, setSvg] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const dark = useDarkTheme();
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      loadMermaid().then((render) => render(value, dark)).then(
        (markup) => { if (live) setSvg(markup); },
        () => { if (live) setSvg(null); },
      );
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [value, dark]);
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

function useThemeRevision(): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setRevision((value) => value + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "style", "class"] });
    return () => observer.disconnect();
  }, []);
  return revision;
}

/**
 * A ```svg fence drawn as the figure it is (lib/svgFigure.ts), as an image so its markup never
 * joins the page. Until it is a whole figure (a reply still streaming) or when it does not draw,
 * it shows as the code block it is.
 */
function SvgFigure({ value }: { value: string }) {
  const t = useT();
  const revision = useThemeRevision();
  const [zoomed, setZoomed] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const paletteKey = useMemo(() => JSON.stringify(svgFigurePalette((property) => getComputedStyle(document.documentElement).getPropertyValue(property))), [revision]);
  const palette = useMemo(() => JSON.parse(paletteKey) as ReturnType<typeof svgFigurePalette>, [paletteKey]);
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

/**
 * `interactive` is false inside a link or file label: nothing clickable nests in another.
 */
function Inline({ nodes, interactive = true, standalone = false }: { nodes: InlineNode[]; interactive?: boolean; standalone?: boolean }) {
  const context = useContext(OpenFileContext);
  const open = interactive ? context : null;
  const quoted = useContext(QuotedContext);
  const t = useT();
  const imageResolver = useContext(MarkdownImageContext);
  const skillMatcher = useContext(SkillMatcherContext);
  const openWebPage = useContext(WebPanelContext);
  const machineId = useContext(MachineContext);
  const roster = useContext(MachineRosterContext);
  const { settings } = useSettings();
  const webClick = (href: string) => (event: MouseEvent<HTMLAnchorElement>): void => {
    if (shouldOpenWebPage(event, href, openWebPage, machineId)) event.preventDefault();
    else if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && isWebLink(href)) {
      const machine = roster?.current.find((candidate) => candidate.id === machineId);
      const forwarded = openRemoteLoopbackLink(href, machine);
      if (forwarded) event.preventDefault();
      else if (settings.reuseExternalLinkTab) {
        event.preventDefault();
        openExternal(href, "link", true);
      }
    }
  };
  return <>{nodes.map((node, index) => {
    const key = `${node.type}-${index}`;
    switch (node.type) {
      case "text":
        return <span key={key}>{(interactive && skillMatcher !== null ? skillMatcher(node.value) : [node.value]).map((piece, p) => {
          if (typeof piece !== "string") return <span key={p} className="markdown-skill"><BookOpen aria-hidden="true" />{piece.raw}</span>;
          if (open === null) return piece;
          return <Fragment key={p}>{splitFilePaths(piece).map((part, n) => typeof part === "string" ? part : <FilePathLink key={n} path={part.path} code={false} open={open} />)}</Fragment>;
        })}</span>;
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
      case "link": return quoted
        ? <span key={key}><Inline nodes={node.children} interactive={false} standalone={standalone} /></span>
        : <ExternalLink kind="link" key={key} href={node.href} title={node.title} onClick={webClick(node.href)}><Inline nodes={node.children} interactive={false} standalone={standalone} /></ExternalLink>;
      case "file": {
        const label = <Inline nodes={node.children} interactive={false} />;
        return open !== null
          ? <button key={key} type="button" className="markdown-file" title={t("Open {path}", { path: node.path })} onClick={() => open(node.path)}>{label}</button>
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
  return (
    <Tag className="markdown-list" start={block.ordered ? block.start : undefined} style={digits > 1 ? { "--markdown-list-digits": digits } as CSSProperties : undefined}>
      {block.items.map((_, index) => <ItemView key={index} list={block} index={index} path={[...path, index]} commentable={commentable} />)}
    </Tag>
  );
}

const PLAIN_FENCE = /^(?:|text|txt|plain|plaintext|log|console|output|shell-session)$/i;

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
  const grammar = languageForFence(language);
  const plain = PLAIN_FENCE.test(language.trim().split(/\s+/)[0] ?? "");
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const fold = useMemo(() => foldCode(value), [value]);
  const folded = fold !== null && !expanded;
  const tail = useFindableTail<HTMLSpanElement>(folded, setExpanded);
  /** Copies the whole block, folded lines included, and flips the button to "copied" for a moment. */
  const copy = async (): Promise<void> => {
    const ok = await copyText(value);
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
  // quoted: the whole block, without header, copy or fold
  if (quoted) return <div className="markdown-code" data-language={language || "text"}><pre><code>{value}</code></pre></div>;
  return (
    <div className="markdown-code" data-language={language || "text"} ref={block}>
      <div className="markdown-code-header">
        <span>{language || "text"}</span>
        <button type="button" className="icon-button markdown-code-copy" onClick={() => void copy()} aria-label={t(copied ? "Code copied" : "Copy code")} title={t(copied ? "Code copied" : "Copy code")}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </button>
      </div>
      {copyFailed && <p className="markdown-code-error" role="alert">{t("Couldn't copy. Select the text and copy it manually.")}</p>}
      <HighlightedCode code={folded ? fold.head : value} language={grammar} limit={CHAT_HIGHLIGHT_LIMIT} firstLine={firstLine} open={plain ? open : null} />
      {folded && tail.findable && <span ref={tail.ref} className="markdown-code-tail">{value.slice(fold.head.length)}</span>}
      {fold !== null && (
        <button type="button" className="markdown-code-more" aria-expanded={expanded} data-fold-end={firstLine === undefined ? undefined : firstLine + fold.lines - 1} onClick={toggle}>
          {expanded ? t("Show less") : t("Show all {n} lines", { n: fold.lines })}
        </button>
      )}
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
    case "blockquote": return <blockquote ref={ref} className={className}><Blocks blocks={block.blocks} path={path} commentable={false} /></blockquote>;
    case "hr": return <hr />;
    case "visualization": return <Visualization {...block} />;
    default: {
      const rowLine = (row: number): { "data-source-line"?: number } => {
        const line = block.type === "table" ? block.rowLines?.[row] : undefined;
        return line === undefined ? {} : { "data-source-line": line };
      };
      const body = block.type === "code" ? (block.language === "mermaid" && !quoted
        ? <MermaidDiagram value={block.value} source={block.source} />
        : block.language.toLowerCase() === "svg" && !quoted
          ? <SvgFigure value={block.value} />
          : block.language === "math" && !quoted
            ? <MathExpression value={block.value} displayMode fallback={<CodeBlock language="math" value={block.value} firstLine={block.source === undefined ? undefined : block.source[0] + 1} />} />
            : <CodeBlock language={block.language} value={block.value} firstLine={block.source === undefined ? undefined : block.source[0] + 1} />)
        : block.type === "math" ? <MathExpression value={block.value} displayMode dollar={block.dollar} oneLine={block.oneLine} />
        : <div className="markdown-table-wrap">
          <table><thead><tr {...rowLine(0)}>{block.header.map((cell, cellIndex) => <th key={cellIndex}><Inline nodes={cell} /></th>)}</tr></thead>
            <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex} {...rowLine(rowIndex + 1)}>{row.map((cell, cellIndex) => <td key={cellIndex}><Inline nodes={cell} /></td>)}</tr>)}</tbody>
          </table>
        </div>;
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
 * Markdown rendered. Every prop is a string, so `memo` skips a parent's re-render: a reply's other
 * parts are not rendered again while one grows.
 */
export const Markdown = memo(function Markdown({ children, className, html = false, skills = null, visualizations = false }: {
  children: string; className?: string; html?: boolean; skills?: SkillMatcher | null;
  visualizations?: boolean;
}) {
  const blocks = useMemo(() => parseMarkdown(children, 0, html, visualizations), [children, html, visualizations]);
  // always a provider, which passes on the names around it when it has none of its own: the pane's skill names
  // load after its text, and a tree that changed shape then would mount every message again, a decoded image
  // dropping back to its loading slot
  const around = useContext(SkillMatcherContext);
  return <SkillMatcherContext.Provider value={skills ?? around}><ParsedMarkdown blocks={blocks} className={className} /></SkillMatcherContext.Provider>;
});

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
export const ParsedMarkdown = memo(forwardRef<HTMLDivElement, { blocks: MarkdownBlock[]; className?: string }>(function ParsedMarkdown({ blocks, className }, ref) {
  // a final reply part: a selection that comments stays inside one (lib/commentSelection.ts)
  const reply = useContext(BlockCommentContext);
  // the same targets across renders while the reply and its text stay: a part re-renders only for its own comments
  const parts = useMemo(() => reply === null ? null : replyParts(reply, blocks), [reply, blocks]);
  return <ReplyPartsContext.Provider value={parts}>
    <div ref={ref} className={className === undefined ? "markdown" : `markdown ${className}`} data-comment-root={reply === null ? undefined : ""}><Blocks blocks={blocks} /></div>
  </ReplyPartsContext.Provider>;
}));
