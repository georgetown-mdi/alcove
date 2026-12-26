import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  ACTIONS_OIDC_ISSUER,
  MAIN_DEPLOY_REF,
  MAIN_DEPLOY_WORKFLOW,
  RELEASES_DOC,
  certificateFlags,
  couplingViolations,
  exactCertificateIdentities,
  findSigningWorkflow,
  mainDeployViolations,
  parseExactIdentity,
  parseSignerIdentity,
  parseSignerWorkflow,
  publishSequenceViolations,
  publishedCertificatePair,
  refPatternAlternatives,
  refPatternForTagFilter,
  releaseSigningReport,
  signerWorkflows,
  tagFilters,
  unescapeRegexLiteral,
} from "./check-release-signing.mjs";
import { parseWorkflow } from "./lib/workflows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = resolve(here, "check-release-signing.mjs");

const readRoot = (relative) =>
  readFileSync(resolve(repoRoot, relative), "utf8");

// The rule reads a parsed workflow; each case states the source it stands for.
const tagFiltersIn = (source) =>
  tagFilters(parseWorkflow("fixture.yaml", source));

const RELEASE_WORKFLOW = ".github/workflows/release.yaml";
const releaseWorkflowSource = readRoot(RELEASE_WORKFLOW);
const releasesDocSource = readRoot(RELEASES_DOC);

// The committed identity and attestation signer, read rather than transcribed:
// a fixture that held its own copy would keep passing after the published
// one moved.
const [IDENTITY] = certificateFlags(releasesDocSource).identities;
const [SIGNER_WORKFLOW] = signerWorkflows(releasesDocSource);
const TAG_FILTER = "v[0-9]+.[0-9]+.[0-9]+";
const TAG_FILTERS = [
  TAG_FILTER,
  `${TAG_FILTER}-beta.[0-9]+`,
  `${TAG_FILTER}-rc.[0-9]+`,
];
const REF_PATTERN = "v[0-9]+\\.[0-9]+\\.[0-9]+(-(beta|rc)\\.[0-9]+)?";

/** A build step pushing by digest for `true`, or else with `push:` as given. */
const buildStep = (id, push) =>
  [
    `      - name: Build ${id}`,
    `        id: ${id}`,
    "        uses: docker/build-push-action@v7",
    "        with:",
    push === true
      ? "          outputs: type=image,name=ghcr.io/georgetown-mdi/alcove,push-by-digest=true,push=true"
      : `          push: ${push}`,
  ].join("\n");

const tagStep = (id) =>
  [
    `      - name: Tag ${id}`,
    "        run: |",
    "          docker buildx imagetools create --tag ghcr.io/georgetown-mdi/alcove:1.2.3 \\",
    `            ghcr.io/georgetown-mdi/alcove@\${{ steps.${id}.outputs.digest }}`,
  ].join("\n");

const signStep = (id) =>
  [
    `      - name: Sign ${id}`,
    "        run: |",
    "          cosign sign --yes \\",
    `            ghcr.io/georgetown-mdi/alcove@\${{ steps.${id}.outputs.digest }}`,
  ].join("\n");

const verifyStep = (
  id,
  { identity = IDENTITY, issuer = ACTIONS_OIDC_ISSUER } = {},
) =>
  [
    `      - name: Verify ${id}`,
    "        run: |",
    "          cosign verify \\",
    `            --certificate-identity-regexp '${identity}' \\`,
    `            --certificate-oidc-issuer ${issuer} \\`,
    `            ghcr.io/georgetown-mdi/alcove@\${{ steps.${id}.outputs.digest }}`,
  ].join("\n");

const verifyStepWithoutArguments = (id) =>
  verifyStep(id)
    .split("\n")
    .filter((line) => !line.includes("--certificate-"))
    .join("\n");

// The pair of `--certificate-` lines as release.yaml holds them, matched once
// so a mutation strips exactly the first verify step's copy and leaves the
// variant's in place.
const CERTIFICATE_ARGUMENT_LINES =
  /^ *--certificate-identity-regexp '[^']*' \\\n *--certificate-oidc-issuer \S+ \\\n/m;

const attestStep = (id) =>
  [
    `      - name: Attest ${id}`,
    "        uses: actions/attest-build-provenance@v4",
    "        with:",
    "          subject-name: ghcr.io/georgetown-mdi/alcove",
    `          subject-digest: \${{ steps.${id}.outputs.digest }}`,
  ].join("\n");

const workflow = ({ tags = TAG_FILTERS, steps, jobOutputs = {} }) =>
  [
    "name: Release",
    "on:",
    "  push:",
    "    tags:",
    ...tags.map((tag) => `      - "${tag}"`),
    "jobs:",
    "  publish:",
    `    outputs: ${JSON.stringify(jobOutputs)}`,
    "    steps:",
    ...steps,
    "",
  ].join("\n");

/** The publish sequence as release.yaml holds it: every tag last. */
const orderedSteps = [
  buildStep("build", true),
  buildStep("build_fips", true),
  signStep("build"),
  verifyStep("build"),
  attestStep("build"),
  signStep("build_fips"),
  verifyStep("build_fips"),
  attestStep("build_fips"),
  tagStep("build"),
  tagStep("build_fips"),
];

const doc = ({
  identity = IDENTITY,
  issuer = ACTIONS_OIDC_ISSUER,
  signerWorkflow = SIGNER_WORKFLOW,
} = {}) =>
  [
    "## Verifying a Release",
    "",
    "```sh",
    "cosign verify \\",
    `  --certificate-identity-regexp '${identity}' \\`,
    `  --certificate-oidc-issuer ${issuer} \\`,
    "  ghcr.io/georgetown-mdi/alcove:X.Y.Z",
    "```",
    "",
    "### Build provenance",
    "",
    "```sh",
    "gh attestation verify oci://ghcr.io/georgetown-mdi/alcove@sha256:... \\",
    "  --repo georgetown-mdi/alcove \\",
    `  --signer-workflow ${signerWorkflow}`,
    "```",
    "",
  ].join("\n");

// The pair a verify step is held to, derived from the same fixture document the
// coupling rules read rather than transcribed beside it.
const PUBLISHED = publishedCertificatePair(doc());

const coupling = (overrides = {}) =>
  couplingViolations({
    workflowPath: RELEASE_WORKFLOW,
    workflowSource: workflow({ steps: orderedSteps }),
    docSource: doc(),
    ...overrides,
  });

// The manifest of a main deploy: its committed identity and attestation
// signer, read rather than transcribed, as above.
const mainDeploySource = readRoot(MAIN_DEPLOY_WORKFLOW);
const [MAIN_DEPLOY_IDENTITY] = exactCertificateIdentities(releasesDocSource);
const MAIN_DEPLOY_SIGNER = signerWorkflows(releasesDocSource).find(
  (signer) => parseSignerWorkflow(signer).workflowPath === MAIN_DEPLOY_WORKFLOW,
);
const MAIN_GATE = `github.ref == '${MAIN_DEPLOY_REF}'`;

const mainDeployDoc = ({
  identity = MAIN_DEPLOY_IDENTITY,
  signerWorkflow = MAIN_DEPLOY_SIGNER,
} = {}) =>
  [
    "#### The manifest of a `main` deploy",
    "",
    "```sh",
    "cosign verify-blob \\",
    '  --bundle "m.json.sigstore.json" \\',
    `  --certificate-identity ${identity} \\`,
    `  --certificate-oidc-issuer ${ACTIONS_OIDC_ISSUER} \\`,
    '  "m.json"',
    "gh attestation verify m.json \\",
    "  --repo georgetown-mdi/alcove \\",
    `  --signer-workflow ${signerWorkflow}`,
    "```",
    "",
  ].join("\n");

const verifyBlobStep = ({
  identity = `--certificate-identity ${MAIN_DEPLOY_IDENTITY}`,
  issuer = `--certificate-oidc-issuer ${ACTIONS_OIDC_ISSUER}`,
} = {}) =>
  [
    "      - name: Verify the signature just produced",
    "        run: |",
    "          cosign verify-blob \\",
    '            --bundle "m.json.sigstore.json" \\',
    ...[identity, issuer]
      .filter((line) => line !== "")
      .map((line) => `            ${line} \\`),
    "            m.json",
  ].join("\n");

const signBlobStep = [
  "      - name: Sign the manifest",
  "        run: |",
  '          cosign sign-blob --yes --bundle "m.json.sigstore.json" m.json',
].join("\n");

const fileAttest = [
  "      - name: Attest the manifest's build provenance",
  "        uses: actions/attest-build-provenance@v4",
  "        with:",
  "          subject-path: m.json",
].join("\n");

const mainDeployWorkflow = ({
  branches = "[main, staging]",
  gate = MAIN_GATE,
  steps = [signBlobStep, verifyBlobStep(), fileAttest],
} = {}) =>
  [
    "name: Deploy to Cloudflare Pages",
    "on:",
    "  push:",
    `    branches: ${branches}`,
    "jobs:",
    "  hosted-manifest-sign:",
    ...(gate === null ? [] : [`    if: ${gate}`]),
    "    steps:",
    ...steps,
    "",
  ].join("\n");

const mainDeploy = (overrides = {}) =>
  mainDeployViolations({
    workflowSource: mainDeployWorkflow(),
    docSource: mainDeployDoc(),
    ...overrides,
  });

describe("the certificate arguments a source publishes", () => {
  it("reads every occurrence of both flags", () => {
    // The document publishes the command three times -- the image, the FIPS
    // variant, and a setup script's digest -- and every copy is one of the values
    // the agreement rule holds together.
    const { identities, issuers } = certificateFlags(releasesDocSource);
    expect(identities.length).toBeGreaterThan(1);
    expect(new Set(identities).size).toBe(1);
    expect(new Set(issuers)).toEqual(new Set([ACTIONS_OIDC_ISSUER]));
  });

  it("reads none from a source holding neither", () => {
    expect(certificateFlags("cosign sign --yes image@sha256:abc")).toEqual({
      identities: [],
      issuers: [],
    });
  });
});

describe("the literal a signer path is made of", () => {
  it("unescapes an escaped dot and passes path characters through", () => {
    expect(
      unescapeRegexLiteral(
        "georgetown-mdi/alcove/\\.github/workflows/a_b.yaml".replace(
          ".yaml",
          "\\.yaml",
        ),
      ),
    ).toEqual({ literal: "georgetown-mdi/alcove/.github/workflows/a_b.yaml" });
  });

  it("refuses an unescaped dot, which matches any character", () => {
    // The loosening the document warns about, one character at a time: an
    // unescaped `.` in the workflow path accepts `release-yaml`, `releaseXyaml`
    // and every other single character in that position.
    const { problem } = unescapeRegexLiteral("owner/repo/release.yaml");
    expect(problem).toContain("metacharacter");
  });

  it("refuses a quantifier, a class, and an escape it does not read", () => {
    for (const fragment of [
      "owner/repo/.*",
      "owner/repo/[a-z]+",
      "owner/\\w+",
    ]) {
      expect(unescapeRegexLiteral(fragment).problem).toBeDefined();
    }
  });
});

describe("the signer a published identity names", () => {
  it("decomposes the committed pattern", () => {
    expect(parseSignerIdentity(IDENTITY)).toEqual({
      repository: "georgetown-mdi/alcove",
      workflowPath: RELEASE_WORKFLOW,
      refPattern: REF_PATTERN,
    });
  });

  it("refuses a pattern anchored at neither end or at one", () => {
    // An unanchored pattern is satisfied by any identity containing the published
    // one as a substring -- a fork whose repository name ends in `alcove`, or a
    // ref that merely starts with a release tag.
    for (const pattern of [
      IDENTITY.slice(1),
      IDENTITY.slice(0, -1),
      IDENTITY.slice(1, -1),
    ]) {
      expect(parseSignerIdentity(pattern).problem).toContain("shape");
    }
  });

  it("refuses a pattern over another host or another ref namespace", () => {
    for (const pattern of [
      IDENTITY.replace("github\\.com", "github\\.example"),
      IDENTITY.replace("refs/tags", "refs/heads"),
    ]) {
      expect(parseSignerIdentity(pattern).problem).toContain("shape");
    }
  });

  it("refuses a pattern that is not a regular expression at all", () => {
    expect(
      parseSignerIdentity("^https://github\\.com/a/b/c@refs/tags/(v$").problem,
    ).toContain("valid regular expression");
  });

  it("refuses a subject that is not an owner/repo/path triple", () => {
    expect(
      parseSignerIdentity("^https://github\\.com/owner/repo@refs/tags/v1$")
        .problem,
    ).toContain("triple");
  });
});

describe("a tag filter as a regular expression", () => {
  it("escapes the dots and leaves the rest alone", () => {
    expect(refPatternForTagFilter(TAG_FILTER)).toEqual({
      pattern: "v[0-9]+\\.[0-9]+\\.[0-9]+",
    });
  });

  it("refuses the filter characters a regular expression reads differently", () => {
    // `*` and `?` are the pair that matter: both are glob wildcards and both are
    // quantifiers here, so translating one on a guess would compare a pattern
    // against refs it does not admit.
    for (const filter of ["v*", "v?.?.?", "v{1,2}", "v!x"]) {
      expect(refPatternForTagFilter(filter).problem).toBeDefined();
    }
  });

  it("refuses an empty or absent filter", () => {
    for (const filter of ["", undefined, 7]) {
      expect(refPatternForTagFilter(filter).problem).toBeDefined();
    }
  });
});

describe("the alternatives an identity's tag pattern names", () => {
  it("expands the committed pattern into a release and the two prerelease forms", () => {
    expect(refPatternAlternatives(REF_PATTERN)).toEqual({
      alternatives: TAG_FILTERS.map(
        (filter) => refPatternForTagFilter(filter).pattern,
      ),
    });
  });

  it("expands a non-capturing group, a nested optional group, and an empty branch", () => {
    expect(refPatternAlternatives("v1(?:-(a|b)(\\.x)?|)")).toEqual({
      alternatives: ["v1-a", "v1-a\\.x", "v1-b", "v1-b\\.x", "v1"],
    });
  });

  it("keeps a character class whole, parentheses inside it included", () => {
    expect(refPatternAlternatives("v[()|]")).toEqual({
      alternatives: ["v[()|]"],
    });
  });

  it("refuses a `|` outside a group, which unanchors the identity", () => {
    // `^...@refs/tags/v1|.*$` is `(^...v1)|(.*$)`: its second half accepts a
    // certificate naming any ref of any repository.
    expect(refPatternAlternatives("v1|.*").problem).toContain(
      "outside a group",
    );
  });

  it("refuses a quantified group, a lookaround, and an unbalanced group", () => {
    for (const pattern of [
      "v(1|2)+",
      "v(1|2)*",
      "v(1|2){2}",
      "v(1|2)?+",
      "v(?=1)1",
      "v(1",
      "v1)",
      "v[]1]",
      "v[1",
    ]) {
      expect(refPatternAlternatives(pattern).problem, pattern).toBeDefined();
    }
  });
});

describe("the tag trigger a workflow declares", () => {
  it("reads the committed release trigger", () => {
    expect(tagFiltersIn(releaseWorkflowSource)).toEqual(TAG_FILTERS);
  });

  it("reads a scalar filter and an absent trigger", () => {
    expect(tagFiltersIn("on:\n  push:\n    tags: v*\n")).toEqual(["v*"]);
    expect(tagFiltersIn("on:\n  pull_request:\n")).toEqual([]);
  });
});

describe("the coupling between the published commands and the signer", () => {
  it("passes a document and a workflow naming one signer", () => {
    expect(coupling()).toEqual([]);
  });

  it("fails a workflow renamed out from under the published commands", () => {
    // The rename half of the drift, which costs both published commands: the
    // document keeps naming the old path while GitHub writes the new one into
    // every certificate and every attestation.
    const violations = coupling({
      workflowPath: ".github/workflows/publish.yaml",
    });
    expect(violations).toHaveLength(2);
    for (const violation of violations) {
      expect(violation).toContain("publish.yaml");
      expect(violation).toContain(RELEASE_WORKFLOW);
    }
  });

  it("fails a tag trigger widened out from under it", () => {
    // The trigger half: a release run from `release-1.2.3` signs an image the
    // published command refuses.
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        tags: ["release-[0-9]+.[0-9]+.[0-9]+"],
        steps: orderedSteps,
      }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("release-[0-9]+.[0-9]+.[0-9]+");
    expect(violation).toContain("v[0-9]+\\.[0-9]+\\.[0-9]+");
  });

  it("fails a trigger it cannot compare, rather than guessing", () => {
    const [violation] = coupling({
      workflowSource: workflow({ tags: ["v*"], steps: orderedSteps }),
    });
    expect(violation).toContain("`*`");
  });

  it("passes the filters in any order", () => {
    expect(
      coupling({
        workflowSource: workflow({
          tags: [...TAG_FILTERS].reverse(),
          steps: orderedSteps,
        }),
      }),
    ).toEqual([]);
  });

  it("fails a trigger having no filter", () => {
    const [violation, ...rest] = coupling({
      workflowSource: workflow({ tags: [], steps: orderedSteps }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("no tag filter");
  });

  it("fails a filter the identity does not admit", () => {
    // A release run from `v1.2` signs an image the published command refuses.
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        tags: [...TAG_FILTERS, "v[0-9]+.[0-9]+"],
        steps: orderedSteps,
      }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("`v[0-9]+.[0-9]+`");
    expect(violation).toContain("does not admit");
  });

  it("fails an identity admitting a prerelease form no filter triggers on", () => {
    // Dropping the rc filter leaves the published pattern accepting an rc ref
    // no release runs from.
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        tags: TAG_FILTERS.slice(0, 2),
        steps: orderedSteps,
      }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("-rc\\.[0-9]+");
    expect(violation).toContain("no tag filter triggers on");
  });

  it("fails an identity widened past the filters, in the document and the workflow alike", () => {
    const widened = IDENTITY.replace("(beta|rc)", "(alpha|beta|rc)");
    expect(widened).not.toBe(IDENTITY);
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        steps: orderedSteps.map((step) => step.replace(IDENTITY, widened)),
      }),
      docSource: doc({ identity: widened }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("-alpha\\.[0-9]+");
  });

  it("fails an identity with a `|` outside a group", () => {
    const unanchored = IDENTITY.replace(/\$$/, "|.*$");
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        steps: orderedSteps.map((step) => step.replace(IDENTITY, unanchored)),
      }),
      docSource: doc({ identity: unanchored }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("outside a group");
  });

  it("fails a self-verify step having a different identity from the document", () => {
    // The failure the self-verify would otherwise hide: the release verifies
    // itself against a pattern nobody publishes and passes, while the command
    // the partner runs refuses the same signature.
    const [violation, ...rest] = coupling({
      workflowSource: workflow({
        steps: [
          buildStep("build", true),
          signStep("build"),
          verifyStep("build", {
            identity: IDENTITY.replace("alcove", "other-repo"),
          }),
          attestStep("build"),
        ],
      }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("different");
    expect(violation).toContain("alcove");
  });

  it("fails an issuer no GitHub Actions certificate has", () => {
    const violations = coupling({
      workflowSource: workflow({
        steps: [
          buildStep("build", true),
          signStep("build"),
          verifyStep("build", { issuer: "https://accounts.google.com" }),
          attestStep("build"),
        ],
      }),
    });
    expect(violations.join("\n")).toContain("accounts.google.com");
    expect(violations.join("\n")).toContain(ACTIONS_OIDC_ISSUER);
  });

  it("fails a document that publishes no pinned identity", () => {
    const [violation] = coupling({ docSource: "## Verifying a Release\n" });
    expect(violation).toContain(RELEASES_DOC);
  });

  it("fails a workflow that never verifies what it signed", () => {
    const [violation] = coupling({
      workflowSource: workflow({
        steps: [
          buildStep("build", true),
          signStep("build"),
          attestStep("build"),
        ],
      }),
    });
    expect(violation).toContain("cosign verify");
  });

  it("fails a command missing the issuer argument entirely", () => {
    const withoutIssuer = doc().replace(
      `  --certificate-oidc-issuer ${ACTIONS_OIDC_ISSUER} \\\n`,
      "",
    );
    const [violation] = coupling({
      docSource: withoutIssuer,
      workflowSource: workflow({
        steps: [
          buildStep("build", true),
          signStep("build"),
          verifyStep("build").replace(
            `            --certificate-oidc-issuer ${ACTIONS_OIDC_ISSUER} \\\n`,
            "",
          ),
          attestStep("build"),
        ],
      }),
    });
    expect(violation).toContain("--certificate-oidc-issuer");
  });
});

describe("the attestation command the document publishes", () => {
  it("reads the workflow the committed command names", () => {
    // Two commands for the Alcove images, one for each registry, one for the
    // SFTP relay image, one for a release's hosted app manifest, and one for a
    // main deploy's.
    expect(signerWorkflows(releasesDocSource)).toEqual([
      SIGNER_WORKFLOW,
      SIGNER_WORKFLOW,
      SIGNER_WORKFLOW,
      SIGNER_WORKFLOW,
      MAIN_DEPLOY_SIGNER,
    ]);
    expect(parseSignerWorkflow(SIGNER_WORKFLOW)).toEqual({
      workflowPath: RELEASE_WORKFLOW,
    });
  });

  it("leaves a command naming the main-deploy workflow to its own rules", () => {
    expect(coupling({ docSource: `${doc()}\n${mainDeployDoc()}` })).toEqual([]);
  });

  it("fails a document whose only signer workflow is the main deploy's", () => {
    const [violation, ...rest] = coupling({
      docSource: doc({ signerWorkflow: MAIN_DEPLOY_SIGNER }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("--signer-workflow");
    expect(violation).toContain(RELEASE_WORKFLOW);
  });

  it("reads no value from a document publishing no such command", () => {
    expect(signerWorkflows("### Build provenance\n")).toEqual([]);
  });

  it("fails a command naming a workflow other than the signer", () => {
    // The drift the signature rules cannot see: the attestation command names
    // a workflow of its own, so it keeps pointing at the old path through a
    // rename the cosign identity was corrected for.
    const [violation, ...rest] = coupling({
      docSource: doc({
        signerWorkflow: SIGNER_WORKFLOW.replace("release.yaml", "publish.yaml"),
      }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("publish.yaml");
    expect(violation).toContain(RELEASE_WORKFLOW);
  });

  it("fails a document that names no signer workflow at all", () => {
    const [violation, ...rest] = coupling({
      docSource: doc().replace(/^ *--signer-workflow.*\n/m, ""),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("--signer-workflow");
    expect(violation).toContain(RELEASE_WORKFLOW);
  });

  it("fails a value that is not an owner/repo/workflow-path triple", () => {
    for (const value of [
      "release.yaml",
      "georgetown-mdi/alcove",
      SIGNER_WORKFLOW.replace("alcove/", "alcove//"),
    ]) {
      const [violation, ...rest] = coupling({
        docSource: doc({ signerWorkflow: value }),
      });
      expect(rest).toEqual([]);
      expect(violation).toContain("triple");
    }
  });
});

describe("the publish sequence", () => {
  const sequence = (steps, jobOutputs) =>
    publishSequenceViolations(
      workflow({ steps, jobOutputs }),
      "fixture.yaml",
      PUBLISHED,
    );
  const signed = (id) => [signStep(id), verifyStep(id), attestStep(id)];

  it("passes the committed release workflow", () => {
    expect(
      publishSequenceViolations(
        releaseWorkflowSource,
        RELEASE_WORKFLOW,
        publishedCertificatePair(releasesDocSource),
      ),
    ).toEqual([]);
  });

  it("passes images signed, verified and attested before either is tagged", () => {
    expect(sequence(orderedSteps)).toEqual([]);
  });

  it("fails an image tagged before it is signed, verified and attested", () => {
    const violations = sequence([
      buildStep("build", true),
      tagStep("build"),
      ...signed("build"),
    ]);
    expect(violations).toHaveLength(3);
    for (const violation of violations) {
      expect(violation).toContain("steps.build.outputs.digest");
      expect(violation).toContain('before "Tag build"');
    }
  });

  it("fails one image tagged while a later one is still unsigned", () => {
    const violations = sequence([
      buildStep("build", true),
      buildStep("build_fips", true),
      ...signed("build"),
      tagStep("build"),
      ...signed("build_fips"),
      tagStep("build_fips"),
    ]);
    expect(violations).toHaveLength(3);
    for (const violation of violations) {
      expect(violation).toContain("steps.build_fips.outputs.digest");
      expect(violation).toContain('before "Tag build"');
    }
  });

  it("fails a tagged image that is never signed, verified or attested", () => {
    expect(sequence([buildStep("build", true), tagStep("build")])).toHaveLength(
      3,
    );
    const [violation, ...rest] = sequence([
      buildStep("build", true),
      signStep("build"),
      attestStep("build"),
      tagStep("build"),
    ]);
    expect(rest).toEqual([]);
    expect(violation).toContain("not verified against the published identity");
  });

  it("fails an unsigned digest the job hands to a later one", () => {
    const violations = sequence(orderedSteps, {
      relay_digest: "${{ steps.build_relay.outputs.digest }}",
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("no pushing step in this job produces");
    expect(
      sequence([buildStep("build_relay", true), ...orderedSteps], {
        relay_digest: "${{ steps.build_relay.outputs.digest }}",
      }),
    ).toHaveLength(3);
  });

  it("fails a verification placed before the signature it checks", () => {
    const [violation] = sequence([
      buildStep("build", true),
      verifyStep("build"),
      signStep("build"),
      attestStep("build"),
      tagStep("build"),
    ]);
    expect(violation).toContain("signature that does not exist yet");
  });

  it("fails a pushing build having no id", () => {
    const violations = sequence([
      buildStep("build", true).replace("        id: build\n", ""),
    ]);
    expect(violations.join("\n")).toContain("`id:`");
  });

  it("fails a signing step naming no pushed image", () => {
    const [violation] = sequence([...orderedSteps, signStep("nothing")]);
    expect(violation).toContain("nothing");
  });

  it("fails a tagging step naming no step digest, or one nothing pushed", () => {
    const unread = sequence([
      ...orderedSteps,
      tagStep("build").replace("@${{ steps.build.outputs.digest }}", ":1.2.3"),
    ]);
    expect(unread).toHaveLength(1);
    expect(unread[0]).toContain("names no digest a step of this job reports");
    const absent = sequence([...orderedSteps, tagStep("nothing")]);
    expect(absent).toHaveLength(1);
    expect(absent[0]).toContain("no pushing step in this job produces");
  });

  describe("over the images a tagging step names", () => {
    const SIGNED =
      "ghcr.io/georgetown-mdi/alcove@${{ steps.build.outputs.digest }}";
    const UNSIGNED =
      "ghcr.io/georgetown-mdi/alcove@${{ needs.build.outputs.default_amd64 }}";
    const tagging = (...lines) =>
      sequence([
        ...orderedSteps,
        [
          "      - name: Tag more",
          "        env:",
          `          IMAGE: ${UNSIGNED}`,
          "        run: |",
          ...lines.map((line) => `          ${line}`),
        ].join("\n"),
      ]);
    const create = "docker buildx imagetools create";
    const viaFunction = (...calls) => [
      "tag_image() {",
      "  tag_args=()",
      '  tag_args+=(--tag "$2")',
      `  ${create} "\${tag_args[@]}" "$1"`,
      "}",
      ...calls,
    ];

    it("passes a signed digest named directly or through a function", () => {
      expect(tagging(`${create} --tag alcove:1 "${SIGNED}"`)).toEqual([]);
      expect(tagging(...viaFunction(`tag_image ${SIGNED} alcove:1`))).toEqual(
        [],
      );
    });

    it("fails every other source, a signed digest beside it or not", () => {
      for (const lines of [
        [`${create} --tag alcove:1 ${UNSIGNED}`],
        [`${create} --tag alcove:1 ${SIGNED} ${UNSIGNED}`],
        [`${create} --tag alcove:1 ${SIGNED}`, `${create} --tag a:2 $IMAGE`],
        [`${create} --tag alcove:1 ${SIGNED} \\`, '  "${IMAGE}"'],
        ["docker buildx imagetools \\", `  create --tag alcove:1 ${UNSIGNED}`],
        [`${create} --tag "\${args[@]}" ${SIGNED}`],
        [`${create} --tag $IMAGE ${SIGNED}`],
        [`${create} --file image.json --tag alcove:1 ${SIGNED}`],
        [`${create} --tag alcove:1 "$1"`, `echo ${SIGNED}`],
        [`${create} --tag alcove:1`, `echo ${SIGNED}`],
        viaFunction(`tag_image ${SIGNED} a:1`, `tag_image ${UNSIGNED} a:2`),
        viaFunction(`tag_image ${SIGNED} a:1`, 'tag_image "${IMAGE}" a:2'),
        viaFunction(`tag_image ${SIGNED} a:1`, "tag_image"),
        viaFunction(`tag_image ${SIGNED} a:1`).with(1, 'tag_args=("${IMAGE}")'),
        viaFunction(`tag_image ${SIGNED} a:1`).with(
          1,
          'set -- "${IMAGE}" "$2"',
        ),
      ]) {
        const violations = tagging(...lines);
        expect(violations, lines.join("\n")).toHaveLength(1);
        expect(violations[0]).toContain('"Tag more" in job `publish` tags');
      }
    });
  });

  it("fails a push value it cannot read as pushed or held", () => {
    for (const step of [
      buildStep("build", "${{ inputs.publish }}"),
      buildStep("build", true).replace("push=true", "push=${{ inputs.push }}"),
      buildStep("build", true).replace("type=image", "${{ inputs.output }}"),
    ]) {
      const violations = sequence([step, ...signed("build"), tagStep("build")]);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("literal true or false");
    }
  });

  it("fails a build that pushes an image under a name", () => {
    const byDigest = buildStep("build", true);
    for (const step of [
      byDigest.replace(/ {10}outputs: .*/, "          push: true"),
      byDigest.replace("push-by-digest=true,", ""),
      byDigest.replace(/outputs: .*/, "outputs: type=registry"),
      byDigest.replace(
        / {10}outputs: (.*)/,
        "          outputs: |\n            type=docker\n            type=registry,name=ghcr.io/georgetown-mdi/alcove",
      ),
    ]) {
      expect(step).not.toBe(byDigest);
      const violations = sequence([step, ...signed("build"), tagStep("build")]);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("under a name before anything");
    }
    const tagged = sequence([
      `${byDigest}\n          tags: ghcr.io/georgetown-mdi/alcove:latest`,
      ...signed("build"),
      tagStep("build"),
    ]);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]).toContain("`tags:`");
  });

  it("fails a workflow in which nothing is tagged at all", () => {
    // The rule measuring nothing is itself a failure: a step shape that moved
    // would otherwise leave every assertion vacuously satisfied.
    for (const steps of [
      [buildStep("build", false), ...signed("build"), tagStep("build")],
      [buildStep("build", true), ...signed("build")],
    ]) {
      expect(sequence(steps)[0]).toContain("no step tags an image");
    }
  });

  it("holds the sequence per job rather than across the file", () => {
    // Two jobs each publishing one image is a shape the rule admits; a job's
    // steps run in its own order and nothing interleaves them.
    const source = [
      workflow({
        steps: [buildStep("build", true), ...signed("build"), tagStep("build")],
      }).trimEnd(),
      "  publish_variant:",
      "    steps:",
      buildStep("build_fips", true),
      ...signed("build_fips"),
      tagStep("build_fips"),
      "",
    ].join("\n");
    expect(publishSequenceViolations(source, "fixture.yaml")).toEqual([]);
  });

  describe("over a step merging builds into an index", () => {
    const indexStep = (tag = '--tag "${repository}@${digest}"') =>
      [
        "      - name: Merge the builds",
        "        id: index",
        "        run: |",
        '          docker buildx imagetools create --dry-run "${sources[@]}"',
        `          docker buildx imagetools create ${tag} "\${sources[@]}"`,
      ].join("\n");
    const named = (step, output) =>
      step.replaceAll(
        "steps.index.outputs.digest",
        `steps.index.outputs.${output}`,
      );
    const image = (output) =>
      signed("index").map((step) => named(step, output));
    const tag = (output) => named(tagStep("index"), output);

    it("passes every digest it reports signed before the first tag", () => {
      expect(
        sequence([
          indexStep(),
          ...image("default_digest"),
          ...image("fips_digest"),
          tag("default_digest"),
          tag("fips_digest"),
        ]),
      ).toEqual([]);
    });

    it("fails one of its digests tagged and never signed", () => {
      const violations = sequence([
        indexStep(),
        ...image("default_digest"),
        tag("default_digest"),
        tag("fips_digest"),
      ]);
      expect(violations).toHaveLength(3);
      for (const violation of violations) {
        expect(violation).toContain("steps.index.outputs.fips_digest");
      }
    });

    it("fails an index pushed under a tag, or under a name it cannot read", () => {
      const rest = [...image("default_digest"), tag("default_digest")];
      for (const flag of [
        "--tag ghcr.io/georgetown-mdi/alcove:latest",
        '--tag "${repository}@${digest}" -t "${repository}"',
        '--tag "${repository}@${digest}":latest',
        "--tag=ghcr.io/georgetown-mdi/alcove",
      ]) {
        const violations = sequence([indexStep(flag), ...rest]);
        expect(violations, flag).toHaveLength(1);
        expect(violations[0]).toContain("under a tag before anything");
      }
      const unread = sequence([indexStep('"${tag_args[@]}"'), ...rest]);
      expect(unread).toHaveLength(1);
      expect(unread[0]).toContain("no `--tag` this check can read");
    });
  });

  describe("in the committed workflow with a fault planted", () => {
    const TAG_STEP =
      /^ {6}- name: Tag the signed images\n(?: {8}.*\n|\n)+?(?=\n? {2}#)/m;
    const violationsOf = (source) => {
      expect(source).not.toBe(releaseWorkflowSource);
      return publishSequenceViolations(
        source,
        RELEASE_WORKFLOW,
        publishedCertificatePair(releasesDocSource),
      );
    };

    it("fails the tag step moved ahead of the signatures", () => {
      const [tag] = TAG_STEP.exec(releaseWorkflowSource);
      const moved = releaseWorkflowSource
        .replace(tag, "")
        .replace(/^ {6}- name: Sign the image\n/m, (sign) => `${tag}\n${sign}`);
      const violations = violationsOf(moved);
      // The signature, its verification and the attestation of four images.
      expect(violations).toHaveLength(12);
      for (const violation of violations) {
        expect(violation).toContain('"Tag the signed images"');
      }
    });

    const UNSIGNED =
      "ghcr.io/georgetown-mdi/alcove@${{ needs.build.outputs.default_amd64 }}";
    const plantedStep = [
      "      - name: Tag one build",
      "        run: |",
      "          docker buildx imagetools create \\",
      `            --tag ghcr.io/georgetown-mdi/alcove:1.2.3 ${UNSIGNED}`,
      "",
    ].join("\n");

    it("fails an unsigned build tagged in the publish job", () => {
      const [tag] = TAG_STEP.exec(releaseWorkflowSource);
      for (const [name, planted] of [
        ["Tag one build", `${tag.trimEnd()}\n\n${plantedStep}`],
        [
          "Tag the signed images",
          `${tag.trimEnd()}\n          tag_image ${UNSIGNED} "\${DEFAULT_TAGS}"\n`,
        ],
      ]) {
        const violations = violationsOf(
          releaseWorkflowSource.replace(tag, () => planted),
        );
        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain(`"${name}" in job \`publish\``);
        expect(violations[0]).toContain("needs.build.outputs.default_amd64");
      }
    });

    const SIGNED =
      "ghcr.io/georgetown-mdi/alcove@${{ steps.index.outputs.default_digest }}";
    const CREATE = "docker buildx imagetools create";

    it("fails an array of images the script does not start empty", () => {
      const [tag] = TAG_STEP.exec(releaseWorkflowSource);
      const expansion = `${CREATE} --tag alcove:1.2.3 ${SIGNED} "\${IMAGE[@]}"`;
      for (const lines of [[expansion], [expansion, "IMAGE=()"]]) {
        const step = [
          "      - name: Tag one build",
          "        env:",
          `          IMAGE: ${UNSIGNED}`,
          "        run: |",
          ...lines.map((line) => `          ${line}`),
          "",
        ].join("\n");
        const violations = violationsOf(
          releaseWorkflowSource.replace(
            tag,
            () => `${tag.trimEnd()}\n\n${step}`,
          ),
        );
        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain('"Tag one build" in job `publish`');
        expect(violations[0]).toContain("${IMAGE[@]}");
      }
    });

    it("fails a create another command adds arguments to", () => {
      const [tag] = TAG_STEP.exec(releaseWorkflowSource);
      const step = [
        "      - name: Tag one build",
        "        run: |",
        `          echo ${UNSIGNED} | xargs ${CREATE} --tag alcove:1.2.3 ${SIGNED}`,
        "",
      ].join("\n");
      for (const [name, source] of [
        [
          "Tag one build",
          releaseWorkflowSource.replace(
            tag,
            () => `${tag.trimEnd()}\n\n${step}`,
          ),
        ],
        [
          "Merge each image's two builds into one index",
          releaseWorkflowSource.replace(
            `${CREATE} --metadata-file`,
            () => `echo "\${FLAGS}" | xargs ${CREATE} --metadata-file`,
          ),
        ],
      ]) {
        const violations = violationsOf(source);
        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain(`"${name}" in job \`publish\``);
        expect(violations[0]).toContain("through another command");
      }
    });

    it("fails an unsigned build tagged in the scan job", () => {
      const violations = violationsOf(
        releaseWorkflowSource.replace(
          /^ {6}- name: Record the scan in the run summary\n/m,
          (step) => `${plantedStep}\n${step}`,
        ),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('"Tag one build" in job `scan`');
      expect(violations[0]).toContain("needs.build.outputs.default_amd64");
    });

    it("fails a build leg that pushes under a tag", () => {
      const violations = violationsOf(
        releaseWorkflowSource.replace("push-by-digest=true,", ""),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("in job `build`");
    });

    it("fails an index pushed under a tag", () => {
      const byDigest = '--tag "${repository}@${digest}"';
      for (const flags of [
        '--tag "${repository}:latest"',
        '--tag "${repository}:1.2.3@${digest}"',
        "--tag ghcr.io/georgetown-mdi/alcove:1.2.3@${digest}",
        `${byDigest} -tghcr.io/georgetown-mdi/alcove:1.2.3`,
        `${byDigest} -t"\${repository}:1.2.3"`,
        '-t "${repository}@${digest}"',
      ]) {
        const violations = violationsOf(
          releaseWorkflowSource.replace(byDigest, () => flags),
        );
        expect(violations, flags).toHaveLength(1);
        expect(violations[0]).toContain("in job `publish`");
        expect(violations[0]).toContain("under a tag before anything");
      }
    });

    it("fails one image's signature dropped", () => {
      const violations = violationsOf(
        releaseWorkflowSource.replace(
          /cosign sign --yes \\\n +ghcr\.io\/georgetown-mdi\/alcove@\$\{\{ steps\.index\.outputs\.fips_digest \}\}/,
          "true",
        ),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("steps.index.outputs.fips_digest");
      expect(violations[0]).toContain("is not signed");
    });
  });
});

describe("the arguments each verify step runs", () => {
  const sequence = (steps, published = PUBLISHED) =>
    publishSequenceViolations(workflow({ steps }), "fixture.yaml", published);

  it("reads the published pair, and no value from a document publishing two", () => {
    expect(publishedCertificatePair(releasesDocSource)).toEqual({
      identity: IDENTITY,
      issuer: ACTIONS_OIDC_ISSUER,
    });
    expect(
      publishedCertificatePair(
        doc() + doc({ identity: IDENTITY.replace("alcove", "other-repo") }),
      ),
    ).toEqual({ identity: undefined, issuer: ACTIONS_OIDC_ISSUER });
  });

  it("fails a verify step stripped of both arguments while another keeps them", () => {
    // The drift the file-wide agreement rule cannot see: the variant's step
    // still holds the pair, so the file agrees with itself and with the
    // document, and the stripped step still names the digest that credits it
    // with covering the image.
    const steps = [...orderedSteps];
    steps[steps.indexOf(verifyStep("build"))] =
      verifyStepWithoutArguments("build");
    const source = workflow({ steps });
    expect(coupling({ workflowSource: source })).toEqual([]);

    const violations = publishSequenceViolations(
      source,
      "fixture.yaml",
      PUBLISHED,
    );
    expect(violations).toHaveLength(2);
    for (const violation of violations) {
      expect(violation).toContain('"Verify build" in job');
      expect(violation).toContain("steps.build.outputs.digest");
    }
    expect(violations.join("\n")).toContain("--certificate-identity-regexp");
    expect(violations.join("\n")).toContain("--certificate-oidc-issuer");
  });

  it("fails a verify step pinned to an identity the document does not publish", () => {
    const violations = sequence([
      buildStep("build", true),
      signStep("build"),
      verifyStep("build", {
        identity: IDENTITY.replace("alcove", "other-repo"),
      }),
      attestStep("build"),
      tagStep("build"),
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('"Verify build" in job');
    expect(violations[0]).toContain("alcove");
    expect(violations[0]).toContain(RELEASES_DOC);
  });

  it("fails a verify step pinned to an issuer the document does not publish", () => {
    const violations = sequence([
      buildStep("build", true),
      signStep("build"),
      verifyStep("build", { issuer: "https://accounts.google.com" }),
      attestStep("build"),
      tagStep("build"),
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("accounts.google.com");
  });

  it("holds a step to having both arguments with no published pair to match", () => {
    // A document publishing no single pair is the agreement rule's finding
    // rather than this one's, so a value is compared only against a value.
    const divergent = [
      buildStep("build", true),
      signStep("build"),
      verifyStep("build", {
        identity: IDENTITY.replace("alcove", "other-repo"),
      }),
      attestStep("build"),
      tagStep("build"),
    ];
    expect(sequence(divergent, {})).toEqual([]);

    const stripped = [...divergent];
    stripped[2] = verifyStepWithoutArguments("build");
    expect(sequence(stripped, {})).toHaveLength(2);
  });

  it("says nothing of the arguments of a verify step covering no pushed image", () => {
    const violations = sequence([
      ...orderedSteps,
      verifyStepWithoutArguments("build").replace(
        "steps.build.outputs.digest",
        "steps.nothing.outputs.digest",
      ),
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("cannot be read from this file");
  });

  describe("in a job that pushes no image", () => {
    // The Docker Hub copy's shape: a job of its own that verifies, by a digest
    // another job handed it, a signature it copied rather than made.
    const copyVerifyStep = ({
      identity = IDENTITY,
      issuer = ACTIONS_OIDC_ISSUER,
    } = {}) =>
      [
        "      - name: Verify the copy",
        "        run: |",
        "          cosign verify \\",
        `            --certificate-identity-regexp '${identity}' \\`,
        `            --certificate-oidc-issuer ${issuer} \\`,
        '            "docker.io/gumdi/alcove@${DIGEST}"',
      ].join("\n");
    const withCopyJob = (step, ...laterJobs) =>
      publishSequenceViolations(
        [
          workflow({ steps: orderedSteps }).trimEnd(),
          "  dockerhub:",
          "    steps:",
          step,
          ...laterJobs,
          "",
        ].join("\n"),
        "fixture.yaml",
        PUBLISHED,
      );

    it("passes a verify step running the published pair", () => {
      expect(withCopyJob(copyVerifyStep())).toEqual([]);
    });

    it("fails a verify step pinned to an identity the document does not publish", () => {
      const violations = withCopyJob(
        copyVerifyStep({ identity: IDENTITY.replace("alcove", "other-repo") }),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('"Verify the copy" in job `dockerhub`');
      expect(violations[0]).toContain("a copied image");
    });

    it("fails a verify step missing both arguments", () => {
      const stripped = copyVerifyStep()
        .split("\n")
        .filter((line) => !line.includes("--certificate-"))
        .join("\n");
      expect(withCopyJob(stripped)).toHaveLength(2);
    });

    const copySignStep = [
      "      - name: Sign the copy",
      "        run: |",
      '          cosign sign --yes "docker.io/gumdi/alcove@${DIGEST}"',
    ].join("\n");

    it("passes a sign step a verify step follows", () => {
      expect(withCopyJob(`${copySignStep}\n${copyVerifyStep()}`)).toEqual([]);
    });

    it("fails a sign step no verify step follows", () => {
      for (const steps of [
        copySignStep,
        `${copyVerifyStep()}\n${copySignStep}`,
      ]) {
        const violations = withCopyJob(steps);
        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain('"Sign the copy" in job `dockerhub`');
        expect(violations[0]).toContain("no verify step follows it");
      }
    });

    const copyAttestStep = [
      "      - name: Attest the copy",
      "        uses: actions/attest-build-provenance@v4",
      "        with:",
      "          subject-name: docker.io/gumdi/alcove",
      "          subject-digest: ${{ needs.publish.outputs.digest }}",
      "          push-to-registry: true",
    ].join("\n");

    it("passes a registry attestation of a copied image, which no rule here reads back", () => {
      expect(withCopyJob(`${copySignStep}\n${copyVerifyStep()}`)).toEqual([]);
      expect(
        withCopyJob(`${copySignStep}\n${copyVerifyStep()}\n${copyAttestStep}`),
      ).toEqual([]);
    });

    it("does not credit a verify-attestation step that also runs a bare verify as the verify step after a sign", () => {
      const attestationThenBareVerify = [
        "      - name: Verify the copy",
        "        run: |",
        "          cosign verify-attestation \\",
        "            --type https://slsa.dev/provenance/v1 \\",
        `            --certificate-identity-regexp '${IDENTITY}' \\`,
        `            --certificate-oidc-issuer ${ACTIONS_OIDC_ISSUER} \\`,
        '            "docker.io/gumdi/alcove@${DIGEST}"',
        '          cosign verify "docker.io/gumdi/alcove@${DIGEST}"',
      ].join("\n");
      const violations = withCopyJob(
        `${copySignStep}\n${attestationThenBareVerify}`,
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('"Sign the copy" in job `dockerhub`');
      expect(violations[0]).toContain("no verify step follows it");
    });

    it("still fails a store-only attestation of a copied image", () => {
      const storeOnly = copyAttestStep.replace(
        "\n          push-to-registry: true",
        "",
      );
      const violations = withCopyJob(storeOnly);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("no step digest at all");
    });

    // The hosted app manifest's shape: a file signed with sign-blob and
    // attested by path, in a job of its own.
    const fileAttestStep = [
      "      - name: Attest the manifest",
      "        uses: actions/attest-build-provenance@v4",
      "        with:",
      "          subject-path: manifest.json",
    ].join("\n");
    const blobSteps = [
      "      - name: Sign the manifest",
      "        run: cosign sign-blob --yes --bundle m.sigstore.json manifest.json",
      "      - name: Verify the manifest",
      "        run: cosign verify-blob --bundle m.sigstore.json manifest.json",
    ].join("\n");

    it("leaves a file attestation and a blob signature outside the image rules", () => {
      expect(withCopyJob(`${blobSteps}\n${fileAttestStep}`)).toEqual([]);
    });

    it("still fails an attest step naming no digest and no path", () => {
      const bare = [
        "      - name: Attest nothing",
        "        uses: actions/attest-build-provenance@v4",
      ].join("\n");
      const violations = withCopyJob(bare);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("no step digest at all");
    });
  });
});

describe("the manifest of a main deploy", () => {
  it("passes the committed workflow and document", () => {
    expect(
      mainDeployViolations({
        workflowSource: mainDeploySource,
        docSource: releasesDocSource,
      }),
    ).toEqual([]);
  });

  it("reads the committed identity as the main-deploy workflow at main", () => {
    expect(exactCertificateIdentities(releasesDocSource)).toEqual([
      MAIN_DEPLOY_IDENTITY,
    ]);
    expect(parseExactIdentity(MAIN_DEPLOY_IDENTITY)).toEqual({
      repository: "georgetown-mdi/alcove",
      workflowPath: MAIN_DEPLOY_WORKFLOW,
      ref: MAIN_DEPLOY_REF,
    });
  });

  it("reads an exact identity quoted or bare, and never the pattern form", () => {
    const value =
      "https://github.com/o/r/.github/workflows/a.yaml@refs/heads/main";
    expect(
      exactCertificateIdentities(
        [
          `--certificate-identity ${value} \\`,
          `--certificate-identity "${value}" \\`,
          `--certificate-identity '${value}'`,
          `--certificate-identity-regexp '^${value}$'`,
        ].join("\n"),
      ),
    ).toEqual([value, value, value]);
  });

  it("refuses an identity of another shape", () => {
    expect(
      parseExactIdentity("https://example.org/o/r/a.yaml@refs/heads/main")
        .problem,
    ).toContain("shape");
    expect(
      parseExactIdentity("https://github.com/o/r/a.yaml").problem,
    ).toContain("shape");
  });

  it("passes a document and a workflow naming one signer", () => {
    expect(mainDeploy()).toEqual([]);
  });

  it("fails a published identity at another ref", () => {
    const staging = MAIN_DEPLOY_IDENTITY.replace(
      MAIN_DEPLOY_REF,
      "refs/heads/staging",
    );
    const violations = mainDeploy({
      docSource: mainDeployDoc({ identity: staging }),
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("refs/heads/staging");
  });

  it("fails a published identity naming another workflow", () => {
    const renamed = MAIN_DEPLOY_IDENTITY.replace(
      "pages_deploy.yaml",
      "deploy.yaml",
    );
    const violations = mainDeploy({
      docSource: mainDeployDoc({ identity: renamed }),
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(".github/workflows/deploy.yaml");
    expect(violations[0]).toContain(MAIN_DEPLOY_WORKFLOW);
  });

  it("fails a document publishing no exact identity, or two", () => {
    const [none, ...noneRest] = mainDeploy({
      docSource: mainDeployDoc().replace(/^ *--certificate-identity .*\n/m, ""),
    });
    expect(noneRest).toEqual([]);
    expect(none).toContain("no `--certificate-identity`");
    const staging = MAIN_DEPLOY_IDENTITY.replace(
      MAIN_DEPLOY_REF,
      "refs/heads/staging",
    );
    const [two, ...twoRest] = mainDeploy({
      docSource: `${mainDeployDoc()}\n${mainDeployDoc({ identity: staging })}`,
    });
    expect(twoRest).toEqual([]);
    expect(two).toContain("2 different");
  });

  it("fails a document naming no main-deploy signer workflow", () => {
    const [violation, ...rest] = mainDeploy({
      docSource: mainDeployDoc({ signerWorkflow: SIGNER_WORKFLOW }),
    });
    expect(rest).toEqual([]);
    expect(violation).toContain("--signer-workflow");
    expect(violation).toContain(MAIN_DEPLOY_WORKFLOW);
  });

  it("fails a verify step pinned to an identity the document does not publish", () => {
    const staging = MAIN_DEPLOY_IDENTITY.replace(
      MAIN_DEPLOY_REF,
      "refs/heads/staging",
    );
    const violations = mainDeploy({
      workflowSource: mainDeployWorkflow({
        steps: [
          signBlobStep,
          verifyBlobStep({ identity: `--certificate-identity ${staging}` }),
          fileAttest,
        ],
      }),
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("refs/heads/staging");
  });

  it("fails a verify step holding a pattern or no issuer", () => {
    const pattern = mainDeploy({
      workflowSource: mainDeployWorkflow({
        steps: [
          signBlobStep,
          verifyBlobStep({
            identity: `--certificate-identity-regexp '^https://github\\.com/.*$'`,
          }),
          fileAttest,
        ],
      }),
    });
    expect(pattern).toHaveLength(2);
    expect(pattern.join("\n")).toContain("without `--certificate-identity`");
    expect(pattern.join("\n")).toContain("`--certificate-identity-regexp`");
    const noIssuer = mainDeploy({
      workflowSource: mainDeployWorkflow({
        steps: [signBlobStep, verifyBlobStep({ issuer: "" }), fileAttest],
      }),
    });
    expect(noIssuer).toHaveLength(1);
    expect(noIssuer[0]).toContain("--certificate-oidc-issuer");
  });

  it("fails a signing job not gated on main", () => {
    for (const gate of [
      null,
      "github.ref == 'refs/heads/staging'",
      `${MAIN_GATE} || true`,
    ]) {
      const violations = mainDeploy({
        workflowSource: mainDeployWorkflow({ gate }),
      });
      expect(violations, String(gate)).toHaveLength(1);
      expect(violations[0]).toContain(MAIN_GATE);
    }
    expect(
      mainDeploy({
        workflowSource: mainDeployWorkflow({ gate: `\${{ ${MAIN_GATE} }}` }),
      }),
    ).toEqual([]);
  });

  it("fails a signature no verify step follows, or a file never attested", () => {
    const unverified = mainDeploy({
      workflowSource: mainDeployWorkflow({
        steps: [verifyBlobStep(), signBlobStep, fileAttest],
      }),
    });
    expect(unverified).toHaveLength(1);
    expect(unverified[0]).toContain("no `cosign verify-blob` step follows");
    const unattested = mainDeploy({
      workflowSource: mainDeployWorkflow({
        steps: [signBlobStep, verifyBlobStep()],
      }),
    });
    expect(unattested).toHaveLength(1);
    expect(unattested[0]).toContain("subject-path");
  });

  it("fails a workflow that does not run on main or signs nothing", () => {
    const [offMain, ...offMainRest] = mainDeploy({
      workflowSource: mainDeployWorkflow({ branches: "[staging]" }),
    });
    expect(offMainRest).toEqual([]);
    expect(offMain).toContain("push to `main`");
    const [unsigned, ...unsignedRest] = mainDeploy({
      workflowSource: mainDeployWorkflow({ steps: [verifyBlobStep()] }),
    });
    expect(unsignedRest).toEqual([]);
    expect(unsigned).toContain("no `cosign sign-blob`");
  });

  it("fails a tree holding no main-deploy workflow", () => {
    const [violation, ...rest] = mainDeploy({ workflowSource: undefined });
    expect(rest).toEqual([]);
    expect(violation).toContain("does not exist");
  });
});

describe("the workflow the check reads the signer identity off", () => {
  it("finds the one workflow that signs", () => {
    const found = findSigningWorkflow([
      {
        path: "a.yaml",
        source: "jobs:\n  test:\n    steps:\n      - run: npm test\n",
      },
      {
        path: RELEASE_WORKFLOW,
        source: workflow({ steps: orderedSteps }),
      },
    ]);
    expect(found.path).toBe(RELEASE_WORKFLOW);
  });

  it("refuses a tree with no signer, or with more than one", () => {
    expect(findSigningWorkflow([]).problem).toContain("no workflow");
    const twice = workflow({ steps: orderedSteps });
    expect(
      findSigningWorkflow([
        { path: "a.yaml", source: twice },
        { path: "b.yaml", source: twice },
      ]).problem,
    ).toContain("2 workflows");
  });
});

describe("the check over a repository tree", () => {
  const trees = [];
  const tree = ({
    workflowSource,
    docSource,
    mainDeployWorkflowSource = mainDeploySource,
  }) => {
    const root = mkdtempSync(join(tmpdir(), "alcove-release-signing-"));
    trees.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, RELEASE_WORKFLOW), workflowSource);
    if (mainDeployWorkflowSource !== null) {
      writeFileSync(join(root, MAIN_DEPLOY_WORKFLOW), mainDeployWorkflowSource);
    }
    writeFileSync(join(root, RELEASES_DOC), docSource);
    return root;
  };
  const bothDocs = () => `${doc()}\n${mainDeployDoc()}`;

  afterAll(() => {
    for (const root of trees) rmSync(root, { recursive: true, force: true });
  });

  it("passes a tree whose document and workflow agree", () => {
    const report = releaseSigningReport(
      tree({
        workflowSource: workflow({ steps: orderedSteps }),
        docSource: bothDocs(),
      }),
    );
    expect(report.violations).toEqual([]);
    expect(report.workflowPath).toBe(RELEASE_WORKFLOW);
    expect(report.identity).toBe(IDENTITY);
  });

  it("fails the committed workflow with one verify step's arguments stripped", () => {
    // The same mutation against the real files: every other rule stays quiet,
    // because the surviving copy of the pair is what they read.
    const stripped = releaseWorkflowSource.replace(
      CERTIFICATE_ARGUMENT_LINES,
      "",
    );
    expect(certificateFlags(stripped).identities).toHaveLength(
      certificateFlags(releaseWorkflowSource).identities.length - 1,
    );
    const report = releaseSigningReport(
      tree({ workflowSource: stripped, docSource: releasesDocSource }),
    );
    expect(report.violations).toHaveLength(2);
    expect(report.violations.join("\n")).toContain(
      "--certificate-identity-regexp",
    );
    expect(report.violations.join("\n")).toContain("--certificate-oidc-issuer");
  });

  it("reports both rule sets at once", () => {
    const report = releaseSigningReport(
      tree({
        workflowSource: workflow({
          tags: ["release-[0-9]+.[0-9]+.[0-9]+"],
          steps: [
            buildStep("build", true),
            signStep("build"),
            tagStep("build"),
          ],
        }),
        docSource: bothDocs(),
      }),
    );
    // Both coupling failures -- the widened trigger, and a workflow that never
    // verifies what it signed -- plus the missing verify and attest steps: a run
    // reports everything that is wrong rather than the first thing.
    expect(report.violations).toHaveLength(4);
  });

  it("holds the main-deploy workflow in the same run", () => {
    const missing = releaseSigningReport(
      tree({
        workflowSource: workflow({ steps: orderedSteps }),
        docSource: bothDocs(),
        mainDeployWorkflowSource: null,
      }),
    );
    expect(missing.violations).toHaveLength(1);
    expect(missing.violations[0]).toContain(MAIN_DEPLOY_WORKFLOW);
    const ungated = releaseSigningReport(
      tree({
        workflowSource: releaseWorkflowSource,
        docSource: releasesDocSource,
        mainDeployWorkflowSource: mainDeploySource.replace(
          `if: ${MAIN_GATE}\n    # Held on Ubuntu 24.04 with release.yaml's signing job`,
          `if: github.ref != ''\n    # Held on Ubuntu 24.04 with release.yaml's signing job`,
        ),
      }),
    );
    expect(ungated.violations).toHaveLength(1);
    expect(ungated.violations[0]).toContain("hosted-manifest-sign");
  });
});

describe("the check as CI runs it", () => {
  it("passes the committed repository", () => {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(stdout).toContain("Release signing check passed");
    expect(stdout).toContain(RELEASE_WORKFLOW);
  });
});
