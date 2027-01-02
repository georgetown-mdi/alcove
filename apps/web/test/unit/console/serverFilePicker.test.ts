import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ServerFilePicker } from "@console/ServerFilePicker";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";

import type { CsvDelimiterResolution } from "@components/csvDelimiterChoice";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

/**
 * A render harness for a component whose subject is its effects. The unit project
 * runs on `node` with no DOM to mount in, and which file the picker re-profiles on a
 * delimiter change is decided in an effect and reported by fetching rather than by
 * anything painted. So the hooks are slot-backed substitutes that honour the
 * dependency arrays -- the re-profile guard reads a ref and the fetchers are
 * memoized by the delimiter -- and each render returns the element tree unrendered.
 *
 * Hoisted because the `react` mock factory below is lifted above the file's
 * declarations.
 */
const reactHarness = vi.hoisted(() => {
  interface Slot {
    value: unknown;
    deps?: ReadonlyArray<unknown>;
  }
  const slots: Array<Slot> = [];
  const queued: Array<() => unknown> = [];
  let cursor = 0;

  const depsChanged = (
    previous: ReadonlyArray<unknown> | undefined,
    next: ReadonlyArray<unknown> | undefined,
  ): boolean =>
    previous === undefined ||
    next === undefined ||
    previous.length !== next.length ||
    previous.some((value, index) => !Object.is(value, next[index]));

  const slotAt = (): Slot | undefined => slots[cursor];
  const keep = (slot: Slot): Slot => {
    slots[cursor] = slot;
    cursor += 1;
    return slot;
  };

  const memoized = (produce: () => unknown, deps?: ReadonlyArray<unknown>) => {
    const existing = slotAt();
    if (existing !== undefined && !depsChanged(existing.deps, deps)) {
      existing.deps = deps;
      return keep(existing).value;
    }
    return keep({ value: produce(), deps }).value;
  };

  const queueEffect = (
    effect: () => unknown,
    deps?: ReadonlyArray<unknown>,
  ) => {
    const existing = slotAt();
    if (existing === undefined || depsChanged(existing.deps, deps))
      queued.push(effect);
    keep({ value: undefined, deps });
  };

  return {
    hooks: {
      useState: (initial: unknown) => {
        const existing = slotAt();
        const slot =
          existing ??
          ({
            value:
              typeof initial === "function"
                ? (initial as () => unknown)()
                : initial,
          } satisfies Slot);
        keep(slot);
        return [
          slot.value,
          (next: unknown) => {
            slot.value =
              typeof next === "function"
                ? (next as (previous: unknown) => unknown)(slot.value)
                : next;
          },
        ];
      },
      useRef: (initial: unknown) => {
        const existing = slotAt();
        const slot =
          existing ?? ({ value: { current: initial } } satisfies Slot);
        keep(slot);
        return slot.value;
      },
      useMemo: (factory: () => unknown, deps?: ReadonlyArray<unknown>) =>
        memoized(factory, deps),
      useCallback: (callback: unknown, deps?: ReadonlyArray<unknown>) =>
        memoized(() => callback, deps),
      useEffect: queueEffect,
      useLayoutEffect: queueEffect,
    },
    reset() {
      slots.length = 0;
      queued.length = 0;
      cursor = 0;
    },
    render<T>(component: () => T): T {
      cursor = 0;
      const tree = component();
      for (const effect of queued.splice(0)) effect();
      return tree;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, ...reactHarness.hooks };
});

const LISTING = {
  configured: true,
  readable: true,
  files: [
    { name: "a.csv", sizeBytes: 64, modifiedAt: 1_700_000_000_000 },
    { name: "b.csv", sizeBytes: 128, modifiedAt: 1_700_000_000_000 },
  ],
};

// The mounted files are tab-separated, so a read by the comma the picker starts on
// yields the whole header as one column and a read by the tab yields the columns
// the run would see. That difference is what makes a stale read visible.
const COMMA_COLUMNS = ["ssn\tlast_name"];
const TAB_COLUMNS = ["ssn", "last_name"];

const COMMA = resolveCsvDelimiter({ option: ",", other: "" });
const TAB = resolveCsvDelimiter({ option: "\t", other: "" });
// What the control resolves to while the operator is part-way through typing one
// of their own: no delimiter at all, so nothing is profiled by it.
const REFUSED = resolveCsvDelimiter({ option: "other", other: "" });

const UNREADABLE = "unreadable.csv";

const profileRequests: Array<{ name: string; delimiter: string | null }> = [];

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function profileWire(name: string, columns: Array<string>) {
  return {
    name,
    sizeBytes: 64,
    modifiedAt: 1_700_000_000_000,
    rowCount: 3,
    columns,
    sanitizedColumnPositions: [],
    dateInputFormats: [],
    columnSamples: columns.map((column) => ({ column, values: ["value"] })),
  };
}

/** Let the listing and profile fetches settle: each resolution runs through the
 * client's bounded body read before it reaches the picker's state. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 3; turn += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The first prop of `name` in the element tree, searched depth-first -- the way a
 * stage's own handler is reached without a renderer. */
function findProp<T>(node: unknown, name: string): T | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findProp<T>(child, name);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof node !== "object" || node === null) return undefined;
  const props = (node as { props?: Record<string, unknown> }).props;
  if (props === undefined) return undefined;
  if (name in props && props[name] !== undefined) return props[name] as T;
  return findProp<T>(props.children, name);
}

/** The props of the first element in the tree that `matches`. */
function findElement(
  node: unknown,
  matches: (props: Record<string, unknown>) => boolean,
): Record<string, unknown> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, matches);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof node !== "object" || node === null) return undefined;
  const props = (node as { props?: Record<string, unknown> }).props;
  if (props === undefined) return undefined;
  return matches(props) ? props : findElement(props.children, matches);
}

/** Press the button under a chosen file's details. */
function pressChooseAnother(tree: unknown): void {
  const button = findElement(
    tree,
    ({ children }) => children === "Choose another file",
  );
  (button?.onClick as (() => void) | undefined)?.();
}

/** The screen around the picker: it holds the file the picker commits and drops it
 * when the picker says so. `onInvalidate` and `onReading` are stable, so a
 * render does not change the picker's effects. */
function mountPicker(delimiter: CsvDelimiterResolution) {
  const screen = {
    committed: undefined as ProfiledJobInput | undefined,
    delimiter,
    onUse: vi.fn((profile: ProfiledJobInput) => {
      screen.committed = profile;
    }),
    onInvalidate: vi.fn((_failed: boolean) => {
      screen.committed = undefined;
    }),
    onReading: vi.fn(),
  };
  const render = (): unknown =>
    reactHarness.render(() => ServerFilePicker({ ...screen }));
  const settled = async (): Promise<unknown> => {
    render();
    await settle();
    return render();
  };
  return {
    screen,
    render,
    settled,
    press: (name: string, ...given: Array<string>) =>
      findProp<(...values: Array<string>) => void>(render(), name)?.(...given),
  };
}

/** The columns in the file details on screen. */
function shownColumns(tree: unknown): Array<string> | undefined {
  return findProp<Partial<ProfiledJobInput>>(tree, "profile")?.columns;
}

beforeEach(() => {
  reactHarness.reset();
  profileRequests.length = 0;
  vi.stubGlobal("fetch", (input: string) => {
    const url = new URL(input, "http://localhost");
    if (url.pathname === "/api/jobs/inputs")
      return Promise.resolve(jsonResponse(LISTING));
    if (url.pathname === "/api/jobs/inputs/profile") {
      const name = url.searchParams.get("name") ?? "";
      const delimiter = url.searchParams.get("delimiter");
      profileRequests.push({ name, delimiter });
      if (name === UNREADABLE)
        return Promise.resolve(new Response("{}", { status: 500 }));
      return Promise.resolve(
        jsonResponse(
          profileWire(name, delimiter === "\t" ? TAB_COLUMNS : COMMA_COLUMNS),
        ),
      );
    }
    throw new Error(`unexpected request to ${url.pathname}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("selecting a file commits it", () => {
  test("its columns are held and shown once it has been read", async () => {
    const { screen, press, settled } = mountPicker(TAB);
    await settled();
    press("onSelect", "b.csv");
    expect(screen.onUse).not.toHaveBeenCalled();
    const tree = await settled();
    expect(screen.committed?.name).toBe("b.csv");
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
    expect(shownColumns(tree)).toEqual(TAB_COLUMNS);
  });

  test("another file replaces it, which stays held until the other is read", async () => {
    const { screen, press, render, settled } = mountPicker(TAB);
    await settled();
    press("onSelect", "a.csv");
    await settled();
    pressChooseAnother(render());
    press("onSelect", "b.csv");
    render();
    expect(screen.committed?.name).toBe("a.csv");
    expect(screen.onReading).toHaveBeenLastCalledWith(true);
    await settled();
    expect(screen.committed?.name).toBe("b.csv");
    expect(screen.onReading).toHaveBeenLastCalledWith(false);
    expect(screen.onInvalidate).not.toHaveBeenCalled();
  });

  test("a file that cannot be read drops the one held before it", async () => {
    const { screen, press, render, settled } = mountPicker(TAB);
    await settled();
    press("onSelect", "a.csv");
    await settled();
    pressChooseAnother(render());
    press("onSelect", UNREADABLE);
    await settled();
    expect(screen.onInvalidate.mock.calls).toEqual([[true]]);
    expect(screen.committed).toBeUndefined();
  });

  test("a cancelled read commits nothing and leaves the file held before it", async () => {
    const { screen, press, render, settled } = mountPicker(TAB);
    await settled();
    press("onSelect", "a.csv");
    await settled();
    pressChooseAnother(render());
    press("onSelect", "b.csv");
    press("onCancel");
    await settled();
    expect(screen.onUse).toHaveBeenCalledTimes(1);
    expect(screen.committed?.name).toBe("a.csv");
    expect(screen.onInvalidate).not.toHaveBeenCalled();
  });
});

describe("a separator change reads the file again", () => {
  test("a file still being read is committed by the new separator alone", async () => {
    const { screen, press, settled } = mountPicker(COMMA);
    await settled();
    press("onSelect", "b.csv");
    screen.delimiter = TAB;
    await settled();
    expect(profileRequests.at(-1)).toEqual({ name: "b.csv", delimiter: "\t" });
    expect(screen.onUse).toHaveBeenCalledTimes(1);
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
  });

  test("the committed file is dropped, read, and committed again", async () => {
    const { screen, press, render, settled } = mountPicker(COMMA);
    await settled();
    press("onSelect", "a.csv");
    await settled();
    expect(screen.committed?.columns).toEqual(COMMA_COLUMNS);

    // The committed columns are this party's linkage terms, and the run reads
    // the file by the new choice, so the commit cannot outlive the separator
    // that made it.
    screen.delimiter = TAB;
    render();
    expect(screen.onInvalidate.mock.calls).toEqual([[false]]);
    expect(screen.committed).toBeUndefined();
    await settled();
    expect(profileRequests.at(-1)).toEqual({ name: "a.csv", delimiter: "\t" });
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
  });

  test("so is a committed file while the listing is showing", async () => {
    const { screen, press, render, settled } = mountPicker(COMMA);
    await settled();
    press("onSelect", "a.csv");
    await settled();
    pressChooseAnother(render());
    screen.delimiter = TAB;
    const tree = await settled();
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
    expect(shownColumns(tree)).toEqual(TAB_COLUMNS);
  });

  test("nothing is read or dropped with no file selected", async () => {
    const { screen, settled } = mountPicker(COMMA);
    await settled();
    screen.delimiter = TAB;
    await settled();
    expect(profileRequests).toEqual([]);
    expect(screen.onInvalidate).not.toHaveBeenCalled();
  });

  test("a refused separator reads and drops nothing until it is corrected", async () => {
    const { screen, press, settled } = mountPicker(COMMA);
    await settled();
    press("onSelect", "a.csv");
    await settled();

    // Half a typed separator is refused on the way to the one the operator
    // means: the parent's own gate is closed on the refusal meanwhile.
    screen.delimiter = REFUSED;
    await settled();
    expect(profileRequests).toHaveLength(1);
    expect(screen.onInvalidate).not.toHaveBeenCalled();

    screen.delimiter = TAB;
    await settled();
    expect(screen.onInvalidate).toHaveBeenCalledTimes(1);
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
  });

  test("a read that ends while the separator is refused commits nothing", async () => {
    const { screen, press, settled } = mountPicker(COMMA);
    await settled();
    press("onSelect", "b.csv");
    screen.delimiter = REFUSED;
    await settled();
    expect(screen.onUse).not.toHaveBeenCalled();

    screen.delimiter = TAB;
    await settled();
    expect(screen.onUse).toHaveBeenCalledTimes(1);
    expect(screen.committed?.columns).toEqual(TAB_COLUMNS);
  });
});
