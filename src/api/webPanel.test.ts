import { describe, expect, test } from "bun:test";
import en from "../../locales/en.json";
import { panelFiles, renderPage } from "./webPanel.ts";

describe("renderPage", () => {
  test("no string can close the strings block or add markup", () => {
    const html = renderPage("en", { PANEL_X: "</script><script>alert(1)</script>" });
    expect(html).not.toContain("</script><script>alert(1)");
    expect(html).toContain('"PANEL_X":"\\u003c/script>\\u003cscript>alert(1)\\u003c/script>"');
  });

  test("keeps a string's dollar signs as written", () => {
    expect(renderPage("en", { PANEL_X: "costs $& or $1" })).toContain('"PANEL_X":"costs $& or $1"');
  });

  test("by default holds every PANEL_ string of the locale, with its placeholders for the page to fill", () => {
    const block = /id="panel-strings">(.*?)<\/script>/s.exec(renderPage("en"))?.[1] ?? "{}";
    const strings = JSON.parse(block) as Record<string, string>;
    expect(Object.keys(strings).sort()).toEqual(Object.keys(en).filter((key) => key.startsWith("PANEL_")).sort());
    expect(strings.PANEL_LISTENERS).toBe("{0} listening");
  });
});

describe("panelFiles", () => {
  test("are the page, its stylesheet and its script", () => {
    expect([...panelFiles("en").keys()]).toEqual(["/", "/panel.css", "/panel.js"]);
  });
});
