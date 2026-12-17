import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MobileNav } from "../src/components/mobile-nav";
import { apiLinks } from "../src/components/rates-api-content";

describe("MobileNav", () => {
  test("renders mobile navigation links without Explore", () => {
    const html = renderToStaticMarkup(createElement(MobileNav));

    expect(html).toContain('aria-label="Mobile navigation"');
    expect(html).toContain('href="/analysis"');
    expect(html).toContain("Analysis");
    expect(html).toContain(`href="${apiLinks.docs}"`);
    expect(html).toContain("Docs");
    expect(html).toContain(`href="${apiLinks.source}"`);
    expect(html).toContain("GitHub");
    expect(html).toContain('href="/#quickstart"');
    expect(html).toContain("Try the API");

    expect(html).not.toContain("Explore");
    expect(html).not.toContain("/#explorer");
  });
});
