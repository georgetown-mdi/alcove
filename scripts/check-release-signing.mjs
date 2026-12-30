#!/usr/bin/env node
// Release signing coupling check: `npm run check:release-signing`. The
// `cosign verify` and `gh attestation verify` commands
// docs/VERIFYING_A_RELEASE.md publishes must name the signing workflow's own
// path and tag trigger. Fails unless:
//
//   1. The workflow and the document publish one identity pattern and one
//      issuer between them, and the issuer is GitHub Actions'.
//   2. The identity decomposes to
//      `^https://github\.com/<owner>/<repo>/<workflow path>@refs/tags/<tag>$`,
//      its workflow-path segment is the signing workflow's path, and that
//      segment contains no regular-expression metacharacter.
//   3. Its tag pattern and the workflow's `on.push.tags` filters admit the
//      same tags. The pattern is expanded over its groups -- `(a|b)` and an
//      optional `(...)?`, nothing else -- into alternatives, and that set must
//      equal the set of filters, each translated only over letters, digits
//      and `_ - / . + [ ]`, with `.` escaped; any other filter character, `*`
//      and `?` above all, fails, as does a `|` outside a group or a
//      quantifier other than `?` on a group.
//   4. No image is under a tag before it is signed. A build that pushes does so
//      by digest and under no tag, and so does the `imagetools create` step
//      with an `id` that merges builds into an index, whose every tag flag is
//      `--tag <repository>@<digest>`. A tagging step (an `imagetools create`
//      step with no `id`) names every image as
//      `<repository>@${{ steps.<id>.outputs.<name>digest }}`, directly or as
//      the first argument of the shell function that tags it, and any other
//      source fails. In both steps `docker buildx imagetools create` starts its
//      command. Each of those digests, and each the job hands on as an output,
//      is pushed in that job and has its own cosign sign, cosign verify and
//      attest steps there, in that order for the first two, ahead of the job's
//      first tagging step. A job that pushes no image and signs one tags a
//      copy, held by rule 5 instead.
//   5. Each of those verify steps passes both `--certificate-` arguments, with
//      the published values, in its own run text, and so does every verify
//      step in a job that pushes no image (the Docker Hub copy's). A cosign
//      sign step in such a job is followed by a verify step in it.
//   6. docs/VERIFYING_A_RELEASE.md publishes at least one `--signer-workflow`
//      naming that workflow path, and each other one names
//      MAIN_DEPLOY_WORKFLOW.
//
// The hosted app's manifest of a `main` deploy, signed by MAIN_DEPLOY_WORKFLOW,
// is held by four more rules:
//
//   7. docs/VERIFYING_A_RELEASE.md publishes one exact `--certificate-identity`
//      value, and it names MAIN_DEPLOY_WORKFLOW at MAIN_DEPLOY_REF; it also
//      publishes a `--signer-workflow` naming that workflow.
//   8. MAIN_DEPLOY_WORKFLOW triggers on a push to `main`, and each job in it
//      running `cosign sign-blob` is gated on MAIN_DEPLOY_REF, is followed in
//      that job by a `cosign verify-blob` step, and attests a `subject-path`.
//   9. Every `cosign verify-blob` step in it passes the published
//      `--certificate-identity` and GitHub Actions' issuer, and no pattern.
//  10. It runs at least one `cosign sign-blob` step.
//
// Reads docs/VERIFYING_A_RELEASE.md and the workflow files. The
// `<owner>/<repo>` segment of either command is not compared, and whether a
// run produces either identity is not seen. A `cosign sign-blob` or
// `verify-blob` step, and an attest step naming `subject-path` alone, cover a
// file rather than an image
// and are outside rules 4 and 5; a `--certificate-identity-regexp` or issuer
// value they hold still counts toward rule 1. Exit 0 clean, 1 on a finding.
// Rationale and limits: docs/notes/repo-check-scripts.md.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  WORKFLOW_DIR,
  parseWorkflow,
  readWorkflows,
} from "./lib/workflows.mjs";

/** The document publishing the verification commands a partner runs. */
export const VERIFICATION_DOC = "docs/VERIFYING_A_RELEASE.md";

/**
 * GitHub Actions' OIDC issuer, which is what vouches for the workflow identity
 * Fulcio writes into the signing certificate. Driven rather than read off a
 * document: docs/notes/cosign-keyless-signing.md records the probe runs.
 */
export const ACTIONS_OIDC_ISSUER =
  "https://token.actions.githubusercontent.com";

/** The workflow that deploys production on a push to main and signs that build's manifest. */
export const MAIN_DEPLOY_WORKFLOW = `${WORKFLOW_DIR}/pages_deploy.yaml`;

/** The ref the manifest of a `main` deploy is signed from. */
export const MAIN_DEPLOY_REF = "refs/heads/main";

// The gate a signing job of MAIN_DEPLOY_WORKFLOW holds in its `if`, so the
// certificate names MAIN_DEPLOY_REF and no other branch's run signs.
const MAIN_REF_GATE = `github.ref == '${MAIN_DEPLOY_REF}'`;

const BUILD_ACTION = "docker/build-push-action@";
const ATTEST_ACTION = "actions/attest-build-provenance@";

// `(?![-\w])` so `cosign sign-blob` and `cosign verify-attestation` -- neither of
// which is a container signature or its verification -- are not read as one.
const COSIGN_SIGN = /\bcosign\s+sign(?![-\w])/;
const COSIGN_VERIFY = /\bcosign\s+verify(?![-\w])/;
const COSIGN_VERIFY_ATTESTATION = /\bcosign\s+verify-attestation(?![-\w])/;

const IMAGETOOLS_CREATE = /\bimagetools\s+create\b/;

// What may precede `imagetools create` on its line: the rest of the command,
// at the start of the line or of a `$(...)`.
const CREATE_START = /(?:^|\$\()\s*docker\s+buildx\s+$/;

// Every tag flag an `imagetools create` step's text holds, with its value.
const TAG_FLAG =
  /(?<=^|[\s("'])(?:--tag(?:\s+|=)|-t(?:\s+|=)?)(?:"[^"]*"|'[^']*'|[^\s)])+/g;

// The one tag flag that pushes an index by digest and under no tag.
const DIGEST_TAG_FLAG =
  /^--tag(?:\s+|=)("?)[\w./${}-]+@(?:\$\{\w+\}|sha256:[0-9a-f]{64})\1$/;

// `digest`, or a name ending in `_digest`, as a step producing several
// images' digests names them.
const DIGEST_REFERENCE =
  /steps\.([A-Za-z_][\w-]*\.outputs\.(?:[\w-]*[_-])?digest)(?![\w-])/g;

// An image a tagging step names by a step digest, as one shell word.
const STEP_DIGEST_IMAGE =
  /^(["']?)[^\s"'$@]+@\$\{\{\s*steps\.([A-Za-z_][\w-]*\.outputs\.(?:[\w-]*[_-])?digest)\s*\}\}\1$/;

const SHELL_WORD = /(?:\$\{\{.*?\}\}|"[^"]*"|'[^']*'|[^\s"'])+|["']/g;

// A `--tag` value the shell passes as one argument, so no image can follow it
// out of the same expansion.
const ONE_ARGUMENT = `(?:[^\\s"'$()]+|"(?:(?!\\[@\\]|\\$@|\\$\\{@)[^"])*")`;

// Single-quoted because the pattern contains backslashes and `$`, which a shell
// would otherwise eat; the workflow and the document both write it that way.
const IDENTITY_FLAG = /--certificate-identity-regexp\s+'([^']*)'/g;
const ISSUER_FLAG = /--certificate-oidc-issuer\s+(\S+)/g;

// The workflow a `gh attestation verify` command names, as
// `<owner>/<repo>/<workflow path>`. Unquoted where the document publishes it,
// so the value runs to the first space the way the issuer's does.
const SIGNER_WORKFLOW_FLAG = /--signer-workflow\s+(\S+)/g;

// The exact identity a `cosign verify-blob` command names, double-quoted,
// single-quoted or bare. `(?![-\w])` keeps the `-regexp` form out.
const EXACT_IDENTITY_FLAG =
  /--certificate-identity(?![-\w])\s+(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))/g;

const EXACT_IDENTITY_SHAPE =
  /^https:\/\/github\.com\/([^/@]+)\/([^/@]+)\/([^@]+)@(refs\/\S+)$/;

const COSIGN_SIGN_BLOB = /\bcosign\s+sign-blob\b/;
const COSIGN_VERIFY_BLOB = /\bcosign\s+verify-blob\b/;

// The whole published shape in one pass: anchored at both ends, over
// github.com, with the ref segment split off at `@refs/tags/`.
const IDENTITY_SHAPE = /^\^https:\/\/github\\\.com\/(.+?)@refs\/tags\/(.+)\$$/;

// The characters a signer path may contain unescaped -- everything else in a
// regular expression is either a metacharacter or an escape.
const LITERAL_CHARACTER = /[\w/-]/;

// The characters a tag filter may contain for rule 3's correspondence to hold.
const FILTER_CHARACTER = /[\w./+[\]-]/;

const SIGNING_ROLES = ["sign", "verify", "attest"];
const VERIFYING_ROLES = ["verify", "verifyAttestation"];
const CHECKED_ROLES = [...SIGNING_ROLES, "verifyAttestation"];

const ROLE_WORDS = {
  sign: "signed",
  verify: "verified against the published identity",
  attest: "attested",
};

const list = (values) => values.map((value) => `\`${value}\``).join(", ");

/**
 * Every `--certificate-identity-regexp` and `--certificate-oidc-issuer` value a
 * source holds, in order. Markdown and YAML alike: both hold the flags as
 * shell command text, so one scan reads either.
 */
export function certificateFlags(source) {
  const values = (pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1]);
  return { identities: values(IDENTITY_FLAG), issuers: values(ISSUER_FLAG) };
}

/**
 * Every `--signer-workflow` value a source holds, in order.
 */
export function signerWorkflows(source) {
  return [...source.matchAll(SIGNER_WORKFLOW_FLAG)].map((match) => match[1]);
}

/**
 * The workflow path a `--signer-workflow` value names, or a `{problem}` phrase
 * naming why it names none. Its owner and repository segments go unread, since
 * nothing in the tree derives them.
 */
export function parseSignerWorkflow(value) {
  const segments = value.split("/");
  if (segments.length < 3 || segments.includes("")) {
    return { problem: "is not an <owner>/<repo>/<workflow path> triple" };
  }
  return { workflowPath: segments.slice(2).join("/") };
}

/** Every exact `--certificate-identity` value a source holds, in order. */
export function exactCertificateIdentities(source) {
  return [...source.matchAll(EXACT_IDENTITY_FLAG)].map(
    (match) => match[1] ?? match[2] ?? match[3],
  );
}

/**
 * The `{repository, workflowPath, ref}` an exact signer identity names, or a
 * `{problem}` phrase naming why it names none.
 */
export function parseExactIdentity(value) {
  const match = EXACT_IDENTITY_SHAPE.exec(value);
  if (match === null) {
    return {
      problem:
        "does not have the shape `https://github.com/<owner>/<repo>/<workflow path>@refs/<ref>`",
    };
  }
  const [, owner, repo, workflowPath, ref] = match;
  return { repository: `${owner}/${repo}`, workflowPath, ref };
}

/**
 * The literal path a regular-expression fragment matches, or a problem naming
 * the first character that makes it something other than a literal. Only `\.`
 * is accepted as an escape, because a signer path needs no other.
 */
export function unescapeRegexLiteral(fragment) {
  let literal = "";
  for (let index = 0; index < fragment.length; index += 1) {
    const character = fragment[index];
    if (character === "\\") {
      const escaped = fragment[index + 1];
      if (escaped !== ".") {
        return {
          problem: `\`${fragment.slice(index, index + 2)}\` is an escape this check does not read as a literal character`,
        };
      }
      literal += ".";
      index += 1;
      continue;
    }
    if (!LITERAL_CHARACTER.test(character)) {
      return {
        problem: `\`${character}\` is a regular-expression metacharacter rather than a literal one, so the pattern matches more than the one signer it names`,
      };
    }
    literal += character;
  }
  return { literal };
}

/**
 * The `{repository, workflowPath, refPattern}` a published signer-identity
 * pattern names, or a `{problem}` phrase naming why it names none.
 */
export function parseSignerIdentity(pattern) {
  try {
    new RegExp(pattern);
  } catch (error) {
    return {
      problem: `is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const match = IDENTITY_SHAPE.exec(pattern);
  if (match === null) {
    return {
      problem:
        "does not have the shape `^https://github\\.com/<owner>/<repo>/<workflow path>@refs/tags/<tag pattern>$`, so this check cannot tell which workflow and which refs it pins. An unanchored pattern in particular accepts signatures a release did not produce",
    };
  }
  const [, subject, refPattern] = match;
  const { literal, problem } = unescapeRegexLiteral(subject);
  if (problem !== undefined) {
    return { problem: `names its signer as \`${subject}\`, where ${problem}` };
  }
  const segments = literal.split("/");
  if (segments.length < 3) {
    return {
      problem: `names \`${literal}\`, which is not an <owner>/<repo>/<workflow path> triple`,
    };
  }
  return {
    repository: segments.slice(0, 2).join("/"),
    workflowPath: segments.slice(2).join("/"),
    refPattern,
  };
}

/**
 * A tag filter as the regular-expression fragment matching the same refs, or a
 * problem when the filter contains a character outside the class over which that
 * correspondence holds. The header states the correspondence and its limit.
 */
export function refPatternForTagFilter(filter) {
  if (typeof filter !== "string" || filter === "") {
    return { problem: "the trigger's tag filter is not a non-empty string" };
  }
  for (const character of filter) {
    if (!FILTER_CHARACTER.test(character)) {
      return {
        problem: `\`${character}\` is a filter-pattern character this check does not translate, because a regular expression does not read it the same way`,
      };
    }
  }
  return { pattern: filter.replace(/\./g, "\\.") };
}

// Above this many alternatives an identity's tag pattern is compared by hand.
const MAX_REF_ALTERNATIVES = 64;

/**
 * The alternatives a published identity's tag pattern matches, each a
 * regular-expression fragment with no group, or a `{problem}` naming the
 * construct this cannot expand. Only a group of `|` alternatives, optionally
 * followed by `?`, is expanded; text outside a group is kept verbatim.
 */
export function refPatternAlternatives(refPattern) {
  let index = 0;
  const product = (left, right) =>
    left.flatMap((head) => right.map((tail) => head + tail));

  // One `|`-separated list of branches up to the closing `)` or the end, each
  // branch expanded to its alternatives.
  const parseBranches = (depth) => {
    const branches = [];
    let current = [""];
    while (index < refPattern.length) {
      const character = refPattern[index];
      if (character === ")") {
        if (depth === 0) return { problem: "has an unmatched `)`" };
        break;
      }
      if (character === "|") {
        if (depth === 0) {
          return {
            problem:
              "has a `|` outside a group, which splits the anchored pattern into halves that are not anchored at both ends",
          };
        }
        branches.push(current);
        current = [""];
        index += 1;
        continue;
      }
      if (character === "(") {
        index += 1;
        if (refPattern.startsWith("?:", index)) index += 2;
        else if (refPattern[index] === "?") {
          return { problem: "has a `(?` group this check does not expand" };
        }
        const inner = parseBranches(depth + 1);
        if (inner.problem !== undefined) return inner;
        if (refPattern[index] !== ")")
          return { problem: "has an unclosed `(`" };
        index += 1;
        let group = inner.alternatives;
        if (refPattern[index] === "?") {
          group = ["", ...group];
          index += 1;
        }
        if (/[?*+{]/.test(refPattern[index] ?? "")) {
          return {
            problem: `quantifies a group with \`${refPattern[index]}\`, which this check does not expand`,
          };
        }
        current = product(current, group);
        if (current.length > MAX_REF_ALTERNATIVES) {
          return {
            problem: `expands to more than ${MAX_REF_ALTERNATIVES} alternatives`,
          };
        }
        continue;
      }
      let text = character;
      if (character === "\\") {
        text = refPattern.slice(index, index + 2);
      } else if (character === "[") {
        // Go, which cosign is written in, reads a `]` opening a class as a
        // member of it; JavaScript reads it as the end of an empty class.
        if (refPattern[index + 1] === "]") {
          return { problem: "opens a character class with `]`" };
        }
        const close = refPattern.indexOf("]", index + 1);
        if (close === -1) return { problem: "has an unclosed `[`" };
        text = refPattern.slice(index, close + 1);
      }
      current = current.map((head) => head + text);
      index += text.length;
    }
    branches.push(current);
    return { alternatives: branches.flat() };
  };

  const result = parseBranches(0);
  if (result.problem !== undefined) return result;
  return { alternatives: [...new Set(result.alternatives)] };
}

/** The tag filters a parsed workflow's `on.push.tags` trigger holds. */
export function tagFilters(workflow) {
  const tags = workflow?.on?.push?.tags;
  if (typeof tags === "string") return [tags];
  return Array.isArray(tags) ? tags : [];
}

const stepName = (step) =>
  typeof step?.name === "string"
    ? `"${step.name}"`
    : typeof step?.uses === "string"
      ? `the \`${step.uses}\` step`
      : "an unnamed step";

const digestReferences = (text) => [
  ...new Set([...text.matchAll(DIGEST_REFERENCE)].map((match) => match[1])),
];

const producerOf = (reference) => reference.split(".")[0];

const wordsAfter = (script, index) =>
  script.slice(index).split("\n", 1)[0].match(SHELL_WORD) ?? [];

/**
 * Whether a word of the command at `index` expands an array the script starts
 * empty on an earlier line and only ever adds `--tag` pairs to.
 */
function expandsTagsAlone(script, index, word) {
  const array = /^"\$\{(\w+)\[@\]\}"$/.exec(word)?.[1];
  if (array === undefined) return false;
  const emptied = new RegExp(`^[ \\t]*${array}=\\(\\)$`, "m");
  if (!emptied.test(script.slice(0, index))) return false;
  const others = script
    .replaceAll(word, "")
    .replace(
      new RegExp(`\\b${array}(?:=\\(\\)|\\+=\\(--tag ${ONE_ARGUMENT}\\))`, "g"),
      "",
    );
  return !new RegExp(`\\b${array}\\b`).test(others);
}

/**
 * The first argument of every call to the shell function around `index`, which
 * is what `$1` is there, or undefined when `$1` cannot be read that way.
 */
function firstArguments(script, index) {
  const opening = [
    ...script.slice(0, index).matchAll(/^[ \t]*([\w-]+)\(\) \{$/gm),
  ].at(-1);
  if (opening === undefined) return undefined;
  const body = script.slice(opening.index, index);
  if (/^[ \t]*\}|\b(?:shift|set)\b/m.test(body)) return undefined;
  const calls = new RegExp(`(?<![\\w-])${opening[1]}(?![\\w-]|\\(\\))`, "g");
  return [...script.matchAll(calls)].map(
    (call) => wordsAfter(script, call.index + call[0].length)[0] ?? "",
  );
}

/**
 * The images every `imagetools create` of a tagging step reads: `ids`, the step
 * digests they are named by, and `unread`, each source named any other way.
 */
function taggedImages(script) {
  const sources = [];
  for (const create of script.matchAll(new RegExp(IMAGETOOLS_CREATE, "g"))) {
    const words = wordsAfter(script, create.index + create[0].length);
    for (let at = 0; at < words.length; at += 1) {
      const word = words[at];
      if (
        word === "--tag" &&
        new RegExp(`^${ONE_ARGUMENT}$`).test(words[at + 1] ?? "")
      ) {
        at += 1;
      } else if (/^"\$(?:1|\{1\})"$/.test(word)) {
        sources.push(...(firstArguments(script, create.index) ?? [word]));
      } else if (!expandsTagsAlone(script, create.index, word)) {
        sources.push(word);
      }
    }
  }
  const digestOf = (source) => STEP_DIGEST_IMAGE.exec(source)?.[2];
  return {
    ids: [...new Set(sources.map(digestOf))].filter((id) => id !== undefined),
    unread: sources.filter((source) => digestOf(source) === undefined),
  };
}

/** Whether every `imagetools create` in a script starts its command. */
const createsStartCommands = (script) =>
  [...script.matchAll(new RegExp(IMAGETOOLS_CREATE, "g"))].every((create) =>
    CREATE_START.test(script.slice(0, create.index).split("\n").at(-1)),
  );

/**
 * A step's part in the publish sequence, the step digests it names, each as
 * `<step id>.outputs.<name>`, and -- for a verify step -- the certificate
 * arguments its own command holds. A build and an index step have the `id`
 * their digests are named by; a tagging step has the images it names otherwise.
 */
export function classifyStep(step) {
  const uses = typeof step?.uses === "string" ? step.uses : "";
  const run = typeof step?.run === "string" ? step.run : "";
  const id = typeof step?.id === "string" ? step.id : undefined;
  if (uses.startsWith(BUILD_ACTION)) {
    return {
      role: "build",
      ids: [],
      id,
      push: step?.with?.push,
      outputs: step?.with?.outputs,
      tags: step?.with?.tags,
    };
  }
  const script = run.replace(/\\\n/g, " ");
  if (IMAGETOOLS_CREATE.test(script)) {
    const startsCommands = createsStartCommands(script);
    return id === undefined
      ? { role: "tag", startsCommands, ...taggedImages(script) }
      : {
          role: "index",
          startsCommands,
          ids: [],
          id,
          tagFlags: script.match(TAG_FLAG) ?? [],
        };
  }
  if (uses.startsWith(ATTEST_ACTION)) {
    // A file attestation, the hosted app's manifest, attests no image.
    if (
      step?.with?.["subject-path"] !== undefined &&
      step?.with?.["subject-digest"] === undefined
    ) {
      return { role: null, ids: [] };
    }
    const toRegistry = step?.with?.["push-to-registry"];
    return {
      role: "attest",
      ids: digestReferences(String(step?.with?.["subject-digest"] ?? "")),
      toRegistry: toRegistry === true || toRegistry === "true",
    };
  }
  if (COSIGN_SIGN.test(run))
    return { role: "sign", ids: digestReferences(run) };
  // Ahead of the plain verify: a read-back step runs both, and is credited as
  // the attestation's check.
  if (COSIGN_VERIFY_ATTESTATION.test(run)) {
    return {
      role: "verifyAttestation",
      ids: digestReferences(run),
      flags: certificateFlags(run),
    };
  }
  if (COSIGN_VERIFY.test(run)) {
    return {
      role: "verify",
      ids: digestReferences(run),
      flags: certificateFlags(run),
    };
  }
  return { role: null, ids: [] };
}

/**
 * Whether a build step publishes: "held", "digest" for a push by digest,
 * "named" for a push under a name, or "unknown" when an expression decides it.
 */
function pushState({ push, outputs }) {
  if (push === true || push === "true") return "named";
  if (push !== undefined && push !== false && push !== "false") {
    return "unknown";
  }
  const states = String(outputs ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const attributes = new Map(
        line.split(",").map((part) => {
          const [key, ...value] = part.split("=");
          return [key.trim(), value.join("=").trim()];
        }),
      );
      const deciding = ["type", "push", "push-by-digest"].map(
        (key) => attributes.get(key) ?? "",
      );
      if ([...attributes.keys(), ...deciding].some((part) => /\$/.test(part))) {
        return "unknown";
      }
      const [type, pushes, byDigest] = deciding;
      if (type !== "registry" && pushes !== "true") return "held";
      return byDigest === "true" ? "digest" : "named";
    });
  return (
    ["unknown", "named", "digest"].find((state) => states.includes(state)) ??
    "held"
  );
}

/**
 * The `--certificate-` pair docs/VERIFYING_A_RELEASE.md publishes, each value
 * present only when the document publishes exactly one of it. A document holding several
 * names no single value a verify step could be held to, and the agreement rule
 * is what reports that.
 */
export function publishedCertificatePair(docSource) {
  const single = (values) => {
    const [value, ...rest] = [...new Set(values)];
    return rest.length === 0 ? value : undefined;
  };
  const { identities, issuers } = certificateFlags(docSource);
  return { identity: single(identities), issuer: single(issuers) };
}

const CERTIFICATE_ARGUMENTS = [
  { flag: "--certificate-identity-regexp", key: "identities", of: "identity" },
  { flag: "--certificate-oidc-issuer", key: "issuers", of: "issuer" },
];

/**
 * Every way a verify step credited with covering a pushed image fails to run
 * the published command itself: a missing `--certificate-` argument, or one
 * holding a value the document does not publish. A step whose command builds
 * either argument somewhere this scan cannot read it fails as a missing one,
 * which is the direction that reports rather than passes.
 */
function verifyArgumentViolations({ step, where, file, published }) {
  const covers =
    step.ids.length === 0
      ? "a copied image"
      : list(step.ids.map((id) => `steps.${id}`));
  const violations = [];
  for (const { flag, key, of: pin } of CERTIFICATE_ARGUMENTS) {
    const values = step.flags[key];
    if (values.length === 0) {
      violations.push(
        `${file}: ${where} verifies ${covers} without \`${flag}\`, so it does not run the command ${VERIFICATION_DOC} publishes and cannot stand for a partner running it. Each verify step carries both \`--certificate-\` arguments in its own command: one step's copy of the pair is what satisfies the rule holding this file and ${VERIFICATION_DOC} to one, so a step that has lost them still reads here as verifying the image.`,
      );
      continue;
    }
    const expected = published[pin];
    if (expected === undefined) continue;
    for (const value of new Set(values)) {
      if (value === expected) continue;
      violations.push(
        `${file}: ${where} verifies ${covers} with \`${flag} ${value}\`, but ${VERIFICATION_DOC} publishes \`${expected}\`. The release would check its own signature against a pin no partner runs.`,
      );
    }
  }
  return violations;
}

/** Every way one build or index step pushes an image other than by digest alone. */
function pushViolations(step, where, file) {
  const violations = [];
  if (step.role === "index") {
    const named = step.tagFlags.filter((flag) => !DIGEST_TAG_FLAG.test(flag));
    if (step.tagFlags.length === 0) {
      violations.push(
        `${file}: ${where} creates an index with no \`--tag\` this check can read, so what it names cannot be told. Pass \`--tag <repository>@<digest>\`, which pushes the index by digest.`,
      );
    }
    if (named.length > 0) {
      violations.push(
        `${file}: ${where} creates an index with ${list(named)}, which can put it under a tag before anything has signed it. In a step with an \`id:\`, write every tag flag as \`--tag <repository>@<digest>\`, with no tag in the repository; name the image in a later step with no \`id:\`, once it is signed, verified and attested.`,
      );
    }
    return violations;
  }
  const state = pushState(step);
  if (state === "unknown") {
    violations.push(
      `${file}: ${where} sets \`push: ${step.push}\` and \`outputs: ${step.outputs}\`, which this check cannot read as pushed or held. Write a literal true or false, so whether the step publishes an image stays clear here.`,
    );
  }
  if (state === "named") {
    violations.push(
      `${file}: ${where} pushes an image under a name before anything can have signed it. Push it by digest, with \`push-by-digest=true\` in \`outputs:\` and no \`push: true\`, and name it once it is signed, verified and attested.`,
    );
  }
  if (state === "digest" && step.tags !== undefined) {
    violations.push(
      `${file}: ${where} pushes by digest and also sets \`tags:\`, so whether it names the image is not clear here. Remove \`tags:\`; the step that runs after the signatures names it.`,
    );
  }
  if (state !== "held" && step.id === undefined) {
    violations.push(
      `${file}: ${where} pushes an image but carries no \`id:\`, so no signing, verification or attestation step can name the digest it published.`,
    );
  }
  return violations;
}

/**
 * Every way a workflow's publish sequence lets an image be under a tag, or
 * handed to a later job, while unsigned, unverified or unattested, or verified
 * by a command other than the published one. Empty means each published digest
 * is pushed by digest, signed, verified against the published `--certificate-`
 * pair, and attested before its job tags any image. `published` is that pair,
 * from `publishedCertificatePair`; a value it leaves absent is one the document
 * does not publish, so a step is held only to holding the argument at all.
 */
export function publishSequenceViolations(source, file, published = {}) {
  const document = parseWorkflow(file, source);
  const jobs = document?.jobs;
  const violations = [];
  let tagged = 0;

  for (const [jobId, job] of Object.entries(jobs ?? {})) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    const classified = steps.map((step, index) => ({
      index,
      name: stepName(step),
      ...classifyStep(step),
    }));
    const where = (step) => `${step.name} in job \`${jobId}\``;
    const pushes = classified.filter(
      (step) =>
        step.role === "index" ||
        (step.role === "build" && pushState(step) !== "held"),
    );
    for (const step of pushes) {
      violations.push(...pushViolations(step, where(step), file));
    }
    const jobPushes = pushes.length > 0;
    const pushedAt = new Map(
      pushes
        .filter(({ id }) => id !== undefined)
        .map(({ id, index }) => [id, index]),
    );

    // A job that pushes nothing and signs an image tags a copy of one another
    // job signed, as the Docker Hub copy does.
    const tagsCopies =
      !jobPushes && classified.some((step) => step.role === "sign");
    const tagSteps = tagsCopies
      ? []
      : classified.filter((step) => step.role === "tag");
    for (const step of tagSteps) {
      if (step.ids.length > 0 && step.unread.length === 0) continue;
      violations.push(
        `${file}: ${where(step)} tags ${step.unread.length === 0 ? "no image this check can read" : `${list(step.unread)}, which names no digest a step of this job reports`}, so whether that image is signed cannot be read from this file. Name each image as \`<repository>@\${{ steps.<id>.outputs.<name>digest }}\`, by a digest this job has signed, verified and attested.`,
      );
    }
    for (const step of [...pushes, ...tagSteps]) {
      if (step.startsCommands !== false) continue;
      violations.push(
        `${file}: ${where(step)} runs \`imagetools create\` through another command, which can add an image or a tag this check cannot see, as \`xargs\` does. Start the command, or the \`$(...)\` around it, with \`docker buildx imagetools create\`.`,
      );
    }
    const handedOn = jobPushes
      ? digestReferences(Object.values(job?.outputs ?? {}).join("\n"))
      : [];
    const taggedIds = new Set(tagSteps.flatMap((step) => step.ids));
    tagged += taggedIds.size;

    const [firstTag] = tagSteps;
    const limit = firstTag === undefined ? steps.length : firstTag.index;
    const before =
      firstTag === undefined
        ? "the job ends"
        : `${firstTag.name} tags the job's images`;
    for (const id of new Set([...taggedIds, ...handedOn])) {
      const push = pushedAt.get(producerOf(id));
      if (push === undefined) {
        violations.push(
          `${file}: job \`${jobId}\` publishes \`steps.${id}\`, which no pushing step in this job produces, so what it names cannot be read from this file.`,
        );
        continue;
      }
      const found = {};
      for (const role of SIGNING_ROLES) {
        found[role] = classified.find(
          (step) =>
            step.role === role &&
            step.index > push &&
            step.index < limit &&
            step.ids.includes(id),
        );
        if (found[role] === undefined) {
          violations.push(
            `${file}: the image \`steps.${id}\` names in job \`${jobId}\` is not ${ROLE_WORDS[role]} -- by a step naming that digest -- before ${before}. Every image is signed, verified and attested by digest before any is under a tag, so no name a partner pulls resolves to an unsigned image.`,
          );
        }
      }
      if (
        found.sign !== undefined &&
        found.verify !== undefined &&
        found.verify.index < found.sign.index
      ) {
        violations.push(
          `${file}: ${where(found.verify)} verifies \`steps.${id}\` before ${where(found.sign)} signs it, so it checks a signature that does not exist yet.`,
        );
      }
    }

    for (const step of classified) {
      if (!CHECKED_ROLES.includes(step.role)) continue;
      // A job that pushes no image signs and verifies a copy of one another
      // job built, such as the Docker Hub copy, so there is no build of its own
      // to cover.
      if (step.role === "sign" && !jobPushes) {
        const verifiedAfter = classified.some(
          (later) => later.role === "verify" && later.index > step.index,
        );
        if (!verifiedAfter) {
          violations.push(
            `${file}: ${where(step)} signs a copied image, but no verify step follows it in job \`${jobId}\`, so a signature the published command cannot verify there reaches a partner unchecked.`,
          );
        }
        continue;
      }
      if (step.role === "attest" && !jobPushes && step.toRegistry) continue;
      if (VERIFYING_ROLES.includes(step.role) && !jobPushes) {
        violations.push(
          ...verifyArgumentViolations({
            step,
            where: where(step),
            file,
            published,
          }),
        );
        continue;
      }
      if (!step.ids.some((id) => pushedAt.has(producerOf(id)))) {
        violations.push(
          `${file}: ${where(step)} names ${step.ids.length === 0 ? "no step digest at all" : `${list(step.ids.map((id) => `steps.${id}`))}, which no pushing step in this job produces`}, so what it covers cannot be read from this file.`,
        );
        continue;
      }
      if (!VERIFYING_ROLES.includes(step.role)) continue;
      violations.push(
        ...verifyArgumentViolations({
          step,
          where: where(step),
          file,
          published,
        }),
      );
    }
  }

  if (tagged === 0) {
    // First, because every other violation collected above is downstream of it:
    // with nothing published, the sequence rule is measuring nothing.
    violations.unshift(
      `${file}: no step tags an image its job pushed by digest, so nothing here is held to being signed, verified and attested first. Either the release no longer publishes one, or the step shapes this check reads (\`imagetools create\` naming a \`steps.<id>.outputs.<name>digest\`) have moved and the rule is measuring nothing.`,
    );
  }
  return violations;
}

/**
 * Every way the published verification commands and the workflow that produces
 * the signature and attestation they check are out of step. Empty means the
 * document's signature and attestation commands, the workflow's self-verify
 * step, the workflow's path and its tag trigger all name one signer.
 */
export function couplingViolations({
  workflowPath,
  workflowSource,
  docSource,
}) {
  const violations = [];
  const doc = certificateFlags(docSource);
  const workflow = certificateFlags(workflowSource);

  if (doc.identities.length === 0) {
    violations.push(
      `${VERIFICATION_DOC} publishes no \`--certificate-identity-regexp\`, so there is no pinned signer for ${workflowPath} to be held to. The verification command a partner runs is what this check couples to the workflow.`,
    );
  }
  if (workflow.identities.length === 0) {
    violations.push(
      `${workflowPath} runs no \`cosign verify --certificate-identity-regexp\`, so a release publishes an image without ever checking that the command ${VERIFICATION_DOC} publishes verifies it.`,
    );
  }

  const identities = [...new Set([...doc.identities, ...workflow.identities])];
  const issuers = [...new Set([...doc.issuers, ...workflow.issuers])];
  if (identities.length > 1) {
    violations.push(
      `${VERIFICATION_DOC} and ${workflowPath} carry ${identities.length} different \`--certificate-identity-regexp\` values between them: ${list(identities)}. The release verifies its own signature with one of them and the partner runs another.`,
    );
  }
  if (issuers.length > 1) {
    violations.push(
      `${VERIFICATION_DOC} and ${workflowPath} carry ${issuers.length} different \`--certificate-oidc-issuer\` values between them: ${list(issuers)}.`,
    );
  }
  for (const issuer of issuers) {
    if (issuer === ACTIONS_OIDC_ISSUER) continue;
    violations.push(
      `\`${issuer}\` is pinned as the certificate's OIDC issuer, but a signature produced by a GitHub Actions job carries \`${ACTIONS_OIDC_ISSUER}\`. Verification compares the issuer for equality, so this pin refuses every release signature.`,
    );
  }
  if (issuers.length === 0) {
    violations.push(
      `Neither ${VERIFICATION_DOC} nor ${workflowPath} pins \`--certificate-oidc-issuer\`. Both \`--certificate-\` arguments are required: an identity pattern alone is satisfied by a certificate any issuer minted.`,
    );
  }

  // A value naming MAIN_DEPLOY_WORKFLOW is held by mainDeployViolations.
  let namesSigner = false;
  let signerReported = false;
  for (const signer of new Set(signerWorkflows(docSource))) {
    const named = parseSignerWorkflow(signer);
    if (named.problem !== undefined) {
      signerReported = true;
      violations.push(
        `${VERIFICATION_DOC} publishes \`--signer-workflow ${signer}\`, which ${named.problem}, so this check cannot tell which workflow it names.`,
      );
      continue;
    }
    if (named.workflowPath === workflowPath) {
      namesSigner = true;
      continue;
    }
    if (named.workflowPath === MAIN_DEPLOY_WORKFLOW) continue;
    signerReported = true;
    violations.push(
      `${VERIFICATION_DOC} publishes \`--signer-workflow ${signer}\`, naming the workflow \`${named.workflowPath}\`, but the workflow that attests the release images is \`${workflowPath}\`. The attestation records the path of the workflow whose run produced it, so the published command reports no matching attestation for an image every release attests.`,
    );
  }
  if (!namesSigner && !signerReported) {
    violations.push(
      `${VERIFICATION_DOC} publishes no \`--signer-workflow\` naming ${workflowPath}, so its attestation command for a release is not tied to ${workflowPath}: with \`--repo\` alone, an attestation from any workflow in this repository satisfies it. Add \`--signer-workflow\` naming ${workflowPath} to that command, or, if the command has moved, update this check to read it where it is.`,
    );
  }

  if (identities.length !== 1) return violations;
  const [pattern] = identities;
  const identity = parseSignerIdentity(pattern);
  if (identity.problem !== undefined) {
    violations.push(
      `The published signer identity \`${pattern}\` ${identity.problem}.`,
    );
    return violations;
  }

  if (identity.workflowPath !== workflowPath) {
    violations.push(
      `The published signer identity pins the workflow \`${identity.workflowPath}\`, but the workflow that signs the release images is \`${workflowPath}\`. Fulcio writes the running workflow's own path into the certificate, so the published command refuses the signature every release produces.`,
    );
  }

  const filters = tagFilters(parseWorkflow(workflowPath, workflowSource));
  if (filters.length === 0) {
    violations.push(
      `${workflowPath} triggers on no tag filter, so the signer identity is made of a tag trigger the workflow no longer has. Restore the trigger, or update the published identity and this check together.`,
    );
    return violations;
  }

  const translated = [];
  for (const filter of filters) {
    const result = refPatternForTagFilter(filter);
    if (result.problem !== undefined) {
      violations.push(
        `${workflowPath} triggers on tags matching \`${filter}\`, which this check cannot compare against the published identity: ${result.problem}. Compare the two by hand and narrow the filter, or widen this check.`,
      );
      return violations;
    }
    translated.push(result.pattern);
  }

  const expanded = refPatternAlternatives(identity.refPattern);
  if (expanded.problem !== undefined) {
    violations.push(
      `The published signer identity's tag pattern \`${identity.refPattern}\` ${expanded.problem}, so this check cannot compare it with ${workflowPath}'s tag filters. Compare the two by hand and simplify the pattern, or widen this check.`,
    );
    return violations;
  }
  const admitted = new Set(expanded.alternatives);
  const triggered = new Set(translated);
  const unsigned = filters.filter((_, at) => !admitted.has(translated[at]));
  const unrun = expanded.alternatives.filter((ref) => !triggered.has(ref));
  if (unsigned.length > 0 || unrun.length > 0) {
    const parts = [];
    if (unsigned.length > 0) {
      parts.push(
        `${workflowPath} triggers on ${list(unsigned)}, which the pattern does not admit, so a release run from such a tag signs an image the published command refuses`,
      );
    }
    if (unrun.length > 0) {
      parts.push(
        `the pattern admits ${list(unrun)}, which no tag filter triggers on, so it accepts a signature from a ref no release runs from`,
      );
    }
    violations.push(
      `The published signer identity pins refs matching \`${identity.refPattern}\`, and the tags ${workflowPath} triggers on, as regular expressions, are ${list(translated)}: ${parts.join("; and ")}.`,
    );
  }
  return violations;
}

const runText = (step) => (typeof step?.run === "string" ? step.run : "");

/**
 * The published exact identity of the manifest of a `main` deploy, or
 * undefined after reporting why the document names no usable one.
 */
function publishedMainDeployIdentity(docSource, workflowPath, violations) {
  const expected = `${workflowPath}@${MAIN_DEPLOY_REF}`;
  const published = [...new Set(exactCertificateIdentities(docSource))];
  if (published.length !== 1) {
    violations.push(
      published.length === 0
        ? `${VERIFICATION_DOC} publishes no \`--certificate-identity\`, so the manifest of a main deploy has no pinned signer for ${workflowPath} to be held to. Its \`cosign verify-blob\` command names the identity \`.../${expected}\` exactly.`
        : `${VERIFICATION_DOC} publishes ${published.length} different \`--certificate-identity\` values: ${list(published)}. The manifest of a main deploy is signed under one identity, \`.../${expected}\`, and this check holds no other signer an exact identity could name.`,
    );
    return undefined;
  }
  const [identity] = published;
  const parsed = parseExactIdentity(identity);
  if (parsed.problem !== undefined) {
    violations.push(
      `The published signer identity \`${identity}\` ${parsed.problem}.`,
    );
    return undefined;
  }
  let usable = true;
  if (parsed.workflowPath !== workflowPath) {
    usable = false;
    violations.push(
      `The published identity \`${identity}\` pins the workflow \`${parsed.workflowPath}\`, but the workflow that signs the manifest of a main deploy is \`${workflowPath}\`. Fulcio writes the running workflow's own path into the certificate, so the published command refuses every signature it produces.`,
    );
  }
  if (parsed.ref !== MAIN_DEPLOY_REF) {
    usable = false;
    violations.push(
      `The published identity \`${identity}\` pins the ref \`${parsed.ref}\`, but ${workflowPath} signs the manifest only at \`${MAIN_DEPLOY_REF}\`, so the published command refuses every signature it produces.`,
    );
  }
  return usable ? identity : undefined;
}

/**
 * Every way a `cosign verify-blob` step of the main-deploy workflow does not run
 * the published command: a missing or different exact identity, a pattern in
 * its place, or an issuer other than GitHub Actions'.
 */
function verifyBlobViolations({ step, where, file, identity }) {
  const violations = [];
  const run = runText(step);
  const identities = exactCertificateIdentities(run);
  const { identities: patterns, issuers } = certificateFlags(run);
  if (identities.length === 0) {
    violations.push(
      `${file}: ${where} verifies the manifest without \`--certificate-identity\`, so it does not run the command ${VERIFICATION_DOC} publishes.`,
    );
  }
  for (const value of new Set(identities)) {
    if (identity === undefined || value === identity) continue;
    violations.push(
      `${file}: ${where} verifies the manifest with \`--certificate-identity ${value}\`, but ${VERIFICATION_DOC} publishes \`${identity}\`. The workflow would check its own signature against a pin no partner runs.`,
    );
  }
  if (patterns.length > 0) {
    violations.push(
      `${file}: ${where} verifies the manifest with \`--certificate-identity-regexp\`, which accepts more than the one workflow and ref that sign it. Pass the published \`--certificate-identity\` alone.`,
    );
  }
  if (issuers.length === 0) {
    violations.push(
      `${file}: ${where} verifies the manifest without \`--certificate-oidc-issuer\`: an identity alone is satisfied by a certificate any issuer minted.`,
    );
  }
  for (const issuer of new Set(issuers)) {
    if (issuer === ACTIONS_OIDC_ISSUER) continue;
    violations.push(
      `${file}: ${where} pins \`${issuer}\` as the certificate's issuer, but a signature produced by a GitHub Actions job carries \`${ACTIONS_OIDC_ISSUER}\`.`,
    );
  }
  return violations;
}

/**
 * Every way the published commands for the manifest of a `main` deploy and the
 * workflow that signs it are out of step. Empty means the document publishes
 * one exact identity naming `workflowPath` at MAIN_DEPLOY_REF and a
 * `--signer-workflow` naming it, and the workflow signs only from that ref,
 * verifies each signature with the published identity, and attests the file.
 * An absent `workflowSource` is a workflow the tree does not hold.
 */
export function mainDeployViolations({
  workflowPath = MAIN_DEPLOY_WORKFLOW,
  workflowSource,
  docSource,
}) {
  const violations = [];
  const identity = publishedMainDeployIdentity(
    docSource,
    workflowPath,
    violations,
  );
  const attested = signerWorkflows(docSource).some(
    (signer) => parseSignerWorkflow(signer).workflowPath === workflowPath,
  );
  if (!attested) {
    violations.push(
      `${VERIFICATION_DOC} publishes no \`--signer-workflow\` naming ${workflowPath}, so the attestation command for the manifest of a main deploy is satisfied by an attestation from any workflow in this repository.`,
    );
  }
  if (workflowSource === undefined) {
    violations.push(
      `${workflowPath} does not exist, so nothing signs the manifest of a main deploy that ${VERIFICATION_DOC} tells a partner to verify.`,
    );
    return violations;
  }

  const document = parseWorkflow(workflowPath, workflowSource);
  const branches = [document?.on?.push?.branches ?? []].flat();
  if (!branches.includes("main")) {
    violations.push(
      `${workflowPath} does not trigger on a push to \`main\`, so no run signs under the identity ${VERIFICATION_DOC} publishes at \`${MAIN_DEPLOY_REF}\`.`,
    );
  }

  let signingJobs = 0;
  for (const [jobId, job] of Object.entries(document?.jobs ?? {})) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    const where = (step) => `${stepName(step)} in job \`${jobId}\``;
    for (const step of steps) {
      if (!COSIGN_VERIFY_BLOB.test(runText(step))) continue;
      violations.push(
        ...verifyBlobViolations({
          step,
          where: where(step),
          file: workflowPath,
          identity,
        }),
      );
    }

    const sign = steps.findIndex((step) =>
      COSIGN_SIGN_BLOB.test(runText(step)),
    );
    if (sign === -1) continue;
    signingJobs += 1;
    if (job?.if !== MAIN_REF_GATE && job?.if !== `\${{ ${MAIN_REF_GATE} }}`) {
      violations.push(
        `${workflowPath}: job \`${jobId}\` signs the manifest under \`if: ${JSON.stringify(job?.if ?? null)}\` rather than \`if: ${MAIN_REF_GATE}\`, so a run from another ref can sign under an identity the published command refuses.`,
      );
    }
    if (
      !steps.some(
        (step, index) => index > sign && COSIGN_VERIFY_BLOB.test(runText(step)),
      )
    ) {
      violations.push(
        `${workflowPath}: ${where(steps[sign])} signs the manifest, but no \`cosign verify-blob\` step follows it in job \`${jobId}\`, so a signature the published command cannot verify reaches a partner unchecked.`,
      );
    }
    if (
      !steps.some(
        (step) =>
          typeof step?.uses === "string" &&
          step.uses.startsWith(ATTEST_ACTION) &&
          step?.with?.["subject-path"] !== undefined,
      )
    ) {
      violations.push(
        `${workflowPath}: job \`${jobId}\` signs the manifest but attests no \`subject-path\`, so the published \`gh attestation verify\` command finds no attestation for it.`,
      );
    }
  }
  if (signingJobs === 0) {
    violations.push(
      `${workflowPath} runs no \`cosign sign-blob\`, so production deploys a main build with no signed manifest, or the step shape this check reads has moved.`,
    );
  }
  return violations;
}

/**
 * The workflow that signs the release images, as `{path, source}`, or a
 * `{problem}` when the tree holds other than exactly one.
 */
export function findSigningWorkflow(workflows) {
  const signing = workflows.filter(({ path, source }) => {
    const jobs = parseWorkflow(path, source)?.jobs;
    return Object.values(jobs ?? {}).some((job) =>
      (Array.isArray(job?.steps) ? job.steps : []).some(
        (step) => classifyStep(step).role === "sign",
      ),
    );
  });
  if (signing.length === 1) return signing[0];
  return {
    problem:
      signing.length === 0
        ? `no workflow under ${WORKFLOW_DIR} runs \`cosign sign\`, so nothing signs a release image, or the step shape this check reads has moved`
        : `${signing.length} workflows under ${WORKFLOW_DIR} run \`cosign sign\` (${list(signing.map(({ path }) => path))}), and this check holds the published identity against exactly one signer`,
  };
}

/**
 * Every rule run over a repository tree, with what a passing run reports. The
 * file reads live here rather than in the CLI entry so a test can drive the
 * whole check -- finding the signer, reading the document, both rule sets --
 * over a tree of its own.
 */
export function releaseSigningReport(root) {
  const workflows = readWorkflows(root);
  const signing = findSigningWorkflow(workflows);
  if (signing.problem !== undefined) return { violations: [signing.problem] };
  const docSource = readFileSync(resolve(root, VERIFICATION_DOC), "utf8");
  return {
    violations: [
      ...couplingViolations({
        workflowPath: signing.path,
        workflowSource: signing.source,
        docSource,
      }),
      ...publishSequenceViolations(
        signing.source,
        signing.path,
        publishedCertificatePair(docSource),
      ),
      ...mainDeployViolations({
        workflowSource: workflows.find(
          ({ path }) => path === MAIN_DEPLOY_WORKFLOW,
        )?.source,
        docSource,
      }),
    ],
    workflowPath: signing.path,
    identity: certificateFlags(signing.source).identities[0],
  };
}

// CLI entry: only runs when invoked directly, so the test can import the rules
// and drive them over sources of its own without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { violations, workflowPath, identity } = releaseSigningReport(root);
  if (violations.length > 0) {
    console.error("Release signing check failed:\n");
    for (const violation of violations) console.error(`  ${violation}`);
    console.error(
      `\nThe signature and attestation a release produces and the commands ${VERIFICATION_DOC} publishes for them name one signer, which is the signing workflow's path plus its tag trigger; the manifest of a main deploy names ${MAIN_DEPLOY_WORKFLOW} at ${MAIN_DEPLOY_REF}. Change one and change all of them in the same edit.`,
    );
    process.exit(1);
  }
  console.log(
    `Release signing check passed: ${workflowPath} verifies each image it publishes against \`${identity}\`, the identity ${VERIFICATION_DOC} publishes, and signs, verifies and attests every image before it tags any. The attestation command ${VERIFICATION_DOC} publishes names the same workflow. ${MAIN_DEPLOY_WORKFLOW} signs the manifest of a main deploy only at ${MAIN_DEPLOY_REF}, and verifies it against the identity published for it.`,
  );
}
