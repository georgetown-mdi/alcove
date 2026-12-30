---
title: "Keyless Cosign Signing for Release Images"
---

# Keyless Cosign signing: no key to hold, a workflow identity to pin

_Status: decided, and built. This note records the choice to sign release
container images keylessly through Sigstore rather than with a project-held
Cosign key, what was weighed against it, the evidence the decision rests on, and
what it does not settle. The verification commands a partner runs are in
[VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md), and the release procedure
around them in [RELEASES.md](../RELEASES.md); the framing for an agency
assessment is in [COMPLIANCE_CONTROLS.md](../COMPLIANCE_CONTROLS.md#release-integrity). See
[docs/notes/README.md](README.md)._

## The decision

Release images are signed with `cosign sign --yes` and no `--key`. Fulcio issues
a short-lived certificate against the release job's GitHub Actions OIDC
identity, the signature is recorded in Rekor's public transparency log, and a
verifier pins the workflow identity instead of fetching a public key.

The corollary is that no signing key is used anywhere: no workflow step reads a
private key, no public key sits in the repository root, and there is no
rotation, expiry, or revocation procedure to write, staff, and remember. The
now-unused `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD` repository secrets
remained configured -- a settings change no commit can make -- until the
maintainer deleted them on 2026-09-14.

## Why this, and why before the first release

**A published key next to the thing it signs is weak evidence.** Under the
key-based arrangement the verifier fetched `cosign.pub` from this repository --
the same repository an attacker with push access controls. That verifier learns
that whoever held the key signed the image, and takes the key's authenticity on
the same trust they were trying to establish. Pinning a workflow identity moves
the anchor to Sigstore's certificate authority and a public append-only log,
neither of which this project can quietly rewrite.

**Public auditability is worth more to a FOSS project than key custody is.**
Every keyless signature is a public Rekor entry: a third party can enumerate
what this workflow has ever signed, and a signature produced outside the
official workflow cannot be made to look like one produced inside it. A stolen
or misused project key leaves no such trace.

**The migration was free exactly once.** When this was decided, nothing had
been signed: no release workflow run had ever executed, and there was no GitHub
Release. (A `v0.1.0` tag existed on the remote, but it predated this workflow
and triggered no run.) Every cost the evaluation weighed -- partners with a
pinned key, documentation and procedures that describe one, an installed base
to migrate -- was zero then and would have become non-zero at the first tagged
release that shipped a key-based signature. Deferring the decision was the
expensive option.

## What was weighed against it

**Keeping the key-based signature.** Its one real advantage is a shorter
verification command against a self-contained artifact. It costs key custody:
generating the key, holding it in repository secrets, and owning a rotation and
revocation story that nothing here has written. It also leaves the trust
anchor -- the public key -- inside the repository, which is the weakness above.

**Running both.** Two signatures over the same digest is coherent, and would
let partners migrate at their own pace. With no partners to migrate it buys
nothing, and it doubles the surface a verifier has to reason about and what
the project has to keep correct.

**The verification UX, which the decision was conditional on.** The keyless
command is longer: two required `--certificate-` arguments in place of one
`--key`. In exchange it needs no fetched file, so it can be copied out of the
release notes and run as-is, and both arguments are constants across every
release rather than per-release values. VERIFYING_A_RELEASE.md states what each argument
pins and why omitting one is not an option, because the failure mode is a
command that still exits zero while checking less than the reader thinks. That
was judged acceptably simple.

What the longer command costs instead is a coupling: the identity it pins is
made of the release workflow's own file path and its tag trigger, so renaming
that file or widening that filter leaves the published command refusing the
signature a real release produced, with nothing in the document that would
notice. The release workflow therefore runs the published command against each
digest it signs, and `npm run check:release-signing` holds the document's
pattern, the workflow's copy of it, and those two properties of the workflow to
each other on every pull request.

## The evidence

A throwaway workflow on a throwaway branch drove the real thing in this
repository -- OIDC issuance, Fulcio, Rekor, and verification -- rather than
reasoning about it. It signed a scratch blob and a scratch image, the image in a
`registry:2` service container so nothing was published anywhere.

What the runs established:

- GitHub Actions issues an OIDC token to a job holding `id-token: write` in this
  repository, and Fulcio issues a signing certificate against it. Cosign
  v3.0.6, from the pinned `sigstore/cosign-installer`.
- The certificate's identity is the workflow file's path plus the ref the run
  came from, verbatim: on a branch push,
  `https://github.com/georgetown-mdi/alcove/.github/workflows/<file>.yaml@refs/heads/<branch>`;
  on a tag push, the same with `@refs/tags/<tag>`. The tag form is the one a
  release produces, and it was driven, not inferred.
- An anchored `--certificate-identity-regexp` over that identity verifies the
  signature, and three negative controls fail closed: the exact published
  pattern refuses the branch-form certificate (run 31931204906), a version-tag
  pattern refuses a signature from a differently tagged run of the same
  workflow (run 31931280133), and verification against a different pinned
  issuer (`https://accounts.google.com`) refuses the signature outright. Both
  arguments are required. The issuer control was driven in that mirror
  direction only -- the probe's Actions-issued certificate against a command
  pinning a foreign issuer; presenting a certificate actually issued elsewhere
  to the published command was not driven, and the refusal of that direction
  rests on the same issuer-equality comparison the mirror measured.
- Cosign v3.0.6 wrote the signature to the conventional `sha256-<digest>.sig`
  tag beside the image, not as an OCI referrer. Cosign v3.1.4 stored it as a
  referrer on Docker Hub (next section). The two runs
  differ in both the Cosign version and the registry, so which of the two
  changed the storage is not isolated.

The probe's durable evidence is Actions runs 31931204906 (branch push) and
31931280133 (tag push) and the Rekor entries the probe wrote, which are
permanent and public and outlive both the branch, which was deleted, and the
Actions run logs, which expire. Log indices 2484702205 and 2484703379 are the
two runs' sign-blob bundle entries; the keyless image signings in the same runs
wrote their own transparency-log entries, which cosign reported verified but
which are not indexed here.

### Admission

Throwaway workflows on GitHub runners applied admission policies in kind
clusters against release v0.9.0-beta.1's image,
`sha256:48102f6227fd585830ad402c30d565de3ff3d1e03a5ce196c300e109dc6493b9`, on
both registries. Five runs, read from their logs:

- Runs 48640550213 and 48641155342, Sigstore policy-controller 0.12.0 and
  0.13.1: the `ClusterImagePolicy` as written refuses the image on both
  registries with "no signatures found". On 0.13.1 with
  `signatureFormat: bundle` it refuses with "bundle support for image
  signatures is not yet implemented". `cosign verify` v3.1.4 with the published
  pair verifies both digests.
- Run 48643928602, Kyverno chart 3.10.0 (app v1.20.0): the
  `ImageValidatingPolicy` holding the signature check alone, written with
  `verifyImageSignatures`, admits a pod for each
  registry's image. The same policy with the subject regexp
  `...release\.yaml@refs/heads/main$` refuses both. Kyverno reports the
  certificate's identity as the release workflow at `refs/tags/v0.9.0-beta.1`.
  Kyverno 1.20 refuses to create any `kyverno.io/v1` `ClusterPolicy`.
- Run 48643926103, Kyverno chart 3.9.2 (app v1.19.2): the same
  `ImageValidatingPolicy` admits both and its main-only control refuses both. A
  `ClusterPolicy` `verifyImages` rule refuses both with "no signatures found" by
  default, and admits both with `type: SigstoreBundle`, its main-only control
  refusing.

These runs did not try OpenShift's own `ClusterImagePolicy`. The probe branch
was deleted, and the runs' logs expire.

A run on the maintainer's machine on 2026-12-17 applied both policies together
to release v0.9.0-beta.2's image on both registries: Kubernetes 1.37.0, Kyverno
chart 3.10.0 (app v1.20.0), the signature policy set to `Deny` and the
attestation policy to `Audit`. Both matched pod creation only and had no
`matchConditions` entry. With each identity naming `refs/heads/main`, the
signature policy refused both pods, and the attestation policy recorded a
`PolicyViolation` event for each, its check having found no matching
certificate identity. That run did not set the attestation policy to `Deny`
under a branch identity.

A run on the maintainer's machine on 2026-12-23 applied an attestation policy
and a signature policy written with `verifyImageSignatures` to release
v0.9.0-beta.2's image,
`sha256:b3f194da9ec181d491875fa76828334535d58acd142eda9d568592dfe4e0e5f4`:
Kubernetes 1.37.0 (kind v0.33.0), Kyverno chart 3.10.0 (app v1.20.0), and
Cosign v3.1.6.

Besides the release on ghcr.io and on Docker Hub, the run used three copies of
the image in a registry of its own: one with the signature and the
attestation, one with the attestation only, and one with neither.

The policies differed from the guide's in two ways, both for that
registry, which served plain HTTP: each had one more image pattern, and
`credentials.allowInsecureRegistry: true`.

| Image | `cosign verify` | `cosign verify-attestation` | Signature policy | Attestation policy |
|---|---|---|---|---|
| Release, on ghcr.io and on Docker Hub | not part of this run | not part of this run | admitted | admitted |
| Copy with both | passes | passes | admitted | admitted |
| Copy with the attestation only | exit 1, no matching signatures | passes | admitted | admitted |
| Copy with neither | exit 10, no signatures found | exit 1, no matching attestations | refused | refused |

- Under each policy, a pod with the release image from ghcr.io in its container
  and its init container was admitted. With the copy with neither in the init
  container, it was refused with the policy's own message.
- With the expression reading `images.containers` alone, that unsigned init
  container was also refused, by Kyverno's own check that no policy had
  verified the image.

A second run on the same machine and versions, on 2026-12-23 US Eastern:

- With the signature policy freshly applied, the attestation-only copy was the
  first pod, and was admitted. Why Kyverno admits it was not looked into.
- Under each policy, a pod running an image no pattern names was admitted: as
  its only container, as a second container beside the release image, and as
  the release image's init container.
- The attestation policy refused release v0.9.0-beta.1's image from ghcr.io,
  which has a signature there and no attestation: "required predicate type
  https://slsa.dev/provenance/v1 not found". The signature policy admitted it.
- With the signature policy applied, `kubectl set image` changed a running
  pod's image to the copy with neither, and was not refused. The policies as
  run matched pod creation only.

A run on the maintainer's machine on 2026-12-24 applied each policy on its own,
matching `operations: [CREATE, UPDATE]`: Kubernetes 1.37.0 (kind v0.33.0),
linux/arm64, and Kyverno chart 3.10.0 (app v1.20.0). It used the same release
image, the same three copies, and release v0.9.0-beta.1's image from ghcr.io.

Each policy was applied in two forms, without and with a `matchConditions`
entry that sends Kyverno an update only when it changes an image:

```
request.operation == 'CREATE' || object.spec.containers.map(c, c.image) != oldObject.spec.containers.map(c, c.image) || object.spec.?initContainers.orValue([]).map(c, c.image) != oldObject.spec.?initContainers.orValue([]).map(c, c.image)
```

The policies in `docs/RUNNING_THE_CONTAINER.md` have the entry, and differ from that form
only in lacking the two additions for the run's own registry. With the entry,
the run created pods of the release from both registries, of busybox, and of
the copy with neither, and repeated the pod updates and the running-work steps
below. The attestation-only copy, the copy with both, v0.9.0-beta.1's image
under the signature policy, and the branch identity were run only without it.

The signature policy verifies the `https://sigstore.dev/cosign/sign/v1` bundle
with `verifyAttestationSignatures`, and requires the Cosign signature itself:

| Pod created under the signature policy | Result |
|---|---|
| Release, on ghcr.io and on Docker Hub | admitted |
| Copy with both | admitted |
| v0.9.0-beta.1's image, signature only | admitted |
| busybox, which no pattern names | admitted |
| Copy with the attestation only | refused: "required predicate type https://sigstore.dev/cosign/sign/v1 not found" |
| Copy with neither | refused |
| Release, the identity naming `refs/heads/main`, on both registries | refused |

Under each policy, in both forms, on pod updates:

- `kubectl set image` to the copy with neither was refused, and the pod kept
  its image: for the container and the init container of a running release
  pod, and for a running busybox pod.
- Label changes, image changes among the two registries' release image and
  busybox, and deletion were not refused. A Job running the release image
  completed.

A pod and a Job were already running v0.9.0-beta.1's image when the
attestation policy was applied. In both forms a new pod of that image was
refused, and the running pod could be deleted.

- Without the entry, a label on the running pod was refused, and the Job did
  not complete in the 230 seconds the run waited. Its pod reached `Succeeded`
  and kept the `batch.kubernetes.io/job-tracking` finalizer, and Kyverno posted
  a `PolicyViolation` event on the Job.
- With the entry, the running pod could be labelled, and the Job completed, in
  63 seconds for a 60-second sleep. Kyverno posted a `PolicyViolation` event on
  that Job too.

The signature policy admits that image, so it was not run over work it
refuses.

Cost, from the API server's admission webhook counters, whose counts can be one
or two above the commands issued:

- The 5-second Job took 9 seconds with no policy, 8 under the signature policy
  in either form, and 9 and 8 under the attestation policy without and with the
  entry.
- Without the entry, an admitted update took about 4 to 6 ms in Kyverno, and a
  refused one about 0.7 s; about 2.7 s each while the Job controller retried.
- With the entry, an admitted image change took about 2 to 10 ms, and a refused
  one about 0.6 to 0.7 s. The admitted update calls fell from 8 to 4 per policy:
  the label changes and the Job pod's finalizer update did not reach Kyverno.
- Creating a pod took about 1 s where its attestation was verified for the
  first time, and about 3 ms under the signature policy, whose images had been
  verified a minute earlier.

A run on the maintainer's machine on 2026-12-25 applied OpenShift's own
`ClusterImagePolicy` on OpenShift Local 2.66.0 (OpenShift 5.0.3, one node,
linux/arm64):

- The policy covered `docker.io/gumdi/alcove`. Its root of trust was
  `FulcioCAWithRekor`, and its `fulcioSubject` held the GitHub Actions issuer
  and, as `signedEmail`, the release workflow's identity at
  `refs/tags/v0.9.0-beta.2`.
- A pod naming release v0.9.0-beta.2's image from Docker Hub,
  `sha256:b3f194da9ec181d491875fa76828334535d58acd142eda9d568592dfe4e0e5f4`,
  stayed `Pending` with `SignatureValidationFailed`: `Source image rejected: A
  signature was required, but no signature exists`.
- With the policy removed, the same image was pulled and ran.

The release's signature is a Cosign 3 bundle. The run did not establish why the
policy found no signature. It tried no image that the policy admits, so a fault
in the policy as written is not ruled out.

A run on GitHub's linux/amd64 runners on 2026-12-28 (run 52356525283) applied
each policy on its own to release v0.9.0-beta.3's default image on both
registries: Kubernetes 1.37.0 (kind), Kyverno chart 3.10.0 (app v1.20.0). The
policies were the guide's, `matchConditions` entry included, with one more image
pattern and `allowInsecureRegistry: true` for the run's own registry, and, for
the branch cases, the identity naming `refs/heads/main`. All 13 cases passed
under each policy:

- The release image was admitted by digest from each registry, and as a
  container and init container. The copy with both was admitted.
- The copy with neither was refused with the policy's own message in a new pod,
  in a new pod's init container, and by `kubectl set image` on a running pod's
  container and init container.
- A label change was accepted, and a Job running the release image completed.
- Each registry's image was refused under the branch identity, the message
  giving the release tag's identity as the one found.
- The attestation-only copy was refused by the signature policy and admitted by
  the attestation policy.

It did not run the FIPS variant or SFTP relay image, arm64, Kyverno 1.19, or
OpenShift.

### Where each registry serves a signature

A run on the maintainer's machine on 2026-12-25 asked each registry for the
signatures of v0.9.0-beta.1, v0.9.0-beta.2, and v0.9.0-beta.2's FIPS variant:

- ghcr.io answered the OCI referrers route with 404, and served each signature
  under the fallback tag, `sha256-<hex>`.
- Docker Hub served each signature on the referrers route, and had no fallback
  tag.

`cosign verify` v3.1.7 passed on v0.9.0-beta.2's image on both, so a release that
verifies its own signature does not show which of the two a registry uses.

### Verifying with no route to the internet

The same run, with Cosign v3.1.7 on v0.9.0-beta.2, checked the default image and
the hosted application's manifest with no network, and the image again with only
ghcr.io's two hosts allowed:

- With `--trusted-root` naming a file that `cosign trusted-root create` made on a
  connected machine, the checks passed: on a folder `cosign save` wrote, on the
  manifest, and on ghcr.io.
- Without it, each failed fetching Sigstore's trust root from
  `tuf-repo-cdn.sigstore.dev`. `--offline`, tried on the image, did not change
  that, and neither did an earlier `cosign initialize`.
- With it, a certificate identity naming `refs/heads/main` was refused for the
  image, and an altered manifest was refused.

The steps are in
[VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md#verifying-without-internet-access).

### A damaged layer

A run on the maintainer's machine on 2026-12-26 (a Mac, arm64), with Cosign
v3.1.7, saved v0.9.0-beta.2's default image from ghcr.io with `cosign save`.
It then copied the folder and damaged one file in each copy: the largest
`linux/arm64` layer, or the index the signature covers.

| Folder                  | `cosign verify --local-image` | Each file against its name | Checksum list from the undamaged folder | `sha256sum` list, stand-in folder | Windows PowerShell list, stand-in folder |
| ----------------------- | ----------------------------- | -------------------------- | --------------------------------------- | --------------------------------- | ---------------------------------------- |
| Undamaged               | passed                        | passed                     | passed                                  | passed                            | passed                                   |
| Layer altered, one byte | passed                        | named the file             | named the file                          | named the file                    | named the file                           |
| Layer cut to half       | passed                        | named the file             | named the file                          | named the file                    | named the file                           |
| Layer removed           | passed                        | passed                     | named the file                          | named the file                    | named the file                           |
| A file added            | not run                       | not run                    | not run                                 | passed, file not named            | passed, file not named                   |
| Signed index altered    | refused                       | not run                    | not run                                 | not run                           | not run                                  |

- The two file checks gave these results with `shasum -a 256` on macOS and with
  `sha256sum` in a Linux container.
- The checksum list was made in the undamaged folder with
  `find . -type f -exec shasum -a 256 {} +`, then checked in each copy with
  `shasum -a 256 -c`.
- The stand-in folder column is the verification page's Linux list commands, run on
  2026-12-26 with coreutils 9.1 in a Linux container. The folder had the layout
  `cosign save` writes and random files, the damaged one 100 MB. `cosign` was
  not run on it.
- In the same container, `sha256sum` and `shasum` 6.02 read each other's list.
- A byte order mark at the start of a list made both skip the first file with a
  warning and exit 0. With CRLF line ends, `sha256sum` passed the undamaged
  folder and `shasum` failed every file.
- The Windows column is the verification page's two PowerShell commands, each saved
  to a script file and run on 2026-12-26 in Windows PowerShell 5.1.26100.10248
  on Windows 11, with random files in the same layout, the damaged one 100 MB.
  PowerShell 7 was not installed, and `cosign` was not run.
- The list made there had no byte order mark, LF line ends, and `/` in paths.
  Git for Windows' `sha256sum` read it, and the PowerShell check passed the
  list the Linux `sha256sum` had made.
- Making the list with no folder, and checking with no list, each exited 1.
- [VERIFYING_A_RELEASE.md](../VERIFYING_A_RELEASE.md#verifying-without-internet-access) gives the
  checksum list, and the comparison with file names for a folder that came
  without a list or with the list beside it. The comparison needs no list and
  does not find a missing file.

## The Docker Hub copy

Two runs on the maintainer's machine on 2026-10-31, with Cosign v3.1.4 against
a scratch Docker Hub repository, decided how the Docker Hub copy is signed:

- A default `cosign sign` stored the signature as an OCI referrer of the
  manifest (`cosign tree` reported it as an artifact via OCI referrer), not as
  a `.sig` tag.
- `cosign copy --only=sig` followed by `docker buildx imagetools create` left
  nothing `cosign verify` found on the Docker Hub copy: it exited 10 with no
  signatures found. `cosign copy` also reported itself deprecated.
- `cosign sign` run on the Docker Hub reference by digest, after the manifest
  was copied there, verified with exit 0, against a baseline verify of exit 10.

The release therefore signs the Docker Hub copy in place, in its own job, under
the same keyless identity as the publish job: any job of `release.yaml` on a
version tag, so the published verification command is unchanged. The job holds
`id-token: write` for it. Both installer steps name a Cosign release on the
3.1 line these runs measured, rather than take the installer's default, v3.0.6.
The procedure and its failure path are in
[RELEASES.md](../RELEASES.md#the-docker-hub-copy).

Docker Hub can answer "no signatures found" for a signature just pushed. In one
release the reads came 3.1 to 11.6 seconds after the push, and one at 3.9
seconds failed; a read of that signature about 50 seconds later passed. The
verify steps therefore try that answer again, in six tries that wait 50 seconds
in all.

## What this does not settle

**The SFTP relay image and the Helm chart.** Which route or tag serves their
signatures has not been read.

**The Docker Hub copy on a restricted network.** It has not been verified with
only Docker Hub's own hosts allowed.

## What did not change

Release tags stay signed with a maintainer's SSH key, and `allowed_signers`
stays as it is: tag signing establishes who authored the release commit, which
is a different claim from who published the image, and Sigstore has nothing to
say about it. An assessment will ask about one consequence: the SSH tag
signature is the only signature in a release that rests on a key a person
holds. Every other claim over a release artifact rests on the release
workflow's identity and on this repository's Actions configuration --
which [COMPLIANCE_CONTROLS.md](../COMPLIANCE_CONTROLS.md#release-integrity) states as a limit.
