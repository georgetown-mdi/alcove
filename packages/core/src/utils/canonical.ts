import canonicalize from "canonicalize";
import { z } from "zod";

import { UsageError } from "@alcove/errors/errors";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { loneSurrogateIndex } from "@alcove/untrusted-text/wellFormedString";

// Canonical encoding for receipt and record artifacts (RFC 8785, JSON
// Canonicalization Scheme): the same logical object must serialize to a
// byte-identical string on both parties and in any independent third-party
// implementation, so hashes and signatures over the bytes verify across
// implementations. Normative spec, reproducible without reading this source:
// docs/spec/CANONICAL_ENCODING.md. This module is the project's single
// canonicalization primitive; a value another party re-encodes to check a hash
// or signature may not use ad hoc `JSON.stringify` or key-sorting instead.
//
// RFC 8785 itself is delegated to the `canonicalize` package (the scheme
// author's reference implementation). What this module adds is a strict
// pre-validation pass that REJECTS, rather than silently coerces, every value
// outside the safe reproducible domain (see {@link assertCanonical}), and the
// chunked writer, which writes the structure itself and only each primitive
// through `canonicalize` (see {@link writeCanonicalBytes}).

/**
 * The value domain {@link canonicalString} accepts: JSON primitives plus
 * arrays and plain objects, recursively. `undefined`, `bigint`, symbols,
 * functions, and non-plain objects (Date, Map, TypedArray, class instances,
 * ...) are rejected at runtime; binary data must be base64url-encoded to a
 * string first. A string must be well-formed UTF-16 (see
 * {@link loneSurrogateIndex}, @alcove/untrusted-text/wellFormedString). Documented as a
 * type for reference only -- the encode functions accept `unknown` and
 * enforce the domain at runtime, which is the actual contract a
 * reimplementation must match.
 * @internal
 */
export type CanonicalValue =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalValue[]
  | CanonicalArraySource
  | { readonly [key: string]: CanonicalValue };

/**
 * An array whose elements are made one at a time while
 * {@link writeCanonicalBytes} encodes it, so a long array held in another form
 * is never held as JS values all at once. It encodes exactly as the plain
 * array of its elements does. Each element is validated as it is made, and
 * `element` must return the same value every time it is called with an index.
 * {@link canonicalString} and {@link canonicalBytes} refuse it.
 */
export class CanonicalArraySource {
  readonly length: number;
  readonly element: (index: number) => unknown;

  constructor(length: number, element: (index: number) => unknown) {
    this.length = length;
    this.element = element;
  }
}

/**
 * Thrown when a value cannot be canonically encoded because it falls outside
 * the reproducible domain (see {@link assertCanonical}). The message names
 * the offending value's JSON path (e.g. `$.linkageKeys[0].elements[1]`), or
 * the root `$` for an error the boundary guard in {@link canonicalString}
 * converts (a circular reference overflowing the traversal, or a throwing
 * Proxy trap) -- the precise location is not recoverable there, but the
 * original error is preserved on `.cause`.
 *
 * Extends {@link UsageError}: a value outside the canonical domain is a
 * configuration/data problem, so any call site that lets it propagate to the
 * CLI exits 64 (EX_USAGE), not 69 (EX_UNAVAILABLE) -- even for a future
 * caller that, unlike `validateCompatibility`, does not wrap
 * `canonicalString` in its own try/catch.
 */
export class CanonicalEncodingError extends UsageError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "CanonicalEncodingError";
    // UsageError's constructor takes only a message, so set cause directly
    // rather than forwarding super options.
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

function fail(reason: string, path: string, cause?: unknown): never {
  throw new CanonicalEncodingError(
    // The pointer is built from the encoded object's own keys, partner-chosen
    // on a partner-supplied document, and it stands ahead of the reason (see
    // redactPrivateKeyMaterial).
    `canonical encoding failed at ${redactPrivateKeyMaterial(path)}: ${reason}`,
    // Only pass options when there is a cause, so the common origin rejections
    // (which have none) do not allocate an options object per call.
    cause === undefined ? undefined : { cause },
  );
}

function assertWellFormedString(
  value: string,
  path: string,
  subject: "string" | "object key",
): void {
  const index = loneSurrogateIndex(value);
  if (index >= 0)
    fail(
      `${subject} holds an unpaired UTF-16 surrogate at code unit ` +
        `${String(index)}; a lone surrogate has no UTF-8 encoding`,
      path,
    );
}

function isPlainObject(value: object): boolean {
  // Reject Date, Map, Set, RegExp, TypedArray, and class instances: only object
  // literals (Object.prototype) and null-prototype maps (Object.create(null),
  // which canonicalize's Object.keys handles) are in the domain. A non-plain
  // object would otherwise be coerced by canonicalize via toJSON or its keys.
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

/**
 * The own property `key` of `value` as a data property's value. An accessor is
 * refused: the validator and `canonicalize` each read the property, so a getter
 * could return an in-domain value to one and anything to the other.
 */
function dataPropertyValue(value: object, key: string, path: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor !== undefined && !("value" in descriptor))
    fail("accessor property; canonical values hold data properties only", path);
  return descriptor?.value;
}

/**
 * Reject a value that has a callable `toJSON`. `canonicalize` checks
 * `typeof object.toJSON === "function"` before it inspects `Array.isArray` or
 * enumerates keys, so it would serialize `toJSON()`'s return instead of the
 * array or object actually passed -- a silent coercion, undetectable by an
 * element/property walk (the method may be non-enumerable, and on an array is
 * never an indexed element). The pre-validator mirrors that precedence. An
 * own `toJSON` accessor is refused without running its getter.
 */
function assertNoToJson(value: object, path: string): void {
  const toJson = Object.hasOwn(value, "toJSON")
    ? dataPropertyValue(value, "toJSON", `${path}.toJSON`)
    : (value as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function")
    fail(
      "value defines a toJSON method, which would replace it during encoding; " +
        "convert it to plain data first",
      path,
    );
}

/**
 * Refuse an array's own string key other than an element index or `length`
 * (`arr.foo`): canonicalize serializes only elements [0, length), so it would
 * be dropped without a trace.
 *
 * Reads the key list from its end. An array lists its element indices first,
 * ascending, then its other string keys in creation order (ECMA-262
 * OrdinaryOwnPropertyKeys), so every named key follows the last index and the
 * scan stops there. The list is Object.getOwnPropertyNames, which holds
 * non-enumerable keys too; when the engine throws a RangeError because the
 * array has too many keys to list, it is Object.keys instead. So an array the
 * engine cannot enumerate in full is checked against its enumerable string
 * keys, and a non-enumerable named property on such an array is not detected.
 */
function assertOnlyElementKeys(value: readonly unknown[], path: string): void {
  let keys: string[];
  try {
    keys = Object.getOwnPropertyNames(value);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    keys = Object.keys(value);
  }
  let named: string | undefined;
  for (let at = keys.length - 1; at >= 0; at--) {
    const key = keys[at];
    if (key === "length") continue;
    const index = Number(key);
    if (
      Number.isInteger(index) &&
      index >= 0 &&
      index < value.length &&
      String(index) === key
    )
      break;
    named = key;
  }
  if (named !== undefined)
    fail(`non-index array property (${JSON.stringify(named)})`, path);
}

/**
 * Recursively assert that `value` is within the canonical domain, throwing a
 * {@link CanonicalEncodingError} otherwise. Runs before delegating to
 * `canonicalize` so the cases `JSON.stringify`/`canonicalize` would silently
 * coerce -- dropped `undefined`/symbol properties, `undefined`/symbol array
 * elements turned to `null`, `Date` rendered via `toJSON` -- are rejected
 * instead, and so an implementation-unportable number is caught.
 *
 * Number rule: must be finite, and an integer must be a safe integer (|n| <=
 * 2^53 - 1) -- string-encode a wider one, since it may not round-trip
 * identically across implementations. A hashed or signed receipt/record
 * numeric field is additionally held to {@link safeIntegerSchema}.
 *
 * Absent vs null: an absent field is a key that is not present; `null` is a
 * distinct, permitted value. A property explicitly set to `undefined` is
 * rejected -- callers omit the key instead.
 *
 * A {@link CanonicalArraySource} passes where `sources` is true, its elements
 * left to be validated as the encoder makes them, and is refused otherwise.
 */
function assertCanonical(value: unknown, path: string, sources: boolean): void {
  switch (typeof value) {
    case "string":
      assertWellFormedString(value, path, "string");
      return;
    case "boolean":
      return;
    case "number":
      if (!Number.isFinite(value))
        fail(`non-finite number (${String(value)})`, path);
      if (Number.isInteger(value) && !Number.isSafeInteger(value))
        fail(
          `integer ${String(value)} exceeds the safe range (|n| <= 2^53 - 1); ` +
            "string-encode it",
          path,
        );
      return;
    case "object": {
      if (value === null) return;
      if (value instanceof CanonicalArraySource) {
        if (!sources)
          fail(
            "an array source encodes only in chunks (writeCanonicalBytes)",
            path,
          );
        return;
      }
      if (Array.isArray(value)) {
        if (Object.getPrototypeOf(value) !== Array.prototype)
          fail(
            `unsupported array type (${value.constructor?.name || "unknown"}); ` +
              "canonical arrays are plain arrays",
            path,
          );
        assertNoToJson(value, path);
        assertOnlyElementKeys(value, path);
        if (Object.getOwnPropertySymbols(value).length > 0)
          fail("symbol-keyed array property", path);
        // Index loop, not forEach/for-of: both skip sparse holes (`[1,,3]`),
        // which canonicalize writes as `null`. A hole is a missing element, so
        // reject it as an explicit `undefined` element is.
        for (let index = 0; index < value.length; index++) {
          const elementPath = `${path}[${index}]`;
          if (!Object.hasOwn(value, index))
            fail(
              "sparse array hole; use null for an explicit gap",
              elementPath,
            );
          assertCanonical(
            dataPropertyValue(value, String(index), elementPath),
            elementPath,
            sources,
          );
        }
        return;
      }
      if (!isPlainObject(value))
        fail(
          // `|| "unknown"`, not `?? "unknown"`: an anonymous constructor has
          // name === "" (falsy but not nullish), which `??` would not replace.
          `unsupported object type (${value.constructor?.name || "unknown"}); ` +
            "binary data must be base64url-encoded to a string first",
          path,
        );
      assertNoToJson(value, path);
      // Symbol-keyed properties are dropped by canonicalize (JSON.stringify
      // never emits them), so reject them rather than canonicalize a different
      // object than the caller passed. Object.entries below covers only string
      // keys, which is the canonical domain.
      const symbols = Object.getOwnPropertySymbols(value);
      if (symbols.length > 0)
        fail(
          `symbol-keyed property (${symbols[0].toString()}); ` +
            "canonical objects use string keys only",
          path,
        );
      // Every own string key, so a non-enumerable one -- which canonicalize's
      // Object.keys would drop -- is refused, and a key explicitly set to
      // `undefined` reaches the recursive call's refusal rather than being
      // dropped. Identifier-like keys extend the path with dot notation; any
      // other key uses bracket notation, e.g. `$["a.b"]` rather than `$.a.b`.
      for (const key of Object.getOwnPropertyNames(value)) {
        const childPath = /^[A-Za-z_$][\w$]*$/.test(key)
          ? `${path}.${key}`
          : `${path}[${JSON.stringify(key)}]`;
        assertWellFormedString(key, childPath, "object key");
        if (!Object.prototype.propertyIsEnumerable.call(value, key))
          fail("non-enumerable property", childPath);
        assertCanonical(
          dataPropertyValue(value, key, childPath),
          childPath,
          sources,
        );
      }
      return;
    }
    default:
      // undefined, bigint, symbol, function
      fail(`unsupported value of type ${typeof value}`, path);
  }
}

/**
 * Install `String.prototype.isWellFormed` where the engine lacks it (it is
 * ES2024: Chrome before 111, Safari before 16.4, Firefox before 119).
 * `canonicalize` calls it on every string it serializes, so without it every
 * encoding fails. Checked on each call rather than once at load, so a test that
 * removes the method reaches this path.
 */
function installIsWellFormedIfAbsent(): void {
  const prototype = String.prototype as { isWellFormed?: unknown };
  if (typeof prototype.isWellFormed === "function") return;
  Object.defineProperty(String.prototype, "isWellFormed", {
    value: function isWellFormed(this: string): boolean {
      return loneSurrogateIndex(String(this)) === -1;
    },
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/**
 * Encode `value` to its canonical string form per RFC 8785 (JCS), restricted to
 * the reproducible value domain (see {@link CanonicalValue} and
 * {@link assertCanonical}). The same logical object yields a byte-identical
 * string regardless of input key order or platform.
 *
 * @throws {CanonicalEncodingError} if `value` contains anything outside the
 *   canonical domain.
 */
export function canonicalString(value: unknown): string {
  return underEncodingContract(() => {
    assertCanonicalForEncoding(value);
    return canonicalizeValidated(value);
  });
}

/**
 * Validate `value` and prepare the engine for encoding it. Every encoder in
 * this module calls it before its first `canonicalize` call: the safety of the
 * output rests entirely on assertCanonical catching every value canonicalize
 * would coerce. canonicalize substitutes or drops out-of-domain values -- a
 * function-valued member is omitted, an array hole is written as `null`, a Date
 * is written through its toJSON -- so the pre-validator, not canonicalize,
 * holds the domain.
 */
function assertCanonicalForEncoding(value: unknown, sources = false): void {
  assertCanonical(value, "$", sources);
  installIsWellFormedIfAbsent();
}

/** `canonicalize(value)` for a value {@link assertCanonicalForEncoding} accepted. */
function canonicalizeValidated(value: unknown): string {
  const encoded = canonicalize(value);
  // canonicalize returns undefined for any top-level value that
  // JSON.stringify drops entirely -- undefined, a function, or a symbol.
  // assertCanonical already rejected all of those, so this only guards the
  // declared return type.
  if (encoded === undefined) fail("value is not canonicalizable", "$");
  return encoded;
}

/** Run `encode`, holding every error it throws to {@link CanonicalEncodingError}. */
function underEncodingContract<T>(encode: () => T): T {
  try {
    return encode();
  } catch (err) {
    // Boundary guard upholding the module's contract that every rejection is
    // a CanonicalEncodingError. Domain rejections hold their precise JSON
    // path, so re-throw them unchanged. Anything else (a circular reference
    // that overflows assertCanonical's recursion, a throwing Proxy trap) is
    // converted to a root-pathed CanonicalEncodingError with the original
    // preserved on `.cause`.
    if (err instanceof CanonicalEncodingError) throw err;
    fail(
      `unexpected error during traversal (${
        err instanceof Error ? err.message : String(err)
      })`,
      "$",
      err,
    );
  }
}

// Local TextEncoder so this module depends only on a platform API rather
// than on crypto.ts. UTF-8 with no BOM is the canonical byte encoding (see
// the spec).
const enc = new TextEncoder();

/**
 * Encode `value` to its canonical UTF-8 byte string per RFC 8785 (JCS). This is
 * the form that is hashed and signed for receipts; see {@link canonicalString}.
 *
 * @throws {CanonicalEncodingError} if `value` contains anything outside the
 *   canonical domain.
 * @internal
 */
export function canonicalBytes(value: unknown): Uint8Array<ArrayBuffer> {
  return enc.encode(canonicalString(value));
}

/** The UTF-16 length at which {@link writeCanonicalBytes} writes its buffered text. */
const CHUNK_CODE_UNITS = 1 << 16;

/**
 * Pass `write` the bytes {@link canonicalBytes} returns for `value`, as
 * consecutive chunks whose concatenation is exactly those bytes, so an encoding
 * longer than the engine's longest string can still be hashed. The encoder
 * writes every array's and object's brackets, commas, colons and sorted keys
 * itself and takes each primitive's encoding from `canonicalize`, so a chunk
 * ends only between two whole tokens, never inside a character. A chunk is
 * about 64 Ki UTF-16 code units of text, longer when one primitive's encoding
 * is, and the last may be shorter.
 *
 * `value` is validated in full before the first write, but for the elements
 * of a {@link CanonicalArraySource}, each validated as it is made, and the
 * whole encoding runs within this call, so `value` cannot change between its
 * validation and its encoding except through `write` itself. An error `write`
 * throws reaches the caller unchanged.
 *
 * @throws {CanonicalEncodingError} if `value` contains anything outside the
 *   canonical domain.
 */
export function writeCanonicalBytes(
  value: unknown,
  write: (chunk: Uint8Array<ArrayBuffer>) => void,
): void {
  underEncodingContract(() => assertCanonicalForEncoding(value, true));
  const texts = canonicalTexts(value);
  for (;;) {
    const step = underEncodingContract(() => texts.next());
    if (step.done === true) return;
    write(enc.encode(step.value));
  }
}

interface TextBuffer {
  text: string;
}

function* canonicalTexts(value: unknown): Generator<string, void, undefined> {
  const buffer: TextBuffer = { text: "" };
  yield* appendCanonical(value, buffer);
  if (buffer.text.length > 0) yield buffer.text;
}

/**
 * Append the canonical text of `node` to `buffer`, yielding the buffered text
 * whenever it reaches `CHUNK_CODE_UNITS` after a whole element or member.
 * A primitive is appended in place rather than through a nested generator, so
 * a row of cells costs one generator, not one per cell.
 *
 * Recurses once per nesting level, so a very deeply nested value exhausts the
 * call stack here though the one-shot encoder, which keeps its own stack, encodes it.
 */
function* appendCanonical(
  node: unknown,
  buffer: TextBuffer,
): Generator<string, void, undefined> {
  if (node === null || typeof node !== "object") {
    buffer.text += canonicalizeValidated(node);
    return;
  }
  if (node instanceof CanonicalArraySource) {
    yield* appendArraySource(node, buffer);
    return;
  }
  const elements = Array.isArray(node) ? (node as readonly unknown[]) : null;
  const members = node as Readonly<Record<string, unknown>>;
  // RFC 8785 orders members by their names' UTF-16 code units, which is the
  // default order of Array.prototype.sort.
  const keys = elements === null ? Object.keys(members).sort() : null;
  const count = elements?.length ?? keys?.length ?? 0;
  buffer.text += elements === null ? "{" : "[";
  for (let at = 0; at < count; at++) {
    if (at > 0) buffer.text += ",";
    let child: unknown;
    if (keys === null) child = elements?.[at];
    else {
      const key = keys[at];
      buffer.text += `${canonicalizeValidated(key)}:`;
      child = members[key];
    }
    if (child !== null && typeof child === "object")
      yield* appendCanonical(child, buffer);
    else buffer.text += canonicalizeValidated(child);
    if (buffer.text.length >= CHUNK_CODE_UNITS) {
      yield buffer.text;
      buffer.text = "";
    }
  }
  buffer.text += elements === null ? "}" : "]";
}

// The canonical text of `source`, as appendCanonical writes the plain array of
// its elements, each element validated as it is made.
function* appendArraySource(
  source: CanonicalArraySource,
  buffer: TextBuffer,
): Generator<string, void, undefined> {
  buffer.text += "[";
  for (let at = 0; at < source.length; at++) {
    if (at > 0) buffer.text += ",";
    const child = source.element(at);
    assertCanonical(child, `array source[${String(at)}]`, false);
    if (child !== null && typeof child === "object")
      yield* appendCanonical(child, buffer);
    else buffer.text += canonicalizeValidated(child);
    if (buffer.text.length >= CHUNK_CODE_UNITS) {
      yield buffer.text;
      buffer.text = "";
    }
  }
  buffer.text += "]";
}

/**
 * Zod schema for a numeric field that is hashed, committed, or signed: a
 * finite safe integer (|n| <= 2^53 - 1). Receipt and record fields that hold
 * counts or sizes MUST validate with this (or be string-encoded) so the
 * canonical number format is unambiguous across implementations.
 *
 * `-0` is accepted (it is a safe integer) but canonical-encodes to `0` (see
 * the worked examples in docs/spec/CANONICAL_ENCODING.md); do not rely on a
 * sign on zero surviving encoding. See also {@link canonicalString}.
 */
export const safeIntegerSchema: z.ZodType<number> = z
  .number()
  // Reject non-finite values first so Infinity/-Infinity report "must be a
  // finite number" rather than the misleading "safe integer" message. (NaN is
  // rejected by z.number() itself.) Number.isSafeInteger then implies integer.
  .refine((n) => Number.isFinite(n), { message: "must be a finite number" })
  .refine((n) => Number.isSafeInteger(n), {
    message: "must be a safe integer (|n| <= 2^53 - 1)",
  });
