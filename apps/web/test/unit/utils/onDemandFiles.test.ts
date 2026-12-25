import { describe, expect, test } from "vitest";

import {
  ON_DEMAND_FILES_META_NAME,
  onDemandFilePaths,
  onDemandFilesMetaContent,
} from "@utils/onDemandFiles";

/** A document whose head holds only the `<meta>` `content` is in. */
function documentListing(content: string | undefined) {
  return {
    querySelector: (selector: string) =>
      selector === `meta[name="${ON_DEMAND_FILES_META_NAME}"]` &&
      content !== undefined
        ? { getAttribute: () => content }
        : null,
  } as unknown as Document;
}

describe("the on-demand files a document lists", () => {
  test("are read back as the paths the build serves them at", () => {
    const content = onDemandFilesMetaContent([
      "assets/engine-AAAA1111.js",
      "assets/psi.worker-BBBB2222.js",
    ]);

    expect(onDemandFilePaths(documentListing(content))).toEqual([
      "/assets/engine-AAAA1111.js",
      "/assets/psi.worker-BBBB2222.js",
    ]);
  });

  test.each([undefined, ""])("are none where it lists %j", (content) => {
    expect(onDemandFilePaths(documentListing(content))).toEqual([]);
  });
});
