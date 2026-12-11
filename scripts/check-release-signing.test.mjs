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
  readBackInvocations,
  refPatternForTagFilter,
  releaseSigningReport,
  shellTokens,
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

const buildStep = (id, push) =>
  [
    `      - name: Build ${id}`,
    `        id: ${id}`,
    "        uses: docker/build-push-action@v7",
    "        with:",
    `          push: ${push}`,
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

const registryAttestStep = (id) =>
  `${attestStep(id)}\n          push-to-registry: true`;

// The publish job's outputs, which a read-back job names an image's digest by.
const PUBLISH_OUTPUTS = [
  "    outputs:",
  "      digest: ${{ steps.build.outputs.digest }}",
  "      fips_digest: ${{ steps.build_fips.outputs.digest }}",
];

// A read-back step, in the job that reads every registry attestation back: the
// digest as an output of the job that produced it.
const readBackStep = (
  output,
  { identity = IDENTITY, issuer = ACTIONS_OIDC_ISSUER } = {},
) =>
  [
    `      - name: Verify the attestation of ${output}`,
    "        run: |",
    "          cosign verify-attestation \\",
    "            --type https://slsa.dev/provenance/v1 \\",
    `            --certificate-identity-regexp '${identity}' \\`,
    `            --certificate-oidc-issuer ${issuer} \\`,
    `            ghcr.io/georgetown-mdi/alcove@\${{ needs.publish.outputs.${output} }}`,
  ].join("\n");

const readBackJob = ({
  needs = "[publish]",
  permissions = ["      contents: read"],
  extra = [],
  steps = [readBackStep("digest")],
} = {}) =>
  [
    "  verify-registry-attestations:",
    `    needs: ${needs}`,
    "    permissions:",
    ...permissions,
    ...extra,
    "    steps:",
    ...steps,
  ].join("\n");

const workflow = ({
  tags = TAG_FILTERS,
  steps,
  outputs = [],
  jobs = [],
  env = [],
}) =>
  [
    "name: Release",
    "on:",
    "  push:",
    "    tags:",
    ...tags.map((tag) => `      - "${tag}"`),
    ...env,
    "jobs:",
    "  publish:",
    ...outputs,
    "    steps:",
    ...steps,
    ...jobs,
    "",
  ].join("\n");

/** The publish sequence as release.yaml holds it: each image a unit. */
const orderedSteps = [
  buildStep("build", true),
  signStep("build"),
  verifyStep("build"),
  attestStep("build"),
  buildStep("build_fips", true),
  signStep("build_fips"),
  verifyStep("build_fips"),
  attestStep("build_fips"),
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
    // variant, and the launcher digest -- and every copy is one of the values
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
    // One command for the Alcove images, one for the SFTP relay image, one
    // for a release's hosted app manifest, and one for a main deploy's.
    expect(signerWorkflows(releasesDocSource)).toEqual([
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
  const sequence = (steps, tags = TAG_FILTERS) =>
    publishSequenceViolations(
      workflow({ tags, steps }),
      "fixture.yaml",
      PUBLISHED,
    );

  it("passes the committed release workflow", () => {
    expect(
      publishSequenceViolations(
        releaseWorkflowSource,
        RELEASE_WORKFLOW,
        publishedCertificatePair(releasesDocSource),
      ),
    ).toEqual([]);
  });

  it("passes each image signed, verified and attested before the next build", () => {
    expect(sequence(orderedSteps)).toEqual([]);
  });

  it("fails a later image build inserted before an earlier push is signed", () => {
    // The variant's push between the default push and its signing leaves
    // `latest` published and unsigned for as long as the variant build runs,
    // and permanently if that build fails.
    const violations = sequence([
      buildStep("build", true),
      buildStep("build_fips", true),
      signStep("build"),
      verifyStep("build"),
      attestStep("build"),
      signStep("build_fips"),
      verifyStep("build_fips"),
      attestStep("build_fips"),
    ]);
    expect(violations).toHaveLength(3);
    for (const violation of violations) {
      expect(violation).toContain("steps.build.outputs.digest");
      expect(violation).toContain("Build build_fips");
    }
  });

  it("fails a scanning build inserted between a push and its signing", () => {
    // `push: false` is still a later image build: the window it opens over the
    // published image is the same one.
    const violations = sequence([
      buildStep("build", true),
      buildStep("scan_candidate", false),
      signStep("build"),
      verifyStep("build"),
      attestStep("build"),
    ]);
    expect(violations).toHaveLength(3);
  });

  it("fails a pushed image that is never signed, verified or attested", () => {
    expect(sequence([buildStep("build", true)])).toHaveLength(3);
    expect(
      sequence([
        buildStep("build", true),
        signStep("build"),
        attestStep("build"),
      ]),
    ).toHaveLength(1);
  });

  it("fails a verification placed before the signature it checks", () => {
    const [violation] = sequence([
      buildStep("build", true),
      verifyStep("build"),
      signStep("build"),
      attestStep("build"),
    ]);
    expect(violation).toContain("before");
  });

  it("fails a pushing build having no id", () => {
    const [violation] = sequence([
      buildStep("build", true).replace("        id: build\n", ""),
    ]);
    expect(violation).toContain("`id:`");
  });

  it("fails a signing step naming no pushed image", () => {
    const [violation] = sequence([
      ...orderedSteps,
      signStep("build_absent").replace(
        "steps.build_absent.outputs.digest",
        "steps.nothing.outputs.digest",
      ),
    ]);
    expect(violation).toContain("nothing");
  });

  it("fails a push value it cannot read as pushed or held", () => {
    const violations = sequence([
      buildStep("build", "${{ inputs.publish }}"),
      signStep("build"),
      verifyStep("build"),
      attestStep("build"),
    ]);
    expect(violations.join("\n")).toContain("literal true or false");
  });

  it("fails a workflow in which nothing is pushed at all", () => {
    // The rule measuring nothing is itself a failure: a step shape that moved
    // would otherwise leave every assertion vacuously satisfied.
    const [violation] = sequence([
      buildStep("build", false),
      signStep("build"),
      verifyStep("build"),
      attestStep("build"),
    ]);
    expect(violation).toContain("no step pushes an image");
  });

  it("holds the sequence per job rather than across the file", () => {
    // Two jobs each publishing one image is a shape the rule admits; a job's
    // steps run in its own order and nothing interleaves them.
    const source = [
      "name: Release",
      "on:",
      "  push:",
      "    tags:",
      `      - "${TAG_FILTER}"`,
      "jobs:",
      "  publish:",
      "    steps:",
      buildStep("build", true),
      signStep("build"),
      verifyStep("build"),
      attestStep("build"),
      "  publish_variant:",
      "    steps:",
      buildStep("build_fips", true),
      signStep("build_fips"),
      verifyStep("build_fips"),
      attestStep("build_fips"),
      "",
    ].join("\n");
    expect(publishSequenceViolations(source, "fixture.yaml")).toEqual([]);
  });
});

describe("the read-back of a registry attestation", () => {
  const registrySteps = [
    buildStep("build", true),
    signStep("build"),
    verifyStep("build"),
    registryAttestStep("build"),
    buildStep("build_fips", true),
    signStep("build_fips"),
    verifyStep("build_fips"),
    registryAttestStep("build_fips"),
  ];
  const bothReadBacks = [readBackStep("digest"), readBackStep("fips_digest")];
  const readBack = ({
    steps = registrySteps,
    outputs = PUBLISH_OUTPUTS,
    jobs = [readBackJob({ steps: bothReadBacks })],
    env = [],
  } = {}) =>
    publishSequenceViolations(
      workflow({ steps, outputs, jobs, env }),
      "fixture.yaml",
      PUBLISHED,
    );

  it("passes each attestation read back in a job of its own that nothing waits for", () => {
    expect(readBack()).toEqual([]);
  });

  it("fails an attestation no other job reads back, per image", () => {
    const none = readBack({ jobs: [] });
    expect(none).toHaveLength(2);
    expect(none.join("\n")).toContain('"Attest build" in job `publish`');
    expect(none.join("\n")).toContain('"Attest build_fips" in job `publish`');
    expect(none[0]).toContain("cosign verify-attestation");

    const [violation, ...rest] = readBack({
      jobs: [readBackJob({ steps: [readBackStep("digest")] })],
    });
    expect(rest).toEqual([]);
    expect(violation).toContain('"Attest build_fips" in job `publish`');
  });

  it("fails a read-back that names another image's digest", () => {
    const [violation, ...rest] = readBack({
      jobs: [
        readBackJob({
          steps: [readBackStep("digest"), readBackStep("digest")],
        }),
      ],
    });
    expect(rest).toEqual([]);
    expect(violation).toContain('"Attest build_fips" in job `publish`');
  });

  it("fails a read-back in the job that pushes the attestation, which a failure there would stop", () => {
    const inline = readBack({
      steps: [
        ...registrySteps.slice(0, 4),
        readBackStep("digest").replace(
          "needs.publish.outputs.digest",
          "steps.build.outputs.digest",
        ),
        ...registrySteps.slice(4),
      ],
      jobs: [readBackJob({ steps: bothReadBacks })],
    });
    expect(inline).toHaveLength(1);
    expect(inline[0]).toContain("reads an attestation back in job `publish`");
  });

  it("fails an attestation whose digest the job does not expose as an output", () => {
    const violations = readBack({ outputs: [] });
    expect(violations).toHaveLength(2);
    expect(violations[0]).toContain("exposes no output");
  });

  it("fails a read-back job that does not wait for the job it reads", () => {
    const violations = readBack({
      jobs: [readBackJob({ needs: "[]", steps: bothReadBacks })],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("without waiting for `publish`");
  });

  it("fails a job that waits for the read-back job", () => {
    const violations = readBack({
      jobs: [
        readBackJob({ steps: bothReadBacks }),
        "  later:\n    needs: [verify-registry-attestations]\n    steps: []",
      ],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("`later` waits for it");
  });

  it("fails a read-back job holding more than read access, an environment or a secret", () => {
    for (const job of [
      readBackJob({
        steps: bothReadBacks,
        permissions: ["      contents: read", "      packages: write"],
      }),
      readBackJob({
        steps: bothReadBacks,
        permissions: ["      id-token: write"],
      }),
      readBackJob({
        steps: bothReadBacks,
        extra: ["    environment: Release"],
      }),
      readBackJob({
        steps: [
          ...bothReadBacks,
          "      - name: Log in\n        run: echo ${{ secrets.TOKEN }}",
        ],
      }),
    ]) {
      expect(readBack({ jobs: [job] })).toHaveLength(1);
    }
  });

  it("fails a read-back job reading a secret in the bracket form", () => {
    const violations = readBack({
      jobs: [
        readBackJob({
          steps: [
            ...bothReadBacks,
            "      - name: Log in\n        run: echo ${{ secrets['DOCKERHUB_PUBLISH_TOKEN'] }}",
          ],
        }),
      ],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("an environment or a secret");
  });

  it("fails a read-back job under a workflow-level env that references a secret", () => {
    for (const reference of [
      "${{ secrets.TOKEN }}",
      "${{ secrets['TOKEN'] }}",
      "${{ toJSON(secrets) }}",
    ]) {
      const violations = readBack({
        env: ["env:", `  TOKEN: ${reference}`],
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("workflow-level `env`");
    }
    expect(readBack({ env: ["env:", "  LOG_LEVEL: debug"] })).toEqual([]);
  });

  it("fails a toJSON(secrets) reference in a read-back step", () => {
    const violations = readBack({
      jobs: [
        readBackJob({
          steps: [
            ...bothReadBacks,
            "      - name: Dump\n        run: echo '${{ toJSON(secrets) }}'",
          ],
        }),
      ],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("an environment or a secret");
  });

  it("does not take the word secrets outside an expression for a secret", () => {
    const named = readBackStep("digest").replace(
      "name: Verify the attestation of digest",
      "name: Verify the attestation of digest (no secrets)",
    );
    expect(named).toContain("(no secrets)");
    expect(
      readBack({
        jobs: [readBackJob({ steps: [named, readBackStep("fips_digest")] })],
      }),
    ).toEqual([]);
  });

  it("holds a read-back step to the published pair", () => {
    const foreign = readBack({
      jobs: [
        readBackJob({
          steps: [
            readBackStep("digest", {
              identity: IDENTITY.replace("alcove", "other-repo"),
            }),
            readBackStep("fips_digest"),
          ],
        }),
      ],
    });
    expect(foreign).toHaveLength(1);
    expect(foreign[0]).toContain('"Verify the attestation of digest" in job');
    const stripped = readBackStep("digest")
      .split("\n")
      .filter((line) => !line.includes("--certificate-"))
      .join("\n");
    expect(
      readBack({
        jobs: [readBackJob({ steps: [stripped, readBackStep("fips_digest")] })],
      }),
    ).toHaveLength(2);
  });

  describe("by the read-back script", () => {
    const scriptStep = (digests) =>
      [
        "      - name: Read back",
        "        run: |",
        "          node scripts/release-read-back.mjs --version 1.2.3 \\",
        ...digests.map(
          ([artifact, output]) =>
            `            --digest ${artifact}=\${{ needs.publish.outputs.${output} }} \\`,
        ),
        "            --checks tag,attestation,signature",
      ].join("\n");
    const bothDigests = [
      ["image", "digest"],
      ["fips", "fips_digest"],
    ];

    it("passes each attested digest given to the artifact the script reads back under that name", () => {
      expect(
        readBack({ jobs: [readBackJob({ steps: [scriptStep(bothDigests)] })] }),
      ).toEqual([]);
    });

    it("fails a digest the script is not given, or given for another repository's artifact", () => {
      const missing = readBack({
        jobs: [readBackJob({ steps: [scriptStep([["image", "digest"]])] })],
      });
      expect(missing).toHaveLength(1);
      expect(missing[0]).toContain('"Attest build_fips" in job `publish`');

      const misnamed = readBack({
        jobs: [
          readBackJob({
            steps: [
              scriptStep([
                ["image", "digest"],
                ["sftp-relay", "fips_digest"],
              ]),
            ],
          }),
        ],
      });
      expect(misnamed).toHaveLength(1);
      expect(misnamed[0]).toContain("scripts/release-read-back.mjs");
    });

    it("fails a digest given to the chart, which the script reads no attestation of", () => {
      const violations = readBack({
        jobs: [
          readBackJob({
            steps: [
              scriptStep([
                ["image", "digest"],
                ["chart", "fips_digest"],
              ]),
            ],
          }),
        ],
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('"Attest build_fips" in job `publish`');
    });

    it("fails the script run in the job that publishes", () => {
      const violations = readBack({
        steps: [...registrySteps, scriptStep(bothDigests)],
        jobs: [readBackJob({ steps: [scriptStep(bothDigests)] })],
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain(
        "runs the read-back script in job `publish`",
      );
    });

    it("holds the script's own pin to the published pair", () => {
      const foreign = publishSequenceViolations(
        workflow({
          steps: registrySteps,
          outputs: PUBLISH_OUTPUTS,
          jobs: [readBackJob({ steps: [scriptStep(bothDigests)] })],
        }),
        "fixture.yaml",
        { ...PUBLISHED, identity: IDENTITY.replace("alcove", "other-repo") },
      );
      expect(
        foreign.some((violation) =>
          violation.includes(
            "runs scripts/release-read-back.mjs, which verifies with `--certificate-identity-regexp",
          ),
        ),
      ).toBe(true);
    });

    describe("in the committed release workflow", () => {
      const INVOCATION =
        'node scripts/release-read-back.mjs --version "${ALCOVE_TAG}"';
      const edited = (from, to) => {
        expect(releaseWorkflowSource.split(from)).toHaveLength(2);
        return publishSequenceViolations(
          releaseWorkflowSource.replace(from, to),
          RELEASE_WORKFLOW,
          publishedCertificatePair(releasesDocSource),
        );
      };
      const unread = (violations) => {
        expect(violations.length).toBeGreaterThan(0);
        for (const violation of violations) {
          expect(violation).toContain("no step in another job runs");
        }
      };

      it("fails a run whose `--checks` leaves out the attestation", () => {
        unread(edited(INVOCATION, `${INVOCATION} --checks tag`));
        unread(
          edited(INVOCATION, `${INVOCATION} --checks attestation --checks tag`),
        );
      });

      it("fails a run whose `--artifacts` leaves out the attested image", () => {
        unread(edited(INVOCATION, `${INVOCATION} --artifacts chart`));
      });

      it("fails the script named but not run", () => {
        for (const shape of [
          INVOCATION.replace("node", "echo"),
          `# ${INVOCATION}`,
          `false && ${INVOCATION}`,
          `exit 0\n          ${INVOCATION}`,
        ]) {
          unread(edited(INVOCATION, shape));
        }
      });

      it("passes `--checks` and `--artifacts` naming the attestation and the images among others", () => {
        for (const added of [
          "--checks tag,attestation,signature",
          '--checks "signature attestation"',
          "--artifacts image,fips,sftp-relay,chart --checks attestation",
        ]) {
          expect(edited(INVOCATION, `${INVOCATION} ${added}`)).toEqual([]);
        }
      });
    });
  });
});

describe("the read-back script runs a step's shell makes", () => {
  const digest = "${{ needs.publish.outputs.digest }}";
  const runs = (text) => readBackInvocations(text);

  it("reads the arguments the script's own parser reads", () => {
    expect(
      runs(
        `set -euo pipefail\nnode scripts/release-read-back.mjs --version "\${V}" \\\n  --digest image=${digest},fips=sha256:${"a".repeat(64)} --checks 'attestation tag'`,
      ),
    ).toEqual([
      {
        artifacts: ["image", "fips", "sftp-relay", "chart"],
        checks: ["attestation", "tag"],
        digests: { image: digest, fips: `sha256:${"a".repeat(64)}` },
      },
    ]);
  });

  it("reads no run under a condition, a loop, a group or a list", () => {
    const invocation = `node scripts/release-read-back.mjs --version 1.2.3 --digest image=${digest}`;
    for (const shape of [
      `echo ${invocation}`,
      `echo "${invocation}"`,
      `# ${invocation}`,
      `if true; then\n${invocation}\nfi`,
      `for x in a; do ${invocation}; done`,
      `{ ${invocation}; }`,
      `( ${invocation} )`,
      `f() {\n${invocation}\n}`,
      `${invocation} || true`,
      `${invocation} | cat`,
      `${invocation} &`,
      `true &&\n${invocation}`,
      `exit 0\n${invocation}`,
      `cat <<EOF\n${invocation}\nEOF`,
      `x=$(${invocation})`,
      `case a in a) ${invocation};; esac`,
    ]) {
      expect(runs(shape)).toEqual([]);
    }
    expect(runs(`if true; then echo; fi\n${invocation}`)).toHaveLength(1);
  });

  it("reads no run whose arguments it cannot read or the script refuses", () => {
    const head = "node scripts/release-read-back.mjs --version 1.2.3";
    for (const shape of [
      `${head} --digest image=${digest} $EXTRA`,
      `${head} --digest image=${digest} --checks "\${CHECKS}"`,
      `${head} --digest \${{ inputs.digests }}`,
      `${head} --digest image=${digest} --checks=attestation`,
      `${head} --digest image=${digest} --checks`,
      `${head} --digest image=${digest} --checks bogus`,
      `node scripts/release-read-back.mjs --digest image=${digest}`,
      `${head} --digest image=sha256:${"0".repeat(64)}`,
    ]) {
      expect(runs(shape)).toEqual([]);
    }
  });

  it("follows quoting, escapes and continuations as the shell does", () => {
    expect(shellTokens(`a "b c" 'd e'\\\n f\\ g # h`)).toEqual(
      ["a", "b c", "d e", "f g"].map((text) => ({
        type: "word",
        text,
        expanded: false,
        splittable: false,
      })),
    );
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
    steps[2] = verifyStepWithoutArguments("build");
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
    const copyReadBackStep = ({ identity = IDENTITY } = {}) =>
      readBackStep("digest", { identity }).replace(
        "ghcr.io/georgetown-mdi/alcove@",
        "docker.io/gumdi/alcove@",
      );
    const copyReadBackJob = (options = {}) =>
      readBackJob({
        needs: "[publish, dockerhub]",
        steps: [copyReadBackStep()],
        ...options,
      });

    it("passes a registry attestation read back in a job of its own", () => {
      expect(withCopyJob(copyAttestStep, copyReadBackJob())).toEqual([]);
    });

    it("fails a registry attestation no other job reads back", () => {
      const copyVerifyOnly = readBackJob({
        needs: "[publish, dockerhub]",
        steps: [
          copyVerifyStep().replace(
            "${DIGEST}",
            "${{ needs.publish.outputs.digest }}",
          ),
        ],
      });
      for (const jobs of [[], [copyVerifyOnly]]) {
        const violations = withCopyJob(copyAttestStep, ...jobs);
        expect(violations).toHaveLength(1);
        expect(violations[0]).toContain('"Attest the copy" in job `dockerhub`');
        expect(violations[0]).toContain("cosign verify-attestation");
      }
    });

    it("fails a read-back in the job that copies the image", () => {
      const violations = withCopyJob(
        `${copyAttestStep}\n${copyReadBackStep()}`,
        copyReadBackJob(),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain(
        "reads an attestation back in job `dockerhub`",
      );
    });

    it("fails a read-back job that does not wait for the copying job", () => {
      const violations = withCopyJob(
        copyAttestStep,
        copyReadBackJob({ needs: "[publish]" }),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("without waiting for `dockerhub`");
    });

    it("fails a read-back step pinned to an identity the document does not publish", () => {
      const violations = withCopyJob(
        copyAttestStep,
        copyReadBackJob({
          steps: [
            copyReadBackStep({
              identity: IDENTITY.replace("alcove", "other-repo"),
            }),
          ],
        }),
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("a copied image");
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
          steps: [buildStep("build", true), signStep("build")],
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
