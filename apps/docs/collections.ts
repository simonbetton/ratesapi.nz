import { execFileSync } from "node:child_process";

import { pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";

export const docs = defineDocs({
  dir: "content/docs",
  docs: {
    // Load every page up front, so the page data (body, toc and Markdown)
    // is available without awaiting it.
    async: false,
    schema: pageSchema.extend({
      // A title for search results and social cards. The visible H1 stays
      // `title`. The root layout adds " | Rates API", so do not add it here.
      // The docs app has no zod dependency, so reuse the string schema of
      // `title`.
      seoTitle: pageSchema.shape.title.optional(),
    }),
    // Adds the Markdown of each page for llms-full.txt. The heading IDs
    // ("## Title [#id]") are only useful on the site.
    postprocess: {
      includeProcessedMarkdown: { headingIds: false },
    },
    // The date of the last commit that changed a page, from the Git history
    // at build time. The sitemap, the JSON-LD and the "Last updated" line use
    // it. A shallow clone does not have the full history, so it gives no date
    // instead of an incorrect date. Without Git, a page has no date. The
    // `true` type gives pages an optional date, which also holds when it is off.
    lastModified: hasFullGitHistory() as true,
  },
});

function hasFullGitHistory(): boolean {
  try {
    return (
      execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() === "false"
    );
  } catch {
    // Git is not available, for example in a source archive.
    return false;
  }
}
