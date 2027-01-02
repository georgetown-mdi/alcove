# scripts/

Executables CI and contributors run against this repository. Most are the
`check:*` guards `npm run check:all` drives from the one list in
[`run-checks.mjs`](run-checks.mjs), which also states what keeps each excluded
check off it. Beside them:

- `check-doc-links.mjs`, the doc-link checker;
- `dev.mjs`, the `npm run dev` launcher;
- `stryker-security.mjs`, the mutation run;
- `verify-prebuild-provenance.mjs` and `check-release-version.mjs`, the release
  and provenance verifiers;
- `revendor-psi.mjs`, the tree rewrite of a PSI re-vendor that
  `psi_revendor.yaml` runs, and the producer identity it and
  `psi_engine_rebuild.yaml` read with `--producer`;
- `test-libraries.mjs`, the `npm run test:libraries` run of the library
  packages' tests, which a pull request narrows to the packages it reaches, and
  `npm run test:repository`, the tests among them that read outside their package
  ([TESTING.md](../docs/TESTING.md#what-a-pull-request-runs-of-the-library));
- `npm-audit-retry.mjs`, the production-scope dependency audit with a bounded
  retry, the blocking audit step of `static_checks.yaml`;
- `check-node-modules-drift.mjs`, the dependency-drift check
  `.github/actions/setup` runs after a cache restore;
- `check-playwright-browser.mjs`, the installed-Chromium check the dev
  container's `post-create.sh` runs;
- `tofu-log-masks.mjs`, the masks `tofu_root.yaml` applies to OpenTofu output
  before it prints any to the public log;
- `merge-claude-settings.mjs`, the Claude settings merge the dev container's
  `post-create.sh` runs;
- `generate-os-package-attribution.mjs`, the OS-layer attribution generator,
  from which `image_smoke.yaml` regenerates each image's list beside `NOTICE`;
- `assert-image-capabilities.mjs`, which `image_smoke.yaml` and
  `published_images.yaml` run to exercise an image against what the shipped
  file-drop support scripts ask of it, and `derive-image-dependencies.mjs`, the
  module that reads that set out of the scripts;
- `list-node-modules-packages.mjs`, the package lister `image_smoke.yaml` runs
  over the built image's tree and the lockfile's, to diff the two;
- `wait-container-pair.mjs`, the container-pair wait that `image_smoke.yaml`'s
  exchange steps run under;
- `signed-exchange-smoke.mjs`, the certificate-signed exchange
  `image_smoke.yaml` and `fips-base-smoke.mjs` run between two containers of
  each image they build;
- `fips-base-smoke.mjs`, which `fips_base_image.yaml` runs to build Alcove on
  FIPS base images and check what it built;
- `docker-hub-repositories.mjs`, the check that each Docker Hub repository a
  release copies to exists and is public, which `image_smoke.yaml` runs on a
  release pull request;
- `read-ssh-client-offer.mjs`, the one-connection SSH listener whose read of
  the client's key-exchange offer `image_smoke.yaml`'s FIPS leg asserts on;
- `kubernetes-example-check.mjs`, which `image_smoke.yaml` runs to apply the
  Kubernetes manifests in docs/RUNNING_THE_CONTAINER.md to a kind cluster and run
  exchanges through them;
- [`required-suites.mjs`](required-suites.mjs), which prints the builds, test
  suites, and gates a diff needs, as read from the workflows CI runs;
- [`check-changed.mjs`](check-changed.mjs), the `npm run check:changed`
  run over what a diff reaches;
- [`cores-in-use.mjs`](cores-in-use.mjs), the CPU cores in use over five
  seconds in this container, or on the whole machine when run outside one, which
  an orchestrating session reads before a spawn;
- `slowest-test-files.mjs`, the ranking of slowest test files CI writes into
  each test job's summary;
- `scheduled-run-streak.mjs`, the tally of each scheduled workflow's red
  streak, which docs/TESTING.md names;
- `list-stress-jobs.mjs`, the job list `nightly_core_stress.yaml` runs its
  tiers from;
- `stage-runtime.mjs`, the one definition of the CLI and console runtime,
  which both images' builder stages run into the folder they copy to `/app`
  and the native Windows tree's assembly runs into its `app` folder;
- `list-app-layout.mjs`, the `/app` layout lister `image_smoke.yaml` runs
  over each built image and compares with `.github/image-app-layout/`;
- `assemble-native-windows-tree.mjs`, the assembly of the native Windows
  install's tree from the staged runtime, the pinned Node.js release and the
  launcher, which `native_package.yaml` runs;
- `build-native-windows-msi.mjs`, the build of the native Windows install's
  MSI from that tree with the pinned WiX Toolset, which `native_package.yaml`
  runs on the tree it assembled;
- `packaged-exchange-smoke.mjs`, the shared-folder, SFTP, and WebRTC exchanges
  `native_package.yaml` runs between two processes of the installed MSI;
- `packaged-console-smoke.mjs`, the runs `native_package.yaml` starts through
  the installed MSI's console: one exchange completed with a terminal `alcove`,
  and others it cancels and stops with the server; also the signing key and the
  invitation it has that console make, the folder and port the console picks,
  and a change of that folder;
- `packaged-console-lines-smoke.mjs`, the PowerShell lines a native Windows
  install's console shows for making a signing key and for applying a
  partner's changed terms, which `native_package.yaml` runs against the
  installed MSI in Windows PowerShell and in PowerShell 7;
- `pack-relay-host.mjs`, the packer of the tree the relay host runs, its two
  services as one file each among it, which `broker_core_build.yaml` signs and
  publishes;
- `release-line.mjs`, the newest-release-line decision `release.yaml` reads
  before it deploys production or moves the `latest` image tags;
- `release-read-back.mjs`, the verification of a published release's version
  tags, signatures and attestations on both registries, and of its Windows
  installer's digest and attestation, given its version and
  the digests its release notes record, which `verify-release.yaml` runs after every release and on demand,
  `release-reverify.mjs`, which that workflow's daily schedule runs to read
  back every published release in the supported majors through it, and
  `release-read-back-live.mjs`, its test against a past release, which that
  workflow runs on a pull request touching either;
- `release-publishes-image.mjs`, the decision `published_images.yaml`'s weekly
  scan of the published SFTP relay image makes, from the release tags'
  workflows, on whether a release has published it yet;
- `release-sbom.mjs`, the release SBOM's writer, which `release.yaml` and a
  release done by hand run;
- `hosted-site-manifest.mjs`, the hosted web application's manifest writer,
  which `release.yaml` runs on the builds it deploys and a partner runs to
  compare a served site against the signed manifest;
- `check-served-security-txt.mjs`, the check of a Pages deployment's served
  security.txt the deploy workflows run after each upload;
- `check-served-assets.mjs`, the check of the files a deployed web app's pages
  name, which `served_assets_check.yaml` runs on the site and on the demo site
  after each upload of them by `pages_deploy.yaml` or `release.yaml`;
- `relay-deployment-check.mjs`, the relay host's deployment check
  `nightly_relay_deployment.yaml` runs;
- `check-broker-front-logs.mjs`, the check of the broker's TLS front logs
  `broker_front_logs.yaml` runs;
- `compare-regex-with-re2.mjs`, the comparison of re2js with C++ RE2 over the
  regex golden cases, with its reference program `re2-reference.py`, which
  `re2js_reference.yaml` runs on a pull request that moves re2js's version;
- `single-pass-bench.mjs`, the single-pass PSI measurement harness behind the
  dataset ceiling in docs/spec/SINGLE_PASS_CEILING.md, run by hand and not a
  check;
- `eslint-strip-type-aware-layer.mjs`, the helper the eslint meta-tests share
  to lint through the repository config without its type-aware layer;
- the helper modules the checks import, in [`lib/`](lib).

Four directories hold pins Dependabot reads for CI and are not executables:
`tool-versions/`, `builder-images/`, `re2-reference/` and `wrangler/`, the
Cloudflare Pages deploy tool.

A check's test sits beside it; a guard that asserts a workflow, Dockerfile or
config directly is the test alone. Both run in the vitest project `scripts`:

```sh
npx vitest run --project scripts
```

## What belongs here, and what belongs next door

Who RUNS the file decides the directory, not what the file reads: a check whose
whole subject is `.claude/` or `CLAUDE.md` belongs here, because CI runs it.

- CI or a contributor runs it from a plain checkout: here.
- An agent session or the harness runs it -- board tooling, worktree
  provisioning, the Workflow bodies the slash commands invoke by path:
  [`.claude/scripts/`](../.claude/scripts/README.md).
- Claude Code runs it on a tool event, deciding whether the call proceeds:
  [`.claude/hooks/`](../.claude/hooks).

A new check is also a new line in `run-checks.mjs`, in `CHECKS` or in
`OUT_OF_CHECK_ALL` with what keeps it off the merge path; the test beside that
file fails while a `check:*` script is in neither.
