---
title: "Verifying a Release"
---

# Verifying a release

This page is for anyone who checks an Alcove release before running it, such as IT staff and security reviewers.
It answers how to check each published artifact, and what the release's software bill of materials (SBOM) covers.

## Container image

The digest of each container image of a release is recorded in the GitHub Release notes, on the line of its own tag ([The digest record](RELEASES.md#the-digest-record)). Each digest is the same on Docker Hub and on ghcr.io, and each registry holds the image's Cosign signature ([The Docker Hub copy](RELEASES.md#the-docker-hub-copy)). Print the digests of the image you pulled with:

```sh
docker pull docker.io/gumdi/alcove:X.Y.Z
docker inspect --format '{{json .RepoDigests}}' docker.io/gumdi/alcove:X.Y.Z
```

or, for an image pulled from ghcr.io:

```sh
docker pull ghcr.io/georgetown-mdi/alcove:X.Y.Z
docker inspect --format '{{json .RepoDigests}}' ghcr.io/georgetown-mdi/alcove:X.Y.Z
```

The digest in the release notes must be in the list printed. `podman inspect` takes the same format. Podman's list also has the digest of the image for this computer's processor alone, which has no signature, so verify the digest from the release notes. The FIPS variant is verified the same way, at `X.Y.Z-fips` on either registry. Every command in this section takes any of the four references, and each reads what it checks from the registry it names.

Each registry also holds the image's build provenance attestation beside its signature, and GitHub keeps a copy ([Build provenance](#build-provenance)).

Each release image is also signed with Cosign, keylessly through Sigstore. The signature includes a short-lived certificate Fulcio issued against the release workflow's OIDC identity, and it is recorded in Rekor's public transparency log. There is no project-held signing key and no public key to fetch: what a verifier pins is the workflow that produced the signature ([cosign-keyless-signing.md](notes/cosign-keyless-signing.md)).

To verify the image you pulled, put its digest from the release notes in place of the tag, as in `docker.io/gumdi/alcove@sha256:...`: a tag names whatever image the registry has under it when the command runs. Both commands below are written with a tag: put the digest there before you run one. They differ only in the registry they name:

```sh
cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove:X.Y.Z

cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/georgetown-mdi/alcove:X.Y.Z
```

Either works for an image pulled from either registry, because the signature covers the digest and both registries serve the same digest under each tag. Run the one naming a registry your network reaches. If you ran it with a tag, check that the digest it reports as `docker-manifest-digest` is the one you pulled. Both `--certificate-` arguments are required:

- `--certificate-identity-regexp` pins the signer. The certificate's identity is the workflow file's path in this repository plus the ref it ran from, so an anchored pattern refuses a signature produced by a different workflow here, by a branch run of this one, or by a fork. It admits a release tag and the two [prerelease](RELEASES.md#prereleases) forms, so a prerelease image verifies with the same command under its own version, such as `docker.io/gumdi/alcove:0.9.0-beta.1`. The pattern, like the workflow's tag filters, also admits a zero counter or one with a leading zero, such as `-rc.0` or `-beta.01`; the version check refuses such a tag before anything is signed, so no signature carries one. It accepts a signature from any release or prerelease, though, so it does not bind a tag to its version: a registry tag moved to an older signed image still verifies. The digest comparison above is what binds the image you pulled to this release.
- `--certificate-oidc-issuer` pins who vouched for that identity to GitHub Actions: verification compares the certificate's issuer for equality and refuses any mismatch.

Omitting either, or loosening the pattern to something unanchored, accepts signatures a release did not produce.

**The release runs this command on itself.** Each published image is verified with these exact arguments, against the digest just signed, before any image is tagged, and again on Docker Hub once the copy is made and signed there, so a release that completes is one whose signatures verified under the command above on both registries. `npm run check:release-signing` holds the pattern published here, the copy the workflow runs, and the workflow's own path and tag trigger to each other on every pull request.

Install Cosign 2.6.3 or later before running this command (see the Cosign documentation for your platform). On a machine or network without internet access, follow [Verifying without internet access](#verifying-without-internet-access). Behind a signature that verifies there is also a public Rekor transparency-log entry, which anyone can inspect independently of this project.

**What has been run.** On 2027-01-02, on v0.9.0-beta.3's default image from Docker Hub:

- **Docker 29.10.2 on macOS:** the list printed for the version's tag and for `latest` had the release's digest, and `cosign verify` passed on it with Cosign 2.6.3 and 3.1.7.
- **Podman 6.2.1 on Linux:** the list had the release's digest as its second entry, and `cosign verify` passed on it with Cosign 3.1.7. The first entry, the digest for the computer's processor, was refused with `no signatures found`.

## Setup scripts

A release attaches three files for the Windows file-drop setup: `Setup-AlcoveFileDrop.ps1` for PowerShell, and `cmd_Setup-AlcoveFileDrop.cmd` for Command Prompt with `cmd_alcove-credcheck.sh`, which it runs in the image. The two setup scripts are each stamped with the digest of the image they run ([Stamped setup scripts](RELEASES.md#stamped-setup-scripts)).

**Where to get the files.** Take all three from the release's page on GitHub ([releases](https://github.com/georgetown-mdi/alcove/releases)). The release does not sign them. To check a copy from anywhere else, compare its SHA-256 with the one GitHub shows for the release's file:

```sh
gh release view vX.Y.Z --repo georgetown-mdi/alcove --json assets
```

That comparison rests on GitHub alone: whoever can edit the release can replace a file, and GitHub then shows the new file's SHA-256.

**How to verify the image a setup script runs.** These steps verify the image, not the script: a script changed anywhere but its digest line still passes them. Read the digest out of the setup script (`ALCOVE_IMAGE_DIGEST` in the Command Prompt script, `$SetupImageDigest` in the PowerShell one) and verify the signature over that exact reference:

```sh
grep '^\$SetupImageDigest' Setup-AlcoveFileDrop.ps1
cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove@sha256:...
```

The same command naming `ghcr.io/georgetown-mdi/alcove@sha256:...` verifies the signature held on ghcr.io. Either works whichever registry the script downloaded from, because the signature covers the digest and both registries serve the same one. A digest that verifies is an image Alcove's release workflow published; the release whose notes list that digest is the one it belongs to. Both `--certificate-` arguments are required; [Container image](#container-image) explains what they pin.

**The launchers of 0.9.0-beta.1 and 0.9.0-beta.2.** These two releases also attach `start-alcove.sh` and `Start-Alcove.ps1`, which later releases do not have. Each has a stamped digest, on its `ALCOVE_IMAGE_DIGEST` or `$AlcoveImageDigest` line, and the command above verifies it the same way.

## Build provenance

The Cosign signature and the SLSA build provenance attestation are complementary; verify both. The signature establishes that the release workflow published this exact manifest. The attestation establishes what the build consumed -- which source repository and commit it ran from, and which workflow produced it.

The release workflow attests each manifest-list digest, the same digests Cosign signs and, for the default image, the one the setup scripts name. Each attestation is stored twice: in the registry beside the image's signature, and in GitHub's attestation store against this repository. Either check below verifies it.

**In the registry.** Run either command; they differ only in the registry they name:

```sh
cosign verify-attestation \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove:X.Y.Z

cosign verify-attestation \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/georgetown-mdi/alcove:X.Y.Z
```

- The two `--certificate-` arguments are the signature command's, and pin the signer the same way: the attestation is made by the same release workflow at the same tag.
- `--type` selects the SLSA build provenance attestation.
- This is the check an admission policy makes from the registry ([Admitting only the released image](RUNNING_THE_CONTAINER.md#admitting-only-the-released-image)).
- The Docker Hub copy has an attestation of its own, made in place under the same identity, rather than a copy of the one on ghcr.io.
- **Earlier releases.** Releases up to and including v0.9.0-beta.1 have only GitHub's copy, so this command reports no attestation for them. Check those in GitHub's store, below.

Once each release run completes, the [release verification](RELEASES.md#the-release-verification) runs this command on each image on both registries, with the exact identity of that release's tag in place of the pattern, followed by the `cosign verify` command on the same digest. A failure there opens an issue and leaves the release published. On v0.9.0-beta.2, the first release to push the attestation to the registries, both commands passed for all three images on both registries.

**In GitHub's attestation store.** Verify by digest, putting the digest from the release notes in place of `sha256:...`. It must be in the list `docker inspect` prints:

```sh
docker pull ghcr.io/georgetown-mdi/alcove:X.Y.Z
docker inspect --format '{{json .RepoDigests}}' ghcr.io/georgetown-mdi/alcove:X.Y.Z
gh attestation verify oci://ghcr.io/georgetown-mdi/alcove@sha256:... \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml
```

Both subjects are recorded as `ghcr.io/georgetown-mdi/alcove`, the same reference the Cosign step signs under; the two attestations are told apart by their digests, not by their subject names. On v0.9.0-beta.1 the release attested both images, and this command passed on each image's ghcr.io reference. If verification reports no matching attestation for an image that is attested, check the reference spelling first: `ghcr.io` is the registry's canonical host, and the subject recorded and the reference verified should match byte for byte.

**On a Docker Hub reference.** GitHub keys an attestation by the subject's digest, which the Docker Hub copy keeps, so the same command finds the attestation recorded under the ghcr.io subject name:

```sh
gh attestation verify oci://docker.io/gumdi/alcove@sha256:... \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml
```

It passed on the Docker Hub reference of both Alcove images, the default and the FIPS variant, on v0.9.0-beta.1, v0.9.0-beta.2 and v0.9.0-beta.3, and on the [SFTP relay image](#sftp-relay-image)'s on v0.9.0-beta.2 and v0.9.0-beta.3. Running the command on `oci://ghcr.io/georgetown-mdi/alcove@sha256:...` with the same digest checks the same attestation, from any machine that can reach ghcr.io.

Notes on the command:

- To keep a record of the result, add `--format json` and save the output. Without it, the command prints nothing when its output goes to a file or a pipe, and only its exit code, 0 for a pass, gives the result.
- It needs the [GitHub CLI](https://cli.github.com/) (`gh`), not Cosign: it fetches GitHub's copy of the attestation, where `cosign verify-attestation` above reads the registry's.
- `--signer-workflow` is what makes the check specific: `--repo` alone is satisfied by any attestation this repository produced, from any workflow in it. Its value is the release workflow's own path; `npm run check:release-signing` holds the path published here to that workflow on every pull request.
- The attested subject is the multi-platform manifest list, which is what the release publishes and what the digest above resolves to. A per-architecture digest read out of that index is not itself an attested subject.

What the attestation is and is not evidence of, for an agency assessment, is in [COMPLIANCE_CONTROLS.md#release-integrity](COMPLIANCE_CONTROLS.md#release-integrity).

## SFTP relay image

The SFTP relay's image, which an SFTP server's operator runs in front of that server ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy)), is published at `docker.io/gumdi/alcove-sftp-relay` and `ghcr.io/georgetown-mdi/alcove-sftp-relay`, the same image under the same digest, with its signature on each registry. Its tags follow the default image's: `X.Y.Z`, `X.Y` and `latest`. The release workflow signs it under the same identity and attests it the same way as the Alcove images, so the commands above verify it with only the reference changed.

Print the digests of the image you pulled. The digest in the release notes must be in the list printed:

```sh
docker pull docker.io/gumdi/alcove-sftp-relay:X.Y.Z
docker inspect --format '{{json .RepoDigests}}' docker.io/gumdi/alcove-sftp-relay:X.Y.Z
```

or, for an image pulled from ghcr.io:

```sh
docker pull ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
docker inspect --format '{{json .RepoDigests}}' ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
```

Verify its signature with either command, with that digest in place of the tag and both `--certificate-` arguments as above; they differ only in the registry they name:

```sh
cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove-sftp-relay:X.Y.Z

cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
```

Verify its build provenance in the registry with either command, as for the Alcove images ([Build provenance](#build-provenance)):

```sh
cosign verify-attestation \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove-sftp-relay:X.Y.Z

cosign verify-attestation \
  --type https://slsa.dev/provenance/v1 \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
```

or in GitHub's attestation store, by that digest:

```sh
gh attestation verify oci://ghcr.io/georgetown-mdi/alcove-sftp-relay@sha256:... \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml
```

Its attestation's subject is `ghcr.io/georgetown-mdi/alcove-sftp-relay`. The command also finds it on the Docker Hub reference, `oci://docker.io/gumdi/alcove-sftp-relay@sha256:...`, where it passed on v0.9.0-beta.2 and v0.9.0-beta.3 ([On a Docker Hub reference](#build-provenance)). The release runs the `cosign verify` command on the digest it just signed, and the [release verification](RELEASES.md#the-release-verification) runs `cosign verify-attestation` and `cosign verify` on it on both registries, as for the other images.

## Helm chart

The Helm chart for the command line app on Kubernetes ([Installing with Helm](RUNNING_THE_CONTAINER.md#installing-with-helm)) is published as `alcove-chart` at `ghcr.io/georgetown-mdi/alcove-chart` and `docker.io/gumdi/alcove-chart`, the same package under the same digest, with its signature on each registry. Its one tag is the release's version, `X.Y.Z`. `helm install` does not check the signature, so verify it first, with either command:

```sh
cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  ghcr.io/georgetown-mdi/alcove-chart:X.Y.Z

cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove-chart:X.Y.Z
```

`helm pull` and `helm install` print the digest of the chart they fetched, as `Digest: sha256:...`; check that it is the digest `cosign verify` reported and the one on the "Helm chart" line of the release notes, which v0.9.0-beta.1, with no chart, does not have. To install exactly that chart, name it by the digest in place of `--version`, as in `helm install alcove oci://ghcr.io/georgetown-mdi/alcove-chart@sha256:...`, which Helm 4.3.3 accepts. The chart has no build provenance attestation. The release runs the `cosign verify` command on the digest it just signed on each registry, and the [release verification](RELEASES.md#the-release-verification) checks the signature on both, and that the version tag on each names the digest the release recorded.

## Hosted web application

Each release attaches a manifest of the hosted web application it deploys, `alcove-hosted-web-X.Y.Z.manifest.json`. It is a JSON file that names the release version and the commit built. For each site the release builds it lists every file with its size and SHA-256:

- `site` is the hosted application, `psi.alcoveproject.org`.
- `demo` is the [demo site](../infra/hosted/README.md#the-demo-site), `demo.alcoveproject.org`.

The release signs the manifest with Cosign under the same identity as the images and attests its build provenance. `scripts/hosted-site-manifest.mjs` writes it, and the same script compares it.

**Verify the manifest.** Download the manifest and its bundle, then check the signature and the attestation:

```sh
gh release download vX.Y.Z --repo georgetown-mdi/alcove --pattern 'alcove-hosted-web-*'
cosign verify-blob \
  --bundle alcove-hosted-web-X.Y.Z.manifest.json.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  alcove-hosted-web-X.Y.Z.manifest.json
gh attestation verify alcove-hosted-web-X.Y.Z.manifest.json \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml
```

Both `--certificate-` arguments are required, for the reasons given under [Container image](#container-image). The release runs this `cosign verify-blob` command on the manifest it just signed, before it deploys; on v0.9.0-beta.1 it passed. The release does not run the `gh attestation verify` command; run by hand on 2027-01-01 on v0.9.0-beta.3's manifest, it passed. The comparison below has not been run with a release's own manifest, and the release does not run it on the deployment it makes. It has passed with the manifest of a `main` deploy ([below](#the-manifest-of-a-main-deploy)).

**Compare the served site against it.** Check the site's footer first: it must show `Version X.Y.Z`, or the prerelease's version, such as `Version 0.9.0-beta.1`. A footer showing `Commit` and a hash means a push to `main` has replaced the release's deployment: compare against the manifest of that `main` deploy instead, the one whose commit begins with that hash ([The manifest of a `main` deploy](#the-manifest-of-a-main-deploy)). Then, from a checkout of the signed tag ([Source integrity](#source-integrity)), with Node.js installed:

```sh
git checkout vX.Y.Z
node scripts/hosted-site-manifest.mjs check-served alcove-hosted-web-X.Y.Z.manifest.json site=https://psi.alcoveproject.org/
```

It fetches every file the manifest lists from the site and reports each one whose bytes differ or that could not be fetched. It exits 0 only when every file matched. `demo=https://demo.alcoveproject.org/` checks the demo site. The `_headers` file is skipped, because Pages reads it as configuration and does not serve it; its rules show up as the response headers instead.

To check a single file a browser received, save it from the browser's developer tools (Network panel). Run `sha256sum` on it and compare the result with the manifest entry for its path.

**What this does and does not show.**

- The signature and the attestation show that the release workflow built these files from the tagged commit. They do not show that the commit's source was reviewed: that rests on the project's review process.
- The comparison shows what the site served this machine when it ran. It does not show what any other browser received: a host can serve different bytes to different clients or at different times, and a browser can run a copy its service worker cached earlier.
- A file the site serves that the manifest does not list is not found, since a site has no listing to read.

### The manifest of a `main` deploy

Each push to `main` that deploys production publishes a manifest of that build too, in the same format. It names the commit built. Its version is the one `apps/cli/package.json` held at that commit, which names no release.

- **Who writes it.** `.github/workflows/pages_deploy.yaml` writes it from the artifacts it uploads, built and handed over as a release's are ([step 8](RELEASES.md#8-build-and-publish-the-container-image-ci)), signs it with Cosign under its own identity at `refs/heads/main`, and attests its build provenance. It verifies the signature with the command below before it deploys, and again before it publishes.
- **Where it is.** After the deploy, the workflow replaces the assets of the `hosted-web-main-deploy` prerelease with `alcove-hosted-web-<commit>.manifest.json` and its Sigstore bundle, `alcove-hosted-web-<commit>.manifest.json.sigstore.json`. The prerelease holds the latest deploy's manifest alone. Like [the broker core build](RELEASES.md#the-broker-core-build), it is never marked latest and is not a release of Alcove.
- **When it lags.** From the deploy's end until the publish finishes, the prerelease still holds the previous deploy's manifest. If the commit in the file name does not begin with the footer's hash, wait for the deploy's run to finish and download again. Runs on `main` go one at a time, a run in progress is never cancelled, and a run still waiting to start, which has deployed nothing, is replaced by a newer push. Each run publishes the manifest of the build it deployed once its deploy succeeds, so the prerelease follows the run that deployed last. That includes a re-run of an older run, which deploys its older build to production and replaces the prerelease's manifest with its own.

Download the manifest and its bundle, then check the signature and the attestation, with `commit` set to the full commit in the file name:

```sh
gh release download hosted-web-main-deploy --repo georgetown-mdi/alcove --pattern 'alcove-hosted-web-*'
commit=<the full commit in the manifest's file name>
cosign verify-blob \
  --bundle "alcove-hosted-web-${commit}.manifest.json.sigstore.json" \
  --certificate-identity https://github.com/georgetown-mdi/alcove/.github/workflows/pages_deploy.yaml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-sha "${commit}" \
  "alcove-hosted-web-${commit}.manifest.json"
gh attestation verify "alcove-hosted-web-${commit}.manifest.json" \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/pages_deploy.yaml
```

Both `--certificate-` arguments are required, as for a release. `--certificate-identity` names one workflow at one ref, so it takes the exact value rather than a pattern. `--certificate-github-workflow-sha` binds the signature to the run of that commit. `npm run check:release-signing` holds the identity and the `--signer-workflow` published here to that workflow on every pull request. The `cosign` command, with [`--trusted-root`](#verifying-without-internet-access) added, has run once against a `main` deploy's manifest, for commit `ee235166ce40c74b7f1b1342287b24ca47655420`, and passed. The `gh` command passed on 2027-01-01 on the manifest for commit `031e8ad014f4ec435e1beff65ec816a2dc096b9d`.

Then compare the served site as above, from a checkout of that commit rather than of a tag:

```sh
git checkout "${commit}"
node scripts/hosted-site-manifest.mjs check-served "alcove-hosted-web-${commit}.manifest.json" site=https://psi.alcoveproject.org/
```

On 2027-01-01 this comparison passed on both hosted sites, `psi.alcoveproject.org` and `demo.alcoveproject.org`, with the manifest for commit `031e8ad014f4ec435e1beff65ec816a2dc096b9d`.

The signature and the attestation show that `pages_deploy.yaml` built these files from that commit on `main`. What else the comparison does and does not show is as for a release, above.

## Windows installer

A release's notes say whether it has the Windows installer, `alcove-windows-x64.msi`, and give its SHA-256. It has no Authenticode signature. Its build provenance attestation shows that this repository's release workflow built the file, and from which release. With the [GitHub CLI](https://cli.github.com/), signed in to a GitHub account with `gh auth login`:

```sh
gh release download vX.Y.Z --repo georgetown-mdi/alcove --pattern alcove-windows-x64.msi
gh attestation verify alcove-windows-x64.msi \
  --repo georgetown-mdi/alcove \
  --signer-workflow georgetown-mdi/alcove/.github/workflows/release.yaml \
  --source-ref refs/tags/vX.Y.Z
```

- **`--source-ref`** names the release the file must come from. Without it, the installer of any release passes.
- **The other notes** on this command are under [Build provenance](#build-provenance).
- **What it does not show.** The attestation says how the file was built, not that the program is safe, and Windows does not read it.

It passed on v0.9.0-beta.3's installer, the first release to have one.

Without the GitHub CLI, compare the file's SHA-256 with the notes. In PowerShell:

```powershell
Get-FileHash alcove-windows-x64.msi
```

This shows that the file is the one the notes name. Whoever can edit the release can change both, so it does not replace the attestation.

## Verifying without internet access

Cosign downloads Sigstore's trust root, which it checks every signature against, unless `--trusted-root` names a file that holds it. Without `--trusted-root` the image and manifest checks below fail, even after an earlier `cosign initialize`, and adding `--offline` to the image check does not help.

**On a machine with internet access**, make the trust root file, save the image to a folder by the digest in the release notes, and download the hosted application's manifest and its bundle:

```sh
cosign trusted-root create --with-default-services --out trusted_root.json
cosign save --dir alcove-image ghcr.io/georgetown-mdi/alcove@sha256:...
gh release download vX.Y.Z --repo georgetown-mdi/alcove --pattern 'alcove-hosted-web-*'
```

Make `trusted_root.json` again for each release you check, because it is a copy of Sigstore's keys as they stood when it was made.

**Check the folder and make its checksum list**, still on that machine. Run the `cosign verify --local-image` command below on the `alcove-image` folder, then make the list beside the folder with the command for your system. `shasum -a 256` and PowerShell each check a list `sha256sum` made, and `sha256sum` checks theirs.

On Linux:

```sh
(cd alcove-image && find . -type f -exec sha256sum {} +) > alcove-image.sha256
```

On a Mac:

```sh
(cd alcove-image && find . -type f -exec shasum -a 256 {} +) > alcove-image.sha256
```

In Windows PowerShell 5.1 or PowerShell 7:

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $root = (Get-Item -LiteralPath 'alcove-image').FullName
  $lines = foreach ($file in Get-ChildItem -LiteralPath $root -Recurse -File -Force) {
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower()
    $name = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
    "$hash  $name"
  }
  Set-Content -LiteralPath 'alcove-image.sha256' -Value (($lines -join "`n") + "`n") -Encoding Ascii -NoNewline
}
```

Before copying the files, check the manifest's attestation on this machine with the `gh attestation verify` command under [Hosted web application](#hosted-web-application), because that command needs internet access. Then copy `trusted_root.json`, the `alcove-image` folder, and the two `alcove-hosted-web-` files to the other machine, which also needs Cosign. Carry `alcove-image.sha256` separately from the folder, because whoever can change the folder can also change a list beside it.

**On the machine without internet access**, check the image, then the manifest. In PowerShell, put each `cosign` command on one line, without the `\` marks.

```sh
cosign verify --local-image \
  --trusted-root trusted_root.json \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  alcove-image

cosign verify-blob \
  --trusted-root trusted_root.json \
  --bundle alcove-hosted-web-X.Y.Z.manifest.json.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  alcove-hosted-web-X.Y.Z.manifest.json
```

- **The image.** The first command prints the digest it checked as `docker-manifest-digest`. Compare it with the one in the release notes. To check the [build provenance](#build-provenance) in the folder too, add `--local-image` and `--trusted-root trusted_root.json` to the `cosign verify-attestation` command, and name `alcove-image` in place of the registry reference.
- **The manifest.** The second command prints `Verified OK`.

**Then check the folder against the list.** The image check above passes a folder with an altered, shortened, or missing layer file. Run the command for your system beside the `alcove-image` folder and `alcove-image.sha256`.

On Linux:

```sh
(cd alcove-image && sha256sum -c ../alcove-image.sha256)
```

On a Mac:

```sh
(cd alcove-image && shasum -a 256 -c ../alcove-image.sha256)
```

In Windows PowerShell 5.1 or PowerShell 7:

```powershell
& {
  $ErrorActionPreference = 'Stop'
  $failed = 0
  $lines = @(Get-Content -LiteralPath 'alcove-image.sha256')
  foreach ($line in $lines) {
    $hash, $name = $line -split '  ', 2
    $file = Join-Path 'alcove-image' $name
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { $result = 'FAILED open or read' }
    elseif ((Get-FileHash -LiteralPath $file -Algorithm SHA256 -ErrorAction Stop).Hash -eq $hash) { $result = 'OK' }
    else { $result = 'FAILED' }
    if ($result -ne 'OK') { $failed++ }
    "${name}: $result"
  }
  if ($failed -or -not $lines) { throw 'The folder does not match the list. Copy the folder again.' }
}
```

Each matching file gets a line ending in `OK`. A line ending in `FAILED` or `FAILED open or read` names a file that changed or is missing: copy the folder again, then repeat the image check and this one.

**If the folder came without a list, or with the list beside it,** also compare each file with its name, on Linux or a Mac. The comparison marks an altered or shortened file under `blobs/sha256` with `FAILED`, whoever made the list, prints nothing when all match, and does not find a missing file.

On Linux:

```sh
(cd alcove-image/blobs/sha256 && for f in *; do echo "$f  $f"; done | sha256sum -c --quiet)
```

On a Mac:

```sh
(cd alcove-image/blobs/sha256 && for f in *; do echo "$f  $f"; done | shasum -a 256 -c --quiet)
```

**What this does not cover.** The check against the list does not report a file added to the folder, or find damage done before the list was made. A folder and a list changed together pass it, and the comparison does not find a file missing from such a folder. These steps do not cover loading the folder into Docker.

**On a network that reaches only the registry**, copy there a `trusted_root.json` made as above for the release you are checking, and add `--trusted-root trusted_root.json` to the `cosign verify` or `cosign verify-attestation` command for ghcr.io. Both passed on a network that allowed only `ghcr.io` and `pkg-containers.githubusercontent.com`.

These checks were run on 2026-12-25 with Cosign v3.1.7, on v0.9.0-beta.2's default image from ghcr.io and its manifest, and passed. With the network cut, a check that named a different signer for the image was refused, and so was an altered manifest. The comparison of file names was run on 2026-12-26 on a saved folder of the same image, on a Mac and in a Linux container. The checksum list was run the same day, on a Mac with that folder, and on Linux and in Windows PowerShell 5.1 with stand-in files in the same layout ([A damaged layer](notes/cosign-keyless-signing.md#a-damaged-layer)). PowerShell 7 was not run, nor were the `cosign` commands in PowerShell. The Docker Hub copy, the FIPS variant, and the SFTP relay image were not tried this way.

## Source integrity

Release tags are signed with a maintainer's SSH key. The public key fingerprints are:

```
SHA256:gILsiGXszofEYqaCjXtCFuUzIw+cZDK0WrlCGd6fohM (RSA, vdorie@gmail.com)
SHA256:oIZgU+TUz2x087PjXSwci7tglQGJe4y1qVwPOewSKiU (ED25519, eric.giannella@gmail.com)
```

The trusted signers are the `allowed_signers` file as `main` holds it, never as the tag's own tree does. The release workflow's `verify-tag` job checks the pushed tag that way before anything publishes, and refuses a tag that does not name the commit the run builds. To check a tag yourself, read the file from a `main` commit fetched from github.com, and note that commit with the result:

```sh
git clone https://github.com/georgetown-mdi/alcove.git alcove-verify
cd alcove-verify
main="$(git rev-parse origin/main)"
echo "allowed_signers from main at ${main}"
git show "${main}:allowed_signers" >../alcove-allowed-signers
git -c gpg.ssh.allowedSignersFile=../alcove-allowed-signers verify-tag vX.Y.Z
```

A good tag prints `Good "git" signature for` a principal, then the key's `SHA256:` fingerprint. Any other result, `No principal matched.` included, is a failed check. Compare that fingerprint with the maintainers' SSH signing keys on GitHub, a source outside the repository (with `curl`, `jq` and OpenSSH):

```sh
for user in vdorie giannella; do
  curl -s "https://api.github.com/users/${user}/ssh_signing_keys" | jq -r '.[].key' | ssh-keygen -lf -
done
```

The fingerprint git printed must be one of these, and one of the two listed above.

The signature does not say which release the tag object was made for, so also check its own name: `git for-each-ref --format='%(tag)' refs/tags/vX.Y.Z` must print `vX.Y.Z`. Any other name means a signed tag from another release was pushed under this one, and the check has failed.

## Software Bill of Materials (SBOM)

An SBOM in CycloneDX format is attached to each GitHub Release. It covers the npm dependency tree and no other layer. Each image's OS packages are covered by the attribution lists beside `NOTICE`, per [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists), and by the [image vulnerability scan](RELEASES.md#image-vulnerability-scan) for advisories against them.

The v0.9.0-beta.1 file does not list `@alcove/peerjs-broker`, this repository's own package, although the web console's server in both images bundles one module of it, `standaloneUpgradeBounds`. Two things leave it out: `apps/web` declared it under `devDependencies`, which `scripts/release-sbom.mjs` deletes, and `packages/sftp-relay`, which declares it under `dependencies`, is not in the `SHIPPED` list of the changed copy of that script that wrote the file. That module imports no npm package. The script does not report an own package it leaves out, only a third-party one or a workspace in its `SHIPPED` list.

- One BOM covers all three published images. The two Alcove images resolve the same committed lockfile through the same production install, so their npm trees are identical and only their OS packages differ. The SFTP relay image's packages are listed with theirs.
- The file is written by `npm sbom`, whose `--omit=dev -w apps/cli -w apps/web -w apps/console -w packages/sftp-relay` scoping covers the npm tree of everything a shipped image runs: the CLI role's production tree (`apps/cli`, which the Dockerfile installs as `npm ci --omit=dev --omit=optional -w apps/cli`, so this scoping is a superset of it by the optional edges) plus the web console's runtime dependencies, which ship bundled into the console server and client builds the image copies (`apps/console/dist/console-server` and `apps/console/dist/console`), and the SFTP relay's, `ws` among them, which ship bundled into the one file its image runs. Development-only packages, which the image does not ship, stay out because the script deletes every `devDependencies` block before it installs. Because those builds are tree-shaken, the `apps/web`, `apps/console`, and `packages/sftp-relay` entries are a superset of what actually ships.
- The SBOM is read from a production tree `npm ci` installs from the committed lockfile, and the image installs from that same lockfile, so every dependency it lists appears at the exact resolved version the image runs. Each component's licence is the one its installed `package.json` declares.
- The Node.js runtime is outside both this BOM and the OS attribution lists: the default image takes it from its `node:26-alpine` base and the FIPS variant from the `nodejs.org` tarball its Dockerfile names, so it arrives as neither an npm nor an OS package. What each image pins it to is in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).

How the file is made is in [Release process](RELEASES.md#software-bill-of-materials-sbom).
