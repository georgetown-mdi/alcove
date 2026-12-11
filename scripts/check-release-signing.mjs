#!/usr/bin/env node
// Release signing coupling check: `npm run check:release-signing`. The
// `cosign verify` and
// `gh attestation verify` commands docs/RELEASES.md publishes must name the
// signing workflow's own path and tag trigger. Fails unless:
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
//   4. Every step that pushes an image is followed by its own cosign sign,
//      cosign verify and attest steps before any later image build.
//   5. Each of those verify steps passes both `--certificate-` arguments, with
//      the published values, in its own run text, and so does every verify
//      step in a job that pushes no image (the Docker Hub copy's). A cosign
//      sign step in such a job is followed by a verify step in it.
//   5a. An attest step that pushes its attestation to the registry
//      (`push-to-registry: true`) has its read-back in another job: a
//      `cosign verify-attestation` step naming the attested subject name and
//      digest, the digest as a `needs` output, or a step running
//      `node scripts/release-read-back.mjs` with that digest as the `--digest`
//      of an artifact the script attests under that subject name, with that
//      artifact and the `attestation` check among its `--artifacts` and
//      `--checks` where it names either. The run is read as shell: it counts
//      only as a top-level command of its own, before any `exit`, whose
//      arguments the script's own parser accepts, and a shell form the reader
//      does not follow counts as no run (`readBackInvocations`). That job lists
//      every job that attests to a registry in its `needs`, no job lists it,
//      its permissions are `contents: read` alone, and it holds no environment
//      or secret, in the job or in the workflow's `env`. A
//      `cosign verify-attestation` step, or a read-back script step, in a job
//      that publishes an image or an attestation fails. Every such cosign step
//      is held to rule 5's arguments, and so are the script's own
//      `--certificate-` values. The check holds each read-back's
//      `cosign verify-attestation` command and not its `cosign verify` line,
//      whose failure fails the read-back job's own run; what the script runs
//      for each artifact is held by its own test.
//   6. docs/RELEASES.md publishes at least one `--signer-workflow` naming that
//      workflow path, and each other one names MAIN_DEPLOY_WORKFLOW.
//
// The hosted app's manifest of a `main` deploy, signed by MAIN_DEPLOY_WORKFLOW,
// is held by four more rules:
//
//   7. docs/RELEASES.md publishes one exact `--certificate-identity` value, and
//      it names MAIN_DEPLOY_WORKFLOW at MAIN_DEPLOY_REF; it also publishes a
//      `--signer-workflow` naming that workflow.
//   8. MAIN_DEPLOY_WORKFLOW triggers on a push to `main`, and each job in it
//      running `cosign sign-blob` is gated on MAIN_DEPLOY_REF, is followed in
//      that job by a `cosign verify-blob` step, and attests a `subject-path`.
//   9. Every `cosign verify-blob` step in it passes the published
//      `--certificate-identity` and GitHub Actions' issuer, and no pattern.
//  10. It runs at least one `cosign sign-blob` step.
//
// Reads docs/RELEASES.md and the workflow files. The `<owner>/<repo>` segment
// of either command is not compared, and whether a run produces either
// identity is not seen. A `cosign sign-blob` or `verify-blob` step, and an
// attest step naming `subject-path` alone, cover a file rather than an image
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
import {
  CERTIFICATE_IDENTITY_REGEXP,
  CERTIFICATE_OIDC_ISSUER,
  READ_BACK_ARTIFACTS,
  parseArguments,
} from "./release-read-back.mjs";

/** The document publishing the verification commands a partner runs. */
export const RELEASES_DOC = "docs/RELEASES.md";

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

// The post-release read-back script, which runs `cosign verify-attestation`
// and `cosign verify` on each artifact a `--digest` names.
const READ_BACK_SCRIPT = /\bscripts\/release-read-back\.mjs\b/;

const DIGEST_REFERENCE = /steps\.([A-Za-z_][\w-]*)\.outputs\.digest/g;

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

/**
 * A step's part in the publish sequence, the step digests it names, and -- for
 * a verify step -- the certificate arguments its own command holds.
 */
export function classifyStep(step) {
  const uses = typeof step?.uses === "string" ? step.uses : "";
  const run = typeof step?.run === "string" ? step.run : "";
  if (uses.startsWith(BUILD_ACTION)) {
    return {
      role: "build",
      ids: typeof step?.id === "string" ? [step.id] : [],
      push: step?.with?.push,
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
  if (READ_BACK_SCRIPT.test(run)) {
    return { role: "readBack", ids: digestReferences(run) };
  }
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

function pushState(value) {
  if (value === true || value === "true") return "pushed";
  if (value === false || value === "false" || value === undefined) {
    return "held";
  }
  return "unknown";
}

/**
 * The `--certificate-` pair docs/RELEASES.md publishes, each value present only
 * when the document publishes exactly one of it. A document holding several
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
      : list(step.ids.map((id) => `steps.${id}.outputs.digest`));
  const violations = [];
  for (const { flag, key, of: pin } of CERTIFICATE_ARGUMENTS) {
    const values = step.flags[key];
    if (values.length === 0) {
      violations.push(
        `${file}: ${where} verifies ${covers} without \`${flag}\`, so it does not run the command ${RELEASES_DOC} publishes and cannot stand for a partner running it. Each verify step carries both \`--certificate-\` arguments in its own command: one step's copy of the pair is what satisfies the rule holding this file and ${RELEASES_DOC} to one, so a step that has lost them still reads here as verifying the image.`,
      );
      continue;
    }
    const expected = published[pin];
    if (expected === undefined) continue;
    for (const value of new Set(values)) {
      if (value === expected) continue;
      violations.push(
        `${file}: ${where} verifies ${covers} with \`${flag} ${value}\`, but ${RELEASES_DOC} publishes \`${expected}\`. The release would check its own signature against a pin no partner runs.`,
      );
    }
  }
  return violations;
}

const normalizeExpressions = (text) =>
  text.replace(/\$\{\{\s*/g, "${{ ").replace(/\s*\}\}/g, " }}");

// Any use of the `secrets` context inside an expression: `secrets.NAME`,
// `secrets['NAME']`, `toJSON(secrets)`. The bare word in a name or echo is no use.
const SECRET_REFERENCE = /\$\{\{[^}]*\bsecrets\b/;

const needsOf = (job) => [job?.needs ?? []].flat();

const SUBJECT_DIGEST =
  /^\$\{\{ (?:steps\.([\w-]+)\.outputs\.digest|(needs\.([\w-]+)\.outputs\.[\w-]+)) \}\}$/;
const SUBJECT_ENV_NAME = /^\$\{\{ env\.([\w-]+) \}\}$/;

/**
 * The `{reference, producers}` a registry-pushing attest step covers, or a
 * `{problem}` naming what this check cannot read. `reference` is the text a
 * read-back names it by: the subject name, `@`, and the digest as a `needs`
 * expression, since the read-back runs in another job. `producers` are the
 * jobs those expressions name.
 */
function attestedReference(jobId, job, step) {
  const subjectDigest = normalizeExpressions(
    String(step?.with?.["subject-digest"] ?? ""),
  );
  const digest = SUBJECT_DIGEST.exec(subjectDigest);
  if (digest === null) {
    return {
      problem:
        "its `subject-digest` is neither a step output nor a `needs` output",
    };
  }
  let expression = digest[2];
  let producer = digest[3];
  if (digest[1] !== undefined) {
    const output = Object.entries(job?.outputs ?? {}).find(
      ([, value]) =>
        normalizeExpressions(String(value)) ===
        `\${{ steps.${digest[1]}.outputs.digest }}`,
    );
    if (output === undefined) {
      return {
        problem: `job \`${jobId}\` exposes no output holding \`steps.${digest[1]}.outputs.digest\`, so no other job can name the digest`,
      };
    }
    expression = `needs.${jobId}.outputs.${output[0]}`;
    producer = jobId;
  }

  const subjectName = normalizeExpressions(
    String(step?.with?.["subject-name"] ?? ""),
  );
  const envName = SUBJECT_ENV_NAME.exec(subjectName);
  const name = envName === null ? subjectName : job?.env?.[envName[1]];
  if (typeof name !== "string" || name === "" || name.includes("${{")) {
    return {
      problem:
        "its `subject-name` is neither a literal nor a value of the job's own `env`",
    };
  }
  return {
    name,
    digest: `\${{ ${expression} }}`,
    reference: `${name}@\${{ ${expression} }}`,
    producers: [...new Set([jobId, producer])],
  };
}

const SHELL_OPERATORS = [
  "&&",
  "||",
  ";;",
  "|&",
  ";",
  "&",
  "|",
  "(",
  ")",
  "<",
  ">",
];

// Shell text this reader does not follow: command substitution, a heredoc or
// herestring, and ANSI-C or locale quoting. A run holding any is read as
// running no command at all.
const UNREAD_SHELL = /`|\$\(|<<|\$['"]/;

const EXPRESSION = /\$\{\{.*?\}\}/g;

// The end index of the shell parameter `$` at `at` opens, `at + 1` for a bare
// `$`, or -1 for an unclosed `${`.
function parameterEnd(run, at) {
  if (run[at + 1] === "{") {
    const close = run.indexOf("}", at + 2);
    return close === -1 ? -1 : close + 1;
  }
  const name = /^(?:[A-Za-z_]\w*|[0-9@*#?$!-])/.exec(run.slice(at + 1));
  return name === null ? at + 1 : at + 1 + name[0].length;
}

/**
 * A step's run text as shell words and operators, or null where it holds a
 * form this reader does not follow. A word is `{text, expanded, splittable}`:
 * `text` unquoted, with each `${{ }}` expression kept verbatim; `expanded`
 * when a shell parameter makes its content unknown; `splittable` when that
 * parameter, a glob or a brace is unquoted, so its word count is unknown too.
 * @internal
 */
export function shellTokens(run) {
  if (UNREAD_SHELL.test(run)) return null;
  const tokens = [];
  let word = null;
  const open = () =>
    (word ??= { text: "", expanded: false, splittable: false });
  const close = () => {
    if (word !== null) tokens.push({ type: "word", ...word });
    word = null;
  };
  let at = 0;
  while (at < run.length) {
    const character = run[at];
    if (run.startsWith("${{", at)) {
      const end = run.indexOf("}}", at + 3);
      if (end === -1) return null;
      open().text += run.slice(at, end + 2);
      at = end + 2;
    } else if (character === "$") {
      const end = parameterEnd(run, at);
      if (end === -1) return null;
      open().text += run.slice(at, end);
      if (end > at + 1) {
        word.expanded = true;
        word.splittable = true;
      }
      at = end;
    } else if (character === "'") {
      const end = run.indexOf("'", at + 1);
      if (end === -1) return null;
      open().text += run.slice(at + 1, end);
      at = end + 1;
    } else if (character === '"') {
      open();
      at += 1;
      for (;;) {
        if (at >= run.length) return null;
        if (run[at] === '"') break;
        if (run[at] === "\\" && '$`"\\\n'.includes(run[at + 1] ?? "")) {
          if (run[at + 1] !== "\n") word.text += run[at + 1];
          at += 2;
        } else if (run.startsWith("${{", at)) {
          const end = run.indexOf("}}", at + 3);
          if (end === -1) return null;
          word.text += run.slice(at, end + 2);
          at = end + 2;
        } else if (run[at] === "$") {
          const end = parameterEnd(run, at);
          if (end === -1) return null;
          word.text += run.slice(at, end);
          if (end > at + 1) word.expanded = true;
          at = end;
        } else {
          word.text += run[at];
          at += 1;
        }
      }
      at += 1;
    } else if (character === "\\") {
      if (at + 1 >= run.length) return null;
      if (run[at + 1] !== "\n") open().text += run[at + 1];
      at += 2;
    } else if (character === "#" && word === null) {
      const end = run.indexOf("\n", at);
      at = end === -1 ? run.length : end;
    } else if (character === " " || character === "\t") {
      close();
      at += 1;
    } else if (character === "\n") {
      close();
      tokens.push({ type: "operator", text: "\n" });
      at += 1;
    } else {
      const operator = SHELL_OPERATORS.find((candidate) =>
        run.startsWith(candidate, at),
      );
      if (operator !== undefined) {
        close();
        tokens.push({ type: "operator", text: operator });
        at += operator.length;
        continue;
      }
      open().text += character;
      if ("*?[{}".includes(character)) word.splittable = true;
      at += 1;
    }
  }
  close();
  return tokens;
}

const OPENING_KEYWORDS = ["if", "while", "until", "for", "select", "{"];
const CLOSING_KEYWORDS = ["fi", "done", "}"];
const STATEMENT_SEPARATORS = ["\n", ";"];

// A digest that stands in for a `${{ }}` expression while the script's own
// parser reads the arguments.
const PLACEHOLDER_PREFIX = `sha256:${"0".repeat(56)}`;

/**
 * What one run of the read-back script reads, from its words after the script
 * path, as `{artifacts, checks, digests}` with each digest the text the
 * workflow gives, or null when the script would refuse them or this check
 * cannot read them. The script's own parser reads them, with a stand-in for
 * the version and for each `${{ }}` digest, the only values left unread.
 */
function readBackArguments(words) {
  if (words.some((word) => word.splittable)) return null;
  if (words.some((word) => word.text.includes(PLACEHOLDER_PREFIX))) return null;
  const expressions = new Map();
  const argv = [];
  for (const [at, word] of words.entries()) {
    const unknown = word.expanded || word.text.includes("${{");
    if (!unknown) {
      argv.push(word.text);
      continue;
    }
    const flag = at % 2 === 1 ? words[at - 1].text : undefined;
    if (flag === "--version") {
      argv.push("0.0.0");
    } else if (flag === "--digest" && !word.expanded) {
      argv.push(
        word.text.replace(EXPRESSION, (expression) => {
          const placeholder = `${PLACEHOLDER_PREFIX}${expressions.size.toString(16).padStart(8, "0")}`;
          expressions.set(placeholder, expression);
          return placeholder;
        }),
      );
    } else {
      return null;
    }
  }
  let parsed;
  try {
    parsed = parseArguments(argv);
  } catch {
    return null;
  }
  return {
    artifacts: parsed.artifacts,
    checks: parsed.checks,
    digests: Object.fromEntries(
      Object.entries(parsed.digests).map(([name, digest]) => [
        name,
        expressions.get(digest) ?? digest,
      ]),
    ),
  };
}

/**
 * Every run of the read-back script a step's run text makes as a command of
 * its own, each as `readBackArguments` reads it. Counted only at the top
 * level, before any `exit`, and joined to its neighbors by newlines or `;`
 * alone: not under a condition, a loop, a group or a function, and not in a
 * list or pipeline whose other commands decide its exit status. A `case`, a
 * `function` or a form `shellTokens` does not follow makes the run hold none.
 * @internal
 */
export function readBackInvocations(run) {
  const tokens = shellTokens(run);
  if (tokens === null) return [];
  const statements = [];
  let operators = [];
  let words = [];
  for (const token of tokens) {
    if (token.type === "word") {
      words.push(token);
      continue;
    }
    if (words.length > 0) {
      statements.push({ before: operators, words });
      operators = [];
      words = [];
    }
    operators.push(token.text);
  }
  if (words.length > 0) {
    statements.push({ before: operators, words });
    operators = [];
  }

  const invocations = [];
  let depth = 0;
  let exited = false;
  for (const [index, { before, words: statement }] of statements.entries()) {
    for (const operator of before) {
      if (operator === "(") depth += 1;
      if (operator === ")") depth -= 1;
    }
    const [command, script, ...rest] = statement;
    if (command.text === "case" || command.text === "function") return [];
    if (OPENING_KEYWORDS.includes(command.text)) depth += 1;
    if (CLOSING_KEYWORDS.includes(command.text)) depth -= 1;
    if (depth === 0 && command.text === "exit") exited = true;
    const after = statements[index + 1]?.before ?? operators;
    if (
      exited ||
      depth !== 0 ||
      command.expanded ||
      command.text !== "node" ||
      script === undefined ||
      script.expanded ||
      script.text !== "scripts/release-read-back.mjs" ||
      ![...before, ...after].every((operator) =>
        STATEMENT_SEPARATORS.includes(operator),
      )
    ) {
      continue;
    }
    const read = readBackArguments(rest);
    if (read !== null) invocations.push(read);
  }
  return invocations;
}

/**
 * Whether a step runs the read-back script on the attested image: a run of
 * the script, as `readBackInvocations` reads one, whose `--digest` gives the
 * attested digest to an artifact the script attests and reads back under the
 * attested subject name, with that artifact among its `--artifacts` and the
 * attestation among its `--checks`.
 */
function readsBackWithScript(step, attested) {
  if (classifyStep(step).role !== "readBack") return false;
  const invocations = readBackInvocations(normalizeExpressions(runText(step)));
  return READ_BACK_ARTIFACTS.some(
    (artifact) =>
      artifact.attested &&
      artifact.repositories.includes(attested.name) &&
      invocations.some(
        ({ artifacts, checks, digests }) =>
          checks.includes("attestation") &&
          artifacts.includes(artifact.name) &&
          digests[artifact.name] === attested.digest,
      ),
  );
}

/**
 * Every way the registry attestation a step pushes lacks its read-back in a job
 * of its own: no step of another job running `cosign verify-attestation`
 * against the same image, or such a job that stops a later job, is not
 * read-only, or reads a secret, in the job or in the workflow's own `env`. A
 * read-back that fails then fails the release run with every image, tag and
 * later job already published. The check holds each read-back's
 * `cosign verify-attestation` command, not its `cosign verify` line, whose
 * failure fails the read-back job's own run.
 */
function registryReadBackViolations({
  jobs,
  jobId,
  step,
  where,
  file,
  reported,
  workflowEnv,
}) {
  const attested = attestedReference(jobId, jobs[jobId], step);
  if (attested.problem !== undefined) {
    return [
      `${file}: ${where} pushes an attestation to the registry, but this check cannot tell which image its read-back must name: ${attested.problem}.`,
    ];
  }
  const readBackJobId = Object.keys(jobs).find(
    (otherId) =>
      otherId !== jobId &&
      (Array.isArray(jobs[otherId]?.steps) ? jobs[otherId].steps : []).some(
        (candidate) =>
          (classifyStep(candidate).role === "verifyAttestation" &&
            normalizeExpressions(runText(candidate)).includes(
              attested.reference,
            )) ||
          readsBackWithScript(candidate, attested),
      ),
  );
  if (readBackJobId === undefined) {
    return [
      `${file}: ${where} pushes an attestation to the registry, but no step in another job runs \`cosign verify-attestation\` against \`${attested.reference}\`, or runs \`node scripts/release-read-back.mjs\` as a command of its own with that digest as the \`--digest\` of an artifact it reads back under that name, and with that artifact and the attestation check among its \`--artifacts\` and \`--checks\` where it names either, so an attestation the published command cannot verify there reaches a partner unchecked.`,
    ];
  }
  const readBackJob = jobs[readBackJobId];
  const violations = [];
  const here = `${file}: job \`${readBackJobId}\` reads the registry attestations back`;
  const needs = needsOf(readBackJob);
  const missing = attested.producers.filter(
    (producerId) => !needs.includes(producerId),
  );
  if (missing.length > 0) {
    violations.push(
      `${here} without waiting for ${list(missing)}, so it can run before the attestation it reads exists. List each job that publishes one in its \`needs\`.`,
    );
  }
  const waiting = Object.entries(jobs)
    .filter(([, other]) => needsOf(other).includes(readBackJobId))
    .map(([otherId]) => otherId);
  if (waiting.length > 0) {
    violations.push(
      `${here}, but ${list(waiting)} waits for it, so a read-back that fails stops that job after every image is published. No job waits for the read-back job.`,
    );
  }
  const permissions = readBackJob?.permissions;
  const readOnly =
    permissions !== null &&
    typeof permissions === "object" &&
    Object.keys(permissions).length === 1 &&
    permissions.contents === "read";
  if (!readOnly) {
    violations.push(
      `${here} under permissions other than \`contents: read\` alone. The images it reads are public, so it needs no write access and no token.`,
    );
  }
  if (
    readBackJob?.environment !== undefined ||
    SECRET_REFERENCE.test(JSON.stringify(readBackJob))
  ) {
    violations.push(
      `${here} with an environment or a secret. The images it reads are public, so it needs neither.`,
    );
  }
  if (SECRET_REFERENCE.test(JSON.stringify(workflowEnv ?? null))) {
    violations.push(
      `${here} under a workflow-level \`env\` that references a secret, which every job inherits. The images it reads are public, so it needs no secret.`,
    );
  }
  // Each attested image reaches the same read-back job, so a finding on the
  // job is reported once.
  return violations.filter((violation) => {
    if (reported.has(violation)) return false;
    reported.add(violation);
    return true;
  });
}

/**
 * Every way a workflow's publish sequence lets a pushed image exist unsigned,
 * unverified or unattested while another build runs, or verified by a command
 * other than the published one. Empty means each pushed image is signed,
 * verified against the published `--certificate-` pair, and attested before any
 * later build starts. `published` is that pair, from
 * `publishedCertificatePair`; a value it leaves absent is one the document does
 * not publish, so a step is held only to holding the argument at all.
 */
export function publishSequenceViolations(source, file, published = {}) {
  const document = parseWorkflow(file, source);
  const jobs = document?.jobs;
  const violations = [];
  const reportedReadBack = new Set();
  let pushed = 0;
  let runsReadBackScript = false;

  for (const [jobId, job] of Object.entries(jobs ?? {})) {
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    const classified = steps.map((step, index) => ({
      index,
      name: stepName(step),
      ...classifyStep(step),
    }));
    const builds = classified.filter((step) => step.role === "build");
    const where = (step) => `${step.name} in job \`${jobId}\``;
    const pushedIds = new Set();
    let jobPushes = false;

    for (const build of builds) {
      const state = pushState(build.push);
      if (state === "unknown") {
        violations.push(
          `${file}: ${where(build)} sets \`push: ${build.push}\`, which this check cannot read as pushed or held. Write a literal true or false, so whether the step publishes an image stays clear here.`,
        );
        continue;
      }
      if (state === "held") continue;
      pushed += 1;
      jobPushes = true;

      const [id] = build.ids;
      if (id === undefined) {
        violations.push(
          `${file}: ${where(build)} pushes an image but carries no \`id:\`, so no signing, verification or attestation step can name the digest it published.`,
        );
        continue;
      }
      pushedIds.add(id);

      const nextBuild = builds.find((step) => step.index > build.index);
      const limit = nextBuild === undefined ? steps.length : nextBuild.index;
      const before =
        nextBuild === undefined
          ? "the job ends"
          : `${nextBuild.name} starts the next image build`;
      const found = {};
      for (const role of SIGNING_ROLES) {
        found[role] = classified.find(
          (step) =>
            step.role === role &&
            step.index > build.index &&
            step.index < limit &&
            step.ids.includes(id),
        );
        if (found[role] === undefined) {
          violations.push(
            `${file}: the image ${where(build)} pushes is not ${ROLE_WORDS[role]} -- by a step naming \`steps.${id}.outputs.digest\` -- before ${before}. Each pushed image is signed, verified and attested as a unit immediately after its own push, so the window in which a published image is unsigned is its own signing step and never another artifact's build.`,
          );
        }
      }
      if (
        found.sign !== undefined &&
        found.verify !== undefined &&
        found.verify.index < found.sign.index
      ) {
        violations.push(
          `${file}: ${where(found.verify)} verifies \`steps.${id}.outputs.digest\` before ${where(found.sign)} signs it, so it checks a signature that does not exist yet.`,
        );
      }
    }

    const attestsToRegistry = classified.some(
      (step) => step.role === "attest" && step.toRegistry,
    );
    for (const step of classified) {
      if (step.role === "readBack") {
        runsReadBackScript = true;
        if (jobPushes || attestsToRegistry) {
          violations.push(
            `${file}: ${where(step)} runs the read-back script in job \`${jobId}\`, which also publishes, so a read-back that fails stops the pushes and jobs that come after it. Read it back in a job that no other job waits for.`,
          );
        }
        continue;
      }
      if (!CHECKED_ROLES.includes(step.role)) continue;
      if (
        step.role === "verifyAttestation" &&
        (jobPushes || attestsToRegistry)
      ) {
        violations.push(
          `${file}: ${where(step)} reads an attestation back in job \`${jobId}\`, which also publishes one, so a read-back that fails stops the pushes and jobs that come after it. Read it back in a job that no other job waits for.`,
        );
        continue;
      }
      if (step.role === "attest" && step.toRegistry) {
        violations.push(
          ...registryReadBackViolations({
            jobs,
            jobId,
            step: steps[step.index],
            where: where(step),
            file,
            reported: reportedReadBack,
            workflowEnv: document?.env,
          }),
        );
      }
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
      if (!step.ids.some((id) => pushedIds.has(id))) {
        violations.push(
          `${file}: ${where(step)} names ${step.ids.length === 0 ? "no step digest at all" : `${list(step.ids.map((id) => `steps.${id}.outputs.digest`))}, which no pushing build in this job produces`}, so what it covers cannot be read from this file.`,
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

  if (runsReadBackScript) {
    for (const [pin, flag, value] of [
      [
        "identity",
        "--certificate-identity-regexp",
        CERTIFICATE_IDENTITY_REGEXP,
      ],
      ["issuer", "--certificate-oidc-issuer", CERTIFICATE_OIDC_ISSUER],
    ]) {
      if (published[pin] === undefined || published[pin] === value) continue;
      violations.push(
        `${file} runs scripts/release-read-back.mjs, which verifies with \`${flag} ${value}\`, but ${RELEASES_DOC} publishes \`${published[pin]}\`. The read-back would check the release against a pin no partner runs.`,
      );
    }
  }

  if (pushed === 0) {
    // First, because every other violation collected above is downstream of it:
    // with nothing published, the sequence rule is measuring nothing.
    violations.unshift(
      `${file}: no step pushes an image, so nothing here is signed, verified or attested. Either the release no longer publishes one, or the step shapes this check reads (\`${BUILD_ACTION}\` with \`push: true\`) have moved and the rule is measuring nothing.`,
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
      `${RELEASES_DOC} publishes no \`--certificate-identity-regexp\`, so there is no pinned signer for ${workflowPath} to be held to. The verification command a partner runs is what this check couples to the workflow.`,
    );
  }
  if (workflow.identities.length === 0) {
    violations.push(
      `${workflowPath} runs no \`cosign verify --certificate-identity-regexp\`, so a release publishes an image without ever checking that the command ${RELEASES_DOC} publishes verifies it.`,
    );
  }

  const identities = [...new Set([...doc.identities, ...workflow.identities])];
  const issuers = [...new Set([...doc.issuers, ...workflow.issuers])];
  if (identities.length > 1) {
    violations.push(
      `${RELEASES_DOC} and ${workflowPath} carry ${identities.length} different \`--certificate-identity-regexp\` values between them: ${list(identities)}. The release verifies its own signature with one of them and the partner runs another.`,
    );
  }
  if (issuers.length > 1) {
    violations.push(
      `${RELEASES_DOC} and ${workflowPath} carry ${issuers.length} different \`--certificate-oidc-issuer\` values between them: ${list(issuers)}.`,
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
      `Neither ${RELEASES_DOC} nor ${workflowPath} pins \`--certificate-oidc-issuer\`. Both \`--certificate-\` arguments are required: an identity pattern alone is satisfied by a certificate any issuer minted.`,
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
        `${RELEASES_DOC} publishes \`--signer-workflow ${signer}\`, which ${named.problem}, so this check cannot tell which workflow it names.`,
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
      `${RELEASES_DOC} publishes \`--signer-workflow ${signer}\`, naming the workflow \`${named.workflowPath}\`, but the workflow that attests the release images is \`${workflowPath}\`. The attestation records the path of the workflow whose run produced it, so the published command reports no matching attestation for an image every release attests.`,
    );
  }
  if (!namesSigner && !signerReported) {
    violations.push(
      `${RELEASES_DOC} publishes no \`--signer-workflow\` naming ${workflowPath}, so its attestation command for a release is not tied to ${workflowPath}: with \`--repo\` alone, an attestation from any workflow in this repository satisfies it. Add \`--signer-workflow\` naming ${workflowPath} to that command, or, if the command has moved, update this check to read it where it is.`,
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
        ? `${RELEASES_DOC} publishes no \`--certificate-identity\`, so the manifest of a main deploy has no pinned signer for ${workflowPath} to be held to. Its \`cosign verify-blob\` command names the identity \`.../${expected}\` exactly.`
        : `${RELEASES_DOC} publishes ${published.length} different \`--certificate-identity\` values: ${list(published)}. The manifest of a main deploy is signed under one identity, \`.../${expected}\`, and this check holds no other signer an exact identity could name.`,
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
      `${file}: ${where} verifies the manifest without \`--certificate-identity\`, so it does not run the command ${RELEASES_DOC} publishes.`,
    );
  }
  for (const value of new Set(identities)) {
    if (identity === undefined || value === identity) continue;
    violations.push(
      `${file}: ${where} verifies the manifest with \`--certificate-identity ${value}\`, but ${RELEASES_DOC} publishes \`${identity}\`. The workflow would check its own signature against a pin no partner runs.`,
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
      `${RELEASES_DOC} publishes no \`--signer-workflow\` naming ${workflowPath}, so the attestation command for the manifest of a main deploy is satisfied by an attestation from any workflow in this repository.`,
    );
  }
  if (workflowSource === undefined) {
    violations.push(
      `${workflowPath} does not exist, so nothing signs the manifest of a main deploy that ${RELEASES_DOC} tells a partner to verify.`,
    );
    return violations;
  }

  const document = parseWorkflow(workflowPath, workflowSource);
  const branches = [document?.on?.push?.branches ?? []].flat();
  if (!branches.includes("main")) {
    violations.push(
      `${workflowPath} does not trigger on a push to \`main\`, so no run signs under the identity ${RELEASES_DOC} publishes at \`${MAIN_DEPLOY_REF}\`.`,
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
  const docSource = readFileSync(resolve(root, RELEASES_DOC), "utf8");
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
      `\nThe signature and attestation a release produces and the commands ${RELEASES_DOC} publishes for them name one signer, which is the signing workflow's path plus its tag trigger; the manifest of a main deploy names ${MAIN_DEPLOY_WORKFLOW} at ${MAIN_DEPLOY_REF}. Change one and change all of them in the same edit.`,
    );
    process.exit(1);
  }
  console.log(
    `Release signing check passed: ${workflowPath} verifies each image it publishes against \`${identity}\`, the identity ${RELEASES_DOC} publishes, and signs, verifies and attests each pushed image before the next build, then reads each registry attestation back in a job no other job waits for. The attestation command ${RELEASES_DOC} publishes names the same workflow. ${MAIN_DEPLOY_WORKFLOW} signs the manifest of a main deploy only at ${MAIN_DEPLOY_REF}, and verifies it against the identity published for it.`,
  );
}
