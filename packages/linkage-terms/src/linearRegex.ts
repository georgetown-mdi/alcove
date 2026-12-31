import { Matcher, RE2JS } from "re2js";

// Linear-time regex engine for every partner-supplied transform pattern: the
// four `tier: "regex"` factories (replace_regex, extract_regex, filter_regex,
// split_on) and the regex `parse_date` builds from its format. Replaces
// `RegExp` on these paths because the pattern is unauthenticated and runs per
// row on the single JS thread, where a catastrophic-backtracking pattern
// would hang it; re2js (RE2 semantics: linear time, no backtracking) closes
// that class rather than screening for it. Pure JS, so the CLI and the
// browser run the identical engine build, which PSI's byte-identical keys
// require. The dialect is pinned in docs/spec/TRANSFORM_REGEX_DIALECT.md ("Transform
// regular-expression dialect") and rejected at terms validation
// (transformRegexDialect.ts) before any per-row run; there is no
// fallback to `RegExp`, which would reopen the ReDoS hole.

/**
 * Upper bound on distinct compiled patterns held in {@link compileCache}. This
 * cache dedupes identical pattern sources across distinct steps arrays and
 * across exchanges in a long-lived process; it does not guard a per-row
 * recompile, which the key-building path already avoids on its own. On
 * overflow the oldest entry is evicted. The count bounds in
 * linkageTermsSchema.ts keep a single terms set well under this, so a
 * legitimate exchange never evicts mid-build.
 */
const COMPILE_CACHE_MAX = 1024;

/**
 * Upper bound on one partner-supplied pattern's {@link patternWeightedSize}, a
 * count, so the verdict is the same on every machine; the compile cache holds
 * no pattern over it. See
 * docs/spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect.
 */
export const MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE = 1000;

/**
 * Memoized compiled patterns, keyed by the exact pattern source. Insertion-
 * ordered (a plain `Map`), so the oldest entry is `keys().next().value`. A
 * pattern that fails to compile is not cached (the `RE2JS.compile` throw
 * propagates), so the cache holds only valid handles, and a pattern over
 * {@link MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE} is compiled for its caller and
 * dropped, so a refused pattern's program is not retained.
 */
const compileCache = new Map<string, RE2JS>();

// The one definition of a pattern's weighted size, shared by the cap
// (patternWeightedSize) and the search charge multiplier.
function compiledWeightedSize(re: RE2JS): number {
  return re.programSize() * (1 + re.groupCount());
}

// The weight of a one-character pattern, 3 on this build. A first pass under
// weight w is charged w minus this per code unit, on top of the step's own read
// of 1 unit per code unit, so it costs w - 2 per code unit in all.
const ONE_CHARACTER_PATTERN_WEIGHT = compiledWeightedSize(RE2JS.compile("a"));

function compileCached(pattern: string): RE2JS {
  const cached = compileCache.get(pattern);
  if (cached !== undefined) return cached;
  // Throws (RE2JSSyntaxException / RE2JSCompileException) on a pattern outside
  // the dialect; the caller decides whether that is a fail-closed reject
  // ({@link patternConformsToDialect}) or a propagated runtime error, mirroring
  // `new RegExp`'s throw for a factory built from an unvalidated pattern.
  const compiled = RE2JS.compile(pattern);
  if (compiledWeightedSize(compiled) > MAX_TRANSFORM_PATTERN_WEIGHTED_SIZE)
    return compiled;
  if (compileCache.size >= COMPILE_CACHE_MAX) {
    const oldest = compileCache.keys().next().value;
    if (oldest !== undefined) compileCache.delete(oldest);
  }
  compileCache.set(pattern, compiled);
  return compiled;
}

/**
 * What one regex operation may spend searching a value, and where it reports
 * what it spent.
 *
 * A search's cost grows with the code units it reads times the pattern's
 * weighted size ({@link patternWeightedSize}). A find-all operation
 * ({@link CompiledLinearRegex.replaceAll}, {@link CompiledLinearRegex.split})
 * runs one search per match, each from where the last match ended, and a
 * pattern whose preferred alternative can stay live to the end of the value
 * scans the rest of it on every search, so its cost grows with the square of
 * the value length. A first pass over the value under weight w is charged
 * w - 3 per code unit (3 being a one-character pattern's weight), which with
 * the step's own read of 1 unit per code unit makes w - 2 per code unit in
 * all; every rescan is charged w per code unit it spans. A replacement also
 * counts the text it copies out of the value against `remaining`, since a
 * `` $` `` or `$'` reference copies a prefix or suffix for every match; those
 * copies are charged only where they cross, as a returned replacement's output
 * is charged by its caller. The operation stops at the read or copy that would
 * take the charge past `remaining`.
 */
export interface ScanBudget {
  /** The units the operation may spend before it crosses. */
  readonly remaining: number;
  /**
   * Record `units` spent. Throws where the total crosses the budget: an
   * operation that read past `remaining` never returns a result.
   */
  charge(units: number): void;
}

// Thrown at the read that takes a scan past its allowance, and caught by
// underScanBudget, which turns it into the budget's own crossing.
class ScanAllowanceExhausted extends Error {}

// The value as the engine reads it. A UTF-16 search reads it through
// `charCodeAt` and, for a literal prefix or a required literal, `indexOf`;
// `substring` only copies out a match, a group, or the text between matches. A
// search spans from the lowest code unit it read to the highest, and the spans
// add up across searches, so a rescan of text an earlier search already read
// counts again while the engine's own re-reads within one search do not.
class SpanCountingValue {
  readonly length: number;
  /** Where the last search matched the empty string, or -1. */
  emptyMatchAt = -1;
  private spanned = 0;
  private copied = 0;
  private readonly value: string;
  private readonly weightedSize: number;
  private readonly countsCopies: boolean;
  private readonly allowance: number;
  private low = 0;
  private high = -1;

  constructor(
    value: string,
    weightedSize: number,
    countsCopies: boolean,
    allowance: number,
  ) {
    this.value = value;
    this.length = value.length;
    this.weightedSize = weightedSize;
    this.countsCopies = countsCopies;
    this.allowance = allowance;
  }

  searchCharged(): number {
    const firstPass = Math.min(this.spanned, this.length);
    return (
      (this.spanned - firstPass) * this.weightedSize +
      firstPass * Math.max(0, this.weightedSize - ONE_CHARACTER_PATTERN_WEIGHT)
    );
  }

  // The searches' charge and, where the operation counts it, what was copied
  // out of the value.
  charged(): number {
    return this.searchCharged() + this.copied;
  }

  startSearch(): void {
    this.low = 0;
    this.high = -1;
  }

  charCodeAt(index: number): number {
    this.cover(index, index);
    return this.value.charCodeAt(index);
  }

  indexOf(search: string, from: number): number {
    const start = Math.min(Math.max(from, 0), this.length);
    const found = this.value.indexOf(search, start);
    const end = found < 0 ? this.length : found + search.length;
    if (end > start) this.cover(start, end - 1);
    return found;
  }

  substring(start: number, end?: number): string {
    const copy = this.value.substring(start, end);
    if (this.countsCopies) {
      this.copied += copy.length;
      this.stopPastAllowance();
    }
    return copy;
  }

  private cover(first: number, last: number): void {
    if (this.high < this.low) {
      this.low = first;
      this.high = last;
      this.spanned += last - first + 1;
    } else {
      if (first < this.low) {
        this.spanned += this.low - first;
        this.low = first;
      }
      if (last > this.high) {
        this.spanned += last - this.high;
        this.high = last;
      }
    }
    this.stopPastAllowance();
  }

  private stopPastAllowance(): void {
    if (this.charged() > this.allowance) throw new ScanAllowanceExhausted();
  }
}

// A matcher that copies text out of the counted value.
class CountedMatcher extends Matcher {
  private readonly counted: SpanCountingValue;

  constructor(re: CountedRegex, value: string, counted: SpanCountingValue) {
    super(re, value);
    this.counted = counted;
  }

  override substring(start: number, end: number): string {
    return this.counted.substring(start, end);
  }
}

// `re` as an operation under a budget runs it. re2js searches nothing but a
// plain string, so the value goes in as one and every search is pointed at the
// counted value on its way to the engine. It shares the compiled program and
// the engine's caches with `re`, which stays as it was. The charges the tests
// and linear-regex-golden.jsonl hold fail on a release that reads another way.
class CountedRegex extends RE2JS {
  private counted: SpanCountingValue | undefined;

  constructor(re: RE2JS) {
    super(re.pattern(), re.flags());
    const re2 = re.re2();
    // A copy, not Object.create(re2): V8 slows every search of an object that is
    // another's prototype.
    const countedRe2 = Object.assign(
      Object.create(Object.getPrototypeOf(re2) as object) as typeof re2,
      re2,
    );
    countedRe2.executeEngine = (input, pos, anchor, ncap, lbState, pfState) => {
      const counted = this.countedValue();
      input.charSequence = counted;
      // After an empty match the matcher steps over one character, which it
      // reads from the plain string, to where this search starts.
      if (counted.emptyMatchAt >= 0 && pos > counted.emptyMatchAt) {
        counted.startSearch();
        input.step(counted.emptyMatchAt);
      }
      counted.startSearch();
      // The charge decides which rows both parties accept, and it is calibrated
      // on a search that looks for the pattern's required literals itself, not
      // one that reuses where an earlier search found them.
      pfState?.reset();
      const match = re2.executeEngine(
        input,
        pos,
        anchor,
        ncap,
        lbState,
        pfState,
      );
      counted.emptyMatchAt =
        match !== null && match[0] === match[1] ? (match[0] ?? -1) : -1;
      return match;
    };
    // Likewise calibrated on a search for a match's groups that may read past
    // the match's end, where re2js stops at it.
    countedRe2.submatches = (
      input,
      start,
      _end,
      contextEnd,
      anchor,
      ngroup,
      lbState,
    ) =>
      countedRe2.matchMachineInput(
        input,
        start,
        contextEnd,
        anchor,
        ngroup,
        lbState,
        countedRe2.createPrefilterState(),
      )[1];
    this.re2Input = countedRe2;
  }

  /** Run `operation` with every read and copy of `counted`'s value counted. */
  count<T>(counted: SpanCountingValue, operation: () => T): T {
    this.counted = counted;
    try {
      return operation();
    } finally {
      this.counted = undefined;
    }
  }

  override matcher(value: string): Matcher {
    return new CountedMatcher(this, value, this.countedValue());
  }

  private countedValue(): SpanCountingValue {
    if (this.counted === undefined)
      throw new Error("a counted regex ran outside a counted operation");
    return this.counted;
  }
}

// Run one regex operation over `value` under `budget`, charging what its
// searches span, as ScanBudget states. A crossing stops the engine at the read
// or copy past the allowance and is raised by the budget's own charge, so the
// caller sees the budget's crossing and never a partial result. A copy charged
// on the way is the operation's output, which the caller charges once it
// returns, so on a return only the searches are charged here.
function underScanBudget<T>(
  re: CountedRegex,
  value: string,
  weightedSize: number,
  budget: ScanBudget,
  countsCopies: boolean,
  operation: (re: RE2JS) => T,
): T {
  const counted = new SpanCountingValue(
    value,
    weightedSize,
    countsCopies,
    budget.remaining,
  );
  let result: T;
  try {
    result = re.count(counted, () => operation(re));
  } catch (err) {
    if (!(err instanceof ScanAllowanceExhausted)) throw err;
    budget.charge(counted.charged());
    throw new Error(
      "a regex search read past its allowance but its budget did not refuse it",
    );
  }
  budget.charge(counted.searchCharged());
  return result;
}

// re2js releases disagree on these replacement sequences, so each is doubled to
// its `$$` form before the engine sees it, which keeps it literal on every
// release: `$0` (as in `$01`), and a `$<name>` that does not name a group, the
// name running to the first `>` or space. The output is the one
// docs/spec/TRANSFORM_REGEX_DIALECT.md (Transform regular-expression dialect) requires.
const UNSTABLE_REPLACEMENT_SEQUENCE = /\$(?:\$|0|<([^> ]*)(>?))/g;

function literalizeUnstableSequences(
  replacement: string,
  namedGroups: Record<string, number>,
): string {
  return replacement.replace(
    UNSTABLE_REPLACEMENT_SEQUENCE,
    (sequence, name: string | undefined, close: string | undefined) =>
      sequence === "$$" ||
      (close === ">" && name !== undefined && Object.hasOwn(namedGroups, name))
        ? sequence
        : sequence.split("$").join("$$"),
  );
}

/**
 * A compiled transform pattern, exposing exactly the operations the
 * standardization factories need, each matching the `RegExp` operation it
 * replaced for every in-dialect pattern (enforced by the cross-engine
 * equivalence tests). The equivalence covers the PATTERN dialect only;
 * {@link CompiledLinearRegex.replaceAll}'s replacement string resolves under
 * the protocol's rules, which diverge -- see there. Compile once via
 * {@link compileLinearRegex}; call per row.
 */
export interface CompiledLinearRegex {
  /**
   * Replace every match with `replacement`. The `$n`/`$nn`, `$<name>`, `$&`,
   * `` $` ``, `$'`, and `$$` sequences have their usual meanings; an
   * unrecognized sequence is emitted literally. This differs from
   * `String.prototype.replace` on two cases: a leading-zero reference (`$01`)
   * and an unknown `$<name>` are emitted literally here, where JavaScript
   * resolves the first to group 1 and substitutes empty for the second.
   * Normative in docs/spec/TRANSFORM_REGEX_DIALECT.md (Transform regular-expression
   * dialect), applied here rather than left to the engine release; the cases
   * are checks in packages/standardization/test/linearRegex.test.ts. With a `budget`, the search
   * is charged to it ({@link ScanBudget}).
   */
  replaceAll(input: string, replacement: string, budget?: ScanBudget): string;
  /**
   * The first capture group of the first match, or the whole match when the
   * pattern has no group, or `null` on no match or an empty result. Mirrors
   * `(m[1] ?? m[0]) || null` for `m = input.match(new RegExp(pattern))`.
   * With a `budget`, the search is charged to it ({@link ScanBudget}).
   */
  extractFirst(input: string, budget?: ScanBudget): string | null;
  /**
   * Whether the pattern matches anywhere in `input` (unanchored). Mirrors
   * `new RegExp(pattern).test(input)`. With a `budget`, the search is charged
   * to it ({@link ScanBudget}).
   */
  test(input: string, budget?: ScanBudget): boolean;
  /**
   * Whether the pattern matches the ENTIRE `input` (anchored at both ends), as
   * RE2JS `Matcher.matches`. Unlike {@link test} (an unanchored find), a
   * zero-width or leading-substring match does not satisfy it. Mirrors
   * `new RegExp(`^(?:${pattern})$`).test(input)` for an in-dialect pattern.
   * Used where the pattern's own `^`/`$` anchors could be defeated by an
   * alternation breakout (see `withinAllowedCharacters`).
   */
  matches(input: string): boolean;
  /**
   * Split `input` around matches of the pattern. Uses RE2 split semantics:
   * unlike `String.prototype.split`, capture groups in the pattern are NOT
   * emitted as output elements (see the dialect spec). Trailing empty strings
   * are retained (limit < 0), so a caller filtering empties gets the same
   * non-empty parts as `input.split(new RegExp(pattern))` would. With a
   * `budget`, the search is charged to it ({@link ScanBudget}).
   */
  split(input: string, budget?: ScanBudget): string[];
  /**
   * The capture groups of the first match as `[group0, group1, ...]` (index 0
   * is the whole match; an unmatched optional group is `null`), or `null` on
   * no match. Used by `parse_date`, whose source anchors with `^...$`, so the
   * first match is the whole-string match. Mirrors reading `m[i]` off
   * `input.match(new RegExp(source))`. With a `budget`, the search is charged
   * to it ({@link ScanBudget}).
   */
  matchGroups(input: string, budget?: ScanBudget): (string | null)[] | null;
}

/**
 * Compile `pattern` under the linear-time engine and return the per-row
 * operations. Throws (an `RE2JS` exception) if the pattern is outside the
 * dialect; already-validated terms never hit that throw, since the dialect
 * gate rejected such a pattern at parse time. The operator-local `runPipeline`
 * path does expose it, including for a JavaScript-valid pattern the dialect
 * drops (a backreference or lookaround) -- safe there since the pattern is
 * operator-authored, so the echoed error leaks nothing partner-controlled.
 */
export function compileLinearRegex(pattern: string): CompiledLinearRegex {
  const re = compileCached(pattern);
  const weightedSize = compiledWeightedSize(re);
  const namedGroups = re.namedGroups();
  const countedRe = new CountedRegex(re);
  const run = <T>(
    input: string,
    budget: ScanBudget | undefined,
    operation: (re: RE2JS) => T,
    countsCopies = false,
  ): T =>
    budget === undefined
      ? operation(re)
      : underScanBudget(
          countedRe,
          input,
          weightedSize,
          budget,
          countsCopies,
          operation,
        );
  return {
    replaceAll: (input, replacement, budget) => {
      const literalized = literalizeUnstableSequences(replacement, namedGroups);
      return run(
        input,
        budget,
        (engine) => engine.matcher(input).replaceAll(literalized),
        true,
      );
    },
    extractFirst: (input, budget) =>
      run(input, budget, (engine) => {
        const m = engine.matcher(input);
        if (!m.find()) return null;
        // groupCount() is the pattern's static capturing-group count, so this
        // asks "does the pattern have a group 1?" exactly as `m[1] !==
        // undefined` does; group(1) is null for a group that did not
        // participate, matching m[1]'s undefined, and "" for one that matched
        // empty, matching m[1]'s "".
        const group1 = m.groupCount() >= 1 ? m.group(1) : null;
        return (group1 ?? m.group(0)) || null;
      }),
    test: (input, budget) => run(input, budget, (engine) => engine.test(input)),
    matches: (input) => re.matcher(input).matches(),
    split: (input, budget) =>
      run(input, budget, (engine) => engine.split(input, -1)),
    matchGroups: (input, budget) =>
      run(input, budget, (engine) => {
        const m = engine.matcher(input);
        if (!m.find()) return null;
        const count = m.groupCount();
        const groups: (string | null)[] = [m.group(0)];
        for (let i = 1; i <= count; i++) groups.push(m.group(i));
        return groups;
      }),
  };
}

/**
 * The weighted size of `pattern`: the compiled program's instruction count
 * times one plus its capture-group count, both as the engine reports them.
 * Per-row matching time grows with the input length times this size, so it is
 * the measure the terms-validation gate caps
 * ({@link findTransformRegexRefusal}). Throws, as {@link compileLinearRegex}
 * does, on a pattern outside the dialect.
 */
export function patternWeightedSize(pattern: string): number {
  return compiledWeightedSize(compileCached(pattern));
}

/**
 * The {@link patternWeightedSize} of `pattern`, or `undefined` when it is
 * outside the dialect: the conformance check and the size read from one
 * compile, for a caller that needs both.
 */
export function inDialectWeightedSize(pattern: string): number | undefined {
  let compiled: RE2JS;
  try {
    compiled = compileCached(pattern);
  } catch {
    return undefined;
  }
  return compiledWeightedSize(compiled);
}

/**
 * Whether `pattern` is in the linear-time dialect: it compiles under the
 * engine. The single conformance oracle for both the terms-validation gate
 * ({@link findTransformRegexRefusal}) and the editor-facing
 * `regexPatternSchema`, so the editor accepts exactly what an exchange will
 * run. Returns `false` on any compile failure, including a feature RE2 drops
 * (backreference, lookaround) -- exactly the patterns that could otherwise
 * backtrack catastrophically.
 */
export function patternConformsToDialect(pattern: string): boolean {
  return inDialectWeightedSize(pattern) !== undefined;
}
