// WP7c: AI / office text is rendered as text. `**bold**` and "[to be confirmed: …]" are the only markup; nothing in the
// text can become an element, attribute or link (no dangerouslySetInnerHTML anywhere in the Phase 2 components).
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RichText } from "./rich-text";

const HOSTILE = [
  "<script>alert(1)</script>",
  '<img src=x onerror="alert(1)">',
  "[click](javascript:alert(1))",
  "<a href=\"javascript:alert(1)\">x</a>",
  "**<b onmouseover=alert(1)>bold</b>**",
  "[to be confirmed: <svg onload=alert(1)>]",
  "&lt;script&gt; &#x3C;img&#x3E;",
  "https://evil.example/phish",
];

describe("RichText escapes everything", () => {
  it.each(HOSTILE.flatMap((t) => [[t, true] as const, [t, false] as const]))("%j (markup %s)", (text, markup) => {
    const html = renderToStaticMarkup(<RichText text={text} markup={markup} />);
    // Every real tag (text "<" is escaped as &lt;) is a span / strong / mark with at most a class attribute.
    const tags = html.match(/<[a-z][^>]*>/gi) ?? [];
    for (const tag of tags) expect(tag).toMatch(/^<(span|strong|mark)( class="[^"<>]*")?>$/);
    // The hostile text survives only as escaped text.
    expect(html).not.toContain(text.includes("<") ? text : "\u0000");
  });
  it("bold and placeholders still work", () => {
    const html = renderToStaticMarkup(<RichText text={"**Repudiate** [to be confirmed: date]"} markup />);
    expect(html).toContain("<strong>");
    expect(html).toContain("<mark");
  });
});
