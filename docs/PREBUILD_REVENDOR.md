---
title: "Re-vendoring the Native PSI Prebuild"
---

# Re-vendoring the native PSI prebuild

The PSI addon `@openmined/psi.js` is not installed from a registry. It is built
by the fork [`georgetown-mdi/OpenMinedPSI`](https://github.com/georgetown-mdi/OpenMinedPSI)
and copied into this repository as `lib/openmined-psi.js-<version>.tgz`, a
`file:` dependency. This is the procedure for replacing those bytes, and the
steps a reviewer performs to establish where they came from.

The tarball contains native `.node` addons that are loaded into the process with
full privilege and run the PSI crypto, so its chain of custody is the point of
this document, not a formality.

## The three controls

| Control | What it proves | What it needs |
| --- | --- | --- |
| `lib/<tarball>.sha256` | The bytes in the tree are the bytes the commit intended: no truncated checkout, corrupt download, or half-finished re-vendor | `sha256sum` alone -- no network, no token |
| `lib/<tarball>.provenance.json` plus `gh attestation verify` | The bytes came out of a named workflow run in the fork, at a named commit | Network, a GitHub token, and `gh` |
| `.github/workflows/psi_engine_rebuild.yaml` | The fork's source at that commit, built by the toolchain the fork pins there, gives the same bytes for every file outside `prebuilds/` and the four Linux addons | A pull request changing the tarball, and about 8 minutes of CI |

The sidecar cannot do the provenance job: it is committed alongside the bytes it
describes, so whoever writes one writes the other. The attestation lives in the
fork's attestation store, outside any Alcove commit, which is why it closes the
hop the sidecar cannot. Field-by-field format, the exact verifier invocation,
and what arms it: [THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon).

The attestation says which run built the bytes, not that the source it names
builds them; the rebuild checks that for the files it compares. It does not
rebuild the macOS and Windows addons, which rest on the attestation alone. What
it compares and what a match establishes:
[THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon).

## Arming state

Verification is armed per vendored tarball by `attestation_expected` in its
provenance marker.

- **Disarmed** (`false`): CI reports the state as a warning annotation on every
  run and passes. The sidecar is the whole control.
- **Armed** (`true`): CI runs `gh attestation verify` against the recorded fork
  repository, signer workflow, and source commit, and any non-zero exit fails
  the build.

The marker itself is not optional in either state. CI fails if it is missing or
malformed, and it holds the recorded digest against the tarball's real bytes
whichever way the switch is set. Turning verification off is therefore a visible
`true` -> `false` edit in a tracked file, not a deletion that looks like nothing.

Arming requires the producing workflow to attest the artifact. The fork's
`native-prebuilds.yml` does: its `attest` job, which runs only on
`workflow_dispatch`, checks the tarball against the sha256 the `package` job
recorded, runs `actions/attest-build-provenance` under `id-token: write` and
`attestations: write`, and only then uploads it as `openmined-psi-tarball`.
Every run, a scheduled one included, also uploads the same tarball unattested
as `packed-tarball` for its validation jobs; that artifact has no provenance
to verify, so revendor from `openmined-psi-tarball`. A tarball packed by a run
that predates attestation in that workflow has nothing to verify, and its
marker stays disarmed.

## Procedure

`.github/workflows/psi_revendor.yaml` runs these steps when the fork
publishes a Release (a `Native prebuilds` dispatch on `master` with `release`
checked) newer than the vendored version, leaving step 6's build and test run
to the pull request's CI, and opens the pull request as a draft for the
reviewer below. Its job that holds the push token runs no npm and no
repository script. Before pushing, it verifies the tarball against its
sidecar, its marker and its attestation itself. It refuses a second tarball
in `lib/`, a change to any file these steps do not write, and a change to
`NOTICE`, `CONTRIBUTING.md` or the prebuild manifest other than the tarball's
new file name. It also refuses a lockfile or `package.json` change other than
the `@openmined/psi.js` version, path and integrity; those files are compared
as JSON, so their formatting is not checked. It refuses a marker whose
`attestation_expected` is not `true`; step 3 writes `true` once step 2 has
verified. The pushed commit's author is the workflow's bot, and its message
is the workflow's own. The steps here are its manual
fallback, for a build the fork attests but does not release, or a run of the
workflow that fails.

Run the fork's `Native prebuilds` workflow (`workflow_dispatch`) and note the
run's commit. Then, from a branch in this repository:

1. **Download the tarball** from the run's `openmined-psi-tarball` artifact into
   `lib/`, and delete the tarball it replaces along with its `.sha256` and
   `.provenance.json`. Give a rebuild its own `alcove` suffix --
   `2.0.6-alcove.2` rather than a second `2.0.6-alcove.1` -- so byte-distinct
   tarballs never share a version string: it costs one digit and removes the
   condition step 5 has to work around, though what guarantees the new bytes
   install is the lockfile integrity that step brings onto them, not this
   naming.

2. **Verify provenance before anything else records the new digest.** This
   ordering matters: a sidecar written first is a hash over unverified bytes.

   ```sh
   gh attestation verify lib/openmined-psi.js-<version>.tgz \
     --repo georgetown-mdi/OpenMinedPSI \
     --signer-workflow georgetown-mdi/OpenMinedPSI/.github/workflows/native-prebuilds.yml \
     --source-ref refs/heads/master \
     --source-digest <fork commit the run built> \
     --predicate-type https://slsa.dev/provenance/v1 \
     --deny-self-hosted-runners
   ```

   The exit code is the result: 0 means verified. With its output captured
   rather than sent to a terminal, a successful run prints nothing, neither the
   policy it enforced nor the attestation that matched. To keep a record of
   what verified, add `--format json`, which writes the matched attestation and
   its verification result to stdout when captured, and save that file with the
   pull request's evidence.

   If the fork does not attest yet, this returns HTTP 404 for the digest. That
   is the disarmed case: record it in the pull request and leave the marker's
   `attestation_expected` at `false`.

3. **Write the provenance marker** `lib/<tarball>.provenance.json`, with the
   new digest, the producer identity above, and -- when step 2 succeeded --
   `attestation_expected: true` with the `source_ref` and `source_digest` that
   verified. Arming without those two is refused.

4. **Regenerate the sidecar**, now over verified bytes:

   ```sh
   sha256sum lib/openmined-psi.js-<version>.tgz > lib/openmined-psi.js-<version>.tgz.sha256
   ```

   Write it with the path in the form `sha256sum -c` is run against, so the
   committed line matches the CI invocation's working directory.

5. **Update the lockfile's integrity for the tarball.** `package-lock.json`
   pins the vendored tarball by sha512 under `node_modules/@openmined/psi.js`,
   and npm resolves a `file:` dependency out of its content-addressed cache by
   that value rather than by re-reading `lib/`. Left stale, a warm cache
   installs the bytes being replaced while every other control passes, so this
   is the step that decides which addon actually loads. Compute the new value
   and edit that one field:

   ```sh
   echo "sha512-$(openssl dgst -sha512 -binary lib/openmined-psi.js-<version>.tgz | openssl base64 -A)"
   ```

   `npm run test:scripts` fails while that field and the committed tarball
   disagree, naming both values, so a skipped or mistyped edit is caught here
   rather than in whatever the next warm-cache install loads.

   Then force the reinstall, which npm otherwise skips when the version string
   did not change:

   ```sh
   rm -rf node_modules/@openmined/psi.js
   npm install
   ```

   Confirm the installed addon is the new bytes rather than assuming it, since
   this is the failure the ordering above cannot catch:

   ```sh
   ref="$(mktemp -d)"
   tar -xzf lib/openmined-psi.js-<version>.tgz -C "$ref"
   diff -r "$ref/package/prebuilds" node_modules/@openmined/psi.js/prebuilds
   ```

   A cold cache fails loudly instead -- `npm error code EINTEGRITY`, naming the
   wanted and got sha512 -- but that is the cold-cache case only, and the cache
   this install reads is your own machine's, warm with the bytes being replaced:
   a skipped edit leaves the lockfile's key unchanged, so the old bytes install
   with no error at all. The `diff -r` above is the confirmation that does not
   depend on cache state. CI does not stand in for it: the setup action's
   dependency cache is keyed on the vendored tarball's bytes, so a re-vendor
   misses that cache and installs, but what it installs is what the lockfile
   names.

6. **Run the checks locally.**

   ```sh
   sha256sum -c lib/openmined-psi.js-*.tgz.sha256
   npm run check:prebuild-provenance
   npx vitest run --project scripts scripts/verify-prebuild-provenance.test.mjs
   npx vitest run --project scripts scripts/vendored-psi-deps.test.mjs
   npm run build -w packages/core && npm test
   ```

7. **Open the pull request** stating the fork run URL, the fork commit, the new
   digest, and the arming state. A rebuild that touches the native crypto is
   crypto-code review scope
   ([CONTRIBUTING.md](../CONTRIBUTING.md#dependency-policy)). The pull request
   changes the tarball, so `psi_engine_rebuild.yaml` runs on it.

## What the reviewer does

The point of the marker is that a third party can reproduce the chain of
custody from the pull request alone, without trusting the person who ran the
procedure. Against the branch:

1. **Confirm the bytes are the bytes described.** `sha256sum -c
   lib/openmined-psi.js-*.tgz.sha256`, and check that the digest in the diff's
   `.sha256` and `.provenance.json` are the same value.

2. **Confirm the lockfile pins the same bytes.** `package-lock.json`'s
   `integrity` for `node_modules/@openmined/psi.js` must be the sha512 of the
   tarball in the diff. It is what npm installs from, so a stale value leaves
   the sidecar and the attestation describing bytes that never load. CI's `npm
   run test:scripts` holds that pair against each other offline, so this step is
   reading a green check rather than hashing the tarball by hand.

3. **Verify provenance yourself**, by running `npm run
   check:prebuild-provenance` or the `gh attestation verify` invocation above.
   The verifier reaches past `api.github.com`, fetching the Sigstore bundle from
   its blob host and the trust root from the TUF CDN, so a host fenced from
   either -- a locked-down dev container among them -- fails closed. Run it
   where that egress exists, or read CI's own run of the check on the pull
   request; a red result from a fenced host says nothing about the attestation.
   The check names an egress or credential failure as itself, rather than as
   the no-attestation conclusion, wherever the verifier's own output shows one;
   that recognition is best effort, so an unrecognized failure is reported as
   the lookup's answer, and the verifier's own output, printed above the
   check's line, stays the authority on the cause. Do not read the CI result
   as a substitute while the marker is disarmed: a disarmed check reports
   rather than verifies, and says so in its annotation.

4. **Check the identity the marker pins**, not just that verification passed.
   `producer_repository` and `signer_workflow` must name the fork and its
   `native-prebuilds.yml`; a marker pointing at any other repository or
   workflow is a finding regardless of whether the attestation validates
   against it.

5. **Tie the source commit to reviewable source.** `source_digest` must be a
   commit that exists in the fork and whose tree is the source the addon is
   meant to be built from. This is the step that connects an attested build to
   code someone read; the attestation itself claims only that the run happened.

6. **Read the rebuild.** The `PSI Engine Rebuild` run on the pull request must
   be green, each job's summary listing every file it compared with both
   digests. It is not a required check, so a red, cancelled or missing run is a
   finding the reviewer raises, not a merge block. A green run shows that the
   source at `source_digest` builds the compared files; the macOS and Windows
   addons rest on step 3 alone, and step 5 is still read by a person.

7. **Read an arming change as a change.** A diff that flips
   `attestation_expected` from `true` to `false` removes the provenance control
   for that artifact, and needs the same explanation as removing any other
   security check.

## First armed run

The positive path has run end to end: the fork attests, and
`npm run check:prebuild-provenance` passes against a real attestation rather
than only in its failing direction. Two things still need watching on the
pull request that arms a marker:

- **The verifier passes in CI, not only locally**, which only CI's own run can
  exercise. CI authenticates with the workflow's `GITHUB_TOKEN` against the
  fork's attestations, which is a different credential from a maintainer's
  `gh` login. The fork's attestation endpoint answers an unauthenticated
  request while both repositories are public, so any token with public
  read suffices; a fork turned private would be where this breaks.

- **The `--source-ref` recorded matches what the fork's default branch is
  called.** It is checked independently of `--source-digest`: an attestation
  issued on a branch fails a `refs/heads/master` verification even when the
  two refs point at the same commit (a fast-forwarded branch run still
  fails this way even though its commit already sits on `master`), and the
  failure looks like tampering.

If either surprises, the correct response is to leave the marker disarmed and
fix the mismatch rather than to weaken the invocation.
