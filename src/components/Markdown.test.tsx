import { afterEach, beforeEach, describe, expect, it, jest, test } from "bun:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { openPage, type Page } from "../lib/page.fixture.ts";

import { parseMarkdown, parseMarkdownWithLines } from "../../shared/markdown.ts";
import { BlockCommentContext, replyPart } from "../lib/blockComments.ts";
import { OpenFileContext } from "../lib/filePaths.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PREVIEW_CHUNK_ELEMENTS } from "../lib/textPreview.ts";
import { Markdown, ParsedMarkdown, ProgressiveMarkdown } from "./Markdown.tsx";

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en"] });
  jest.useFakeTimers();
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

test("a long Markdown preview is partial until its last chunk commits with all headings", async () => {
  const headingCount = PREVIEW_CHUNK_ELEMENTS + 1;
  const blocks = parseMarkdown(Array.from({ length: headingCount }, (_, index) => `# Section ${index + 1}`).join("\n\n"));
  await page.render(createElement(SettingsProvider, { children: createElement(ProgressiveMarkdown, { blocks }) }));
  const preview = page.one("div");
  expect(preview.getAttribute("data-drawn")).toBe("partial");

  for (let step = 0; step < 10 && preview.getAttribute("data-drawn") === "partial"; step++) {
    await act(async () => { jest.runOnlyPendingTimers(); });
  }
  expect(preview.getAttribute("data-drawn")).toBe("complete");
  expect(preview.querySelectorAll('[class="markdown-h1"]')).toHaveLength(headingCount);
});

describe("Markdown reply commenting", () => {
  let languages: PropertyDescriptor | undefined;
  beforeEach(() => {
    languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
  });
  afterEach(() => {
    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  });
  it("leaves chat text, code copying and file links intact under a reply context", () => {
    const html = renderToStaticMarkup(createElement(SettingsProvider, { children:
      createElement(BlockCommentContext.Provider, { value: replyPart("pane", null, 0, 0), children:
        createElement(OpenFileContext.Provider, { value: () => {}, children:
          createElement(Markdown, { children: "# Answer\n\nRead `src/main.ts`.\n\n- List item\n\n```ts\nconst a = 1;\n```" }),
        }),
      }),
    }));
    expect(html).toContain("Answer");
    expect(html).toContain("markdown-file");
    expect(html).toContain("markdown-code-copy");
    expect(html).toContain("data-comment-root");
    expect(html).toContain("is-commentable");
    expect(html).not.toContain("is-commented");
  });

  it("keeps source-line annotations used by file previews", () => {
    const html = renderToStaticMarkup(createElement(SettingsProvider, { children:
      createElement(ParsedMarkdown, { blocks: parseMarkdownWithLines("# Heading\n\nA line\nAnother line") }),
    }));
    expect(html).toContain('data-source-line="1"');
    expect(html).toContain('data-source-line="3"');
    expect(html).toContain('data-source-line="4"');
  });
});
