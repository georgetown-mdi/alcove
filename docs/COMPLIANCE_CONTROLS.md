---
title: "Alcove compliance: security controls"
review_owner: "Alcove maintainers"
last_reviewed: "2027-01-02"
---

# Alcove compliance: security controls

This page is for a security assessor or a procurement officer. It holds the control mapping, the hosted services' authorization status, the supply chain, and the facts for an export review. It is one of the four pages of [Alcove compliance](COMPLIANCE.md), and "this document" means all four. It is not a certification or an attestation of compliance with any framework, and how a law or a standard applies is for your agency and its counsel.

## NIST SP 800-53

The table relates parts of Alcove's design to controls of [NIST SP 800-53 Rev. 5](https://doi.org/10.6028/NIST.SP.800-53r5) (September 2020, with updates as of December 10, 2020), whose control identifiers and titles the rows reproduce. A row says what Alcove does. It does not say that a control is met: that is for the assessment of the system Alcove runs in.

| Control | Title | What Alcove does |
|---------|-------|------------------|
| IA-3 | Device Identification and Authentication | On every recurring exchange and every WebRTC exchange, the mutual key confirmation in the P-256 authenticated key exchange authenticates both parties before any exchange data is sent ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange)). A quick exchange over SFTP or filedrop runs no key exchange, and its authentication is the transport's ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#transport-layer-authentication)). |
| IA-5 | Authenticator Management | The shared secret is a 256-bit credential. It is drawn from the platform's cryptographic random generator when first created, and derived from the key exchange's output and a fresh random value from each party at each rotation, which follows every successful exchange ([SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md)). The command line application stores it in a key file with owner-only permissions ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md)); a recurring exchange in the web application keeps it in browser storage ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges)). |
| IA-5(1) | Authenticator Management: Password-Based Authentication | The shared secret is not a password a person chooses or remembers: it is the 256-bit value the IA-5 row describes, used by the key exchange and never by a password-hashing step. |
| IR-4 | Incident Handling | [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) sets out how a vulnerability reported against the software is handled, from intake to close-out, and a procedure, with no response time, for an incident [on a service the project runs](INCIDENT_RESPONSE.md#incidents-on-a-project-run-service). An incident inside an agency's own deployment is the agency's to detect and respond to; the operator's steps for a leaked shared secret are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#compromise-response). |
| IR-8 | Incident Response Plan | [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) is published with a named review owner and a last-reviewed date, and its reporter-facing timelines are those of [SECURITY.md](../SECURITY.md#response-timeline). It is walked once a year against a simulated report, and each walk is dated in the [exercise record](INCIDENT_RESPONSE.md#exercise-record). The path for an incident on a project-run service has not yet been walked. |
| RA-3 | Risk Assessment | The threat model, adversary capabilities, privacy guarantees, and known limitations are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#threat-model). |
| SA-22 | Unsupported System Components | The supported-version and end-of-life policy is in [SECURITY.md](../SECURITY.md). |
| SC-8 | Transmission Confidentiality and Integrity | An AES-256-GCM wrap over every recurring exchange and every WebRTC exchange, and none over a quick exchange. [What the wrap covers](#sc-8-what-the-wrap-covers) is below. |
| SC-12 | Cryptographic Key Establishment and Management | A P-256 authenticated key exchange, and a shared secret that rotates after every successful exchange. [How keys are established](#sc-12-how-keys-are-established) is below. Key-file permissions, backup, and compromise response are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security). |
| SC-13 | Cryptographic Protection | Outside the private set intersection, the application-layer operations that protect an exchange use algorithms NIST publications specify, HKDF aside, which RFC 5869 specifies. That is not the same as a validated module, and it does not cover the channel beneath: SSH on an SFTP exchange, DTLS on a WebRTC exchange, and the TLS to the WebSocket relay, the SFTP relay, and the coordination server. A quick exchange has only its channel. [Which publication specifies each operation](#sc-13-which-publication-specifies-each-operation) is below. |
| SC-28 | Protection of Information at Rest | Alcove applies access control at rest and no encryption. The key file, the signing key file, the exchange records, and the result CSV written to an output path are written unencrypted, with mode `0600` on Unix and a restricted ACL on Windows ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#key-file-security)), so at-rest confidentiality is the deploying agency's storage or full-disk encryption. An operator's configuration file may also hold an SFTP password or private key ([CREDENTIAL_STORAGE.md](spec/CREDENTIAL_STORAGE.md)). A result written to standard output gets no permission handling. What the web application keeps in browser storage, which has no owner-only mode, is in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#hosted-at-rest-threat-model-for-managed-exchanges). `npm run check:crypto-claims` checks the code side: the only encryption calls in shipped source are the application-layer AEAD and the rotation's key wrap, whose output goes to the partner, the FIPS image's start-up probe, which encrypts in memory, and the browser's SSH key file reader, which encrypts one empty block in memory to decrypt a file. It reads first-party source only, so it does not see encryption a third-party library performs, as the SSH and WebRTC stacks do in transit. |
| AU-12 | Audit Record Generation | Alcove's log output is designed to hold no value from either party's records. At the default level, a log can name the partner as its terms state it, often a person's name and contact details ([PRIVACY.md](../PRIVACY.md#what-alcove-retains-on-your-systems)). A test checks part of the design: a whole exchange run at the most verbose log level writes no value of either party's records to any logger (`packages/exchange/test/logsHoldNoRecordValues.test.ts`). It covers only the paths that run takes. An error path, a transport's own logging, and the applications' own log calls are not checked, and no check can tell a record's value from any other text, so no check asserts that every log line holds none. |
| SI-2 | Flaw Remediation | Coordinated vulnerability disclosure with a target of a fix or advisory within 90 days of confirmation, and CVE assignment where applicable ([SECURITY.md](../SECURITY.md#response-timeline)); patch releases follow [RELEASES.md](RELEASES.md). |
| SI-7 | Software, Firmware, and Information Integrity | Release tags and container images are signed, images and the Windows installer have a build provenance attestation, and the Windows installer has no signature. See [Release integrity](#release-integrity). |

### SC-8: what the wrap covers

On a recurring exchange over SFTP or filedrop, everything that crosses the network after the key exchange, protocol messages and exchange data alike, is wrapped in AES-256-GCM keyed from the key exchange's session key ([CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#application-layer-aead)). These stay outside the wrap, and none contains exchange data or the identifiers used for matching:

- **Each message file's name and framing header:** the format version, frame type, and sequence number.
- **The hello and joining files:** they precede the key exchange and contain the two bilateral mode flags and, in the hello, how often its writer checks the folder.
- **The key-exchange handshake frames:** the ephemeral public keys, the confirmation MACs, and the other fields [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange) lists, among them the initiator's wrapped rotation value. The handshake is authenticated, so tampering with a frame fails the exchange. On filedrop these are plaintext files anyone who can read the folder can read; on SFTP the SSH session protects them.
- **The abort marker** a failing party leaves: a version marker and one token derived from the session key, which an administrator without that key cannot produce.
- **The lock file and the acknowledgment markers:** no payload at all.

Every WebRTC exchange is wrapped the same way, over DTLS on the data channel or TLS to the WebSocket relay, so the coordination server and any relay see ciphertext. Its handshake frames precede the wrap as on the other channels.

A quick exchange has no application-layer encryption at all. It relies on the SSH session for SFTP and, for filedrop, on whatever protects the shared folder.

### SC-12: how keys are established

Session keys come from an ephemeral P-256 ECDH, keyed with the pre-shared secret under the Noise NNpsk0 pattern, followed by a key-confirmation round. The construction is in [KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange), and why this scheme was chosen over the others in SP 800-56A is in [key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md#an-approved-key-agreement-scheme-researched-2026-10-29).

- **The scheme.** The key agreement is built to the "(Cofactor) Ephemeral Unified Model, C(2e, 0s, ECC CDH) Scheme" of [NIST SP 800-56A Rev. 3](https://doi.org/10.6028/NIST.SP.800-56Ar3) (April 2018), section 6.1.2.2. Each party validates the peer's ephemeral public key at import, computes the shared secret `Z` (section 5.7.1.2), and passes `Z` to one [SP 800-56C Rev. 2](https://doi.org/10.6028/NIST.SP.800-56Cr2) two-step HKDF derivation and to nothing else.
- **Key confirmation is outside that scheme.** Section 6.1.2.3 states that "key confirmation is not incorporated for the C(2e, 0s) key-agreement schemes", and section 5.9.2 offers bilateral key confirmation for "any key-agreement scheme in which each party is required to own a static key-establishment key pair that is used in the key-establishment process". Alcove's handshake has no static key pair. Its confirmation round is modelled on section 5.9.2, and no conformance to that section is claimed.
- **No section 5.6.2 assurance is claimed.** Certificate 5438's security policy, section 2.7.4, states: "To comply with the assurances found in Section 5.6.2 of SP 800-56Ar3, the operator must use the module together with an application that implements the TLS protocol." It adds conditions on how the key pairs are generated. Alcove does not implement TLS.
- **The derivation's tested parameters.** The call is within every parameter CAVP certificate A7440 records as tested for the module's `KDA HKDF Sp800-56Cr1` service ([KEY_EXCHANGE.md](spec/KEY_EXCHANGE.md#p-256-authenticated-key-exchange)). That record lists no salting method, so whether the all-zero salt the call uses was among the tested parameters is not established. `Z` is held in a non-extractable key, so no value application code can read contains it, but it crosses the module boundary between the two services (the policy's Table 20).
- **The composition is not validated.** The key schedule is composed in application JavaScript above `crypto.subtle` calls and sits outside any validated module's boundary.
- **Rotation.** [NIST SP 800-57 Part 1 Rev. 5](https://doi.org/10.6028/NIST.SP.800-57pt1r5) (May 2020), section 8.2.3.2, calls replacing a key with one whose value "is dependent on the value of the old key" a key update, and states that "Federal applications shall not use key update". Alcove derives the next shared secret from the key agreement's derived output and a random value from each party, and not from the current secret's value. Each random value is sent under AES-KW with a key derived from the session key ([SHARED_SECRET_ROTATION.md](spec/SHARED_SECRET_ROTATION.md)). No conformance to the re-keying of section 8.2.3.1 is claimed.
- **What the `-fips` image's probe shows of the rotation.** The module performs the AES-KW wrap and unwrap. Which generator the two random values come from is unmeasured ([The AES-KW row](spec/CONTAINER_IMAGES.md#the-aes-kw-row-behind-the-rotations-wrap)).

### SC-13: which publication specifies each operation

| Operation | Publication |
|-----------|-------------|
| P-256 ECDH | [SP 800-56A Rev. 3](https://doi.org/10.6028/NIST.SP.800-56Ar3) section 5.7.1.2, over the curve [SP 800-186](https://doi.org/10.6028/NIST.SP.800-186) (February 2023) section 3.2.1.3 publishes |
| ECDSA over P-256 with SHA-256, for receipt signing keys | [FIPS 186-5](https://doi.org/10.6028/NIST.FIPS.186-5) (February 2023), which refers to SP 800-186 for the curve |
| HKDF | [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869). [SP 800-56C Rev. 2](https://doi.org/10.6028/NIST.SP.800-56Cr2) (August 2020) section 5.1 says that RFC "specifies a version of" its own extraction-then-expansion procedure. SP 800-56C's methods take a shared secret from an SP 800-56A or SP 800-56B scheme (section 2). |
| AES-GCM | [SP 800-38D](https://nvlpubs.nist.gov/nistpubs/Legacy/SP/nistspecialpublication800-38d.pdf) (November 2007). The 96-bit IV is the deterministic construction of section 8.2.1, read against that section in [CHANNEL_SECURITY.md](spec/CHANNEL_SECURITY.md#iv-construction-and-sp-800-38d-conformance). |
| SHA-256 and HMAC-SHA-256 | FIPS 180-4 and FIPS 198-1, as certificate 5438's security policy cites them |

ML-KEM-1024, ML-DSA-87, and AES-KW are in the [inventory](COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory), each with the publication its row names.

- **How each is called.** Each is a `crypto.subtle` call, so a validated module configured beneath the platform is what the call goes to. `npm run check:crypto-claims` checks that for the parties' protocol code: the library packages under `packages/` load no `node:crypto` and no package outside a reasoned list whose one cryptographic entry is the PSI engine. It does not see a primitive written out in JavaScript, or an operation an application makes through a library of its own.
- **What this table does not claim.** That a publication specifies an algorithm does not mean a module certificate approves the operation, or that any module Alcove publishes is validated for the environment it runs in. That question is [FIPS 140](COMPLIANCE_CRYPTOGRAPHY.md#fips-140).
- **The private set intersection is in neither.** No NIST publication specifies its scheme, and no module certificate approves it ([Where an unqualified claim fails](COMPLIANCE_CRYPTOGRAPHY.md#where-an-unqualified-claim-fails)).

## FedRAMP and StateRAMP

Alcove is software. The project holds no FedRAMP or StateRAMP authorization for its hosted sites or for any service it operates, and this document does not decide whether either program applies to an agency's use of them. Whether an exchange uses a service the project operates depends on how it is run:

- **The container over SFTP or a shared folder** uses none ([PRIVACY.md](../PRIVACY.md#container-deployment-cli-and-local-console)).
- **A WebRTC exchange** uses the coordination server its invitation names, whichever deployment each party runs, and normally a STUN server and sometimes a relay. Where neither a party's settings nor the invitation gives a run a STUN server, it uses Google's public one, except that a command-line run asks its own relay when the first relay address it is given uses UDP ([CLI.md](CLI.md#stun-and-what-it-discloses), [WEB_APP.md](WEB_APP.md#connection-settings)). An invitation from an agency's own copy of the web app, or its container, names the coordination server its build or configuration names ([DEPLOYMENT.md](DEPLOYMENT.md#coordination-server)).
- **The project's hosted sites,** `psi.alcoveproject.org`, `staging.alcoveproject.org`, and `demo.alcoveproject.org`, are delivered by Cloudflare Pages. Unless the invitation names another, they use the project's coordination server, on AWS in `us-west-2`. An exchange that uses the project's relay also uses its TURN relay, its WebSocket relay, and the relays' registrar, on the same host.

What each project service receives, stores, and keeps is in [SERVICE_FACT_SHEET.md](SERVICE_FACT_SHEET.md); when each is used, and what it can observe, is in [PRIVACY.md](../PRIVACY.md#hosted-web-application).

To keep a service out of an exchange:

- **The project's coordination server.** The invitation must name your own: create it on a hosted site with your coordination server in its [Connection settings](WEB_APP.md#connection-settings), on your own copy of the web app, or from your container's configuration. Only the inviting party's choice decides it.
- **The project's relay.** Both parties leave it out under Allowed relays ([EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionallowed_relays)). In a browser that also leaves out the relay's STUN server. A container's `allowed_relays` does not, so there name your own `stun` as well ([EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md#connectionstun)).
- **Google's STUN server.** The inviting party names its own STUN server, in the Connection settings or in `stun`, and the accepting party uses it in place of Google's. A copy of the web app built before 2026-10-25 adds Google's beside it.

## Supply chain

### Section 889

This document makes no determination under Section 889 of the John S. McCain National Defense Authorization Act for Fiscal Year 2019, and has not been checked against its text. To check a published image for a given vendor's software, read two lists, one per layer:

- **The npm dependency tree:** the CycloneDX Software Bill of Materials (SBOM) attached to each release.
- **The OS packages:** the attribution lists beside [NOTICE](../NOTICE), one for each of the default image, the FIPS variant, and the SFTP relay image (`NOTICE-os-packages-sftp-relay.tsv`). Each has one row per package the image's own package manager records, generated from the built image (`scripts/generate-os-package-attribution.mjs`). CI compares the amd64 image's package set and license strings against the committed list, and reports a changed version without failing ([CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md#the-os-layer-attribution-lists)).

**Neither covers the Node.js runtime.** Each image installs it as an upstream binary distribution rather than as an npm or OS package, so what identifies it is the version and digest each image pins, recorded in [CONTAINER_IMAGES.md](spec/CONTAINER_IMAGES.md).

### Software Bill of Materials

The release workflow generates the SBOM and attaches it to every GitHub Release. It covers the npm dependency tree and no OS package; its scope is in [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#software-bill-of-materials-sbom).

### Dependency origins and licenses

- **Vendored and redistributed components,** and their upstreams, are in [NOTICE](../NOTICE).
- **npm packages:** the SBOM lists the license each installed package declares.
- **OS packages:** the attribution lists record the license string each package's manager declares. They are not an audit of the package's contents.
- **License policy.** The [dependency policy](../CONTRIBUTING.md#dependency-policy) covers the npm tree only. The images' OS layers include packages whose declared licenses carry GPL-3.0 or LGPL-3.0 terms, as their base distributions ship them.

### Release integrity

- **Container images** are signed with Cosign keylessly through Sigstore, against the release workflow's OIDC identity rather than a project-held key. Every signature is recorded in Rekor's public transparency log.
- **Each released image has a SLSA build provenance attestation** over the same manifest-list digest, signed through Sigstore against the same identity. It states the source repository, the commit, and the workflow that built the image. The signature and the attestation are in each registry beside the image, where an admission policy can check them ([Admitting only the released image](RUNNING_THE_CONTAINER.md#admitting-only-the-released-image)). Releases up to and including v0.9.0-beta.1 have the attestation in GitHub's store only.
- **Release tags** are signed with a maintainer's SSH key. The release workflow verifies the tag against the `allowed_signers` file on `main` before anything publishes, and a verifier checks it the same way ([VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#source-integrity)).
- **Each release signs a manifest of the hosted web application's files** and attests its provenance. It lists every file of the hosted application and the demo site with its SHA-256, so a party can compare what the site serves with what the release built. It does not show what any other browser received.
- **The Windows installer has a build provenance attestation and no signature,** neither Cosign nor Authenticode, so Windows warns when it is installed. A release has the installer only when its test passed; v0.9.0-beta.3 is the first with it ([VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md#windows-installer)).
- **The check.** `npm run check:release-signing` checks that the release workflow signs and attests each image before tagging it. It does not read the installer's attestation step.
- **Limits.** The build, the signature, and the attestation are all produced by a workflow in the same repository as the source, not by an isolated trusted builder, so they are trustworthy to the extent that repository's Actions configuration is. Alcove makes no claim to a specific SLSA build level.

Verification procedures are in [Verifying a release](VERIFYING_A_RELEASE.md), [Build provenance](VERIFYING_A_RELEASE.md#build-provenance), and [Hosted web application](VERIFYING_A_RELEASE.md#hosted-web-application).

## Export control (EAR)

- Alcove's source code is publicly available.
- Every primitive in the [algorithm inventory](COMPLIANCE_CRYPTOGRAPHY.md#cryptographic-algorithm-inventory) is adopted by a standards body or published, and so is the protocol Alcove composes from them, in its public [specification](spec/README.md).
- The container images and the hosted web application are built from that source.
- The vendored PSI engine ships compiled code only. Its source is this repository's `engine/` directory. For the engine builds in `v0.9.0-beta.1` and `v0.9.0-beta.2`, it is the public [georgetown-mdi/OpenMinedPSI](https://github.com/georgetown-mdi/OpenMinedPSI) fork. The fork must stay public, or the source of those two releases is not.

This document states no export classification of Alcove and does not decide whether an export notification is needed. No counsel has reviewed the question, and this document has not been checked against the regulation. A review would start from [15 CFR 734.3](https://www.ecfr.gov/current/title-15/section-734.3), [742.15(b)](https://www.ecfr.gov/current/title-15/section-742.15), and [772.1](https://www.ecfr.gov/current/title-15/section-772.1).

## See also

- [INCIDENT_RESPONSE.md](INCIDENT_RESPONSE.md) - the responder-side runbook, and the dated exercise record
- [RELEASES.md](RELEASES.md) - release artifacts, signing, and SBOM
- [VERIFYING_A_RELEASE.md](VERIFYING_A_RELEASE.md) - checking a release's signatures and provenance, and what the SBOM covers
