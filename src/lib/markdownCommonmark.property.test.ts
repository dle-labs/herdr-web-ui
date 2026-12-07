import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { parsePreviewMarkdown } from "./markdownCommonmark.ts";

const LINE_FIELDS = new Set(["source", "lineNumbers", "rowLines"]);
const withoutLines = (value: unknown): unknown => Array.isArray(value) ? value.map(withoutLines)
  : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => !LINE_FIELDS.has(key)).map(([key, inner]) => [key, withoutLines(inner)]))
  : value;

test("A file preview resolves case-varied reference links like equivalent inline links (#4177)", () => {
  const key = fc.string({ unit: fc.constantFrom("a", "b", "m", "z", "3"), minLength: 1, maxLength: 12 });
  fc.assert(fc.property(key, key, fc.boolean(), fc.boolean(), (id, label, local, definitionFirst) => {
    const href = local ? `./${id}.md` : `https://example.com/${id}`;
    const definition = `[ref-${id}]: ${href} "Document ${label}"`;
    const reference = `[Read ${label}][REF-${id.toUpperCase()}]`;
    const source = definitionFirst ? `${definition}\n\n${reference}` : `${reference}\n\n${definition}`;
    // the blocks as read: their file lines differ by the definition's, by design
    expect(withoutLines(parsePreviewMarkdown(source))).toEqual(withoutLines(parsePreviewMarkdown(`[Read ${label}](${href} "Document ${label}")`)));
  }));
});
