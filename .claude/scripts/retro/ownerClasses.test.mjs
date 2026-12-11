import { describe, expect, it } from "vitest";

import { sortRuling } from "./ownerClasses.mjs";

const sort = (prev, text) => sortRuling({ prev, text });

describe("sortRuling", () => {
  it("does not read an article as the recommended option", () => {
    expect(sort("I recommend a narrower route: option B", "B")).toBe(
      "took-option",
    );
    expect(sort("I'd go with a quick fix. Recommendation: B", "B")).toBe(
      "took-option",
    );
  });

  it("does not read a numbered list line as a pick", () => {
    expect(sort("Recommendation: 2", "1. Do the thing")).toBe("unsorted");
  });

  it("reports a pick that differs from the recommendation", () => {
    expect(sort("Recommendation: B", "Option A")).toBe("differed-option");
    expect(sort("Recommendation: 2", "Option 1, because of cost.")).toBe(
      "differed-option",
    );
  });

  it("does not read a question that starts with an option as a pick", () => {
    expect(sort("Recommendation: B", "Option A is better design?")).toBe(
      "unsorted",
    );
  });

  it("takes a pick that starts with the option", () => {
    expect(sort("My recommendation is option 2.", "Option 2.")).toBe(
      "took-option",
    );
    expect(sort("Recommendation: B", "B. Then file it.")).toBe("took-option");
  });

  it("takes the recommendation over the options the text lists", () => {
    expect(
      sort("Option A: keep it. Option B: drop it. Recommendation: B", "B"),
    ).toBe("took-option");
  });

  it("leaves a text that lists several options and recommends none unsorted", () => {
    expect(sort("Option A: keep it. Option B: drop it.", "B")).toBe("unsorted");
  });
});
