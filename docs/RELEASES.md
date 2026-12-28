---
title: "Release Process"
---

# Release Process

This document describes how Alcove releases are prepared, tagged, and published.

## Versioning

Alcove uses [semantic versioning](https://semver.org/) (MAJOR.MINOR.PATCH):

- **PATCH**: backwards-compatible bug fixes, documentation updates, dependency patches.
- **MINOR**: backwards-compatible new features or new configuration fields, including a new wire or file-format version that a build negotiates or reads beside the ones it already holds.
- **MAJOR**: the only release that may make a breaking change -- retiring a wire or stored-format version, or a breaking change to the configuration schema or CLI interface. A MAJOR need not make one: it can mark a large feature that fits within the existing wire formats.

### Prereleases

A prerelease publishes a signed build of a version before that version is complete, so partners can install and test it. Its version is `X.Y.Z-beta.N` or `X.Y.Z-rc.N`, with N a positive integer, and its tag is `vX.Y.Z-beta.N` or `vX.Y.Z-rc.N`. No other prerelease form is published, and the release checks refuse any other tag.

- **What it publishes.** The release workflow runs for it with every gate a release has: the signed-tag check, the version check, the scans, and the FIPS probe. The two Alcove images and the SFTP relay image are signed, verified, and attested on ghcr.io and Docker Hub, and the same `cosign verify` command verifies them ([Verifying a Release](#verifying-a-release)). Each image is published under its exact version, such as `0.9.0-beta.1` and `0.9.0-beta.1-fips`. The GitHub Release is a draft marked as a prerelease.
- **`latest` before the first final release.** Until the repository has a published final release -- a GitHub Release on a `vX.Y.Z` tag, neither a draft nor a prerelease -- a prerelease also moves `latest` and `latest-fips` on both registries, so an operator pulling `latest` gets the newest prerelease. A pushed `vX.Y.Z` tag with no published release, such as `v0.1.0`, does not count, and neither does a final release still a draft, so publish the first final release ([step 10](#10-publish-the-github-release)) before pushing a prerelease of a higher version. A prerelease below a release tag of a higher version, such as a re-run of an older prerelease, leaves them where they are.
- **What it does not publish.** It never moves `X.Y` or `X.Y-fips` on either registry, and it is never marked the latest GitHub Release.
- **How long it stays.** A beta or release candidate is removed 90 days after the version that replaces it is published ([How long a release stays published](#how-long-a-release-stays-published)).
- **The hosted web application.** A prerelease deploys it when `main` has been promoted to the prerelease commit ([step 6](#6-open-and-merge-the-release-pr)), so promote `main` before pushing the tag. The release workflow then redeploys production from the tag, as for a release ([step 8](#8-build-and-publish-the-container-image-ci)): the footer shows the prerelease's version, such as `Version 0.9.0-beta.1`, and the accept kit names that exact image. If `main` holds a commit the tag lacks, the upload is skipped. A later push to `main` replaces that build, and its accept kit names `latest`: the prerelease's image before the first final release, and the newest final release's after it.

### Compatibility policy

Two parties upgrade on their own schedules, so no release asks them to upgrade together:

- **Every version since the last retirement.** A build speaks and reads every wire version and every stored-format version since the last one retired. Two builds negotiate the highest version both hold ([TERMS_EXCHANGE.md](spec/TERMS_EXCHANGE.md#protocol-version-reconcile-at-the-terms-exchange)): from the version hellos of the key exchange, or on a quick exchange, which has no key exchange, from the version lists in the two parties' rendezvous hellos ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#selecting-the-versions-at-the-rendezvous)).
- **Retirement.** A version is retired only for a stated reason -- security, compliance (such as the FIPS variant refusing a suite that is not approved), or a dependency that cannot support it. A retirement is announced one MINOR release ahead and takes effect only at a MAJOR. No operator setting raises the oldest version a build accepts.
- **Exchanged files.** The exchange file, the invitation and the terms update are written at the lowest version their content needs, so an older build that reads format versions reads them; a file that uses a field newer than the reading build is refused by name ([EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md)).
- **Partner and audit state.** The key file, the exchange record and its keys file, the signed receipt, the managed record and its backup, the disclosure accounting, and the note of runs missing from it are migrated on read into memory, and written at the current version only at their next natural write: the key file at a rotation, the managed record when the exchange runs, the accounting and the note at their next append. None is rewritten on load. A failed migration leaves the file unchanged and is refused with its cause named, except on the CLI's read of a key file, which states only that this version cannot read the file. A signed receipt and a past exchange record are never rewritten, including a record an accounting holds ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md#record-fields), [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read), [MANAGED_DISCLOSURE_ACCOUNTING.md](spec/MANAGED_DISCLOSURE_ACCOUNTING.md#the-accounting-of-disclosures)).
- **Default pipelines and the regex dialect.** A default standardization pipeline and the transform regular-expression dialect may each change between releases without a protocol step. Nothing in the handshake detects a divergence between two releases in either, so the release notes name each change to a default and each change to what a pattern means ([DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#cross-party-invariant), [TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect)).
- **Convenience state.** Relay and coordination-server settings, pending and sample invitations, parked results, the console's job attachment, and a managed exchange's local state (its backup and import markers and a pending terms change, [MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md#the-local-state-entrys-format-version)) are discarded when a build does not read their version, each with its own message. The browser database's upgrade hook is kept for changes to the stores themselves.
- **Project-run services.** The broker, the TURN relay, the WebSocket relay and the relay's registrar that the project runs follow the tip of `main` through [the host pull](../infra/host-pull/README.md), so a client pinned to a release talks to a service newer than itself, and the handshake's version hellos do not reach them. Each keeps every client-facing protocol version that a supported release speaks, for as long as that release is supported: the current major and the previous major, and no 0.x release once 1.0 ships ([SECURITY.md](../SECURITY.md#supported-versions)). A service keeps a version by accepting what a supported release sends and answering in a form that release reads: the bounds it enforces on that input (frame size, parameter length, id alphabet, body size) and the close or status codes it answers with are part of the version. A new version is added beside the ones kept, no bound is tightened below what a kept release sends, and a version is dropped when the last release that speaks it leaves the support window. Of the hosted web application's builds, the services keep only those of the supported releases. A tab left open on a build from a push to `main` is brought current by the app, not by the services: the app offers the waiting update and names what holds it back, an installed app running its schedule applies it between scheduled runs and says so once after, and a scheduled run that starts on the older code because something held the update records what held it on the exchange's record, `heldAppUpdate` ([MANAGED_EXCHANGE_SCHEDULE.md](spec/MANAGED_EXCHANGE_SCHEDULE.md#applying-a-waiting-app-version-between-windows)). The rule binds the services the project runs and says nothing of their uptime, which the project does not commit to ([DEPLOYMENT.md](DEPLOYMENT.md#the-projects-hosted-web-deployment)); a relay or registrar a party runs is that party's to update. Each service's spec states what it reads: [the broker](spec/WEBRTC_TRANSPORT.md#compatibility-of-the-broker-socket), [the WebSocket relay](spec/WEBSOCKET_RELAY.md#compatibility), [the registrar](spec/RELAY_CREDENTIALS.md#the-registrar-request-proof) and [the TURN relay's credential](spec/RELAY_CREDENTIALS.md#relay-credential-derivation), and [the SFTP relay](spec/SFTP_RELAY.md#compatibility), which the project does not run.
- **Protocols no version names.** No client of these services states a version that the service reads, and none negotiates one: each connection to them comes before any hello. So each protocol is kept as the supported releases speak it today, and each service's spec, linked above, states what it reads. The relay key, the exchange id and the proofs have their version only in a derivation label, which comes before any hello, so a label changes only as a retirement does: for a stated reason, announced one MINOR release ahead, and only at a MAJOR.

Releases below 1.0.0 carry no compatibility promise and partners upgrade together; the compatibility policy binds from 1.0.0. Below 1.0.0 a wire-format change takes no `PROTOCOL_VERSION` bump, with one exception: protocol version 2, P-384 masking with packed PSI sets, is a wire-incompatible change made as a flag day. A build offers version 2 alone, so a build of an earlier release cannot exchange with it, and both parties update ([TERMS_EXCHANGE.md](spec/TERMS_EXCHANGE.md#protocol-version-reconcile-at-the-terms-exchange)). Two rules bind earlier:

- **Record formats.** From 0.9.0, its first prerelease included, a record-format change bumps its version and adds a migration step ([Reset the exchange-record format at 0.9.0](#reset-the-exchange-record-format-at-090)). For the saved exchange a browser stores, that includes a new value in a field it already holds ([version rule](spec/MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read)). Raising a number's maximum is the exception: it moves no version of the saved exchange.
- **`alcove.yaml` and the key file.** Every build from 0.9.0-beta.1 on reads each `alcove.yaml` and key file as any served build from 0.9.0-beta.1 on wrote it, where a served build is an image a release shipped or a page production served. A change a served build would refuse or misread moves that file's version, `format_version` or the key file's `version`, with a migration step ([EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md#reading-what-a-shipped-build-wrote)); the first such move is `alcove.yaml` `format_version` 2 ([The format version](spec/EXCHANGE_FILE.md#the-format-version)). Raising a number's maximum is the exception: it moves neither version. Each release adds the two files as its CLI writes them under `packages/core/test/config/fixtures/shipped/` ([step 5](#5-add-the-releases-stored-files)), which `shippedStoredFormats.test.ts` reads at every build, beside the files the production page wrote.

Alcove has one product version, held in `apps/cli/package.json`, the canonical release version:

- **The images:** the Docker image tags and the GitHub Release tag name it, the CLI reports it, and the console baked into each image (run via `serve`) shows it.
- **The hosted web application:** a release tag on the newest release line, or a [prerelease](#prereleases) tag, redeploys production from the tag's commit ([Hotfix Releases](#hotfix-releases)) unless `main` has moved past it ([step 8](#8-build-and-publish-the-container-image-ci)), and that deployment shows the tag's version in the page footer. A push to `main` also deploys production, and the next one replaces the release's deployment; a build from a push to `main` or `staging` shows the short commit hash it was built from instead, and its commands name the `latest` image.
- **Everything else:** the workspace packages under `packages/` are internal. Each is private, none is published, and none has a release version of its own. The root, `apps/web` and `apps/console` `package.json` versions are workspace markers and are not independently meaningful.

Compatibility between the CLI and its core dependency is recorded by the lockfile and embedded in the Docker image; no separate compatibility matrix is maintained.

The canonical release version is `0.9.0-beta.2`, the second prerelease of `0.9.0`. It and `0.9.0-beta.1`, the first, are published as GitHub prereleases, and no final release is published yet. The release checks read a prerelease of `0.9.0` as `0.9.0`, so `0.9.0-beta.1` reset the six record-format literals to their `v1` forms ([Reset the exchange-record format at 0.9.0](#reset-the-exchange-record-format-at-090)), and from it a record-format change bumps its version and adds a migration step. The wire format stays at its pre-release footing until the `1.0.0` release rather than ending it at publication, as specified in `docs/spec/FAN_OUT_MATCHING.md` (Wire-format deltas). The release checks below enforce both.

### Moving the signing formats to v2

The v2 signing certificate, signing identity and signed receipt add an ML-DSA-87 key and signature beside the ECDSA P-256 ones ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-formats-v2-ml-dsa-87-beside-ecdsa-over-p-256)). The build reads all three. `alcove signing fingerprint` and the web app make v2 identities. A receipt is written in v2 where either party signs under a v2 certificate, and in v1 where both sign under v1 ones. Three of the record-format literals move, so under the record-format rule above the release that ships the build bumps each one and adds the migration steps below.

**The literals.**

- **Moved:** the writers emit `alcove-signing-cert/v2` and `alcove-signing-identity/v2` through `SIGNING_CERTIFICATE_V2_VERSION` and `SIGNING_IDENTITY_V2_VERSION` (`packages/core/src/records/signingIdentity.ts`), and `alcove-signed-receipt/v2` through `SIGNED_RECEIPT_V2_VERSION` (`packages/core/src/records/signedReceipt.ts`). `SIGNING_CERTIFICATE_VERSION`, `SIGNING_IDENTITY_VERSION` and `SIGNED_RECEIPT_VERSION` keep their `v1` values, which the v1 readers match.
- **Kept:** `RECEIPT_CONTENT_DOMAIN` ([why](spec/SIGNED_RECEIPT.md#the-v2-signed-receipt)), and the certificate signature and fingerprint domains ([why](spec/SIGNED_RECEIPT.md#the-v2-certificate)).

**The migration steps.** Each runs on read, in memory, and none rewrites a file:

1. **Signed receipt, v1 to v2**, joining `SIGNED_RECEIPT_MIGRATIONS` ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md#the-v2-signed-receipt)).
2. **Signing identity, v1 to v2** ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#earlier-certificate-and-identity-versions)). A migrated identity, or any other without an ML-DSA-87 key, keeps working unchanged.
3. **Signing certificate.** No step ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#earlier-certificate-and-identity-versions)).
4. **The browser's identity store.** No step ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md#browser-signing-identities)).

**No step adds an ML-DSA-87 key to an identity.** A party that wants one makes a new signing key, which each partner trusts as any other new one ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#changing-a-signing-key)). A partner whose build reads only v1 certificates refuses a v2 certificate at the terms exchange, so below `1.0.0` partners upgrade together, as the compatibility policy states.

**Vectors.** `generate-signing-cert-vectors.mjs`, `generate-signed-receipt-vectors.mjs` and `generate-terms-envelope-vectors.mjs` under `packages/testkit/vectors/` gain v2 vectors beside their v1 ones, which stay, since v1 is still read. The ML-DSA-87 signatures are verify-only, as the ECDSA ones are, since ML-DSA-87 signing is randomized. A vector the generators make through `crypto.subtle` does not confirm the pure, empty-context signing form: that needs a vector from a producer outside this codebase ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#limits)).

## How long a release stays published

- **A beta or release candidate is removed 90 days after the version that replaces it is published.** That version is the next beta, the next release candidate, or the final release: a release candidate replaces the beta or release candidate before it. Its images, on ghcr.io and Docker Hub alike, its Helm chart, and its GitHub Release are removed ([step 14](#14-date-the-replaced-prerelease-and-remove-it-when-due)).
- **A beta or release candidate with a serious security problem can be removed sooner**, by the same steps. One that `latest` or `latest-fips` still names on either registry is not removed: publish its replacement first, which moves them (before the first final release, [a prerelease does](#prereleases)). The problem itself is handled by the [incident response runbook](INCIDENT_RESPONSE.md).
- **A finished release is never removed**, 0.9.0 included. A finished release is `X.Y.Z` with no `-beta.N` or `-rc.N`. Its images, chart, GitHub Release, and tag stay.
- **An old finished release is marked as no longer supported.** When it leaves the [supported versions](../SECURITY.md#supported-versions), add this as the first line of its GitHub Release's notes, with the current version in both places:

  ```text
  This release is no longer supported. Use Alcove X.Y.Z: https://github.com/georgetown-mdi/alcove/releases/tag/vX.Y.Z
  ```

| Beta or release candidate | Replaced by | Remove on or after |
| ------------------------- | ----------- | ------------------ |
| v0.9.0-beta.1 | v0.9.0-beta.2, published 2026-12-17 | 2027-03-17 |
| v0.9.0-beta.2 | Not replaced yet | 90 days after the version that replaces it is published |

### What stays and what goes when a beta or release candidate is removed

- **The git tag.** It stays, signed, and checks as under [Source integrity](#source-integrity).
- **The GitHub Release's files** go with the release: the setup scripts, the SBOM, the hosted application's manifest and its bundle, and the Windows installer if it has one.
- **The SBOM** is neither signed nor attested. It can be written again from the tag ([SBOM](#software-bill-of-materials-sbom)).
- **Signatures and provenance.** The steps delete no signature or signed build provenance: not the entries under ghcr.io's `sha256-<hex>` tags, what Docker Hub serves on the OCI referrers route, GitHub's attestation store, or the entry in Rekor's public log. Whether a registry drops a signature it holds for an image when that image is deleted has not been tried. The provenance BuildKit attaches inside an image's index goes with the image.

What a person who still has the image can verify:

- **A folder `cosign save` wrote while the image was published**, with a `trusted_root.json`, verifies with no registry ([Verifying without internet access](#verifying-without-internet-access), run on v0.9.0-beta.2's default image from ghcr.io).
- **The image's digest** is what GitHub's attestation store is addressed by, so `gh api repos/georgetown-mdi/alcove/attestations/sha256:...` asks for the record with no release and no registry. This has not been tried on a removed release.
- **Nothing else is shown here.** Whether `cosign verify` or `gh attestation verify` on a registry reference passes once the image is removed has not been tried.

## Release Artifacts

Each release produces:

| Artifact       | Published to                   | Tag / name                                                               |
| -------------- | ------------------------------ | ------------------------------------------------------------------------ |
| Docker image   | GitHub Container Registry (`ghcr.io/georgetown-mdi/alcove`) and Docker Hub (`docker.io/gumdi/alcove`) | `ghcr.io/georgetown-mdi/alcove:X.Y.Z`, `ghcr.io/georgetown-mdi/alcove:X.Y`, `ghcr.io/georgetown-mdi/alcove:latest` (newest release line only, or a prerelease before the first final release), and the same tags at `docker.io/gumdi/alcove` |
| FIPS variant image | GitHub Container Registry (`ghcr.io/georgetown-mdi/alcove`) and Docker Hub (`docker.io/gumdi/alcove`) | `ghcr.io/georgetown-mdi/alcove:X.Y.Z-fips`, `ghcr.io/georgetown-mdi/alcove:X.Y-fips`, `ghcr.io/georgetown-mdi/alcove:latest-fips` (newest release line only, or a prerelease before the first final release), and the same tags at `docker.io/gumdi/alcove` |
| SFTP relay image | GitHub Container Registry (`ghcr.io/georgetown-mdi/alcove-sftp-relay`) and Docker Hub (`docker.io/gumdi/alcove-sftp-relay`) | `ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z`, `ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y`, `ghcr.io/georgetown-mdi/alcove-sftp-relay:latest` (newest release line only, or a prerelease before the first final release), and the same tags at `docker.io/gumdi/alcove-sftp-relay` ([SFTP relay image](#sftp-relay-image)) |
| Helm chart | GitHub Container Registry (`ghcr.io/georgetown-mdi/alcove-chart`) and Docker Hub (`docker.io/gumdi/alcove-chart`) | Chart `alcove-chart`, version `X.Y.Z`, at `oci://ghcr.io/georgetown-mdi/alcove-chart` and `oci://registry-1.docker.io/gumdi/alcove-chart` ([Helm chart](#helm-chart)) |
| GitHub Release | GitHub Releases                | Tag `vX.Y.Z`                                                             |
| Setup scripts | GitHub Release assets | `Setup-AlcoveFileDrop.ps1`, `cmd_Setup-AlcoveFileDrop.cmd`, `cmd_alcove-credcheck.sh` |
| SBOM | GitHub Release assets | `alcove-X.Y.Z.cdx.json` ([SBOM](#software-bill-of-materials-sbom)) |
| Windows installer, a preview and not signed, only when [its test passed](#the-windows-installer) | GitHub Release assets, and its build provenance in the GitHub attestation store | `alcove-windows-x64.msi` ([Windows installer](#windows-installer)) |
| Build provenance | GitHub attestation store, and each registry beside the image's signature | Subject `ghcr.io/georgetown-mdi/alcove` for the two Alcove images and `ghcr.io/georgetown-mdi/alcove-sftp-relay` for the SFTP relay image, one attestation per released manifest digest; the Docker Hub copies have their own, under their `docker.io` names ([Build provenance](#build-provenance)) |
| Hosted web application | Cloudflare Pages, with the demo site | The production deployment of tag `vX.Y.Z` on the newest release line, its footer showing `Version X.Y.Z`, until the next push to `main` replaces it |
| Hosted web application manifest | GitHub Release assets, and its build provenance in the GitHub attestation store | `alcove-hosted-web-X.Y.Z.manifest.json` and its Sigstore bundle, `alcove-hosted-web-X.Y.Z.manifest.json.sigstore.json` ([Hosted web application](#hosted-web-application)) |

A [prerelease](#prereleases) produces the same artifacts under its own version, `X.Y.Z-beta.N` or `X.Y.Z-rc.N`, with two differences: no image has an `X.Y` tag, and each has its `latest` tag only before the first final release ([Prereleases](#prereleases)); and the GitHub Release is marked as a prerelease.

Between releases, each push to `main` that deploys production publishes one more artifact:

| Artifact       | Published to                   | Tag / name                                                               |
| -------------- | ------------------------------ | ------------------------------------------------------------------------ |
| Hosted web application manifest of a `main` deploy | Assets of the `hosted-web-main-deploy` prerelease, which hold the latest deploy's alone, and its build provenance in the GitHub attestation store | `alcove-hosted-web-<commit>.manifest.json` and its Sigstore bundle, `alcove-hosted-web-<commit>.manifest.json.sigstore.json` ([The manifest of a `main` deploy](#the-manifest-of-a-main-deploy)) |

Each image, the SFTP relay image included, is the same manifest on both registries, under one digest: the release copies the manifest ghcr.io received to Docker Hub rather than building it again, and signs the Docker Hub copy in place under the same release identity. The two registries are equally useful, equally recommended, and equally secure: each holds the same signed images, and one `cosign verify` command, naming either registry, verifies an image pulled from either ([Verifying a Release](#verifying-a-release)). Pull from whichever one your network reaches.

- The Windows file-drop setup scripts download from Docker Hub first and, if that download fails, the same digest from ghcr.io ([Stamped setup scripts](#stamped-setup-scripts)).
- The web app's accept kit names Docker Hub in its commands and the same image on ghcr.io beside it.

Each Alcove image contains both the CLI and the console; which role it runs is decided by its first argument (see [DEPLOYMENT.md](DEPLOYMENT.md#docker-deployment)). Both images run unprivileged ([The user the image runs as](DEPLOYMENT.md#the-user-the-image-runs-as)), take the same arguments, and speak the same protocol, so a partner on one can exchange with a partner on the other.

The hosted web deployment (`apps/web`) is not this image. The release workflow redeploys production from the same tag when it is on the newest release line or is a prerelease, after both images are published ([step 8](#8-build-and-publish-the-container-image-ci)).

## Which image has which posture

The two tags differ in what serves the cryptography underneath `crypto.subtle`. Each is named the same way on both registries, `docker.io/gumdi/alcove:<tag>` and `ghcr.io/georgetown-mdi/alcove:<tag>`.

- **`X.Y.Z`** -- the default artifact, built on `node:26-alpine`. It embeds no validated cryptographic module and the project claims none for it. It is smaller, its SFTP support is unrestricted, and it is the image the Windows file-drop setup scripts pull. Use it unless a FIPS obligation applies.
- **`X.Y.Z-fips`** -- built on Amazon Linux 2023 and containing the CMVP-validated OpenSSL FIPS provider AWS publishes for that distribution, so Alcove's `crypto.subtle` calls dispatch into that module. It is roughly 1.8x the size, and by default it cannot reach an SFTP server that offers only `curve25519` key exchange, only the `chacha20-poly1305@openssh.com` cipher, or only an Ed25519 host key.

What the FIPS variant does and does not support a claim of is stated in [COMPLIANCE.md](COMPLIANCE.md#fips-140). Two image facts bound it:

- The image does not put the host in FIPS mode and cannot. Supplying a host in FIPS mode is the operator's responsibility.
- The PSI masking itself runs in BoringSSL, inside a vendored WebAssembly module or the native addon the CLI loads where a prebuild ships for the platform, neither of which an OpenSSL provider reaches.

At every container start the variant reports on stderr whether its own crypto is being served by that module and what the host kernel's FIPS mode is, and warns rather than refusing when either answer is not what a claim needs.

**Pulling and verifying it.** The variant is signed by the same release workflow, under the same Sigstore identity, and is verified the same way as the default image, by the `-fips` reference: see [Verifying a Release](#verifying-a-release).

**Confirming the module inside it.** A signature says which build this is, not what is running in it. Run the image and read its first two stderr lines:

```sh
docker run --rm docker.io/gumdi/alcove:X.Y.Z-fips --help
```

A run whose crypto is being served by the module reports `FIPS provider active`, naming the module and its version as the build read them from it and wrote them to `/etc/alcove/fips-module.env`, and saying that it cannot name one when that file is missing or incomplete. Anything else is a warning naming what the startup probe found instead. The host kernel's FIPS-mode line is separate and is reported the same way. The probe is a Node process making Alcove's own call shapes under the image's configuration, and its exit status is the whole verdict; neither line is parsed from `openssl list`.

To put Alcove on a FIPS base image your agency has approved instead, see [Building on your agency's FIPS base image](DEPLOYMENT.md#building-on-your-agencys-fips-base-image).

The measured list of what does not work in the variant is in [fips-variant-image.md](notes/fips-variant-image.md); its pins and the checks that hold them are in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).

`Setup-AlcoveFileDrop.ps1` is the Windows file-drop setup script, and `cmd_Setup-AlcoveFileDrop.cmd` is its Command Prompt counterpart, run with `cmd_alcove-credcheck.sh` beside it. See [Stamped setup scripts](#stamped-setup-scripts) for what a release does to them.

No package is published to the npm registry: `@alcove/core` and the other workspace packages are private.

## The broker core build

The `broker-core-build` prerelease on the repository's Releases page is not a release of Alcove, and nothing above or in the [Release Checklist](#release-checklist) touches it.

- **What it holds.** The tree the relay host runs, built from the latest commit on `main`: the signaling broker and the WebSocket relay as one file each (`services/broker.mjs` and `services/websocket-relay.mjs`), which import nothing but Node's own modules; `infra/broker`, `infra/relay`, `infra/host-pull` and `infra/tmpfiles.d`; the license texts; and a `SHA256SUMS` manifest listing every other file. It is published as `alcove-broker-core-<commit>.tar.gz` beside its Sigstore bundle, `alcove-broker-core-<commit>.tar.gz.sigstore.json`.
- **Who writes it.** `.github/workflows/broker_core_build.yaml`, on every push to `main`: it signs the archive keylessly under its own identity at `refs/heads/main`, uploads the new commit's assets and then deletes the earlier commit's. Its tag marks the commit of the first publish and is not moved; the asset names state the commit built.
- **How it differs from a release.** It is never marked latest, and its tag does not have the `vX.Y.Z` form that starts the release workflow. A relay host builds nothing and needs no npm packages for the two services; how it verifies and unpacks this archive is in [infra/broker/README.md, Install](../infra/broker/README.md#install).

## The engine releases

The `engine-v<version>` entries on the repository's Releases page, such as `engine-v2.0.6-alcove.5`, are not releases of Alcove, and nothing above or in the [Release Checklist](#release-checklist) touches them.

- **What each holds.** The PSI engine tarball built from `engine/`, `openmined-psi.js-<version>.tgz`, and its sha256, with the tarball's build provenance in the GitHub attestation store.
- **Who writes them.** `.github/workflows/psi_engine_release.yaml`, dispatched on `staging` with `release` set. It creates the tag at the run's commit, and a tag that already exists fails the run, so each version is released once. `psi_revendor.yaml` reads the highest one daily and, when it is newer than the vendored tarball, opens the pull request that vendors it into `lib/` ([PREBUILD_REVENDOR.md](PREBUILD_REVENDOR.md)); the controls over the flow are in [THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon).
- **How they differ from a release.** Each is published as a prerelease and never marked latest. Its tag does not have the `vX.Y.Z` form that starts the release workflow, and lies outside the "Protect release tags" ruleset, which covers `v*.*.*`.

**No release holds GitHub's Latest marker until the first final Alcove release.** GitHub marks as Latest only a release that is neither a draft nor a prerelease, and while one such release is the only one, it holds the marker even when published with `--latest=false`. Alcove's own prereleases, the broker core build, the manifest of a `main` deploy and the engine releases are all published as prereleases, so no release holds the marker until the first final release is published at [step 10](#10-publish-the-github-release). An engine release published as a full release, as `engine-v2.0.6-alcove.5` was, holds the marker until `gh release edit <tag> --prerelease` makes it a prerelease.

## Stamped setup scripts

Each Windows file-drop setup script names the image by digest rather than by a floating tag, so a release copy runs exactly the manifest this release signed. The repository copy of each holds placeholder lines, and the release workflow fills them in.

**What gets stamped.** Each line below, replaced whole:

| File | Lines the release rewrites |
| ---- | -------------------------- |
| `Setup-AlcoveFileDrop.ps1` | `$SetupAlcoveVersion = '@@ALCOVE_VERSION@@'` and `$SetupImageDigest = '@@ALCOVE_IMAGE_DIGEST@@'` |
| `cmd_Setup-AlcoveFileDrop.cmd` | `set "ALCOVE_VERSION=@@ALCOVE_VERSION@@"` and `set "ALCOVE_IMAGE_DIGEST=@@ALCOVE_IMAGE_DIGEST@@"` |

The digest substituted is `steps.build.outputs.digest` from the image build -- the manifest-list digest, the same value [step 8](#8-build-and-publish-the-container-image-ci) signs with Cosign. The version is the tag without its `v`, which a setup script prints as the release it came from, above the digest, and in the line that leads each command it prints. Each file also names both repositories in full, `docker.io/gumdi/alcove` and `ghcr.io/georgetown-mdi/alcove`, because podman requires the registry prefix and docker accepts it. One digest serves both, since the Docker Hub copy keeps it.

**Where a setup script downloads the image from.** Before anything else runs, it uses the image if either reference is already on the machine. Otherwise it asks, pulls `docker.io/gumdi/alcove@<digest>`, and if that pull fails, it says so in one line and pulls the same digest from `ghcr.io/georgetown-mdi/alcove`. It falls back only on a failed download: if the engine reports that a registry sent an image that does not match the digest, it stops. Either way it runs only the stamped digest, so the fallback trusts neither registry more than the other. It runs the reference it found for the rest of the session, and passes the registry and digest to the console (`JOB_IMAGE_REGISTRY`, `JOB_IMAGE_DIGEST`) in the console command it prints, so the commands the console shows name a registry this machine reached. A setup script's printed exchange and console commands name that same `repository@digest` reference, so the checks and the exchange run one image.

An organisation that allows only one registry sets `ALCOVE_IMAGE_REGISTRY` to `docker.io` or `ghcr.io` in the environment the script runs in, and the script downloads from that registry alone. Any other value is refused before anything is downloaded.

**What keeps the scripts and the workflow in step.** The workflow refuses the release if the publish job's digest output is empty or is not `sha256:` followed by 64 lowercase hex characters, if the tag is not `vX.Y.Z`, `vX.Y.Z-beta.N` or `vX.Y.Z-rc.N`, if a file does not contain each of its placeholder lines exactly once, or if a placeholder survives the substitution. `npm run test:scripts` pins the same lines in both the files and the workflow, and runs the workflow's stamp over a copy of the folder. A copy that reaches an operator unstamped refuses to run and says where a release copy comes from.

**How a setup script is updated.** A setup script runs the image of its own release and no other. To run a newer Alcove, download the setup script from the newer release; there is no in-place update.

**What a release publishes.** The `setup-scripts` job attaches the two stamped files, `cmd_alcove-credcheck.sh`, which the Command Prompt script pipes into the image to check the password and name the volume, and the release's [SBOM](#software-bill-of-materials-sbom), as assets on the release for this tag, creating it as a draft if the tag has none yet, with the [digest record](#the-digest-record) as its first notes. Two more jobs add to the same draft after it: `hosted-manifest-publish` attaches the [hosted web application's manifest](#hosted-web-application), and `windows-installer-publish` attaches the [Windows installer](#the-windows-installer) and says so in the notes. These three are the only jobs in the workflow holding `contents: write`.

**How an organisation verifies a copy.** Read the digest out of the setup script (`ALCOVE_IMAGE_DIGEST` in the Command Prompt script, `$SetupImageDigest` in the PowerShell one) and verify the signature over that exact reference:

```sh
grep '^\$SetupImageDigest' Setup-AlcoveFileDrop.ps1
cosign verify \
  --certificate-identity-regexp '^https://github\.com/georgetown-mdi/alcove/\.github/workflows/release\.yaml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[0-9]+)?$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  docker.io/gumdi/alcove@sha256:...
```

The same command naming `ghcr.io/georgetown-mdi/alcove@sha256:...` verifies the signature held on ghcr.io. Either works whichever registry the script downloaded from, because the signature covers the digest and both registries serve the same one. A digest that verifies is the image the official release workflow published. Both `--certificate-` arguments are required; [Verifying a Release](#verifying-a-release) explains what they pin. Verify by digest when the reference comes from a setup script, as here; verify by tag when it comes from the release notes.

**The launchers of 0.9.0-beta.1 and 0.9.0-beta.2.** These two releases also attach `start-alcove.sh` and `Start-Alcove.ps1`, which later releases do not have. Each has a stamped digest, on its `ALCOVE_IMAGE_DIGEST` or `$AlcoveImageDigest` line, and the command above verifies it the same way.

## Image vulnerability scan

Every release image is scanned for vulnerable packages before it is published. The release workflow's `build` job pushes each image, for amd64 and for arm64, under no tag, and its `scan` job then scans each one by the digest it was pushed under. Nothing is merged, signed or tagged until every scan has passed, so a finding against any image stops the whole release. The published images are the ones scanned: the `publish` job merges the same digests. The hand-built push in [step 8](#8-build-and-publish-the-container-image-ci) is the one path around that.

**What the gate is.** Trivy, over the image's OS packages and the language packages inside it, failing the release on a vulnerability that is HIGH or CRITICAL _and_ has a fix available. An unfixable finding does not block a release. Those language packages are the production npm tree the build installs and nothing else: both runtime images take the base image's npm CLI and corepack shim out, and the default image's bundled Yarn classic install with them, so a shipped Alcove image holds no package manager (see [DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md#the-shipped-images-hold-no-package-manager)). Dependabot, the [dependency review workflow](../.github/workflows/dependency_review.yaml), and [step 4](#4-review-and-audit-dependencies) below read the dependencies this repository declares; this gate reads the image as built. The Node binary itself is not a component Trivy catalogs, so a CVE in the Node runtime is outside this gate and moves only when the pinned base image's Node version does.

**Where the threshold lives.** In one composite action, `.github/actions/scan-image/action.yml`, as literal inputs. This gate, the pre-merge one in `.github/workflows/image_smoke.yaml`, and the scans of the published tags in `.github/workflows/published_images.yaml` all call it. Accepted exceptions are in `.github/trivyignore.yaml`, each vulnerability id with the reason it was accepted and an `expired_at` date. Trivy stops applying an entry on that date and the finding returns to the gate.

**What a finding means.** The report names the package and where it sits. A system package calls for a bump of the base pin, which is a digest (see [DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md)) and so is not something a dependency update resolves: edit the digest in `Dockerfile` or `Dockerfile.fips` -- on the variant, its Amazon Linux release snapshot moves with the digest -- let the pre-merge scan confirm the new base on that pull request, then tag. A package under `/app` is in this repository's own production tree, and the lockfile is what moves it.

**When it runs.** On every pull request that can change either image, on a weekly schedule against a refreshed vulnerability database, and again in the release workflow, after the images are pushed by digest and before any is signed or tagged. The pull-request run reads both images, each leg failing the run on a finding of its own ([DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md#bumping-the-fips-base-image) records what would take the variant's leg off that path). Pull-request and branch-build findings appear as code-scanning alerts in the repository Security tab, one category per image; the published-tag scans and the release gate report on the run's summary page.

**The weekly scan.** Two workflows run on Mondays and read six subjects between them:

- `image_smoke.yaml`: both Alcove images and the SFTP relay image built from the default branch;
- `published_images.yaml`: the published `ghcr.io/georgetown-mdi/alcove:latest` tag;
- `published_images.yaml`: the published `ghcr.io/georgetown-mdi/alcove:latest-fips` tag;
- `published_images.yaml`: the published `ghcr.io/georgetown-mdi/alcove-sftp-relay:latest` tag.

To scan the published tags at any other time, for example after cutting a release, start `published_images.yaml` by hand.

The relay's published tag is read once a release tag's release workflow names the relay's package. Before that, no release has published it, and the run says so on its summary page and skips that scan. From then on, a run that cannot pull the tag fails. A weekly finding the default branch has already fixed but no release has shipped is remedied by cutting a release.

**What it does not cover.** The release gate reads every image on both architectures. The pull-request and weekly scans read amd64 alone, so a vulnerability in an arm64 binary alone is first reported by a release, and one published after the release is not reported until the next one. The scans of published images read `latest` and `latest-fips` alone, so a published release is scanned again only while it holds one of those tags.

## A security update opened against main

Every ecosystem block in `.github/dependabot.yml` sets `target-branch: staging`, and `main`'s copy of that file says the same, yet a Dependabot _security_ update can still open a pull request against `main`. This has been observed once, for the js-yaml advisory; treat it as observed behavior rather than a settled rule, and expect a repeat. `main` moves only by promotion, a fast-forward onto a `staging` commit, and never holds a commit `staging` lacks, so such a pull request is never merged.

**Close it, and let the promotion carry the fix.**

1. Read `staging` for the package the alert names -- `package-lock.json`, or the `FROM` line for a base image pin. `staging` routinely holds the fix already, because the alert is evaluated against `main` (see [step 4](#4-review-and-audit-dependencies)).
2. If `staging` has it, close the `main` pull request unmerged. The next promotion moves the fix to `main` and clears the alert.
3. If `staging` does not have it, take the bump on `staging` first -- a branch of your own off `staging` with the same lockfile change, reviewed and merged the ordinary way -- and then close the `main` pull request. Do not retarget the Dependabot branch at `staging`: what Dependabot does with a retargeted branch on its next push is untested.

When something built or assessed from the default branch needs the fix sooner, promote `staging` once it holds the fix.

The Main Target Guard check (`.github/workflows/main_target_guard.yaml`) fails any pull request into `main` whose head is not this repository's `staging` branch, so such a pull request shows red; it is not a required check.

## Release Checklist

Work through these steps for every release. Steps marked with `[CI]` are automated; the remainder require a maintainer. Once the release is out, the [post-release checks](#the-post-release-checks) verify what a partner or a cluster verifies: the automated ones run when step 8's release run completes, before step 10, and the manual ones follow step 10.

**Before the cut.** When the release adds a publish target, the maintainer creates the target's Docker Hub repository by hand in the `gumdi` organization ([The Docker Hub copy](#the-docker-hub-copy)). Where the target's ghcr.io package already exists, the maintainer also checks that its settings grant this repository the Write role under "Manage Actions access"; a package the release creates is checked in [step 8](#8-build-and-publish-the-container-image-ci). Only a release that changes an image's user or networking takes a host check: before the tag, the maintainer runs that image on a host, outside CI, and checks the change there. The release pull request's image smoke ([step 6](#6-open-and-merge-the-release-pr)) runs both Alcove images on both architectures and checks the Docker Hub repositories.

**What runs side by side.** Steps 1 and 2 on the release branch run beside step 3's changelog edit and step 4's dependency checks. Step 5 starts once any change step 4 calls for is on the branch, and can also run beside step 3. Step 10's release body is drafted while step 8's release run builds. The rest follow in order.

### 1. Prepare the release branch

Cut it from `staging`, which its pull request goes back into (step 6), once the release's last code change has merged. Do not wait for the changelog edit:

```sh
git checkout staging
git pull
git checkout -b release/vX.Y.Z
```

### 2. Update versions

Set the release version, following the policy in [Versioning](#versioning):

- `apps/cli/package.json` -- to `X.Y.Z`, or `X.Y.Z-beta.N` or `X.Y.Z-rc.N` for a [prerelease](#prereleases); it is the product version, which the images, the console, and the hosted web application all report.
- `package-lock.json`'s `packages["apps/cli"].version` -- to the same value. `npm ci` does not refuse an entry left behind, so no check catches one.
- `charts/alcove/Chart.yaml`'s `version` and `appVersion` -- to the same value, without a `v`; `scripts/helm-chart.test.mjs` fails until they match, and the release's `chart` job publishes nothing from a chart whose version is not the tag's.
- The [Versioning](#versioning) paragraph of this document that names the canonical release version and says what has been published -- restate it for `X.Y.Z`.
- `support/windows-network-filedrop/README.md`'s download commands and the sentence after them -- to the tag `vX.Y.Z` and the version `X.Y.Z`, so the setup page downloads this release's stamped setup scripts once it is published; until then the links answer 404.
- `docs/ACCESSIBILITY.md` -- review the self-assessment against what changed since the last release, set its `Report Date`, then run `npm run check:accessibility-report -- --write`.
- Every other `package.json` -- leave unchanged. The root, `apps/web` and `apps/console` manifests are workspace markers, and the private packages under `packages/` have no release version.

`npm version X.Y.Z -w apps/cli --no-git-tag-version`, run from the repository root, sets the first two and nothing else in the tracked tree. It also runs an install, and in a linked worktree whose `node_modules` links into another checkout, that install writes through to the other checkout's `node_modules/.package-lock.json`. Run it in a tree with its own install, or check that file afterwards.

The canonical release version is also what arms the wire-format pin. `npm run check:protocol-version-bump` is inert while it names a release below `1.0.0`; from `1.0.0` the compatibility policy binds, so the check asks for the pin covering what the linkage rounds put on the wire and prints the block to record in `scripts/protocol-version-pins.json`. Record it after the release's last vectors change: the check cannot tell a pin recorded in the release pull request from a published one, so a vectors change after it asks for a `PROTOCOL_VERSION` bump instead of a re-take of the entry. Moving the version to `1.0.0` and recording the pin also re-take `scripts/check-protocol-version-bump.test.mjs`, whose tests of the committed tree expect the inert check and an empty ledger. From that release onward, a change to that wire format takes a `PROTOCOL_VERSION` bump with its own pin recorded beside the earlier ones -- see [FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#wire-format-deltas-existing-frames-only-and-no-version-bump).

#### Reset the exchange-record format at 0.9.0

Six internal literals are development counters until `0.9.0`, cycled freely: a release below `0.9.0` publishes their current values under no compatibility promise: `EXCHANGE_RECORD_VERSION` and `EXCHANGE_KEYS_VERSION` (`packages/core/src/records/exchangeRecord.ts`), `SIGNED_RECEIPT_VERSION` and `RECEIPT_CONTENT_DOMAIN` (`packages/core/src/records/signedReceipt.ts`), and `SIGNING_CERTIFICATE_VERSION` and `SIGNING_IDENTITY_VERSION` (`packages/core/src/records/signingIdentity.ts`). A prerelease counts as the release it qualifies, so the reset is taken at the first prerelease of `0.9.0`. The first release at `0.9.0` or above ships every one of them reset to its own `v1` form -- `alcove-exchange-record/v1`, `alcove-exchange-keys/v1`, `alcove-signed-receipt/v1`, `alcove-signed-receipt-content/v1`, `alcove-signing-cert/v1`, and `alcove-signing-identity/v1` -- and `npm run check:exchange-record-version`, armed from `0.9.0` by the same release version, fails from that release until `EXCHANGE_RECORD_VERSION`'s own reset is taken; the other five literals have no armed check of their own, so this checklist is what holds them to the reset. Each of the six had no migration step when the reset was taken, so the reset left no step behind. The reset is taken once: the wire format's compatibility policy still binds from `1.0.0`, and a record-format change from `0.9.0` on bumps its version from `v1` and adds a migration step, with no second reset. Take all six as one piece:

1. Set each literal to its `v1` form: `EXCHANGE_RECORD_VERSION` and `EXCHANGE_KEYS_VERSION` in `packages/core/src/records/exchangeRecord.ts`; `SIGNED_RECEIPT_VERSION` and `RECEIPT_CONTENT_DOMAIN` in `packages/core/src/records/signedReceipt.ts`; `SIGNING_CERTIFICATE_VERSION` and `SIGNING_IDENTITY_VERSION` in `packages/core/src/records/signingIdentity.ts`. Then search the repository for each literal's current value, test fixtures included, and move each hit that names the current format. The sites outside the sources that name a literal by its number:
   - The spec. In `docs/spec/EXCHANGE_RECORD.md`: the record's `version` under Record fields, in its paragraph and its table row; the `alcove-signed-receipt-content/` domain, twice, under Receipt signature; the receipt's `version` under Signed receipt file; and the keys file's version under Record and verification-keys files. In `docs/spec/SIGNED_RECEIPT.md`, under Signing identity and certificate pinning: the certificate body's `version` and the signing identity's discriminant, in the certificate body paragraph. The pair of `alcove-signing-cert/v1` and `alcove-signing-cert/v3` bodies in the domain-separated bytes paragraph stays as written: it illustrates two body versions, not the current one.
2. Regenerate every vectors file the moved literals pin, each through its own generator under `packages/testkit/vectors/`: `generate-exchange-record-vectors.mjs` for the exchange record; `generate-signed-receipt-vectors.mjs`, whose own `RECORD_VERSION`, `CONTENT_DOMAIN`, and `CERTIFICATE_VERSION` constants restate the receipt and certificate literals by design rather than importing them, and so must move with them by hand; `generate-signing-cert-vectors.mjs`, whose `CERTIFICATE_VERSION` and `IDENTITY_VERSION` constants restate the same certificate and identity literals; and `generate-terms-envelope-vectors.mjs`, which captures a real exchange off the built certificate rather than restating it, so it includes the moved literals with no constant of its own to edit. Run `generate-signing-cert-vectors.mjs` before `generate-terms-envelope-vectors.mjs`, which reads `signing-cert-vectors.json`. The terms generator writes to stdout, so redirect it to `terms-envelope-vectors.json`; the other three write their own file. Run `npx prettier --write` over each regenerated file. `npm run check:vectors` holds every vectors file to its generator, so a generator constant left behind fails there.
3. Discharge the recovery obligations `scripts/check-exchange-record-version.mjs` names for `EXCHANGE_RECORD_VERSION` -- they fail on their own once that literal moves -- and re-record its `RECORD_VERSION_PIN`. Move the record literal `scripts/check-protocol-version-bump.mjs` quotes for `exchange-record-vectors.json`. The other five literals name no equivalent obligation.
   - Re-take `scripts/check-exchange-record-version.test.mjs`, which fails once the pin above and the reset (step 4) are recorded: its tests of the committed tree expect the reset unrecorded, and its fixture runs drive the development states through the committed script. Point the committed-tree tests at the recorded reset, and drive the development states through a staged copy of the check holding the development `RECORD_VERSION_PIN` and an undefined `RESET_TAKEN_AT_RELEASE`, the way its test of a published release already stages a copy with both recorded.
   - `scripts/check-protocol-version-bump.test.mjs` is not re-taken here: it passes at `0.9.0`, since that check is inert below `1.0.0`. It is re-taken at `1.0.0`, when the wire-format pin is recorded (step 2).
4. Clear the development artifacts below, then record the reset: set `RESET_TAKEN_AT_RELEASE` to the release version, `0.9.0`, in `scripts/check-exchange-record-version.mjs`, at a prerelease of it too. That retires the rule, so an ordinary forward bump after this release is not held to `v1`.

**Clearing the development artifacts.** `EXCHANGE_RECORD_VERSION`'s reset moves it downward, and a leftover artifact the counter numbered on its way up can be misread rather than refused. Two classes can hold one, and a release below `0.9.0` can have written into either: its CLI record files, which are refused cleanly, and the browser accountings of a browser that ran its hosted or console build, which the accounting's own version tells apart from a later build's. The signing reset refuses every existing signing identity and changes every certificate fingerprint. Each is handled as below. These are operator actions on the devices and machines that ran a development build, with nothing to commit to the release branch.

- **Browser-stored managed accountings** -- the `disclosures` store of the `alcove-managed-exchanges` IndexedDB database, on any browser that ran a development build of the web app. A development build wrote each accounting at `alcove-disclosure-accounting/v2` and each unfiled-disclosure note at `alcove-unfiled-disclosure/v2`; this release writes both at `v3`, so an earlier build's entries sit in an earlier envelope and are never read as a later build's ([MANAGED_DISCLOSURE_ACCOUNTING.md](spec/MANAGED_DISCLOSURE_ACCOUNTING.md#what-an-exchange-record-version-bump-does-to-a-stored-accounting)). The release offers the recovery on the recurring exchange's own page: it states that the records are from an earlier version of Alcove that it cannot read, and offers to download them, then start a fresh accounting, which lets the exchange file its disclosures again. A note's runs are listed as ones whose records cannot be added. A saved exchange a staging build stored at `alcove-managed-exchange/v5` or `v6` is refused as a failed migration, since no step leads from either: remove it from the list of saved exchanges, then import its backup file or set the exchange up again with the partner.
- **CLI record files on disk** -- `alcove-record-<timestamp>.json` and the `.keys.json` beside it, wherever a development build wrote one. One numbered above the reset value is refused on the version with the file still in the operator's hands. Delete or archive pre-release record files.
- **Signing identities and pinned fingerprints** -- `SIGNING_IDENTITY_VERSION`'s reset refuses every identity file a development build wrote, in the CLI and the console. `SIGNING_CERTIFICATE_VERSION` is inside the certificate bytes the fingerprint covers ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning)), so every fingerprint changes, even under the same key. Every certificate-mode party regenerates its identity with `alcove signing fingerprint --force` and sends the new fingerprint to each partner, for `signing.partner_fingerprint`.

**The literals that keep their number.** Every other version literal and label ships at the number it has, for one of six reasons:

- **The masking suite.** `PROTOCOL_VERSION` (`packages/connection/src/versionHello.ts`) is at 2: version 2 is P-384 masking with packed PSI sets, and version 1 is not offered ([TERMS_EXCHANGE.md](spec/TERMS_EXCHANGE.md#protocol-version-reconcile-at-the-terms-exchange)).
- **Already at 1.** `ENVELOPE_VERSION` (`packages/connection/src/versionHello.ts`), `MESSAGE_ENVELOPE_VERSION` (`packages/connection/src/fileSyncFraming.ts`), `KEY_FILE_FORMAT_VERSION` (`packages/core/src/config/keyFile.ts`), the terms update's format version, and `AGREED_TERMS_VERSION` (`alcove-agreed-terms-file/v1`, `packages/core/src/records/agreedTerms.ts`).
- **A version a field needs.** The invitation's format version is at 2 (`INVITATION_VERSION_POLICY`, `packages/core/src/config/invitation.ts`): version 2 is the version a token naming an SFTP relay url needs, and every other token is written at version 1 ([INVITATION_TOKEN.md](spec/INVITATION_TOKEN.md#version-policy)), so both numbers are versions this build writes. The exchange file's format version is at 2 the same way (`EXCHANGE_FILE_VERSION_POLICY`, `packages/core/src/config/exchangeSpec.ts`): version 2 is the version a file holding `connection.sftp_relay` or `key_store` needs, and every other file is written at version 1 ([EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md#the-format-version)).
- **Domains a value is computed under.** `AGREED_TERMS_DOMAIN` (`alcove-agreed-terms/v3`) and the three commitment domains (`alcove-commit-*/v2`) in `packages/core/src/records/exchangeRecord.ts`, and the certificate signature and fingerprint domains (`alcove-signing-cert-signature/v2`, `alcove-signing-cert-fingerprint/v2`, `packages/core/src/records/signingIdentity.ts`), since moving a domain changes every value it separates ([why](notes/repo-check-scripts.md#the-reset)).
- **Labels of the key exchange and the relay.** The protocol name `alcove-kex-v3:NNpsk0_P256_SHA256` and every label of the domain-separation label space ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), "The domain-separation label space"), with the local `alcove-signing-keypair-probe/v2`, since renumbering a label changes every key derived under it.
- **Browser-storage literals.** `MANAGED_EXCHANGE_SCHEMA_VERSION` (`alcove-managed-exchange/v11`), `MANAGED_EXCHANGE_ARTIFACT_VERSION` (`alcove-managed-exchange-backup/v5`), `MANAGED_LOCAL_STATE_VERSION` (1) and `IDB_VERSION` (4) under `apps/web/src/psi/managed/`, and `DISCLOSURE_ACCOUNTING_VERSION` (`alcove-disclosure-accounting/v3`), `UNFILED_DISCLOSURE_VERSION` (`alcove-unfiled-disclosure/v4`), `PARKED_RESULTS_VERSION` (`alcove-parked-results/v2`), the unfiled-disclosure flag's version (1), the pending and sample invitation records' versions (2 and 1), the relay and coordination-server settings' versions (1), and the console job attachment's version (1) under `apps/web/src/`, since development deployments have stored them in browsers, where a number moved back would read as a newer build's. `MANAGED_EXCHANGE_SCHEMA_VERSION` moved back from `v6` to `v4` before `0.9.0-beta.1`, which shipped `v4`, so its next shape change took `v7`, with a step from `v4` and none from `v5` or `v6`. Production then served `v7`, `v8`, `v9`, and `v10`, and the next shape change took `v11` ([MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md#versioning-a-stored-record-is-migrated-on-read)). `DISCLOSURE_ACCOUNTING_VERSION` and `UNFILED_DISCLOSURE_VERSION` move forward with the reset instead, from `v2` to `v3`, each with a step from `v2` that moves the version alone, so the envelope tells what a build before `0.9.0-beta.1` filed from what a later one files. `UNFILED_DISCLOSURE_VERSION` then took `v4`, which adds an entry's `mayHaveSent`, with a step from `v3` that moves the version alone. `MANAGED_EXCHANGE_ARTIFACT_VERSION` moved from `v4` to `v5` with `v4`'s fields and the local block's provider TURN key id, since production served `v4` without the local block's SFTP relay; a step from `v4` moves the version alone ([MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md#export-artifact)).

### 3. Update CHANGELOG.md

Edit the entries on the release branch, or in a pull request of their own into `staging` while the release branch is prepared; in that case, rebase the release branch onto `staging` once it merges. The `[Unreleased]` entries should already be reader-facing one-liners (see [CONTRIBUTING.md](../CONTRIBUTING.md), Changelog); tighten or drop any that drifted. Security fixes must be called out in a `### Security` subsection. Confirm the section names each change since the last release to a default standardization pipeline and to what a transform regular expression means, those [step 4's read of re2js](#read-what-re2js-changed) finds included, and add any that is missing: no handshake check reports a divergence between two releases in either (see the [compatibility policy](#compatibility-policy)).

Then, on the release branch, rename the section to `[X.Y.Z] - YYYY-MM-DD`, or `[X.Y.Z-beta.N] - YYYY-MM-DD` (`-rc.N` likewise) for a prerelease, and open a new empty `[Unreleased]` section above it. The release pull request writes the date itself, not a placeholder: step 7 tags that pull request's own squash commit, so a date filled in by a later commit is not in the release.

### 4. Review and audit dependencies

```sh
npm run audit:production
```

This is `npm audit --omit=dev` over every library package, the three applications, and the SFTP relay, with a bounded retry of the registry failing. Resolve any high-severity findings before proceeding. For any dependency added since the last release, verify license compatibility (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

This covers the npm tree this repository declares. The image as built -- its OS packages, and that same tree as installed inside it -- is gated separately, in CI, by the [image vulnerability scan](#image-vulnerability-scan). The unscoped `npm audit` also reports development-tree findings, which are triaged separately rather than at release time ([DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md#npm-resolution-residuals)).

A Dependabot alert in the repository's Security tab is evaluated against `main`, which lags `staging`, so an alert can still be open against `main` after `staging` already has the fix. Check `staging`'s lockfile before triaging a default-branch alert; a package `staging` has not yet patched still gets a full triage. When the same evaluation opens a security update as a pull request against `main`, handle it by [A security update opened against main](#a-security-update-opened-against-main) rather than merging it there.

The same default-branch evaluation decides which `.github/dependabot.yml` Dependabot reads, so an `ignore` entry merged to `staging` suppresses no pull request until a promotion brings it to `main` ([DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md#bumping-the-fips-base-image)).

Then re-check what no Dependabot pull request moves: the pins whose route is scheduled in [Every pin's update route](spec/DEPENDENCY_PINS.md#every-pins-update-route), the engine's upstreams, and the expiry of the token the PSI route runs on:

- **The FIPS image's base.** Bump it, with the Node runtime it carries, by [Bumping the FIPS base image](spec/DEPENDENCY_PINS.md#bumping-the-fips-base-image), in a pull request into `staging` that merges before the release branch is cut or is brought onto it.
- **The Windows installer's `node.exe`.** Compare `version` in `native/windows/node-runtime.json` with the last release that has the installer. If this release holds an older Node.js, test an upgrade on Windows first, from that release's installer to this one's, and check that `alcove --version` runs after it. The installer may drop `node.exe` on such an upgrade, which was not tested: the installer's own [upgrade test](notes/native-install.md#the-ci-job-on-the-packaged-artifact) has the same `node.exe` on both sides.
- **The project site's `vite`.** Run `npm update vite --package-lock-only`, and keep the change when it moves the copy under `vitepress` ([The project site's vite override](spec/DEPENDENCY_PINS.md#the-project-sites-vite-override)).
- **The runner labels.** Compare each `runs-on` label in `.github/workflows` with the runner images GitHub offers, and move a job whose label GitHub has deprecated.
- **The PSI re-vendor token.** `psi_revendor.yaml` pushes its branch and opens the re-vendor pull request with the `ALCOVE_REVENDOR_TOKEN` Actions secret, a fine-grained token limited to this repository with Contents and Pull requests write. It expires on 2027-11-11. Before then, create its replacement with the same scope and set it as the secret's new value; once it lapses, the next engine Release fails the workflow's push step.
- **The engine's upstreams.** Read upstream `OpenMined/PSI` for security fixes since the import points [THIRD_PARTY_CODE.md](spec/THIRD_PARTY_CODE.md#the-vendored-openminedpsijs-addon) records, and port any that applies to `engine/` by hand.

#### Read what re2js changed

[re2js](spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect) runs every transform pattern, and an update can change what a pattern means or whether it is valid. The golden test and the comparison with RE2 cover only the patterns they hold, so each release reads re2js's own changes:

1. **Compare.** Print the version the previous release locked and the one this release locks. If they differ, compare the two builds:

   ```sh
   git show vPREVIOUS:package-lock.json | jq -r '.packages["node_modules/re2js"].version'
   jq -r '.packages["node_modules/re2js"].version' package-lock.json
   npm diff --diff=re2js@OLD --diff=re2js@NEW build/index.js
   ```

2. **Probe.** For each change in behavior in code Alcove calls (`packages/linkage-terms/src/linearRegex.ts`), run patterns that reach it through both builds, and compare whether each compiles, its `programSize()` and `groupCount()`, and what it matches. This installs the two side by side in an empty directory outside the checkout:

   ```sh
   npm install before@npm:re2js@OLD after@npm:re2js@NEW
   ```

3. **Write the answer.** Name each change of meaning or validity in the release's `CHANGELOG.md` section, which the release notes copy, and in [TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect), Versioning. State the two versions and the result in the release pull request, also when nothing changed.

### 5. Add the release's stored files

Build the CLI from the release branch's head, which is the code step 7 tags, and add the `alcove.yaml` and key files it writes, with their expected values, under `packages/core/test/config/fixtures/shipped/vX.Y.Z/`, as that directory's README states. Do it once the branch's code is final, and again if a later commit or rebase changes the CLI or a package it uses. If such a change merges into `staging` before the release pull request does, rebase the branch onto it first: step 7 tags the commit on `staging`, which holds that change too. Do not leave it until after the tag: the release heading step 3 writes makes `shippedStoredFormats.test.ts` fail, naming the version, until the directory exists.

### 6. Open and merge the release PR

Open a pull request from `release/vX.Y.Z` into `staging`. The PR title should be `Release vX.Y.Z`. Include a summary of changes (copy from CHANGELOG). Its CI runs the checks and suites, so do not run them locally first:

- `static_checks.yaml`: typecheck, lint, the format check, every check in `npm run check:all`, the script suite included, and the production dependency audit.
- `cli_build_and_test.yaml` and `web_build_and_test.yaml`: the unit suites, core's included, and the SFTP, WebRTC and browser integration suites. Step 2's `package-lock.json` change puts the pull request in both workflows' scope.
- `image_smoke.yaml`: both Alcove images on amd64 and, because the branch is named `release/`, on arm64 too, with a certificate-signed exchange on each ([TESTING.md](TESTING.md#image-smoke)); and a check that each Docker Hub repository the release copies to exists and is public. A repository that fails it takes the setup under [The Docker Hub copy](#the-docker-hub-copy), then a re-run of the job.

Everything these run must pass before it merges. Require at least one review, then squash-merge it like any other pull request into `staging`.

Then promote the release's squash commit to `main`: `main` fast-forwards onto that commit itself, not onto `staging`'s tip when another pull request has merged into `staging` after it, so `main`'s tip is the release commit.

### 7. Tag the release

Once `main`'s tip is the release commit, tag that tip:

```sh
git checkout main
git pull
git tag -s vX.Y.Z -m "Alcove vX.Y.Z"
git push origin vX.Y.Z
```

The tag ruleset "Protect release tags" refuses creating, moving or deleting a `v*.*.*` tag to every account not on its bypass list, which is kept under Settings -> Rules -> Rulesets. Both the Docker Hub credentials and the hosted application's Production deploy key off such a tag.

A [prerelease](#prereleases) is tagged the same way, signed, from `main`'s tip: `git tag -s vX.Y.Z-beta.N -m "Alcove vX.Y.Z-beta.N"` (or `-rc.N`). Its tag matches `v*.*.*`, so the ruleset protects it too, and it cannot be moved or deleted.

### 8. Build and publish the container image `[CI]`

The `vX.Y.Z` tag push in step 7 triggers `.github/workflows/release.yaml`, which builds the two multi-platform Alcove images and pushes them to the GitHub Container Registry, signs each with Cosign, attests each one's build provenance (see [Build provenance](#build-provenance)), and then stamps and attaches the setup scripts (see [Stamped setup scripts](#stamped-setup-scripts)) with the SBOM, and copies the images to Docker Hub and signs and attests them there (see [The Docker Hub copy](#the-docker-hub-copy) below). The FIPS variant's three tags are the default image's three with `-fips` appended, derived from the pushed tag in the workflow itself. A prerelease tag runs the same workflow, but each image gets its exact version tag and no `X.Y` tag, and `latest` or `latest-fips` only before the first final release ([Prereleases](#prereleases)). The ghcr.io push authenticates with the workflow's own `GITHUB_TOKEN` under `packages: write`, so no ghcr.io secret is configured; each package's settings on ghcr.io must grant this repository the Write role under "Manage Actions access", which the maintainer sets once. The Dockerfile's `org.opencontainers.image.source` label does not grant that access: for an organization package it is metadata only.

**The jobs that make the images.** Each waits on the ones before it:

1. `prepare` runs the version check and the vendored engine's provenance check, and derives the images' tags and labels. It can only read the repository.
2. `build` builds each of the three images once for amd64 and once for arm64, each on a runner of that architecture, and pushes each build by its digest, under no tag. It starts once `prepare`, every test leg ([The test suites](#the-test-suites)) and the tag's signature check have passed.
3. `scan` scans each of those six builds by the digest `build` reports, and runs the FIPS probe in the FIPS variant's two, each on a runner of the build's architecture. It builds nothing and can only read the repository.
4. `publish` merges each image's two builds into one index holding both platforms and the build provenance BuildKit attached to each. It then signs, verifies and attests every index by digest, and only then gives any image a tag. It builds nothing and checks out nothing, and of these four jobs it alone holds the signing identity. It also waits on the `sbom` job (**The SBOM**, below).

**A package the release creates.** A new image package is first pushed by the `build` job, and a new chart package by the `chart` job. After that push, check that the package is public and grants this repository the Write role under "Manage Actions access". The `scan` job starts as soon as `build` finishes and pulls with no login, so a scan of a package that is not public fails: make the package public, then re-run the failed jobs. A chart package must be public when the release run completes, since the [release verification](#the-release-verification) then reads it with no login.

**The SFTP relay image.** The same jobs build the SFTP relay's image (`packages/sftp-relay/Dockerfile`) for both platforms beside the two Alcove images:

- It is pushed to a package of its own, `ghcr.io/georgetown-mdi/alcove-sftp-relay`, and scanned there with them.
- It is signed, verified and attested the same way, and tagged under the default image's tags.
- It is copied to Docker Hub with them, as `docker.io/gumdi/alcove-sftp-relay` ([The Docker Hub copy](#the-docker-hub-copy)).

**The Helm chart.** Once the publish job has finished, the `chart` job publishes the chart in `charts/alcove`:

1. It packages the chart with `helm package` as `alcove-chart-X.Y.Z.tgz`, and fails before anything is pushed when the chart's version is not the tag's.
2. It pushes the package to `ghcr.io/georgetown-mdi/alcove-chart` with `helm push`, under the same `GITHUB_TOKEN` as the images.
3. It signs the pushed chart by the digest `helm push` reports, keylessly under the same release identity as the images, and verifies the signature with the command under [Helm chart](#helm-chart).

The `dockerhub` job then pushes the same package to `docker.io/gumdi/alcove-chart`, checks that Docker Hub reports the digest signed on ghcr.io, and signs and verifies it there ([The Docker Hub copy](#the-docker-hub-copy)). The chart has no build provenance attestation, and `helm install` does not check the signature: verify it before installing. A failure in the `chart` job leaves the images published and signed, and the `dockerhub` and `setup-scripts` jobs, which need it, do not run, nor do the jobs after `setup-scripts`: the hosted application's manifest is not attached and its production deployment does not run. Re-run the failed jobs once the cause is fixed: the chart job pushes the same version again.

**The SBOM.** The `sbom` job waits on no other job, and the `publish` job waits on it. It writes the [SBOM](#software-bill-of-materials-sbom) from a production install of the tag's lockfile and reports its SHA-256, and the `setup-scripts` job attaches the file only when it matches.

- A failure in the `sbom` job stops `publish` and every job that waits on it, so no image is signed or tagged, no chart is pushed, no draft release is created, and the hosted application is not deployed. The `build` and `scan` jobs do not wait on `sbom`, so they still run.
- If `setup-scripts` reports that the file does not match the digest, or that the artifact holds no file of that name, it attached nothing. Re-run the failed jobs, which downloads the file again. If it still fails, find what replaced the run's `sbom` artifact, then re-run the `sbom` job alone (the re-run icon beside the job, or `gh run rerun --job <job id>`): that writes the file again and then runs `publish` and the jobs after it, which sign and tag the same images again and rebuild none. The artifact is kept for seven days, so a later re-run of `setup-scripts` starts from the `sbom` job in the same way. Do not re-run `sbom` once a newer release has moved the floating tags (`X.Y`, `latest`): `publish` would move them back to this release.
- If the `sbom` job reports that `npm sbom` left packages out, it wrote no file, so nothing was signed or tagged. A re-run with the same npm does the same: fix `scripts/release-sbom.mjs` and release a new version, whose tag holds the fix.
- A re-run of `setup-scripts` replaces the assets already attached, and leaves the notes of a release that exists as they are. After "Re-run all jobs", which builds new images, replace the "Container images and Helm chart" section of the draft's notes with the one on the run's summary page. Copy that section alone: the summary page's "Windows installer" section always says that there is none, and the `windows-installer-publish` job updates the draft's own.

The default image's base and the builder image come from Docker Hub, which limits anonymous pulls per source IP. The release jobs, like every CI job that pulls from the Hub, log in first with a read-only Docker Hub access token held in the `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` secrets (in both the Actions and the Dependabot secret stores). Without the secrets the jobs pull anonymously and can fail with `429 Too Many Requests`. The token has an expiry: once it lapses, the "Log in to Docker Hub" step fails in every job that has it, a release included, until a new token replaces the `DOCKERHUB_TOKEN` value in both stores. The release jobs pull from Docker Hub itself; most other CI jobs ask a mirror first (`.github/actions/docker-hub-mirror`).

**What has to pass before anything is tagged.** Each gate below runs in a job that cannot write to the registry, and a release that fails one tags, signs and attests nothing. The version check comes before the `build` job, so a release that fails it pushes nothing either. The scans and the probe read what the `build` job pushed, so a release that fails one of them leaves its untagged builds in the ghcr.io packages. The `sbom` job runs beside the `build` job, so a release that fails it can leave them too. No tag, index or signature names them.

- **The version check**, comparing the pushed tag against the version step 2 set in `apps/cli/package.json` and failing the release when the two disagree: the image build bakes that version into the console's partner accept kit.
- **The vulnerability scans.** Each image is scanned on each architecture by the digest it was pushed under, and none is merged, signed or tagged if any scan fails (see [Image vulnerability scan](#image-vulnerability-scan)). An image the `build` job reported no digest for fails its scan. The other images are still scanned, and the run's summary page has a report for each image and architecture.
- **The FIPS engagement probe.** The pushed FIPS variant runs the engagement probe it ships -- the same one its entrypoint runs at every container start, described under [Which image has which posture](#which-image-has-which-posture) -- on a runner of each architecture.
- **The SBOM.** The `sbom` job has to write a CycloneDX BOM that names this release, lists components, and leaves out no third-party package the production install holds and no workspace the release ships.

**What the publish job does with the builds.** For each image it checks that the merged index holds exactly one linux/amd64 and one linux/arm64 image, each with its provenance attestation, before it signs any. It verifies each signature with the same command and the same two `--certificate-` arguments this document publishes under [Verifying a Release](#verifying-a-release), and pushes each attestation to ghcr.io beside the signature. Tagging is its last step, so a failure in any gate, build, signature or attestation leaves every tag where the previous release put it. A failure within the tagging step can leave some images' tags moved and others not; everything tagged is scanned, signed, and attested, but the floating tags diverge until the job is re-run. Every registry signature, attestation, and version tag is verified again once the release run completes, by a workflow of its own ([The release verification](#the-release-verification)), so a failed verification stops no push.

The release's builds read and write no GitHub Actions layer cache, which other runs in the repository can write, so no image takes a layer another run built. What a build downloads beyond its pinned bases is in [DEPENDENCY_PINS.md](spec/DEPENDENCY_PINS.md#every-pins-update-route). The arm64 builds run only at release time, in a dry run, and in the release pull request's image smoke.

**Recovering a failed run.** Once the cause is fixed, use "Re-run failed jobs" on the run's page:

- After a failed test leg, it runs that leg again and then the jobs that waited on it.
- After a failed `prepare` or `publish` job, it runs that job and the ones after it. A re-run `publish` job takes the digests already pushed, so it signs and tags the same images.
- After a failed `sbom` job, it runs that job, then `publish` and the ones after it.
- After a failed `scan` leg, it scans the same pushed image again, then runs `publish`. That clears a scan that failed to run, such as on a registry error. A vulnerability finding or a failed probe is in the image itself, so it takes a fix and a new version's tag.
- After a failed `build` leg, it rebuilds that leg alone, then runs `scan` and `publish` with its digest and the ones the passed legs already pushed. If a digest is still missing after that, `scan` or `publish` stops, names the missing build, and nothing is tagged: use "Re-run all jobs", which builds every image again from the same commit.

A run leaves untagged versions in the ghcr.io packages, a failed one included. Do not delete them by hand: the platform images a published index names are untagged too. The one exception is the removal of a beta or release candidate ([step 14](#14-date-the-replaced-prerelease-and-remove-it-when-due)), which deletes those its own indexes name.

**The hosted web application's production deployment.** The same workflow builds the hosted web application and the demo site from the tag and runs the web suites a `staging` deploy runs. Once the publish job has finished, it uploads both as the production deployment of their Pages projects ([infra/hosted/README.md](../infra/hosted/README.md#deploying-to-cloudflare-pages)), for a release on the newest release line or a prerelease. A tag the publish job refuses deploys nothing. A push to `main` also deploys production, from `pages_deploy.yaml`, so the next push replaces the tag's deployment.

Right before the upload, a step of the upload job asks GitHub how `main` compares with the tag's commit:

- **`main`'s tip is the tag's commit or an ancestor of it:** the upload goes ahead, since every build a push to `main` can have deployed is of a commit the tag's holds.
- **`main` holds a commit the tag's commit lacks:** the upload is skipped, so a release run that finishes after a newer push to `main` has deployed never moves production back to the older tag. The run's notice and summary say so. Production keeps the build `main` deployed last, whose footer shows its commit hash rather than the tag's version. That holds even when `main`'s newer commits change nothing the site is built from.
- **The comparison fails:** the upload job fails and uploads nothing.
- **A push to `main` after the comparison** is not seen: should that push's run upload between the comparison and this run's upload, the release's upload replaces it.

Each site is built once, from a clean install of the lockfile rather than a restored cache, and the manifest is made from the same build artifacts the upload takes. The build reports each artifact's id and a SHA-256 over its files; the `hosted-manifest` job and the upload download each artifact by that id and stop on a tree whose digest differs. The `hosted-manifest` job lists every file of both builds with its SHA-256. The `hosted-manifest-sign` job then signs that list with Cosign, verifies the signature with the command under [Hosted web application](#hosted-web-application), and attests its build provenance. The upload waits for that job, so production never serves a release build without a signed manifest. The `hosted-manifest-publish` job attaches the manifest and its bundle to the draft release once the setup scripts are attached.

**The Windows installer.** Beside all of this the workflow builds and tests the Windows installer, and attaches it if the test passes. Nothing else waits for it ([The Windows installer](#the-windows-installer)).

**Dry run.** Dispatching the workflow from a branch (`gh workflow run release.yaml --ref <branch>`, or "Run workflow" on the Actions page) runs the same test suites as a tag ([The test suites](#the-test-suites)), the hosted application's build, its `hosted-manifest` job, the `sbom` job, the `windows-installer` job, and a separate dry-run job. It skips the prepare, scan, build, publish, setup-scripts, Docker Hub, Helm chart, manifest signing and attaching, installer attesting and attaching, and deploy jobs. The `hosted-manifest` job writes the manifest from the dry run's builds, naming the version `apps/cli/package.json` holds, checks both sites against it, and keeps it unsigned as the run artifact `hosted-manifest-unsigned`. The `sbom` job writes the SBOM under that same version and keeps it as the run artifact `sbom`, and nothing attaches it. The `windows-installer` job builds and tests the installer as a release does, and keeps it as the run artifact `alcove-windows-x64.msi`. The dry-run job holds read access to the repository and nothing else: it verifies the vendored tarball, then builds the three images without pushing them, each platform on a runner of its own architecture, as a release does. It builds on Ubuntu 26.04, where a release builds on 24.04, and it does not merge the builds or run the publish job's steps. Apart from the Docker Hub pull login above, it runs no scan, FIPS probe, setup-script stamp, login, signature, or release step. Use it to prove a runner-image or action change to the build before a tag depends on it; `scripts/release-dry-run.test.mjs` checks that the prepare, scan, build, publish, setup-scripts, chart, manifest signing and attaching, installer attesting and attaching, and deploy jobs run on a tag push only, that the hosted application's deploy needs the publish job and the manifest's signature and runs in the Production environment, that the Docker Hub copy runs in the `Release` environment, and that the dry-run job and the jobs a dispatch shares with a release hold no write permission or publishing step. It also checks that the `dockerhub` job signs each image on Docker Hub after copying it and verifies it there with the published command after that, that the job holds `packages: read`, `id-token: write`, and `attestations: write` alone, and that every Cosign installer step pins the same release, so a release whose Docker Hub copy would go unsigned fails the test rather than the partner's check. It checks that all six image attestations, three per registry, are pushed to the registry by the pinned attest action, under the subject names the [release verification](#the-release-verification) reads. It runs the publish job's merge and tag steps with `docker` stubbed: a missing build, a missing or misplaced provenance attestation, a wrong platform, and an index pushed under a digest other than the one checked each fail before any image is signed.

A dry run packages and pushes no Helm chart. Two tests stand in for it before a tag:

- `scripts/helm-chart.test.mjs`, in the static checks, packages the chart with the pinned Helm and pushes it to a registry it runs on loopback, checking the file name, the `Digest:` line the `chart` job reads, that the same file pushed twice gives one digest, and that a byte-identical copy gives another digest under another modification time and the same one once both are set to one time.
- `scripts/release-helm-chart.test.mjs` runs the chart steps of the `chart` and `dockerhub` jobs with `helm`, `cosign` and `git` stubbed: a chart version other than the tag's, a push that reports no digest, a modification time that is not a number of seconds, and a Docker Hub digest other than ghcr.io's each fail, both jobs set the package's modification time, and each signature is made and verified by digest with the published command.

What only a release shows: that ghcr.io and Docker Hub accept the push and the signature, that ghcr.io accepts an image and an index pushed by digest alone, that the scan and the FIPS probe can read an image from ghcr.io by that digest on a runner of each architecture, and that Docker Hub reports the same digest.

For the Windows installer, `scripts/release-windows-installer.test.mjs` runs the steps that check it, attach it and write its section of the notes, with `gh` stubbed. Only a release shows that GitHub accepts its attestation, and that a draft release serves the attached file back.

`scripts/release-dry-run.test.mjs` also checks the SFTP relay image's part of the release: it is built for both platforms from `packages/sftp-relay/Dockerfile`, whose every base is pinned by digest, scanned, signed by its digest, verified and attested before it is tagged, then copied to Docker Hub by that digest and signed, attested and verified there, under the default image's tag rules on both. It also checks that this document's verification commands name its package on both registries.

If you must build and push by hand -- for a workflow outage or a local test -- follow the multi-platform buildx instructions in `apps/cli/README.md` (creating `multiarch-builder` and running `docker buildx build --push` from the repository root; the variant adds `-f Dockerfile.fips` and the `-fips` tags). A hand-built push bypasses the [image vulnerability scan](#image-vulnerability-scan) and Cosign: scan the image yourself before pushing it, at the threshold the workflow sets, and expect a hand-pushed tag to fail the verification commands below.

#### The digest record

The `setup-scripts` job writes the digest of each artifact the release publishes, the default image, the FIPS variant, the SFTP relay image, and the Helm chart, one line each:

```
- `X.Y.Z`: `sha256:...`
- `X.Y.Z-fips`: `sha256:...`
- SFTP relay `X.Y.Z`: `sha256:...`
- Helm chart `X.Y.Z`: `sha256:...`
```

- **Where each digest comes from.** The `publish` job reports the images' digests and the `chart` job the chart's, each for what it pushed. None is read from a tag. The job stops, and creates no draft, if one is missing or malformed.
- **Where it is kept.** It is the first text of the draft release's notes, a section titled "Container images and Helm chart". The run keeps the same text as its `release-digests` artifact, for 90 days, and shows it on its summary page.
- **What reads it.** The [release verification](#the-release-verification) compares each version tag with its line, from the run's artifact before the release is published, and from the published notes after that.
- **Who can write it.** The notes take `contents: write` on this repository, and the artifact only a job of the release run can write. The `setup-scripts` job holds no registry write.

A release with the [Windows installer](#the-windows-installer) has one more line, in a section of its own titled "Windows installer":

```
- Windows installer `X.Y.Z`: `sha256:...`
```

The `windows-installer-publish` job adds it to the draft's notes. The run's `release-digests` artifact, written before that, does not have it.

#### The Windows installer

Three jobs make the installer, `alcove-windows-x64.msi`:

1. `windows-installer` calls `native_package.yaml` whole, on the tag's commit. It builds the installer, installs it on a fresh Windows runner, and runs exchanges and the console from it. It reports the SHA-256 of the file it tested, and can only read the repository.
2. `windows-installer-attest` checks that the file has that SHA-256 and attests its build provenance, once the `publish` job has accepted the release.
3. `windows-installer-publish` checks the SHA-256 again, sets the notes' "Windows installer" section to say that the release has none, attaches the file to the draft release, downloads it back and compares it. Only then does the section name the file and its SHA-256.

- **It is a preview and is not signed.** The file's label on the release and the notes both say so. No Authenticode signature is made.
- **Nothing else waits for it.** The images, the chart, the setup scripts and the hosted application are published whether or not there is an installer. A failed installer job turns the run red and leaves the rest as it is. The [release verification](#the-release-verification) starts only when the whole run completes, so a slow installer job delays it.
- **If a job fails,** read its log first. If the cause was outside the tag, re-run the failed jobs (`gh run rerun <run-id> --failed`) within 7 days, while the run still has the files they need. If the cause is in the tag, publish the release without an installer: the notes already say that it has none, and the next version can have one.
- **If `windows-installer-publish` fails,** the draft can hold the file while the notes say there is none, on a re-run too. Re-run the job, or delete the file from the draft before you publish.

#### The test suites

No image is built until every suite has passed. Two jobs call the pull-request workflows whole, their legs in parallel, and a third checks the result:

- `cli` calls `cli_build_and_test.yaml`: the CLI and CLI contract unit suites, the CLI's SFTP suite against the in-process server, a native `sshd` and each hardened profile, its WebRTC and backend-agnostic suites, the cross-runtime interop suite, the broker and relay suites, and `alcove doctor` against a Samba server.
- `web` calls `web_build_and_test.yaml`: core's unit and corpus suites, which run nowhere else in a release, the web and console suites, the browser suite, and the interop suite again.
- `test` reads the result of every job in both and fails on any that is not a success.

What follows from that:

- **No path filter applies.** Each workflow skips its suites on a pull request that changes none of its inputs. A tag push and a dispatch are not pull requests, so there every suite runs.
- **A failed, cancelled or skipped leg stops the release** before an image is built. A failure in a web suite alone stops the images too, along with the setup scripts, the chart and the hosted application's deployment.
- **Each leg installs from the lockfile** and restores no installed packages or browser from a cache.

#### The ghcr.io push credentials

The release's push and a push by hand use different credentials.

- **The release jobs' pushes.** The `build` job pushes the images, and the `publish` job the indexes, signatures and tags. Each uses its own `GITHUB_TOKEN`, under these permissions blocks in `release.yaml`:

  ```yaml
  # build
  permissions:
    contents: read
    packages: write

  # publish
  permissions:
    id-token: write
    attestations: write
    packages: write
  ```

  - **Provider:** GitHub, each job's `GITHUB_TOKEN`.
  - **Scope:** this repository's packages, for which the package's "Manage Actions access" setting grants the Write role.
  - **Expiry:** the end of the job.
  - **Storage:** none; GitHub issues the token to the job. The `chart` job pushes the Helm chart under its own `GITHUB_TOKEN` the same way.
- **A push by hand.** No token is held for it. The hand build above logs in with a personal access token created for that push, when one is needed:
  - **Provider:** GitHub, a classic personal access token, created on the `vdorie` account.
  - **Scope:** `write:packages`.
  - **Expiry:** chosen when the token is created.
  - **Storage:** `docker login ghcr.io` stores it with Docker Desktop's credential helper in the macOS Keychain until `docker logout ghcr.io`.

#### The Docker Hub copy

Once the publish job has finished, the `dockerhub` job copies the two Alcove images to `docker.io/gumdi/alcove` and the SFTP relay image to `docker.io/gumdi/alcove-sftp-relay`, and signs and attests each copy there:

1. **The images.** `docker buildx imagetools create` copies each image from the digest the publish job pushed to ghcr.io, signed, and attested, under the same tags it has on ghcr.io. The job checks all three digests before the first copy, then reads back each image's version tag on ghcr.io and each of its tags on Docker Hub, and fails the release if any of them names a digest other than the signed one. The run's summary page lists each reference with the digest read back.
2. **The signatures.** `cosign sign` signs each Docker Hub `@sha256:...` reference in place, keylessly, under the same release identity as the publish job: the job holds `id-token: write` for this, and any job of `release.yaml` on a version tag is the identity the published command pins, so that command is unchanged. The signature is made on Docker Hub rather than copied from ghcr.io; the measurements behind that are in [cosign-keyless-signing.md](notes/cosign-keyless-signing.md#the-docker-hub-copy).
3. **The check.** The job runs the `cosign verify` command published under [Verifying a Release](#verifying-a-release) against each Docker Hub `@sha256:...` reference, with the same two `--certificate-` arguments, and fails the release if any does not verify. Docker Hub can answer that it found no signature for one just pushed, so the job reads again on that answer, for up to six tries in all over 50 seconds; any other failure fails at once.
4. **The attestations.** The same attest action as the publish job attests each Docker Hub `@sha256:...` reference in place, under its `docker.io` name, and pushes the attestation to Docker Hub. The action also stores a copy in this repository's attestation store, which it cannot skip: the job holds `attestations: write` for this. The [release verification](#the-release-verification) then checks each attestation.

Between items 1 and 2, a Docker Hub tag names a manifest whose signature is not there yet, and until item 4 one with no attestation there. Verification fails closed in that window: the published command reports no signature or attestation rather than a wrong one.

Once the images are verified and attested, the job pushes the Helm chart:

- **The package.** It downloads the package the `chart` job pushed to ghcr.io and checks it against the SHA-256 that job reported.
- **The push.** It installs the Helm release `.github/actions/setup-helm` pins, inline, since this job runs no repository action, and runs `helm push` to `registry-1.docker.io/gumdi`. The manifest `helm push` writes depends on the package's bytes and its modification time, so both jobs set the package's time to the release commit's before pushing, the `chart` job reporting that time to this one. Docker Hub must then report the digest the `chart` job signed on ghcr.io; any other digest fails the job.
- **The signature.** It signs `docker.io/gumdi/alcove-chart@sha256:...` in place and verifies it with the command under [Helm chart](#helm-chart), with the same tries as item 3.

The job logs in to Docker Hub with secrets of its own, `DOCKERHUB_PUBLISH_USERNAME` and `DOCKERHUB_PUBLISH_TOKEN`, in the `Release` environment's secrets, which only a `v*.*.*` tag can reach:

- **Environment setup:** under Settings -> Environments, create an environment named `Release` with one deployment rule, tags matching `v*.*.*`, and set the two secrets on it. Keep no repository-level copy of either: a repository secret is readable from any workflow on any ref.
- The token is a Docker Hub personal access token with Read & Write access, created on the `vdorie` account, because the free `gumdi` organization offers no organization tokens.
- It expires on 2027-10-30. Replace the `DOCKERHUB_PUBLISH_TOKEN` value before then, or the "Log in to Docker Hub to publish" step fails every release.
- The read-only `DOCKERHUB_TOKEN` pull token above is not used for the copy, and is not given write access.
- **Repository setup:** the maintainer creates each Docker Hub repository the job copies to, `gumdi/alcove`, `gumdi/alcove-sftp-relay`, and `gumdi/alcove-chart`, by hand in the `gumdi` organization, with public visibility, before the first release that copies to it. The release pull request's image smoke fails, naming the repository, while one is missing or private ([step 6](#6-open-and-merge-the-release-pr)). It does not check that the token can push to it.

The copy runs in its own job, so a failure there leaves the images published, signed, and attested on ghcr.io and the setup scripts attached. Once the cause is fixed, re-run the failed job (`gh run rerun <run-id> --failed`): it copies the same digests again without rebuilding and signs and attests them. If the signing step in item 2 fails, the Docker Hub tags name unsigned manifests until a re-run signs them: do not publish the release until a re-run passes the job. If the check in item 3 fails, the Docker Hub copy is not verifiable where it is pulled: do not publish the release until a re-run passes it. If an attest step in item 4 fails, an admission policy requiring the attestation refuses the Docker Hub copy: do not publish the release until a re-run passes the job. If the job reports a Docker Hub tag naming a different digest, that tag is not the signed image: do not publish the release in step 10 until a copy by digest from ghcr.io reads back the signed digest on every Docker Hub tag. If it reports the ghcr.io version tag naming a different digest, something pushed to that tag after the publish job signed it, and re-running the copy does not change that: find what pushed it, and do not publish the release until the tag names the signed digest again.

If the job reports that Docker Hub received the Helm chart under a digest other than the one signed on ghcr.io, the chart on Docker Hub is not the signed one: do not publish the release until a re-run reports the same digest on both registries.

### 9. Check the attached SBOM

Step 8 attaches `alcove-X.Y.Z.cdx.json` to the draft release ([SBOM](#software-bill-of-materials-sbom)). Download it from the draft and run:

```sh
jq -r '.metadata.component["bom-ref"], (.components[] | select(.name == "@openmined/psi.js" or .name == "ssh2") | "\(.name) \(.licenses[0].license.id)")' alcove-X.Y.Z.cdx.json
```

It prints `pkg:github/georgetown-mdi/alcove@vX.Y.Z`, then `@openmined/psi.js Apache-2.0` and `ssh2 MIT`. A missing line means the list of dependencies is incomplete, and `null` in place of a licence means it was not read from an installed tree.

Do not publish the release until the file is right. If it is missing, re-run as [step 8](#8-build-and-publish-the-container-image-ci) says. If it is wrong because of what the tag holds (its lockfile or package metadata), fix that and release a new version: the command lists the same components from the same tag. If the cause is outside the tag, run the command under [SBOM](#software-bill-of-materials-sbom) in a clean checkout of it, then `gh release upload vX.Y.Z alcove-X.Y.Z.cdx.json --clobber`.

### 10. Publish the GitHub Release

While step 8's run builds, draft the CHANGELOG section for this version.

Step 8 leaves a draft release for tag `vX.Y.Z` with the stamped setup scripts and the SBOM, whose notes hold the [digest record](#the-digest-record). Publish it only once the `dockerhub` job and the [release verification](#the-release-verification) have passed.

Edit the draft's notes only once the run has finished, since the `windows-installer-publish` job edits them too. Check that the draft has `alcove-windows-x64.msi` if its "Windows installer" section names the file, and does not have it if the section says there is none ([The Windows installer](#the-windows-installer)).

Add the CHANGELOG section above the digest record in the draft's notes, and publish. Keep the record's four lines, and the Windows installer's if there is one, exactly as the release wrote them: the [daily re-check](#the-daily-re-check) reads them from the published notes. A release whose notes lack one of the four, or name another digest on any of these lines, fails it, and so does one that has the installer file and no line for it in its notes. Each digest is the same on both registries, so it is recorded once and names the artifact on both. Leave the setup-script assets in place: they are the copy an operator downloads. A hotfix on an older release line is published with "Set as the latest release" unticked. A prerelease's draft is created marked "Set as a pre-release" and not as the latest release; publish it with both left as they are. Where this release leaves an earlier finished release unsupported, mark that one as [How long a release stays published](#how-long-a-release-stays-published) says.

### 11. Publish the project site

A push to `main` does not update the project site at `alcoveproject.org`. Its production deployment changes only when someone runs the "Publish site" workflow, [`site_publish.yaml`](../.github/workflows/site_publish.yaml), so the release's documentation goes live only after this step. Each publish moves the `site-published` tag to the commit it deployed.

1. Review what changed since the last publish, with the staging preview of the site open beside it ([infra/hosted/README.md](../infra/hosted/README.md#the-project-site)):

   ```sh
   git fetch origin --tags --force
   git diff site-published origin/main -- docs ':(exclude)docs/notes' site CHANGELOG.md CONTRIBUTING.md LICENSE.md PRIVACY.md SECURITY.md SUPPORT.md
   ```

   The design notes are not published on the site, so the compare leaves them out. Before the first publish the tag does not exist, so there is nothing to compare against: review the staging preview alone.

2. Run the workflow from `main` with its ref left at `main`: `gh workflow run site_publish.yaml --ref main`, or "Run workflow" on the Actions page.
3. Check the run: the build job's summary lists the files that changed since the last publish, and the tag job's summary names the commit `site-published` points at.

The same workflow publishes at any other time, for a documentation fix between releases. Its ref input takes a branch, a tag, or a commit, and the commit it names must be on `main` or `staging`: the build job fails on any other, such as a pull request's head or an unmerged branch, so merge the change first. Run it only from `main`: a run from another branch fails before it builds, and publishes nothing.

### 12. Submit the release to winget

Once step 10 has published the release, the maintainer submits it from a GitHub account of their own, on a Windows machine with [Winget-Create](https://github.com/microsoft/winget-create), Microsoft's tool for this (`winget install wingetcreate`). It downloads the installer, writes the manifest, and opens the pull request to [winget's package repository](https://github.com/microsoft/winget-pkgs). For the first release submitted:

```powershell
wingetcreate new https://github.com/georgetown-mdi/alcove/releases/download/vX.Y.Z/alcove-windows-x64.msi
```

For each one after it:

```powershell
wingetcreate update GeorgetownMDI.Alcove -v X.Y.Z -u https://github.com/georgetown-mdi/alcove/releases/download/vX.Y.Z/alcove-windows-x64.msi -s
```

The first pull request asks its author to accept Microsoft's contributor agreement. Check that the manifest names:

- the package identifier, `GeorgetownMDI.Alcove`;
- the publisher, "Georgetown University's Massive Data Institute";
- the version, `X.Y.Z`;
- the installer's address on the release, `https://github.com/georgetown-mdi/alcove/releases/download/vX.Y.Z/alcove-windows-x64.msi`;
- the installer's SHA-256, from the release's notes.

Do not submit a [prerelease](#prereleases), or a release whose notes say it has no installer. No release up to v0.9.0-beta.2 has one, so this step waits for the first release that does.

### 13. Reconverge staging after an older-line hotfix

Nothing merges back after a release: `main`'s tip is already a `staging` commit. The one exception is a hotfix on an older release line ([Hotfix Releases](#hotfix-releases)), whose tagged commit is on neither `main` nor `staging`. Once it is released, bring the fix into `staging` with an ordinary pull request, unless `staging` already has it.

### 14. Date the replaced prerelease, and remove it when due

This step is for a release that replaces a beta or release candidate. Nothing removes a release by itself. The commands below are written for a beta: for a release candidate, write `-rc.N` where they read `-beta.N`.

**Once step 10 has published this release**, write the date the replaced version is due, 90 days after that publication, in the table under [How long a release stays published](#how-long-a-release-stays-published), by a pull request into `staging`.

**On or after that date**, take the following in order.

1. **Ask whether a pilot partner still runs the replaced version**, before removing it. If one does, the owner decides whether to postpone the removal, before anything is removed.
2. **Move what names it.** Search for the version, and for each image digest its GitHub Release notes list:

   ```sh
   git grep -n -F -e X.Y.Z-beta.N -e sha256:... -- . ':(exclude)CHANGELOG.md'
   ```

   Move each file that downloads the replaced version, or checks against it on a registry, to a later release, and merge that before removing anything. A mention in a test, in code that names what an older release did, or in a record of a past run stays as written. For v0.9.0-beta.2, move at least:
   - `scripts/release-read-back-live.mjs`, which pins its digests and reads them from both registries on a pull request, and the description of that test under [The release verification](#the-release-verification);
   - `support/windows-network-filedrop/README.md`, whose download commands name its GitHub Release's files. Step 2 moves them at each release.
3. **The owner removes it**, with the rights to delete from the `georgetown-mdi` packages on ghcr.io and the `gumdi` organization on Docker Hub. Remove no version that `latest` or `latest-fips` still names on either registry: publish its replacement first.
   1. **List what to delete.** Copy the digests from the release notes. For each image, `alcove:X.Y.Z-beta.N`, `alcove:X.Y.Z-beta.N-fips`, and `alcove-sftp-relay:X.Y.Z-beta.N`, also copy the digest of every manifest its index lists:

      ```sh
      docker buildx imagetools inspect ghcr.io/georgetown-mdi/alcove:X.Y.Z-beta.N
      ```

      For the chart, `helm pull oci://ghcr.io/georgetown-mdi/alcove-chart --version X.Y.Z-beta.N` prints its `Digest:`. v0.9.0-beta.1 has the two `alcove` images alone: no SFTP relay image and no chart. To keep a copy of the SBOM or another of the release's files, download it too.
   2. **Check the `latest` tags.** Run `docker buildx imagetools inspect` on `alcove:latest`, `alcove:latest-fips`, and `alcove-sftp-relay:latest`, under both `ghcr.io/georgetown-mdi` and `docker.io/gumdi`. No digest they print may be one listed above; where one is, stop and publish the replacement.
   3. **Wait out a verification run.** `gh run list --workflow verify-release.yaml --limit 5` must show no run in progress: a daily run that has already listed the release reports its missing images.
   4. **Delete the GitHub Release first**, and keep its tag, which `--cleanup-tag` would delete:

      ```sh
      gh release delete vX.Y.Z-beta.N
      ```

      The [daily re-check](#the-daily-re-check) reads the published GitHub Releases, so from here it does not read this one. Deleting the images first would leave a release it reports as failed.
   5. **ghcr.io.** Under <https://github.com/orgs/georgetown-mdi/packages>, in each of the packages `alcove`, `alcove-sftp-relay`, and `alcove-chart`, delete the versions tagged `X.Y.Z-beta.N` and, in `alcove`, `X.Y.Z-beta.N-fips`, then the versions of the other digests listed above. Delete no version that also has another tag, such as `latest`, and no manifest that an index being kept lists. Leave the `sha256-<hex>` tags, which hold signatures.
   6. **Docker Hub.** Delete the tag `X.Y.Z-beta.N` at <https://hub.docker.com/r/gumdi/alcove/tags> (there `X.Y.Z-beta.N-fips` too), <https://hub.docker.com/r/gumdi/alcove-sftp-relay/tags>, and <https://hub.docker.com/r/gumdi/alcove-chart/tags>.
   7. **Check both registries.** Run `docker buildx imagetools inspect` on each listed digest, as `ghcr.io/georgetown-mdi/alcove@sha256:...` and `docker.io/gumdi/alcove@sha256:...`, and likewise for the SFTP relay; for the chart, `helm pull oci://ghcr.io/georgetown-mdi/alcove-chart@sha256:...` and the same on `registry-1.docker.io/gumdi`. Each must fail with the registry's not-found answer. Any other error, such as a network failure, a refused login, or a pull limit, does not show the removal: run that check again. No removal from either registry has been tried, so where one succeeds, the manifest is still there. On ghcr.io, delete it too. For Docker Hub, this repository records no way that has been tried to delete an untagged manifest, so while one is still served there, the removal is not finished: whoever does the first removal finds the way and writes it here.
   8. **Record it.** Once every check fails that way, by a pull request into `staging`, change its row in the table under [How long a release stays published](#how-long-a-release-stays-published) to the date it was removed, and correct each sentence on this page that says it is published.

## The post-release checks

These checks verify, from where a partner or a cluster reads them, the artifacts a release publishes. Each is automated, run by a workflow job on every release, or manual, run by a maintainer or anyone else at the time stated.

**Automated:**

| Check | Job | A failure |
| ----- | --- | --------- |
| Each image's signature, before any image is tagged, on ghcr.io | `publish` in `release.yaml` | stops the release before any tag moves |
| Each Docker Hub tag names the signed digest, and each Docker Hub copy's signature verifies | `dockerhub` in `release.yaml` | fails the copy, which a re-run repeats |
| The chart's signature on ghcr.io, and Docker Hub receiving the chart under the same digest | `chart`, `dockerhub` in `release.yaml` | fails that job |
| Each artifact's version tag on both registries, naming the digest the release [recorded](#the-digest-record) for that artifact; each image's build provenance attestation and signature, the FIPS variant and the SFTP relay image included, and the chart's signature, on both registries, under the exact identity of that release | `verify` in `verify-release.yaml`, once the release run completes ([The release verification](#the-release-verification)) | opens an issue naming the version and each failed reference |
| The Windows installer the draft serves, against the file that was tested | `windows-installer-publish` in `release.yaml` | leaves the notes saying that the release has no installer |
| The same checks of every published release in the supported majors, for a tag moved or a signature removed after its release, and, for a release with the Windows installer, that file's SHA-256 against its line in the notes and its build provenance attestation | `reverify` in `verify-release.yaml`, daily ([The daily re-check](#the-daily-re-check)) | opens or comments on the issue of each failed release, naming each failed reference, and each run that did not complete apart from them |
| The served `security.txt` of the production deployment | `check-security-txt` in `release.yaml` | turns the run red |

**Manual:**

- **The release verification, on demand.** For any published release, whenever its artifacts are in question: after a release job is re-run, when a partner reports a verification failure, or to check a past release. Dispatch it from `main`, which runs `main`'s copy:

  ```sh
  gh workflow run verify-release.yaml --ref main -f version=X.Y.Z
  ```

  The same check runs anywhere with Cosign and access to both registries, a partner's machine included, from a checkout of this repository: `node scripts/release-read-back.mjs --version X.Y.Z`. It reads the digest record from the notes of the published GitHub Release, with no login; with `GH_TOKEN` set it sends that token, for an address GitHub's request limit refuses. For a release with the Windows installer it also needs the [GitHub CLI](https://cli.github.com/), signed in to any GitHub account or with `GH_TOKEN` set. For a release not yet published, download the release run's record and pass it:

  ```sh
  gh run download <release run id> --name release-digests
  node scripts/release-read-back.mjs --version X.Y.Z --record release-digests.md
  ```
- **A cluster admission run.** Each release, once it is published, in a cluster running Kyverno; CI's kind job applies the Kubernetes manifests without it.
  - **One policy at a time.** Apply each policy under [Admitting only the released image](DEPLOYMENT.md#admitting-only-the-released-image) on its own, so that one policy's refusal does not hide the other's failure.
  - **The release image.** Run it by its digest from each registry. Both must be admitted, and both refused once the policy's identity names a branch instead of a release tag.
  - **Init containers.** Run a pod with the release image in its container and its init container, which must be admitted, and one whose init container runs an image with neither signature nor attestation, which must be refused with that policy's own message. That image has to match the policies' image patterns, so push it to a registry of the run's own and add a pattern for that registry to both policies.
  - **Attestation only.** Under the signature policy, an image with the release's attestation and no signature, pushed to the same registry, must be refused.
  - **Pod updates.** With `kubectl set image`, change a running release pod's container, and then its init container, to the image with neither: both must be refused. A label change on the pod must be accepted, and a Job running the release image must complete.

  On v0.9.0-beta.2, under Kyverno 1.20, the default image was admitted from both registries under each policy. The signature policy refused it under a branch's identity. The attestation policy's own refusal under a branch's identity has not been run: its check failed there while it was set to `Audit` beside the signature policy, which did the refusing. The attestation-only and pod update steps passed under the policies they name. Both branch-identity runs and the attestation-only step were on policies without the `matchConditions` entry. A new pod with an unsigned init container was refused under the attestation policy; under the signature policy that image was tried only as a change to a running pod.
- **GitHub's attestation store on a Docker Hub reference.** After a change to the attest steps, on the next release: run `gh attestation verify` on each image's Docker Hub reference ([On a Docker Hub reference](#build-provenance)). It needs a logged-in GitHub CLI. On v0.9.0-beta.2 it passed for all three images.

A scope a pull request adds or widens in any workflow's token, the release workflow's included, shows in that pull request's static checks: `npm run check:workflow-permissions` compares each job's effective `permissions:` with `.github/workflow-permissions.json`, which the pull request updates with `npm run check:workflow-permissions -- --write`.

### The release verification

`.github/workflows/verify-release.yaml` runs `scripts/release-read-back.mjs` with the version and the [digest record](#the-digest-record), and takes nothing else from the release:

- **When it runs.** When a run of `release.yaml` started by a version tag push completes, whatever its result, with the version taken from the tag; a dry-run dispatch of `release.yaml` publishes nothing, and the verification skips it. It also runs on a dispatch naming a version (above), and daily on every published release in the supported majors ([The daily re-check](#the-daily-re-check)).
- **Which copy runs.** A `workflow_run` workflow runs the default branch's copy, checked out at the default branch's last commit, and GitHub starts one only if the file exists there ([GitHub's documentation of the event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run)). The default branch is `main`, so a change to the workflow or the script applies to releases from the time it is promoted to `main`, and neither the tag nor the release workflow it runs can change the verification it is held to.
- **What it checks.** For the default image, the FIPS variant, the SFTP relay image, and the Helm chart, on ghcr.io and on Docker Hub:
  - the release's record names exactly one digest for the artifact, on the line of its own tag;
  - the version tag, `X.Y.Z` or the FIPS variant's `X.Y.Z-fips`, resolves on each registry to that recorded digest, and a failure names both digests;
  - for each image, `cosign verify-attestation` of the SLSA build provenance by that digest;
  - `cosign verify` by that digest.
- **The Windows installer.** The check asks the published release for `alcove-windows-x64.msi`. When the release serves it:
  - its SHA-256 must be the one on its [line in the notes](#the-digest-record), and a file with no line fails;
  - `gh attestation verify` must find its build provenance attestation in GitHub's store.

  A release with neither the file nor a line for it passes, and one with a line and no file fails. After a release run nothing is checked, because a draft's files are not readable without write access; the `windows-installer-publish` job has compared the file by then. The first check of the attestation is the daily one after the release is published, or a dispatch.
- **If the installer has no line in the notes,** look at the same run's attestation check of the file. If it passed, the release workflow built the file for this release: add the line to the notes, in the form [the digest record](#the-digest-record) shows, with the SHA-256 the report gives. If it failed, delete the file from the release.
- **Where it reads the record.** After a release run, from the `release-digests` artifact of that run, since the draft's notes are not readable with a read-only token. On a dispatch, from the published release's notes, or, while the release is unpublished, from the artifact of the tag's latest release run. The run fails without a record, still makes every other check, and tells two cases apart:
  - **The release left no record**, since its release run holds none, or the tag has neither a published release nor a release run: a failed check of the release. Re-run the release run's `setup-scripts` job, which writes one.
  - **The record could not be fetched**, on an error or a timeout from GitHub: a check that did not complete, which says nothing about the release. Run the verification again later.
- **Which signer it pins.** Both `cosign` calls, and the `gh` call, pin the exact certificate identity `https://github.com/georgetown-mdi/alcove/.github/workflows/release.yaml@refs/tags/vX.Y.Z`, not a pattern, and the GitHub Actions issuer. The commands published under [Verifying a Release](#verifying-a-release) pin a pattern instead, which accepts a signature from any release, so a tag moved to an older signed image still verifies under them. The verifier knows the version it checks, so the exact identity of that version's tag catches the moved tag. Partners keep the published commands, which verify any release with one command.
- **Releases with fewer artifacts.** Releases up to and including v0.9.0-beta.1 published the two Alcove images alone, signed, with their build provenance in GitHub's store only. The script holds them to their tags and signatures, from the list `IMAGES_ONLY_RELEASES` in the script, and every other version to every artifact above.
- **What it does not read.** The floating `X.Y` and `latest` tags, which the Docker Hub copy compares at copy time and a later release moves.
- **A check that did not complete.** It says nothing about the release: the report marks it `INCOMPLETE`, not `FAIL`, and the run still fails. Run the verification again later. A check does not complete when:
  - a request times out;
  - a registry refuses it under its pull limit, or GitHub under its request limit;
  - a tag read cannot reach the registry or its token service, either answers with a server error (5xx), or the token service's answer cannot be read;
  - the release's record or the Windows installer cannot be fetched;
  - `gh` is missing or not signed in, or cannot reach GitHub's attestation store or the Sigstore trust root.

  `cosign`'s own failure to reach a registry is reported as `FAIL`, including a timeout that `cosign` reports itself: the script recognizes only a `cosign` call it stops at its own time limit, and a pull-limit refusal.
- **What it holds.** The `verify` job holds `contents: read`, and `actions: read` to download the release run's record. Every published artifact is public, so it has no registry login, secret, or environment. `gh` makes no request without a token, so it gets the job's own, which needs no further scope to read a public repository's attestations; `cosign` does not get it. A repository that is missing or not public fails the check, as it fails a partner's pull. The `report` job holds `issues: write` alone, and runs only after a release whose verification did not pass.
- **If it fails.** The `report` job opens an issue titled with the release's tag, or comments on the open one the workflow's own token opened under that exact title (an issue anyone else opened under it is not taken for the alert), naming each failed check and its reference, and apart from them each check that did not complete; the run's log and summary page give the reason for each. When a step before the checks fails, such as the Cosign install, nothing is verified: the run fails, and its issue says that it did not complete. Do not publish the release in step 10 until the cause is fixed and the verification passes, by a re-run (`gh run rerun <run-id> --failed`) or a dispatch.

**The verifier's own test.** A pull request that touches the script, `verify-release.yaml`, `scripts/release-read-back-live.mjs`, or this document runs the `self-test` job, which runs `scripts/release-read-back-live.mjs` against the registries with real Cosign calls:

- v0.9.0-beta.2, run as a partner runs it, must pass, each tag naming the digest the test pins, and the digest its notes record;
- the same release with its default image's tags pointed at one platform's manifest inside its image index, which no release signed or attested, must fail, naming those tags and that reference on each registry;
- the same release with its `-fips` tags pointed at its default image's digest must fail those two tags alone, naming both digests;
- a version other than v0.9.0-beta.2 (the test uses 0.9.0-beta.3), its tags pointed at v0.9.0-beta.2's signed digests, must fail every signature and attestation check, since those name v0.9.0-beta.2's tag. The published pattern would accept them.

v0.9.0-beta.2 is the first release that publishes all four artifacts, with the three images' attestations in the registries, so the passing case covers every check the verification makes of those four. No release up to v0.9.0-beta.2 has the Windows installer, so the test runs neither of the installer's checks.

`scripts/release-read-back.test.mjs` also holds the workflow's triggers, permissions, and each `run` command as an exact string, so any change to them fails that test and comes to review with the test's change. `.github/CODEOWNERS` names the maintainer as the owner of the scripts, their tests, and the workflow.

### The daily re-check

A registry tag can be moved, or a signature removed, after a release passed its verification, and no other check reads that release again. So `verify-release.yaml` also runs once a day on a schedule:

- **What it reads.** Every published release in the supported majors ([SECURITY.md](../SECURITY.md#supported-versions)): each GitHub Release that is not a draft, on a release tag, in the major of the newest final release or the one before it. A 0.x release is not a previous major: once a 1.x final release is published, 0.x releases are not read. Until then every published release is read, prereleases included. A release still a draft, which step 10 publishes only after its verification passes, is not read.
- **How it reads them.** The `reverify` job runs `scripts/release-reverify.mjs`, which lists the GitHub Releases and runs `scripts/release-read-back.mjs --version X.Y.Z` on each, oldest first, one after another, with the same checks and exact signer as [the release verification](#the-release-verification). Each release's tags are compared with the digests in its published notes. The job's token, `contents: read`, lists the releases and their notes, and is passed to the read-back for its `gh attestation verify` call.
- **Registry reads.** The releases are read in sequence from one runner, once a day. On Docker Hub a release of all four artifacts takes four tag reads, each a manifest `HEAD` request, and seven Cosign verifications; v0.9.0-beta.1 takes two of each. Each release takes one request to GitHub for the Windows installer, and one that has it adds the download and one `gh attestation verify`. A [check that did not complete](#the-release-verification) is not a failed verification: the run reports it as a run failure, the run's own, apart from the failed checks.
- **Which copy runs.** GitHub fires a schedule from the workflow file on `main`, so the schedule follows a change to the workflow or the scripts from the time it is promoted there.
- **How the alert reaches the maintainer.** On a failure the `reverify-report` job, holding `issues: write` alone, opens or comments on the issue titled with each failed release's tag, the same issue a failure at release time opens, naming each failed check and its reference. A check that did not complete, and a release whose read-back stopped before it named a failed check, get that issue too, each as a line apart from the failed checks saying that the run did not complete and pointing to the run's log; a release with only such lines has no failed check, and its issue says so. A run that names no release at all, such as one that cannot list the releases or lists none, opens or comments on an issue titled "The daily verification of the published releases failed". A failure that persists comments on its open issue each day until the cause is fixed and the issue closed.

## Hotfix Releases

A fix to the latest release ships as the next release: take it on `staging` by an ordinary pull request, then cut the release from `staging` by the [Release Checklist](#release-checklist). This has a limit: while `staging` holds work that cannot ship, an urgent fix to the latest release can ship only once that work is reverted or finished.

The hotfix flow below is for an older release line only, one whose version is below the highest `vX.Y.Z` tag in the repository, such as the previous major (see [SECURITY.md](../SECURITY.md)). Its fix has to ship without the work `staging` holds beyond that line. If a fix to the latest release affects the previous major as well, that line takes its own hotfix before either is published.

An older-line hotfix never reaches `main`: its tag holds it, and step 13 brings the fix into `staging`.

1. Branch from the older line's release tag: `git checkout -b release/vX.Y.Z+1 vX.Y.Z`.
2. Apply the fix with a minimal, focused commit.
3. Take steps 2 through 5 on that branch, incrementing only the PATCH component. No pull request's CI runs on it, so run what step 6's would from the repository root: `npm run typecheck`, `npm run lint`, `npm run formatcheck`, `npm run check:all`, `npm run audit:production`, and, once the branch is pushed, step 8's dry run, which runs every suite, and `gh workflow run image_smoke.yaml --ref <branch>`, which runs the images and checks the Docker Hub repositories. A leg's `command` run by hand leaves out the builds and settings its workflow gives it. Everything must pass before the tag.
4. In place of steps 6 and 7, tag the branch's tip, signed as step 7 signs, and push the tag: `git tag -s vX.Y.Z+1 -m "Alcove vX.Y.Z+1"` and `git push origin vX.Y.Z+1`.
5. Take steps 8 through 10, leaving "Set as the latest release" unticked in step 10.
6. Take steps 12 and 13. Skip step 11: the site publishes from `main`, which the hotfix does not reach.

**What CI runs on the branch.** The pull-request triggers of the gating workflows (`static_checks.yaml`, `cli_build_and_test.yaml`, `web_build_and_test.yaml`, `codeql.yaml`, `dependency_review.yaml`, `native_alpine.yaml`) name `main` and `staging` as the base, and their push triggers name only `main` or `staging`, so none runs on a `release/` branch that has no pull request into either. Item 3's run is the gate. The tag push runs `release.yaml` on its `v[0-9]+.[0-9]+.[0-9]+` trigger, with its test suites and the scans of step 8 ahead of any publish.

An older-line hotfix publishes its signed `X.Y.Z` and `X.Y` images on both registries, the GitHub Release with its setup scripts, and the hosted app's signed manifest. It does not move `latest` or `latest-fips` and does not deploy the hosted app, so those tags, production, and the repository's Latest release keep the newest release.

For a fix answering a privately reported vulnerability, this section is the mechanics only. The sequencing around it -- keeping the fix out of public view until the release and the advisory land together, and what publishes alongside them -- is in [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md#4-fix-privately-then-release).

## Verifying a Release

### Container image

The digest of each container image of a release is recorded in the GitHub Release notes, on the line of its own tag ([The digest record](#the-digest-record)). Each digest is the same on Docker Hub and on ghcr.io, and each registry holds the image's Cosign signature ([The Docker Hub copy](#the-docker-hub-copy)). Read the digest of the image you pulled with:

```sh
docker pull docker.io/gumdi/alcove:X.Y.Z
docker inspect --format '{{index .RepoDigests 0}}' docker.io/gumdi/alcove:X.Y.Z
```

or, for an image pulled from ghcr.io:

```sh
docker pull ghcr.io/georgetown-mdi/alcove:X.Y.Z
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/georgetown-mdi/alcove:X.Y.Z
```

Compare the digest against the value in the release notes. The FIPS variant is verified the same way, at `X.Y.Z-fips` on either registry. Every command in this section takes any of the four references, and each reads what it checks from the registry it names.

Each registry also holds the image's build provenance attestation beside its signature, and GitHub keeps a copy ([Build provenance](#build-provenance)).

Each release image is also signed with Cosign, keylessly through Sigstore. The signature includes a short-lived certificate Fulcio issued against the release workflow's OIDC identity, and it is recorded in Rekor's public transparency log. There is no project-held signing key and no public key to fetch: what a verifier pins is the workflow that produced the signature ([cosign-keyless-signing.md](notes/cosign-keyless-signing.md)).

This verifies by tag, the form to use when the reference comes from the release notes; a reference read out of a stamped setup script is verified by digest instead (see [Stamped setup scripts](#stamped-setup-scripts)). To verify, run either command; they differ only in the registry they name:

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

Either works for an image pulled from either registry, because the signature covers the digest and both registries serve the same digest under each tag. Run the one naming a registry your network reaches, and check that the digest it reports is the one you pulled. Both `--certificate-` arguments are required:

- `--certificate-identity-regexp` pins the signer. The certificate's identity is the workflow file's path in this repository plus the ref it ran from, so an anchored pattern refuses a signature produced by a different workflow here, by a branch run of this one, or by a fork. It admits a release tag and the two [prerelease](#prereleases) forms, so a prerelease image verifies with the same command under its own version, such as `docker.io/gumdi/alcove:0.9.0-beta.1`. The pattern, like the workflow's tag filters, also admits a zero counter or one with a leading zero, such as `-rc.0` or `-beta.01`; the version check refuses such a tag before anything is signed, so no signature carries one. It accepts a signature from any release or prerelease, though, so it does not bind a tag to its version: a registry tag moved to an older signed image still verifies. The digest comparison above is what binds the image you pulled to this release.
- `--certificate-oidc-issuer` pins who vouched for that identity to GitHub Actions: verification compares the certificate's issuer for equality and refuses any mismatch.

Omitting either, or loosening the pattern to something unanchored, accepts signatures a release did not produce.

**The release runs this command on itself.** Each published image is verified with these exact arguments, against the digest just signed, before any image is tagged, and again on Docker Hub once the copy is made and signed there, so a release that completes is one whose signatures verified under the command above on both registries. `npm run check:release-signing` holds the pattern published here, the copy the workflow runs, and the workflow's own path and tag trigger to each other on every pull request.

Install Cosign before running this command (see the Cosign documentation for your platform). On a machine or network without internet access, follow [Verifying without internet access](#verifying-without-internet-access). Behind a signature that verifies there is also a public Rekor transparency-log entry, which anyone can inspect independently of this project.

### Build provenance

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
- This is the check an admission policy makes from the registry ([Admitting only the released image](DEPLOYMENT.md#admitting-only-the-released-image)).
- The Docker Hub copy has an attestation of its own, made in place under the same identity, rather than a copy of the one on ghcr.io.
- **Earlier releases.** Releases up to and including v0.9.0-beta.1 have only GitHub's copy, so this command reports no attestation for them. Check those in GitHub's store, below.

Once each release run completes, the [release verification](#the-release-verification) runs this command on each image on both registries, with the exact identity of that release's tag in place of the pattern, followed by the `cosign verify` command on the same digest. A failure there opens an issue and leaves the release published. On v0.9.0-beta.2, the first release to push the attestation to the registries, both commands passed for all three images on both registries.

**In GitHub's attestation store.** Verify by digest:

```sh
docker pull ghcr.io/georgetown-mdi/alcove:X.Y.Z
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/georgetown-mdi/alcove:X.Y.Z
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

It passed on the Docker Hub reference of both Alcove images, the default and the FIPS variant, on v0.9.0-beta.1 and v0.9.0-beta.2, and on the [SFTP relay image](#sftp-relay-image)'s on v0.9.0-beta.2. Running the command on `oci://ghcr.io/georgetown-mdi/alcove@sha256:...` with the same digest checks the same attestation, from any machine that can reach ghcr.io.

Notes on the command:

- To keep a record of the result, add `--format json` and save the output. Without it, the command prints nothing when its output goes to a file or a pipe, and only its exit code, 0 for a pass, gives the result.
- It needs the [GitHub CLI](https://cli.github.com/) (`gh`), not Cosign: it fetches GitHub's copy of the attestation, where `cosign verify-attestation` above reads the registry's.
- `--signer-workflow` is what makes the check specific: `--repo` alone is satisfied by any attestation this repository produced, from any workflow in it. Its value is the release workflow's own path; `npm run check:release-signing` holds the path published here to that workflow on every pull request.
- The attested subject is the multi-platform manifest list, which is what the release publishes and what the digest above resolves to. A per-architecture digest read out of that index is not itself an attested subject.

What the attestation is and is not evidence of, for an agency assessment, is in [COMPLIANCE.md#release-integrity](COMPLIANCE.md#release-integrity).

### SFTP relay image

The SFTP relay's image, which an SFTP server's operator runs in front of that server ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy)), is published at `docker.io/gumdi/alcove-sftp-relay` and `ghcr.io/georgetown-mdi/alcove-sftp-relay`, the same image under the same digest, with its signature on each registry. Its tags follow the default image's: `X.Y.Z`, `X.Y` and `latest`. The release workflow signs it under the same identity and attests it the same way as the Alcove images, so the commands above verify it with only the reference changed.

Read the digest of the image you pulled, and compare it against the value in the release notes:

```sh
docker pull docker.io/gumdi/alcove-sftp-relay:X.Y.Z
docker inspect --format '{{index .RepoDigests 0}}' docker.io/gumdi/alcove-sftp-relay:X.Y.Z
```

or, for an image pulled from ghcr.io:

```sh
docker pull ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/georgetown-mdi/alcove-sftp-relay:X.Y.Z
```

Verify its signature with either command, with both `--certificate-` arguments as above; they differ only in the registry they name:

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

Its attestation's subject is `ghcr.io/georgetown-mdi/alcove-sftp-relay`. The command also finds it on the Docker Hub reference, `oci://docker.io/gumdi/alcove-sftp-relay@sha256:...`, where it passed on v0.9.0-beta.2 ([On a Docker Hub reference](#build-provenance)). The release runs the `cosign verify` command on the digest it just signed, and the [release verification](#the-release-verification) runs `cosign verify-attestation` and `cosign verify` on it on both registries, as for the other images.

### Helm chart

The Helm chart for the command line app on Kubernetes ([Installing with Helm](DEPLOYMENT.md#installing-with-helm)) is published as `alcove-chart` at `ghcr.io/georgetown-mdi/alcove-chart` and `docker.io/gumdi/alcove-chart`, the same package under the same digest, with its signature on each registry. Its one tag is the release's version, `X.Y.Z`. `helm install` does not check the signature, so verify it first, with either command:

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

`helm pull` and `helm install` print the digest of the chart they fetched, as `Digest: sha256:...`; check that it is the digest `cosign verify` reported and the one on the "Helm chart" line of the release notes, which v0.9.0-beta.1, with no chart, does not have. To install exactly that chart, name it by the digest in place of `--version`, as in `helm install alcove oci://ghcr.io/georgetown-mdi/alcove-chart@sha256:...`, which Helm 4.3.3 accepts. The chart has no build provenance attestation. The release runs the `cosign verify` command on the digest it just signed on each registry, and the [release verification](#the-release-verification) checks the signature on both, and that the version tag on each names the digest the release recorded.

### Hosted web application

Each release attaches a manifest of the hosted web application it deploys, `alcove-hosted-web-X.Y.Z.manifest.json`. It is a JSON file that names the release version and the commit built. For each site the release builds it lists every file with its size and SHA-256:

- `site` is the hosted application, `psi.alcoveproject.org`.
- `demo` is the [demo site](DEPLOYMENT.md#the-demo-site), `demo.alcoveproject.org`.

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

Both `--certificate-` arguments are required, for the reasons given under [Container image](#container-image). The release runs this `cosign verify-blob` command on the manifest it just signed, before it deploys; on v0.9.0-beta.1 it passed. The release does not run the `gh attestation verify` command, and it has not yet run against a release's manifest. The comparison below has not been run against the hosted site, and the release does not run it on the deployment it makes.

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

#### The manifest of a `main` deploy

Each push to `main` that deploys production publishes a manifest of that build too, in the same format. It names the commit built. Its version is the one `apps/cli/package.json` held at that commit, which names no release.

- **Who writes it.** `.github/workflows/pages_deploy.yaml` writes it from the artifacts it uploads, built and handed over as a release's are ([step 8](#8-build-and-publish-the-container-image-ci)), signs it with Cosign under its own identity at `refs/heads/main`, and attests its build provenance. It verifies the signature with the command below before it deploys, and again before it publishes.
- **Where it is.** After the deploy, the workflow replaces the assets of the `hosted-web-main-deploy` prerelease with `alcove-hosted-web-<commit>.manifest.json` and its Sigstore bundle, `alcove-hosted-web-<commit>.manifest.json.sigstore.json`. The prerelease holds the latest deploy's manifest alone. Like [the broker core build](#the-broker-core-build), it is never marked latest and is not a release of Alcove.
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

Both `--certificate-` arguments are required, as for a release. `--certificate-identity` names one workflow at one ref, so it takes the exact value rather than a pattern. `--certificate-github-workflow-sha` binds the signature to the run of that commit. `npm run check:release-signing` holds the identity and the `--signer-workflow` published here to that workflow on every pull request. The `cosign` command, with [`--trusted-root`](#verifying-without-internet-access) added, has run once against a `main` deploy's manifest, for commit `ee235166ce40c74b7f1b1342287b24ca47655420`, and passed. The `gh` command has not yet run against one.

Then compare the served site as above, from a checkout of that commit rather than of a tag:

```sh
git checkout "${commit}"
node scripts/hosted-site-manifest.mjs check-served "alcove-hosted-web-${commit}.manifest.json" site=https://psi.alcoveproject.org/
```

The signature and the attestation show that `pages_deploy.yaml` built these files from that commit on `main`. What else the comparison does and does not show is as for a release, above.

### Windows installer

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

It has not yet run against an installer, since no release up to v0.9.0-beta.2 has one.

Without the GitHub CLI, compare the file's SHA-256 with the notes. In PowerShell:

```powershell
Get-FileHash alcove-windows-x64.msi
```

This shows that the file is the one the notes name. Whoever can edit the release can change both, so it does not replace the attestation.

### Verifying without internet access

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

### Source integrity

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

An SBOM in CycloneDX format is attached to each GitHub Release. It covers the npm dependency tree and no other layer. Each image's OS packages are covered by the attribution lists beside `NOTICE`, per [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists), and by the [image vulnerability scan](#image-vulnerability-scan) for advisories against them.

The release workflow's `sbom` job, which can only read the repository, writes `alcove-X.Y.Z.cdx.json` from a clean checkout of the tag, and the `setup-scripts` job attaches it to the draft release ([step 8](#8-build-and-publish-the-container-image-ci)). The job runs this command:

```sh
node scripts/release-sbom.mjs alcove-X.Y.Z.cdx.json
```

The script lists the shipped apps and packages itself, so it needs that list to be the tag's own: run on v0.9.0-beta.1 or v0.9.0-beta.2, which have no `apps/console`, it stops. For v0.9.0-beta.2, a copy of the script with `apps/console` taken out of its `SHIPPED` list writes the file; for v0.9.0-beta.1, the copy takes `packages/sftp-relay` out of that list too.

The v0.9.0-beta.1 file does not list `@alcove/peerjs-broker`, this repository's own package, although the web console's server in both images bundles one module of it, `standaloneUpgradeBounds`. Two things leave it out: `apps/web` declared it under `devDependencies`, which the script deletes, and `packages/sftp-relay`, which declares it under `dependencies`, is not in the `SHIPPED` list that wrote the file. That module imports no npm package. The script does not report an own package it leaves out, only a third-party one or a workspace in its `SHIPPED` list.

The script copies the manifests, the lockfile, and the vendored tarball to a temporary folder, deletes every `devDependencies` block there, installs that copy with `npm ci --omit=dev --ignore-scripts`, and runs `npm sbom --sbom-format cyclonedx --omit=dev -w packages/core -w apps/cli -w apps/web -w apps/console -w packages/sftp-relay` in it. It writes no file, and names the packages, if a third-party package that `npm ls` lists in that install, or a workspace the release ships, is missing from the BOM. It does not change the checkout.

The development dependencies are deleted because `npm sbom` over a full install leaves out a shipped package that one of them also uses. The install is needed because `npm sbom` reads each package's licence from the installed tree. Do not add `--package-lock-only`: the lockfile records a licence only where a package declares a plain `license` string, so `ssh2`, `cpu-features` and `buildcheck`, which declare MIT in the older `licenses` array, would be listed with none. `scripts/release-sbom.test.mjs` runs this command and the job's step on a fixture and compares the two files.

`npm sbom` names the BOM's root component after the folder it runs in, at the root manifest's version, `0.0.0`. `scripts/release-sbom.mjs` sets it to the release: name `alcove` and the version from `apps/cli/package.json` (step 2), with package URL and `bom-ref` both `pkg:github/georgetown-mdi/alcove@vX.Y.Z`. The `bom-ref` is not `alcove@X.Y.Z`, since the CLI package's own component has that one and a `bom-ref` is unique within a BOM. The job fails unless the file is a CycloneDX BOM with that `bom-ref` that lists components.

`npm sbom` lists the apps and the SFTP relay as components but leaves them out of what the root component depends on, so a reader following `dependsOn` from the root would miss them and what only they use. The script adds each shipped workspace the root lacks, and `scripts/release-sbom.test.mjs` checks that the root depends on each app and the relay.

If `npm sbom` refuses on a peer conflict, do not use `@cyclonedx/cyclonedx-npm --ignore-npm-errors` instead: run over this workspace it was measured silently omitting `@openmined/psi.js`, the vendored crypto addon, along with the rest of the workspace packages' trees.

- One BOM covers all three published images. The two Alcove images resolve the same committed lockfile through the same production install, so their npm trees are identical and only their OS packages differ. The SFTP relay image's packages are listed with theirs.
- The `--omit=dev -w packages/core -w apps/cli -w apps/web -w apps/console -w packages/sftp-relay` scoping covers the npm tree of everything a shipped image runs: the CLI role's production tree (`packages/core` and `apps/cli`, which the Dockerfile installs as `npm ci --omit=dev --omit=optional -w packages/core -w apps/cli`, so this scoping is a superset of it by the optional edges) plus the web console's runtime dependencies, which ship bundled into the console server and client builds the image copies (`apps/console/dist/console-server` and `apps/console/dist/console`), and the SFTP relay's, `ws` among them, which ship bundled into the one file its image runs. Development-only packages, which the image does not ship, stay out because the script deletes every `devDependencies` block before it installs. Because those builds are tree-shaken, the `apps/web`, `apps/console`, and `packages/sftp-relay` entries are a superset of what actually ships.
- The SBOM is read from a production tree `npm ci` installs from the committed lockfile, and the image installs from that same lockfile, so every dependency it lists appears at the exact resolved version the image runs. Each component's licence is the one its installed `package.json` declares.
- The Node.js runtime is outside both this BOM and the OS attribution lists: the default image takes it from its `node:26-alpine` base and the FIPS variant from the `nodejs.org` tarball its Dockerfile names, so it arrives as neither an npm nor an OS package. What each image pins it to is in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).
