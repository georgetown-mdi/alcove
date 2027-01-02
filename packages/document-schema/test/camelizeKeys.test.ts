import { expect, test } from "vitest";

import {
  camelizeKey,
  camelizeKeys,
  KeyFoldCollisionError,
  OPAQUE_VALUE_KEYS,
  ROOT_OPAQUE_VALUE_KEYS,
  snakeizeKey,
  snakeizeKeyForDisplay,
  snakeizeKeys,
  NestingDepthExceededError,
  MAX_NESTING_DEPTH,
  NodeCountExceededError,
  MAX_NODE_COUNT,
} from "../src/camelizeKeys.ts";

// snakeize a camelCase key the way the production walker's inverse transform
// does, so each opaque key can be exercised in its snake_case spelling on input.
// Test-only; not imported from production (camelToSnake is private) so this
// test does not re-couple to the very helper it is guarding.
function toSnake(s: string): string {
  return s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

// A probe subtree whose two marker keys move in opposite directions:
// `snake_marker` changes under camelize but is fixed under snakeize;
// `camelMarker` changes under snakeize but is fixed under camelize. The
// surviving marker shows which direction skipped the subtree -- `snake_marker`
// surviving means camelize skipped it, `camelMarker` surviving means snakeize
// did. `id` is fixed under both, so it labels the subtree across the transform.
function probeSubtree(id: string): Record<string, unknown> {
  return { id, snake_marker: 1, camelMarker: 2 };
}

/** Collect every object holding a string `id`, keyed by that id, from a walked
 *  output -- so a subtree can be located after the transform regardless of depth. */
function indexById(
  value: unknown,
  out: Map<string, Record<string, unknown>>,
): void {
  if (Array.isArray(value)) {
    value.forEach((v) => indexById(v, out));
    return;
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.id === "string") out.set(obj.id, obj);
    Object.values(obj).forEach((v) => indexById(v, out));
  }
}

// --- The structural invariant ------------------------------------------------

test("camelize and snakeize skip the identical set of opaque subtrees", () => {
  // Build the probe straight from OPAQUE_VALUE_KEYS, so a second opaque key is
  // covered automatically. Each opaque key appears in both spellings (canonical
  // camelCase and its snake_case form) and at two depths; a non-opaque control
  // key holds an otherwise-identical subtree that must NOT be skipped.
  const expectedSkipped = new Set<string>();
  const probe: Record<string, unknown> = {
    control_key: probeSubtree("control"),
    outer_block: {},
  };
  const outer = probe.outer_block as Record<string, unknown>;
  for (const camelKey of OPAQUE_VALUE_KEYS) {
    const camelId = `opaque-camel:${camelKey}`;
    const snakeId = `opaque-snake:${camelKey}`;
    expectedSkipped.add(camelId).add(snakeId);
    // camelCase spelling at the top level
    probe[camelKey] = probeSubtree(camelId);
    // snake_case spelling nested under a (non-opaque) block
    outer[toSnake(camelKey)] = probeSubtree(snakeId);
  }

  const camelIndex = new Map<string, Record<string, unknown>>();
  indexById(camelizeKeys(probe), camelIndex);
  const snakeIndex = new Map<string, Record<string, unknown>>();
  indexById(snakeizeKeys(probe), snakeIndex);

  const camelSkipped = [...camelIndex]
    .filter(([, o]) => "snake_marker" in o)
    .map(([id]) => id)
    .sort();
  const snakeSkipped = [...snakeIndex]
    .filter(([, o]) => "camelMarker" in o)
    .map(([id]) => id)
    .sort();

  // Both directions skip exactly the same subtrees...
  expect(camelSkipped).toEqual(snakeSkipped);
  // ...and that set is exactly the opaque-keyed subtrees, not the control.
  expect(camelSkipped).toEqual([...expectedSkipped].sort());
  expect(camelSkipped).not.toContain("control");
});

test("a root-only opaque key is held at the root and folds anywhere deeper", () => {
  for (const key of ROOT_OPAQUE_VALUE_KEYS) {
    const held = { myNote: 1, inner_key: { URL: 2 } };
    expect(camelizeKeys({ [key]: held })).toEqual({ [key]: held });
    expect(snakeizeKeys({ [key]: held })).toEqual({ [key]: held });
    expect(camelizeKeys({ outer_block: { [key]: { inner_key: 1 } } })).toEqual({
      outerBlock: { [key]: { innerKey: 1 } },
    });
    expect(snakeizeKeys({ outerBlock: { [key]: { innerKey: 1 } } })).toEqual({
      outer_block: { [key]: { inner_key: 1 } },
    });
  }
});

// --- Nesting-depth guard -----------------------------------------------------
// camelizeKeys runs BEFORE Zod on partner-controlled input (parseLinkageTerms),
// and recurses once per nesting level, so a deeply-nested untrusted payload --
// trivially within the invitation and frame caps -- would overflow the call
// stack with a RangeError before any validation. The shared walker bounds the
// depth so it fails as a clean, bounded rejection instead. snakeizeKeys shares
// the walker and so the guard, though its input is operator-produced.

// Build a chain of nested objects whose deepest value (an empty object) sits at
// depth `depth` -- the index transformKeysDeep sees, with the root at depth 0 --
// so the guard boundary can be asserted exactly.
function nestedToDepth(depth: number): unknown {
  let v: unknown = {};
  for (let i = 0; i < depth; i++) v = { nested_key: v };
  return v;
}

test("an ordinary nested payload is camelized at depth as before", () => {
  expect(camelizeKeys({ outer_key: { inner_key: { leaf_key: 1 } } })).toEqual({
    outerKey: { innerKey: { leafKey: 1 } },
  });
});

test("the depth guard fires at exactly MAX_NESTING_DEPTH", () => {
  // The deepest allowed value sits at depth MAX_NESTING_DEPTH - 1; one level
  // deeper (depth MAX_NESTING_DEPTH) is rejected. Pinning the exact boundary --
  // not just MAX +/- a margin -- keeps the guard from drifting by one. Both
  // depths are far below the native stack overflow, so the accepted case proves
  // the guard draws the line, not the stack. The bound is itself far above any
  // real config (the deepest schema path is under a dozen levels).
  expect(() =>
    camelizeKeys(nestedToDepth(MAX_NESTING_DEPTH - 1)),
  ).not.toThrow();
  expect(() => camelizeKeys(nestedToDepth(MAX_NESTING_DEPTH))).toThrow(
    NestingDepthExceededError,
  );
});

test("a pathologically-deep payload fails cleanly, not with a RangeError", () => {
  // 5000 levels of nesting is deep enough to overflow camelizeKeys's native
  // recursion absent a guard. The guard rejects it first, with the bounded
  // UsageError, so the native stack overflow is never reached.
  let err: unknown;
  try {
    camelizeKeys(nestedToDepth(5000));
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(NestingDepthExceededError);
  expect(err).not.toBeInstanceOf(RangeError);
});

test("snakeizeKeys shares the depth guard", () => {
  // The walker is shared, so the write direction is bounded too -- harmless, its
  // input is the operator's typed ExchangeSpec and never this deep.
  expect(() => snakeizeKeys(nestedToDepth(5000))).toThrow(
    NestingDepthExceededError,
  );
});

// --- Round-trip and verbatim behavior ----------------------------------------

test("snakeizeKeys is the inverse of camelizeKeys for schema keys", () => {
  const onDisk = {
    linkage_terms: {
      linkage_fields: [{ name: "first_name", semantic_type: "name" }],
      legal_agreement: { expiration_date: "2030-01-01" },
    },
  };
  // snake -> camel -> snake reproduces the original snake form byte-for-byte.
  expect(snakeizeKeys(camelizeKeys(onDisk))).toEqual(onDisk);
});

// The scalar half of the write direction: the schema-error render names one key
// through this function. Validation runs on the camelized shape, so an issue
// path holds the camelCase name while the operator reads the snake_case
// document. The deep writer is the same function, so a name it produces matches
// how Alcove's own writer spells the document's keys.
test("snakeizeKey names a key exactly as the deep writer spells it", () => {
  const onDisk = {
    linkage_fields: [{ affixes_allowed: true }],
    legal_agreement: { expiration_date: "2030-01-01" },
  };
  const camelized = camelizeKeys(onDisk) as {
    linkageFields: Array<Record<string, unknown>>;
    legalAgreement: Record<string, unknown>;
  };
  for (const key of [
    ...Object.keys(camelized),
    ...Object.keys(camelized.linkageFields[0]),
    ...Object.keys(camelized.legalAgreement),
  ]) {
    const written = Object.keys(
      snakeizeKeys({ [key]: null }) as Record<string, unknown>,
    )[0];
    expect(snakeizeKey(key)).toBe(written);
  }
  expect(snakeizeKey("affixesAllowed")).toBe("affixes_allowed");
  // A key with no camel hump, and an array index rendered as a path segment,
  // are left exactly as they arrived.
  expect(snakeizeKey("params")).toBe("params");
  expect(snakeizeKey("0")).toBe("0");
});

// Not a real key. The body holds `_`, `-`, and both cases, which a key case
// rewrite changes.
const PEM_MAPPING_KEY =
  "-----BEGIN PRIVATE KEY----- zq7x_Wv9k-Jm3t_Pq8r_yd5h_Kk2z -----END PRIVATE KEY-----";

test("a key is named in snake_case unless it holds private key material", () => {
  expect(snakeizeKeyForDisplay("maxWait")).toBe("max_wait");
  expect(snakeizeKeyForDisplay(PEM_MAPPING_KEY)).toBe("[redacted private key]");
});

test("a key holding a colon is named up to it", () => {
  expect(snakeizeKeyForDisplay("passWord:held_Value")).toBe("pass_word:");
});

test("only keys are rewritten; string values are left verbatim, both directions", () => {
  // The walker applies its transform to object keys only, never to values: a
  // value that happens to look like the other casing (e.g. the `firstName` in a
  // `name: firstName` label) must survive unchanged. Asserted in both directions
  // so neither path can start transforming values undetected.
  expect(camelizeKeys({ some_key: "first_name" })).toEqual({
    someKey: "first_name",
  });
  expect(snakeizeKeys({ someKey: "firstName" })).toEqual({
    some_key: "firstName",
  });
});

test("snakeizeKeys skips an opaque subtree even given raw snake_case keys", () => {
  // Opacity is decided on the canonicalized key, not the raw one, so a
  // snake_case `provider_options` key routed DIRECTLY through snakeizeKeys --
  // not the typed camelCase ExchangeSpec saveConfig feeds -- is still skipped.
  // Non-opaque camelCase siblings are snakeized as usual, proving the walker is
  // active rather than short-circuited.
  const snakeized = snakeizeKeys({
    provider_options: { ready_timeout: 5000, keepAlive: true },
    someCamelKey: { innerCamel: 1 },
  }) as Record<string, Record<string, unknown>>;
  expect(snakeized.provider_options).toEqual({
    ready_timeout: 5000,
    keepAlive: true,
  });
  expect(snakeized.some_camel_key).toEqual({ inner_camel: 1 });
});

test("an opaque map is verbatim all the way down (nested objects, arrays), both directions", () => {
  // The walker skips an opaque value by not recursing into it AT ALL, so
  // opacity holds at every depth -- a nested object and an array of objects
  // with case-bearing keys survive byte-for-byte through both directions. This
  // pins the "opaque all the way down" behavior against a future
  // partial-recursion change. The probe holds both a snake_case key and a
  // camelCase key at depth, so a regression in either direction is caught.
  const opaque = {
    ready_timeout: 5000,
    algorithms: { server_host_key: ["ssh-ed25519"], readyDeep: true },
    forward_list: [{ src_port: 1 }, { dstHost: "h" }],
  };
  const camelized = camelizeKeys({ provider_options: opaque }) as {
    providerOptions: typeof opaque;
  };
  expect(camelized.providerOptions).toEqual(opaque);
  const snakeized = snakeizeKeys({ providerOptions: opaque }) as {
    provider_options: typeof opaque;
  };
  expect(snakeized.provider_options).toEqual(opaque);
});

// --- Width-bounded keys ------------------------------------------------------
// A caller (parseLinkageTerms, for transform.params) names keys whose object
// value is left verbatim once its key count exceeds a given bound, so a
// pathological-count partner record is not rewritten key by key before the
// schema's own count bound rejects it. The bound is keyed by the canonical
// camelCase key name, like the opaque-value skip; a within-bound value is
// recursed into and camelized as normal.

test("a width-bounded key's over-count value is left verbatim", () => {
  const value = { a_b: 1, c_d: 2, e_f: 3 };
  // 3 keys exceeds the bound of 2: the value is handed back with its snake_case
  // keys intact -- the schema, not the pre-pass, rejects it.
  expect(camelizeKeys({ params: value }, new Map([["params", 2]]))).toEqual({
    params: value,
  });
});

test("a width-bounded key's at-bound value is camelized as normal", () => {
  // 2 keys is not OVER the bound of 2, so the value is walked and rewritten.
  expect(
    camelizeKeys(
      { params: { input_format: "x", out_fmt: "y" } },
      new Map([["params", 2]]),
    ),
  ).toEqual({ params: { inputFormat: "x", outFmt: "y" } });
});

test("the width bound applies only to the named key", () => {
  // A non-named key's over-bound value is camelized as usual -- the bound is
  // keyed by name, so it leaves every other map untouched.
  expect(
    camelizeKeys(
      { other_key: { a_b: 1, c_d: 2, e_f: 3 } },
      new Map([["params", 2]]),
    ),
  ).toEqual({ otherKey: { aB: 1, cD: 2, eF: 3 } });
});

test("without the option a wide value is camelized regardless of count", () => {
  expect(camelizeKeys({ params: { a_b: 1, c_d: 2, e_f: 3 } })).toEqual({
    params: { aB: 1, cD: 2, eF: 3 },
  });
});

test("the width bound does not skip a non-object value", () => {
  // Only an object value can be left verbatim; an array or scalar under a
  // width-bounded key is walked normally (an array recurses, a scalar is a leaf).
  expect(
    camelizeKeys(
      { params: [{ a_b: 1 }], other: "no_change" },
      new Map([["params", 0]]),
    ),
  ).toEqual({ params: [{ aB: 1 }], other: "no_change" });
});

// --- Node-count (width) budget -----------------------------------------------
// camelizeKeys runs BEFORE Zod on partner-controlled input; the snake->camel
// rewrite is O(total nodes), so a wide payload within the frame and
// decode-layer caps could otherwise burn multiple seconds before validation
// rejects it. A single node budget across the walk -- the width analogue of the
// depth bound -- rejects it cleanly first. A "node" is one array element or one
// object member.

// A flat array of `n` scalars is exactly `n` nodes and rewrites no keys, so it is
// the cheapest way to land the budget on an exact boundary.
function flatArray(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}
// A snake_case object of `n` keys -- a single wide object (path a).
function wideObject(n: number): Record<string, number> {
  const o: Record<string, number> = {};
  for (let i = 0; i < n; i++) o[`some_snake_key_${i}`] = i;
  return o;
}

test("the node-count guard fires at exactly MAX_NODE_COUNT", () => {
  // MAX_NODE_COUNT nodes are accepted; one more is rejected. Pinning the exact
  // boundary -- not just MAX +/- a margin -- keeps the guard from drifting by one,
  // mirroring the depth-guard boundary test. Far below the multi-second burn, so
  // the accepted case proves the guard draws the line, not the cost.
  expect(() => camelizeKeys(flatArray(MAX_NODE_COUNT))).not.toThrow();
  expect(() => camelizeKeys(flatArray(MAX_NODE_COUNT + 1))).toThrow(
    NodeCountExceededError,
  );
});

test("a payload at the budget boundary camelizes unchanged", () => {
  // An at-budget array round-trips to an equal value; the budget rejects only
  // what is over it, never a payload it admits.
  const atBudget = flatArray(MAX_NODE_COUNT);
  expect(camelizeKeys(atBudget)).toEqual(atBudget);
});

test("path (a): a wide object under an unknown key is rejected by the budget", () => {
  // The motivating case: a multi-million-key object placed under an UNKNOWN
  // top-level key the non-strict schema later strips. The budget must reject it
  // rather than let it be fully camelized and then silently dropped. The object
  // is refused before Object.entries materializes it, so this is a clean bounded
  // rejection, never a RangeError.
  let err: unknown;
  try {
    camelizeKeys({ unknown_top: wideObject(MAX_NODE_COUNT) });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(NodeCountExceededError);
  expect(err).not.toBeInstanceOf(RangeError);
});

test("path (b): an array of objects over the budget is rejected by the budget", () => {
  // The count-gated partner arrays (linkageFields, elements, ...) incur an O(n)
  // camelize walk before their boundedArray count refine can fire; the budget
  // rejects an over-size one first. Each 3-key object is 4 nodes (the element
  // plus its three members), so 65537 of them clears MAX_NODE_COUNT.
  const arr = Array.from({ length: 65537 }, () => ({ a_b: 1, c_d: 2, e_f: 3 }));
  expect(() => camelizeKeys(arr)).toThrow(NodeCountExceededError);
});

test("snakeizeKeys shares the node-count guard", () => {
  // The walker is shared, so the write direction is bounded too -- harmless, its
  // input is the operator's typed ExchangeSpec and never this wide.
  expect(() => snakeizeKeys(flatArray(MAX_NODE_COUNT + 1))).toThrow(
    NodeCountExceededError,
  );
});

// A subtree left unfolded keeps its keys and counts like any other, so a value
// cannot pass the budget by sitting under a key the fold leaves alone.
const PARAMS_BOUND = new Map([["params", 2]]);

// Each document holds `nodes` nodes in total: the members around the array, and
// the array's own elements.
const unfoldedDocuments: Array<[string, (nodes: number) => unknown]> = [
  [
    "provider_options",
    (nodes) => ({ step: { provider_options: [flatArray(nodes - 3)] } }),
  ],
  ["about at the root", (nodes) => ({ about: { a_b: flatArray(nodes - 2) } })],
  [
    "an over-wide params object",
    (nodes) => ({ params: { a_b: flatArray(nodes - 4), c_d: 2, e_f: 3 } }),
  ],
];

test.each(unfoldedDocuments)(
  "the node-count guard counts the values under %s, to the exact boundary",
  (_name, documentOf) => {
    expect(() =>
      camelizeKeys(documentOf(MAX_NODE_COUNT), PARAMS_BOUND),
    ).not.toThrow();
    expect(() =>
      camelizeKeys(documentOf(MAX_NODE_COUNT + 1), PARAMS_BOUND),
    ).toThrow(NodeCountExceededError);
  },
);

test("the values left unfolded and the rewritten ones share one budget", () => {
  const half = MAX_NODE_COUNT / 2;
  const documentOf = (trailing: number) => ({
    provider_options: flatArray(half),
    other_key: flatArray(trailing),
  });
  expect(() => camelizeKeys(documentOf(half - 2))).not.toThrow();
  expect(() => camelizeKeys(documentOf(half - 1))).toThrow(
    NodeCountExceededError,
  );
});

test("an over-wide params object alone past the budget is refused", () => {
  const params = wideObject(MAX_NODE_COUNT + 1000);
  expect(() => camelizeKeys({ params }, PARAMS_BOUND)).toThrow(
    NodeCountExceededError,
  );
});

test("the count of an unfolded subtree stops at the limit", () => {
  let reads = 0;
  const counted = new Proxy(wideObject(MAX_NODE_COUNT * 2), {
    get(target, key, receiver) {
      reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  expect(() => camelizeKeys({ provider_options: counted })).toThrow(
    NodeCountExceededError,
  );
  expect(reads).toBeLessThanOrEqual(MAX_NODE_COUNT);
});

test("an unfolded subtree of any depth is counted without overflowing the stack", () => {
  const provider_options = nestedToDepth(200_000);
  const folded = camelizeKeys({ provider_options }) as {
    providerOptions: unknown;
  };
  expect(folded.providerOptions).toBe(provider_options);
  expect(() =>
    camelizeKeys({ provider_options: nestedToDepth(MAX_NODE_COUNT) }),
  ).toThrow(NodeCountExceededError);
});

test("snakeizeKeys counts the values it leaves unfolded", () => {
  expect(() =>
    snakeizeKeys({ providerOptions: flatArray(MAX_NODE_COUNT) }),
  ).toThrow(NodeCountExceededError);
});

// --- Key-fold collisions -----------------------------------------------------
// Two keys of one object that fold to one name would leave one of them out of
// the camelized document, and which one decides the agreed-terms hash.

test("two keys of one object that fold to one name are refused, naming both", () => {
  let err: unknown;
  try {
    camelizeKeys({ outer_block: [{ my_param: 1, other: 2, myParam: 3 }] });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(KeyFoldCollisionError);
  const collision = err as KeyFoldCollisionError;
  expect(collision.keys).toEqual(["my_param", "myParam"]);
  expect(collision.foldedKey).toBe("myParam");
  expect(collision.path).toEqual(["outerBlock", 0]);
  expect(collision.message).toBe(
    'keys "my_param" and "myParam" are read as the same key, "myParam", ' +
      "at outerBlock.0",
  );
});

test("a collision at the root names no path", () => {
  expect(() => camelizeKeys({ a_b: 1, aB: 2 })).toThrow(
    /^keys "a_b" and "aB" are read as the same key, "aB"$/,
  );
});

test("a collision names a block, and each key, up to its colon", () => {
  expect(() =>
    camelizeKeys({ "password:held_Value": { "a_b:held": 1, "aB:held": 2 } }),
  ).toThrow(
    /^keys "a_b:" and "aB:" are read as the same key, "aB:", at password:$/,
  );
});

test("a deep path of long keys leaves the reason within the display budget", () => {
  let doc: Record<string, unknown> = { a_b: 1, aB: 2 };
  const path: string[] = [];
  for (let level = 0; level < 10; level++) {
    const key = `${level}`.padEnd(300, "x");
    doc = { [key]: doc };
    path.unshift(key);
  }
  let err: unknown;
  try {
    camelizeKeys(doc);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(KeyFoldCollisionError);
  expect((err as KeyFoldCollisionError).path).toEqual(path);
  const shown = (err as Error).message.slice(0, 1024);
  expect(shown).toContain('"a_b"');
  expect(shown).toContain('"aB"');
  expect(shown).toContain("are read as the same key");
  expect(shown).toMatch(/, at 9x+\S* \.\.\. 0x+\S*$/);
});

test("keys that fold to different names are not a collision", () => {
  expect(camelizeKeys({ input__format: 1, input_format: 2 })).toEqual({
    input_Format: 1,
    inputFormat: 2,
  });
});

test("an opaque key written in both spellings is a collision", () => {
  expect(() =>
    camelizeKeys({ provider_options: {}, providerOptions: {} }),
  ).toThrow(KeyFoldCollisionError);
});

test("the collision message fits a partner-chosen key to the display budget", () => {
  const long = `k_${"x".repeat(10_000)}`;
  let err: unknown;
  try {
    camelizeKeys({ [long]: 1, [camelizeKey(long)]: 2 });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(KeyFoldCollisionError);
  expect((err as Error).message.length).toBeLessThan(1000);
});
