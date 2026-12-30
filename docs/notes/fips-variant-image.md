---
title: "The FIPS Variant Container Image"
---

# The FIPS variant container image: a second artifact, a vendor's validated module, and a host the operator provides

*Status: decided, built, and published. This note records the choice to ship a separate
`Dockerfile.fips` image on Amazon Linux 2023 holding the CMVP-validated OpenSSL
FIPS provider AWS publishes for that distribution, the alternatives weighed
against it and rejected, what the arrangement does and does not support a claim
of, and what stops working inside it. The measurements underneath it are in
[fips-provider-surface.md](fips-provider-surface.md); the algorithm decisions the
claim waits on are in
[key-establishment-fips-boundary.md](key-establishment-fips-boundary.md) and
[receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md); the pins,
the inventory and the checks are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md). See
[docs/notes/README.md](README.md).*

Read the ceiling first, because it bounds every sentence below. **The PSI
masking runs in BoringSSL inside the vendored `@openmined/psi.js` WebAssembly
module, and an OpenSSL provider cannot cover a different cryptographic library
in principle.** That is not a gap this image closes, or a later image could
close; it is a permanent property of the design, and it belongs in the first
paragraph of any claim made about this artifact rather than in a footnote to it.
Receipt signing runs ECDSA over P-256 through `crypto.subtle`, so it is on the
same dispatch path as the AEAD, but no probe leg covers it and the image
therefore supports no measured claim about it. Key establishment runs P-256 ECDH
through that same path and the probe does measure it, so what the image is
measured to put inside a validated module is key establishment plus the AEAD and
the key-schedule primitives: P-256 ECDH, AES-256-GCM, SHA-256, HMAC-SHA-256 and
HKDF.

## The decision

- **A separate variant image, not the only published image.** `Dockerfile.fips`
  builds it; the default image stays on `node:26-alpine`, and musl stays with
  it.
- **Amazon Linux 2023 in both stages.** `@openmined/psi.js` ships separate musl
  and glibc prebuilds, so building on one libc and running on the other is not
  safe; the builder and the runtime therefore share the same base.
- **CMVP certificate 5438**: module `3.2.2-799901ad7ab41d45`, packages
  `openssl-fips-provider-certified` and `-certified-so` at `3.2.2-1.amzn2023`,
  installed with `dnf swap` against a pinned release snapshot.
- **The operator provides a FIPS-mode host.** The image does not enable FIPS
  mode, cannot, and does not refuse to run when the host lacks it. On every run
  it probes whether its own crypto is being served by the validated module and
  reports the host's FIPS-mode state, and warns on either when the answer is not
  what a claim needs.
- **No alcove-level FIPS flag.** The FIPS-mode decision belongs to the host and
  its system-wide crypto policy.
- **Published as a second tag of the same repository**, `-fips` appended to each
  of the default image's three, from the same release workflow and signed under
  the same Sigstore identity. The claim that goes with it is written once, in
  [COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md#fips-140); the pull-and-verify mechanics are
  in [RELEASES.md](../RELEASES.md#which-image-has-which-posture).
- **Unprivileged, as the default image is.** Both drop to `node` at uid 1000 and
  gid 1000, and both strip every setuid and setgid bit their OS closure holds.
  Amazon Linux 2023 has no `node` account, the Node runtime here coming from a
  tarball rather than a package, so the variant creates one at the same uid and
  gid an operator is told to chown a bind mount to.
- **The base's bump is a procedure, not a mechanical digest change**,
  where the default image's is one: its digest, its release snapshot and the
  certified provider's NVR pins have to name one Amazon Linux release together,
  and a move obliges re-measurement -- neither of which a mechanical bump can
  handle
  ([below](#why-a-dependabot-bump-of-the-base-is-not-merged-as-filed)).

## What was rejected, and why

**Certificate 5021, the module `3.0.8-d694bfa693b76001`, which the pinned
snapshot still serves under the same `-certified` package name.** Three things
it states are stronger than 5438's: six tested operational environments in its
Table 3 against 5438's four, the extra platform being AWS Snowball, which 5438
only vendor-affirms in its Table 4 -- both certificates test the same two EC2
platforms, each with the processor's acceleration on and off; a section 2.10
that states the HKDF SP 800-56C attribution in prose rather than leaving the row
name to carry it; and a Caveat that stops at the SSP sentence, where 5438's adds
section 11.1's install-and-FIPS-mode-verification requirement as a
certificate-level condition the image cannot satisfy for itself, since it often
cannot even read the host's FIPS mode. 5438's Caveat is read verbatim from
its certificate page
([CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-caveat)); 5021's, like its tables here, is read at the 3.0.8 pin,
and its side of that comparison is not read at 3.2.2. It is Active until 2030-05-25, so nothing forced the
move.

The move was taken anyway (owner, 2026-09-10), for runway: 5438's sunset is
2031-07-26. It costs no coverage of the platforms the image runs on, both
architectures `Dockerfile.fips` builds for being tested on 5438's Table 3 at
both acceleration settings, as they are on 5021's. Every algorithm the scoped
claim names is on 5438's approved table with no category moved, so what the move
costs is in the environment and caveat text rather than in an algorithm gap, and
it is stated where an assessor reads it
([COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md#fips-140)). The packaging objection that
once stood against this certificate does not survive the `-certified` package:
re-measured against it the vulnerability delta is zero on every scan setting and
both architectures, and the module is incrementally patchable exactly as 5021's
was -- `openssl-libs` floats, `dnf update` moves real packages, and the
certified module stays put (measured 2026-09-09,
`scratch/fips-5438-remeasure/`). A build at the pin
([reading](../spec/CONTAINER_IMAGES.md#the-fips-images-measured-reading)) reads back an `openssl` library at 3.5.8 beside the
active certified module. The pinned NVR is the higher of the two the
snapshot serves under that package name; the build runs no update in any case,
and its read-back assertion fails on any module its pins do not name.

**Replacing the default image rather than adding a variant.** No certificate
reaches musl or Alpine, so the default image cannot support this claim -- but
the variant does not come free either. By default **SFTP does not work in it at
all** (below), so every SFTP configuration in the field would need a new key and
any Ed25519 host-key pin would need replacing; and the image is roughly 1.1x
the size on `x86_64` and 1.4x on `aarch64`, with a userland holding GPL-3.0
terms Alpine's does not. That is an
operator-burden argument for a second artifact, not an impossibility argument
against one image, and it is how the field resolves the same question: vendors
who ship the crypto inside their artifact ship a variant (Chainguard, HashiCorp
Vault, GitLab, AWS Bottlerocket), while vendors who consume the platform's
crypto ship one artifact and a switch (Splunk, MongoDB, Elastic, AL2023 itself).

**An application-level FIPS switch.** Red Hat names Node's own `--enable-fips`
as its worked example: it "is ignored if the system runs in FIPS mode", and "if
you use the `--enable-fips` option on a system not running in FIPS mode, you do
not meet the FIPS-140 compliance requirements". Redundant on a FIPS host and
non-compliant off one. There is no Alcove equivalent and there should not be.
`crypto.setFips(true)` is worse than useless as a signal: measured, it succeeds
and `getFips()` returns 1 with no FIPS provider present anywhere.

**Refusing to run when the host is not in FIPS mode.** The check is available --
`/proc/sys/crypto/fips_enabled`, which a container reads through from the host
kernel, measured as 1 inside an unmodified `amazonlinux:2023` container on a
FIPS-mode AL2023 host under plain `docker run` with no flags. Refusing on
anything else would strand every developer machine: Docker Desktop's LinuxKit
kernel does not have the sysctl at all, so the file is absent rather than 0. It
would also be the wrong posture. The operator is the one who knows what their
deployment has to satisfy, and warn-and-guide is what this project does with an
operator's own choices.

**Copying `fips.so` into the image by hand.** Red Hat states the rule for how a
cryptographic library may get into an image: "Use package managers for
installing and updating cryptographic libraries. Otherwise, you break FIPS
compliance." Installing the vendor's signed RPM with `dnf` is precisely that;
lifting the shared object out of a package is what it forbids.

## What may and may not be said about it

The authority is entry P-17 of the
[CMVP FAQ](https://csrc.nist.gov/Projects/cryptographic-module-validation-program/faqs),
retrieved 2026-08-10 -- a web page, with no PDF edition to cite a page of. Its
answer is quoted whole, closing note included, because the second paragraph is
the part usually dropped and the third points at where the requirement itself
lives:

> A cryptographic module that has already been issued a FIPS 140-2 or FIPS 140-3
> validation certificate may be incorporated or embedded into another product.
> The new product may reference the FIPS 140-2 or FIPS 140-3 validated
> cryptographic module so long as the new product does not alter the original
> validated cryptographic module. A product which uses an embedded validated
> cryptographic module cannot claim itself to be validated; only that it
> utilizes an embedded validated cryptographic module. In such case, vendors may
> use the phrase "FIPS 140-[2 or 3] Inside" (see Use of FIPS 140-3 or FIPS 140-2
> Logo and Phrases webpage).
>
> There is no assurance that a product is correctly utilizing an embedded
> validated cryptographic module -- this is outside the scope of the FIPS 140-2
> or FIPS 140-3 validation.
>
> Note, this FAQ is related to but different from guidance specified in: IG 1.A
> Binding and Embedding Cryptographic Modules.

So the image **may** say that it embeds and uses a validated cryptographic
module, and may use "FIPS 140-3 Inside". It **may not** call itself validated.
The FAQ is guidance on what may be said; what an embedding has to satisfy is
IG 1.A, which the closing note points at and which this section does not stand
in for.

P-18 additionally permits a vendor to call its product FIPS 140-3 "compliant",
and gives the word a meaning: that the vendor believes its implementation meets
the FIPS 140-3 requirements, the product not having gone through CMVP
validation. **This project does not use that word.** GitLab, the most careful
documentation found in the field, bans it internally on the grounds that "FIPS
compliant" and "FIPS compliance" "are not official terms defined by NIST or
CMVP and therefore should not be used because it leaves room for ambiguity or
subjective interpretations" -- a position P-18's own definition of the quoted
form softens, though not the ambiguity argument behind it. Adopting the stricter
of the two rules costs nothing and keeps the wording safe under both. The
construction with both authority and precedent is Red Hat's: name what the
artifact does, condition it on the deployment, and attach the sanctioned short
form if a short form is wanted.

**Certificate 5438 is a FIPS 140-3 validation**, which is the project's target
standard ([fips-provider-surface.md](fips-provider-surface.md)), so wording that
names the revision may name 140-3. Read off the certificate's own security
policy: "Amazon Linux 2023 OpenSSL FIPS Provider -- FIPS 140-3 Non-Proprietary
Security Policy", document version 1.6 of 2026-07-20, prepared by atsec for
Amazon Web Services, validating module version `3.2.2-799901ad7ab41d45` -- the
version this image pins -- at overall Security Level 1 against
FIPS 140-3. The document names 140-3 throughout and 140-2 nowhere. The
certificate is Active with a 2031-07-26 sunset.

That reading rests on two sources. The CMVP certificate page for 5438 agrees
with the policy on every field it renders: `Standard: FIPS 140-3`,
`Overall Level 1`, `Status: Active`, `Sunset Date: 7/26/2031`, vendor Amazon Web
Services, Inc., and an initial validation on 7/27/2026 by atsec. The status and
the sunset date are the two the page alone holds -- the policy PDF states
neither -- so the sentence above naming them is the certificate page's, not the
policy's.

The limit is narrower than the reading. The page renders no module-version
field, no tested-configuration section and no approved-algorithm section, so
the module version string, the operational environments and the algorithm
tables are corroborated by nothing beyond the policy. Those are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#what-certificate-5438-attests),
single-sourced and marked as such.

## The three tiers a claim has to distinguish

A FIPS claim turns on the operational environment, and the operational
environment is the host plus the runtime plus the image together, not the image
alone. Collapsing the three cases below into one sentence is how this gets
written wrongly.

**On an Amazon Linux 2023 host in FIPS mode.** This is the arrangement AWS
itself documents, on a page about containers specifically: FIPS mode "will be
automatically enabled in an AL2023 container if the AL2023 host is in FIPS mode
and `/proc/sys/crypto/fips_enabled` is accessible from within the container".
Read that condition precisely -- AWS makes visibility a condition rather than
promising it, and a container that masks or overmounts `/proc/sys` inherits
nothing. Note also what AWS declines to say: the page opens with "It does not
cover the certification status of AL2023 cryptographic modules", and the
container procedure it publishes is not the Crypto Officer procedure in the
module's own security policy, which requires a `fips-mode-setup --check` that
does not work in a container at all. AWS separated the operational question from
the certification question and answered only the first.

**On another Linux host in FIPS mode.** What runs is an unmodified, self-testing
validated module in an operational environment that appears on no certificate,
tested or vendor-affirmed. The strongest published argument against this
approach is aimed exactly here, and nothing found beats it: FIPS compliance
"depends on the full OS environment, not just installing a cryptographic
library", and an AL2023 userland on a foreign kernel is an environment no
certificate names. Two things soften it without answering it. A container *can*
be a tested operational environment -- CMVP certificate 5247 lists an "Alpine
Linux 3.20 image" under "Podman 4 on Red Hat Enterprise Linux 9" in its tested
table, with the runtime and its host modelled the way a hypervisor is -- and
some vendors affirm operational environments generically enough ("Linux 3.10+ on
x86-64") for a container userland to satisfy them. Neither is true of this
module today.

**On a host not in FIPS mode.** No claim at all. The module still loads,
self-tests and serves -- that is measured, and it is why the image is usable on
a developer machine -- but the module's own operating conditions are unmet, and
`--enable-fips`-style reasoning does not repair that. The entrypoint says so on
every run.

Underneath all three sits P-17's own caveat: correct *use* of an embedded
validated module is nobody's certified business but this project's.

## What does not work in the FIPS image

Publishing this list is normal practice rather than an admission; Red Hat,
GitLab, Elastic, Splunk, HashiCorp and Chainguard all publish one. Every entry
rests on a measurement in the image rather than on reasoning about one. Where
what an operator sees also depends on Alcove's own handling of a measured
absence, the entry separates the two.

- **SFTP against a server that offers only `curve25519` key exchange.**
  Permanent, with no client-side fix. The measured part is the primitive: the
  certified module has no X25519, so `crypto.generateKeyPairSync('x25519')`
  throws `ERR_OSSL_EVP_UNSUPPORTED` in this image
  ([reading](../spec/CONTAINER_IMAGES.md#the-fips-images-measured-reading)).
  What that produces at the handshake is Alcove's own behaviour rather than a
  second measurement taken here -- it withholds from its offer every key
  exchange built on a primitive the running process cannot perform, so a server
  with nothing else to offer is refused cleanly at negotiation, with an error
  naming the missing primitive and pointing at the server's administrator or at
  a different host, instead of winning the negotiation and then dying
  mid-handshake on a raw OpenSSL string
  ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#key-exchange-algorithms-and-the-hosts-crypto-provider)).
  Where the server does offer an alternative the fix is configuration Alcove
  already accepts, and a full authenticated exchange over SFTP completes with
  it:

      connection:
        provider_options:
          algorithms:
            kex:
              - ecdh-sha2-nistp256

  `diffie-hellman-group14-sha256` works as well. A server offering neither is
  unreachable from this image.
- **Ed25519 SSH host keys.** `ssh2` *does* capability-probe for host-key
  formats, so under the fips-only provider it drops `ssh-ed25519` from the list
  it will accept. A server whose only host key is an Ed25519 one is unreachable,
  and an existing `host_key_fingerprint` pinned to an Ed25519 key has to be
  re-pinned to another format; the measured run pinned the server's ECDSA
  fingerprint.
- **SFTP against a server that accepts only the `chacha20-poly1305@openssh.com`
  cipher.** The measured part is the offer: the default client `SSH_MSG_KEXINIT`
  from inside this image contains no such cipher, where an ordinary runtime's
  does
  ([FIPS_SFTP_PROFILE.md](../FIPS_SFTP_PROFILE.md#the-default-offer-measured-inside-the-image)).
  A server with nothing else to accept therefore shares no cipher with that
  offer, and the run ends at negotiation before authentication. The omission is
  the runtime's rather than Alcove's or an operator's -- `ssh2`
  capability-probes the cipher list it offers, and Alcove sets
  `algorithms.cipher` nowhere
  ([SFTP_STACK.md](../spec/SFTP_STACK.md#key-exchange-ciphers-and-delete-of-a-missing-path))
  -- and whether an operator naming that cipher would put it back in the offer
  is unmeasured. A FIPS deployment would not name it: it is not an approved
  algorithm.
- **MD5.** Never an approved algorithm, refused by the provider, and used
  outside security contexts often enough elsewhere that its absence belongs on
  this list. `crypto.createHash("md5")` throws `ERR_OSSL_EVP_UNSUPPORTED`.
- **X25519 and Ed25519 through `node:crypto` or `crypto.subtle`.** The certified
  Amazon Linux module has neither. Read in the shipped image
  ([reading](../spec/CONTAINER_IMAGES.md#the-fips-images-measured-reading)), `openssl list`
  reports both ABSENT from the fips provider while it is `status: active` and
  the default-configuration control lists both, so the absence is the
  provider's rather than the listing's. Under the image's own fips-only
  configuration, keypair generation for both throws
  `ERR_OSSL_EVP_UNSUPPORTED` and the start-up engagement probe's X25519
  `deriveBits` fails, while P-256 key generation and ECDH succeed. No Alcove
  path needs either primitive: key establishment agrees over P-256 ECDH and
  receipt signing signs with ECDSA over P-256, both through `crypto.subtle`.
- **Package operations inside the running image.** `dnf` dies under the shipped
  fips-only configuration on `unsupported hash type blake2s(in FIPS mode)`,
  because its Python hashes with blake2s. Unset `OPENSSL_CONF` for any in-image
  package operation. The build orders every `dnf` transaction before the
  configuration is in force for this reason, and
  `scripts/dockerfile-freeze.test.mjs` holds that ordering as a check.
- **The PSI masking itself, permanently.** BoringSSL inside a vendored
  WebAssembly module is outside any OpenSSL provider in principle. See the top
  of this note.

## How the certificate claim is kept accurate

Many NVRs share the `openssl-fips-provider-latest` package name with different
modules, and exactly one of them is the build certificate 5438 names
([the list](../spec/CONTAINER_IMAGES.md#the-fips-variant-images-pins)). A
package name proves nothing, so the image asserts rather than assumes, and the
assertions fail the build:

- The package that owns the installed `/usr/lib64/ossl-modules/fips.so` is the
  pinned `-certified-so` package at the pinned version, asked of the module file
  rather than of the package database.
- The provider the loader actually activates reports the pinned module name, the
  certificate's module version string and `status: active`. Reaching `active` runs the module's own
  integrity self-test, which is causally controlled: flipping one byte of
  `fips.so` makes the load fail with `SELF_TEST_post: module integrity failure`,
  and restoring the file makes it load again.

Two more properties are held as checks rather than prose, both in
`scripts/dockerfile-freeze.test.mjs`: that the OpenSSL configuration activates
the FIPS and base providers and *not* the default provider, with `fips=yes` as
the default property -- leaving `default` activated is what silently turns the
arrangement into a fallback -- and that the configuration names its init section
under **both** `openssl_conf` and `nodejs_conf`. That last one is the single most
likely way to answer the engagement question wrongly: Node's bundled OpenSSL
applies `nodejs_conf` and silently ignores a configuration written under
`openssl_conf`, the Amazon Linux `openssl` CLI is the opposite, and a file
naming one of them configures one consumer while the other runs exactly as
though no configuration existed.

The per-run report is the same question asked of the running container, and it
is asked of the right consumer. The image ships the engagement probe and its
entrypoint runs it before dispatching: a Node process under the image's own
configuration, making Alcove's five call shapes and the rotation's value draw
and AES-KW wrap, requiring every one of them to complete, and requiring
`fips.so` mapped into that process beside an MD5 digest and a below-minimum RSA
keygen, both refused by OpenSSL. The preamble reads the probe's exit status and nothing else, and parses no
text at all. That is by design rather than incidental. Reading `openssl list
-providers` back with awk is the obvious way to write this line and it is wrong
twice over: `openssl` on this base is the Amazon Linux CLI, a **different
libcrypto** from the one inside the `node` binary that runs Alcove, so it
answers for a consumer Alcove does not use; and a listing parsed for an
assurance line has no comparison behind it, so every shape the parse reads
wrongly becomes a false assurance rather than a failure. Which module is serving
is not read back either: the entrypoint names the module from
`/etc/alcove/fips-module.env`, which the build writes from the module the loader
activates and compares with the pinned name and version. So no file that ships
in either image, or runs inside one, parses `openssl list` at all; the build
assertion is the one place that does, where the system OpenSSL is the right
consumer because what is being verified is the package just installed, and where
the exact comparison against the pin makes a misread shape fail the build. The
harness in `support/fips-probe/list-algorithms.sh` parses that command too, and
ships nowhere.

CI covers the rest, because a static parser cannot observe a process.
`image_smoke.yaml` builds the variant and then asserts that the provider is
**engaged** rather than merely present -- `crypto.getFips()` returning 1 proves
nothing, since it returns 1 with no module loaded at all. Three legs. The first
runs the probe copy *inside* the built image, the same file the entrypoint runs,
which is what puts its per-leg JSON transcript in the run log. The second is
`webcrypto-probe.mjs` from `support/fips-probe/`, mounted rather than shipped,
which adds the causal controls: breaking the provider and re-running the same
call. The third runs a full two-party exchange between two containers of the
image over a shared volume. A certificate-signed exchange, which has the key
exchange and the application AEAD a quick exchange lacks, runs in both images.

The probe's product legs are what a "dispatches into the validated module"
claim may name, and no more: AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256, SHA-256
and P-256 ECDH, each at the parameter shape `packages/session/src` passes. Naming a
primitive in such a claim means adding its leg first. The rotation's value draw
and AES-KW wrap are legs too, and gate the verdict as the five do, but the
claim does not name them; what they measure is in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-aes-kw-row-behind-the-rotations-wrap).
That all seven are calls the committed probe actually makes and completes, and
that a failure of either rotation leg fails the run, is driven in
`scripts/docker-entrypoint-fips.test.mjs`, so a leg silently dropped or
misparameterised reddens there; that the claim in
[COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md#fips-140) names those five and no others is
held by review.

The ECDH leg is the whole handshake chain rather than the agreement alone: an
ephemeral keygen, a raw export of the share that goes on the wire, a raw import
of the peer's, and then `deriveBits`. `kex.ts` pins the 65-byte SEC 1 Ver. 2.0
uncompressed encoding and folds the wire bytes into the transcript, so a
provider that agreed a key while exporting or admitting a different encoding of
the same point would break the handshake as completely as one that refused the
curve.

### Two conditions the certificate attaches to those five

All five call shapes are on certificate 5438's approved-algorithm table, at the
parameters Alcove uses; the rows and the CAVP certificate ids are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#what-certificate-5438-attests).
Table membership is not the whole answer for two of them, because the policy
states a condition on each somewhere other than that table. No measurement
determines either: each is read off the policy's own text against what the code
does, and each has a recorded posture below. They are recorded because a claim
written from Table 6 alone would not include them.

**AES-GCM with an externally supplied IV is a non-approved service, and the
application AEAD requests that service.** Table 8 (Non-Approved, Not Allowed
Algorithms) lists `AES GCM (external IV)` for authenticated encryption, and
section 2.7.1 (p. 19) says how the module tells the two services apart: it
"provides a non-approved AES GCM encryption service which accepts arbitrary
external IVs from the operator", requested "by invoking the
`EVP_EncryptInit_ex2` API function with a non-NULL iv value", and "the API will
set a non-approved service indicator". WebCrypto exposes no internal-IV mode --
`AesGcmParams.iv` is a required member -- so every `crypto.subtle` AES-GCM call
supplies an IV by construction, on any platform. Alcove's is a deterministic
12-byte value holding the sender's sequence number, built in application code
in `packages/session/src/encryptedMessageConnection.ts` and included in
the envelope so the receiver reconstructs the same bytes
([CHANNEL_SECURITY.md](../spec/CHANNEL_SECURITY.md#application-layer-aead)).
There is no shape of the call under which the IV originates anywhere else.

So the policy's own text decides it, with no measurement outstanding: the AEAD
is not an approved service under this certificate, whatever its algorithm row
says. The approved routes the policy names are the internal-IV service
(Scenario 2 of FIPS 140-3 IG C.H) and the TLS 1.2 and TLS 1.3 scenarios, and
Alcove is on none of them as written. What the conclusion bounds is the wording
rather than the dispatch: the operation still runs inside the validated module's
code, which is what the probe's AES-GCM leg measures and what a claim may name,
so "the module performs the AEAD" and "the AEAD is an approved service" are two
sentences with different answers and only the first is available. No
approved-service indicator is read anywhere in this repository, and no claim
here rests on one.

**The SP 800-56Ar3 assurances are conditioned on a TLS application.** Section
2.7.4 (p. 20) opens: "To comply with the assurances found in Section 5.6.2 of SP
800-56Ar3, the operator must use the module together with an application that
implements the TLS protocol." Alcove is not one -- its P-256 ECDH runs inside a
Noise NNpsk0 handshake over Alcove's own transport. The section's two remaining
sentences are the ones Alcove meets: the ephemeral key pairs are generated
through `crypto.subtle` into the same module rather than imported from outside
it, which is the probe's ECDH leg as much as the handshake's, and the peer
public key is validated inside the module either way. So the
`KAS-ECC-SSC Sp800-56Ar3` security function is available to name; the section
5.6.2 assurances are not, on this certificate's own terms. Whether
that sentence bounds the algorithm's approved status or only the assurance claim
under IG D.F is a policy reading this note cannot decide, and the posture taken
is the narrow one rather than a deferral of the question: name the security
function, claim none of the section 5.6.2 assurances, and write no sentence
whose truth turns on which way that reading falls. That is why the claim
language in
[key-establishment-fips-boundary.md](key-establishment-fips-boundary.md) names
the security function and stops there. Certificate 4985 states no equivalent, so
the condition belongs to the certificate this image pairs with rather than to
the algorithm.

**HKDF carries no use-context condition on this certificate, and the silence
settles less than it sounds like.** Section 2.10 (p. 22) says only that key
establishment methods are specified in the Security Function Implementations
table, and states no restriction on the module's `KDA OneStep`, `KDA TwoStep` or
HKDF; what bounds that row instead is Table 8, which lists HKDF among the
key-derivation algorithms non-approved below a 112-bit key, a threshold this
key schedule's 256-bit key-derivation key is far above. So a third condition a
claim would otherwise have to meet is not stated here. What the silence does not
do is attest the composition: whether every derivation in the Noise schedule --
which also mixes the pre-shared secret -- belongs to the SP 800-56Ar3 scheme its
head is built on is the question
[key-establishment-fips-boundary.md](key-establishment-fips-boundary.md) records
as unattested, and a policy stating nothing about the context answers that no
more than one restricting it would.

The posture follows the composition rather than the algorithm row.
`KDA HKDF Sp800-56Cr1` is named for the extract-then-expand the module performs
on a shared secret it computed itself, and the schedule above that shared secret
is disclosed as an application composition of approved operations rather than as
an approved derivation. That is the bound the may-say sentence in
[key-establishment-fips-boundary.md](key-establishment-fips-boundary.md) is
already written to.

#### Why no probe reads the AES-GCM indicator

A probe leg could make the product-shaped external-IV call inside the image and
read the provider's approved-service indicator back. None is built, and the
absence is a decision rather than a gap. The certificate's security policy is
the governing document, it answers the question in its own text, and a leg that
agreed with it would corroborate a conclusion rather than determine one. A leg
earns its cost when there is a positive approved-service claim to verify -- a
design that reached an approved AES-GCM route would need one, because the claim
would then rest on the module's behaviour instead of on the policy's text.

Generating the IV inside the module is the only route the policy offers to that
approved service, and it was assessed and rejected. Any one of these is
sufficient on its own:

- **No call surface reaches it.** Neither WebCrypto nor `node:crypto` exposes an
  internal-IV AES-GCM mode, so requesting one means native code in the
  production encrypt path.
- **It would cover the send path of one deployment.** Decryption takes the IV
  off the wire whatever produced it, so only encryption could reach an
  internal-IV service -- and only in the containerized CLI, since the browser
  runs the same code with no module beneath it at all.
- **The IV is critical in the protocol.** The sequence number it holds is
  the channel's replay and reorder guard, so taking a module-generated IV
  instead is a breaking wire-format change rather than a parameter swap
  ([CHANNEL_SECURITY.md](../spec/CHANNEL_SECURITY.md#inbound-integrity-replay-and-ordering-checks)).
- **The deterministic construction is the security-preferred one.** SP 800-38D
  section 8.2.1 specifies it, and TLS 1.3 derives its nonce from the record
  sequence number for the same reason: a per-key counter does not repeat, where
  a randomly generated IV repeats with a probability that grows with the number
  of invocations under the key. The shipped IV is a conformant instance of that
  construction, read against the section's requirements in
  [CHANNEL_SECURITY.md](../spec/CHANNEL_SECURITY.md#iv-construction-and-sp-800-38d-conformance),
  so the route rejected here trades a conformant construction for an approved
  service rather than closing a conformance gap.

## Why a Dependabot bump of the base is not merged as filed

Dependabot files a digest bump for the default image's base from the weekly
block at `/`, and holds the variant's base out with ignore entries, because the
two bases need different amounts of work given the coupling above. The default image's `node:26-alpine` digest is a single value:
a mechanical pull request moving it, with the freeze test's mirrored literal
reconciled on the same branch, is a complete change and lands as one. The
variant's Amazon Linux base is not a single value. Its digest, the release
snapshot every `dnf` transaction resolves against, and the certified provider's
NVR pins have to name one release between them, and Dependabot's commit moves
the digest alone.

So the variant's base is bumped per release, from the release checklist, and
when the weekly image scan flags a base CVE with a fix, through
[the procedure in DEPENDENCY_PINS.md](../spec/DEPENDENCY_PINS.md#bumping-the-fips-base-image),
which moves the other pins on the same branch. Two things keep a bump
from landing half-done or unexamined, and a third is an obligation that follows
the move:

- **The pinning mechanism is the freeze, not the filing.** The digest freeze in
  `scripts/dockerfile-freeze.test.mjs` holds this base whether a pull request
  arrives or not, and a bump of the digest alone fails it until the mirrored
  literal moves.
- **The build refuses a digest moved on its own.** It reddens the `nodebase`
  stage's release assertion, and a package layer that drifted under the
  certificate pins reddens the `rpm -qf` and `openssl list` assertions. The
  coordinated bump is what a green build requires.
- **A base move brings a re-measurement obligation a pull request cannot
  discharge.** The figures this note and
  [CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-fips-reference-builds-inventory)
  state about the package closure -- its size, its count, its GPL-3.0 breadth,
  and the vulnerability comparison that chose this certificate over the
  alternative -- were measured against one snapshot by hand, and are archived
  outside this repository. Nothing in the tree re-derives them and no check
  reddens when they go stale, so the obligation travels with whoever takes the
  bump. Which measurements a move disturbs, and when its package-list diff
  calls for a security review, is in the same procedure.

Between bumps, `image_smoke.yaml`'s scheduled run scans the built variant
and reports what it finds as code-scanning alerts. That scan gates, on the
schedule and on a pull request alike, so a finding against a pin nothing has
touched reddens the weekly run rather than waiting for a release to refuse it.

## On an agency's own base image

`support/fips-base/Dockerfile` puts a released `-fips` Alcove on a base image an
agency chooses, and leaves that base's `fips.so` as it is. The guide is in
[RUNNING_THE_CONTAINER.md](../RUNNING_THE_CONTAINER.md#building-on-your-agencys-fips-base-image); the
files and what the build refuses are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-build-on-an-agencys-base-image).

The project publishes no image built this way. A release image on Red Hat's
minimal Node 26 image was built and set aside before any release had one: the
one-command build serves the same agencies, leaves Red Hat's terms between them
and Red Hat, and spares the project a third image to scan and sign. It can come
back if an agency asks for it.

The build names the base's module and does not judge it. A module that is not
certified is neither refused nor warned about, and Alcove holds no list of
certified modules.

**What was measured.** On 2026-12-24 a trial of the recipe ran on six bases on
`linux/arm64`, and on the certified Amazon Linux 2023 base and UBI 9 again on
emulated `linux/amd64`. On every one the engagement probe passed, the startup
report named the module below, `--help` ran under an arbitrary uid with gid 0,
and the console answered. The module file's sha256 was the same before and after
the build.

| Base | Module name | Version | Node | Size, arm64 (bytes) |
| --- | --- | --- | --- | --- |
| Amazon Linux 2023, certified provider swapped in | Amazon Linux 2023 - OpenSSL FIPS Provider | `3.2.2-799901ad7ab41d45` | Alcove's | 515,332,087 |
| Amazon Linux 2023, as it comes | Amazon Linux OpenSSL FIPS Provider | `3.5.8-1b7b10cc3a8425a3` | Alcove's | 510,505,793 |
| UBI 9 | Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider | `3.0.7-cda111b5812c30d4` | Alcove's | 572,772,322 |
| UBI 10 | Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider | `3.0.7-cda111b5812c30d4` | Alcove's | 575,556,887 |
| Red Hat's Node 26 image on UBI 9 | Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider | `3.0.7-cda111b5812c30d4` | The base's, linked to its OpenSSL | 772,827,973 |
| Red Hat's minimal Node 26 image on UBI 9 | Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider | `3.0.7-cda111b5812c30d4` | The base's, linked to its OpenSSL | 380,116,625 |

Two containers finished an exchange over a shared folder on the certified Amazon
Linux 2023 base, on UBI 9 and on Red Hat's Node 26 image, each with P-256 key
exchange. A Debian base, which has no FIPS provider, was refused with the message
naming what to install.

**On a host in FIPS mode.** On 2026-12-26 a Red Hat Enterprise Linux 9.9
(x86_64) virtual machine with the kernel in FIPS mode, SELinux enforcing, and
podman 5.8.5 built the recipe on UBI 9, UBI 10, and Red Hat's minimal Node 26
image on UBI 9.

- On each, the startup report named "Red Hat Enterprise Linux 9 - OpenSSL FIPS
  Provider", `3.0.7-cda111b5812c30d4`, and reported the host's FIPS mode as
  enabled, and the engagement probe passed.
- On each, two containers with no network completed a quick exchange and an
  authenticated exchange over a shared folder, with P-256 key exchange.
- The Alcove image the recipe took was a `-fips` build from the tree, not a
  release.
- The images were built with `podman build --security-opt label=disable`.
  Without it, the recipe as it then mounted its scripts, from the build context,
  stopped with `Permission denied`, with FIPS mode on and off. The cause is taken
  to be the script's SELinux label; no AVC record was captured. The recipe in the
  tree mounts them from a stage.
- Red Hat's certificate for RHEL 9
  [lists Dell PowerEdge and IBM POWER10 machines](fips-provider-surface.md#no-certificate-covers-the-base-that-ships),
  not a virtual machine.

**On a host with SELinux enforcing.** On 2026-12-26 an AlmaLinux 9.9 (x86_64)
virtual machine with SELinux enforcing, the kernel not in FIPS mode, and podman
5.8.2 ran the builds below, with a `-fips` Alcove image built from the tree.

- The recipe in the tree built with plain `podman build`, as an ordinary user and
  as root, on the certified Amazon Linux 2023 base, UBI 9, UBI 10, and Red Hat's
  minimal Node 26 image on UBI 9. Each image started and named its base's
  module, and none held a script file. No exchange was run.
- A build that mounts a script from the build context stopped with
  `Permission denied`, and so did the recipe in its earlier form on UBI 9. No
  AVC record was logged, with the policy's `dontaudit` rules turned off.

**What the measurements do not cover.**

- On a host in FIPS mode, no run was on an Amazon Linux 2023 base or Red Hat's
  standard Node 26 image, on arm64, or over SFTP or WebRTC.
- UBI 10's package holds the module that calls itself "Red Hat Enterprise Linux
  9", so the report says 9 on UBI 10.
- No certified module here performs a post-quantum key exchange. The stock Amazon
  module, which is not validated, performed ML-KEM-1024 in a separate measurement
  on 2026-12-13; no exchange was run on it.
- The trial cleared setuid and setgid bits with `find`, which Amazon Linux 2023
  does not have, so its bits stayed there. The recipe in the tree clears them
  with Node on every base, which the trial did not measure.
- The trial had a different file layout from the recipe in the tree and passed
  the Amazon swap a release snapshot, which the recipe does not. CI builds the
  recipe in the tree on Amazon Linux 2023 with the certified provider, UBI 9,
  UBI 10 and Red Hat's minimal Node 26 image
  (`.github/workflows/fips_base_image.yaml`), and on no other base. Amazon Linux
  2023 as it comes and Red Hat's standard Node 26 image have run only with the
  trial layout.

## Why the base comes from ECR Public

Amazon publishes the Amazon Linux 2023 rootfs on its own registry,
`public.ecr.aws/amazonlinux/amazonlinux`, and Docker Hub's `amazonlinux:2023`
copies it later. Read on 2026-10-19 from both registries' tag lists, Docker Hub
received the `2023.12.20260831.0`, `2023.12.20260918.0` and
`2023.12.20260930.0` rootfs 18, 10 and 5 days after ECR Public did, and skipped
some releases ECR Public published. When this was decided, the base's scan
exceptions were dated to expire on 2026-11-09, and the first release clearing
them reached ECR Public on 2026-10-12 and had not reached Docker Hub by
2026-10-19. So the base is pinned from ECR Public: a fix the snapshot serves
reaches a pinnable rootfs sooner.

What moves with it: the digest is ECR Public's own, since the two registries
give one release different digests, and the procedure resolves it there
([DEPENDENCY_PINS.md](../spec/DEPENDENCY_PINS.md#bumping-the-fips-base-image)).
Dependabot files the bump of the ECR Public reference under the name
`amazonlinux/amazonlinux`, and the digest freeze pins the base whichever name
a bump carries.

## What it costs

The variant installs far more OS packages than the default image, is larger
than the Alpine image on both architectures, and has more packages with a
GPL-3.0 or LGPL-3.0 term; the counts and sizes, measured on the shipped build at
the pins above, are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-fips-reference-builds-inventory).
The v3 terms are the samba client stack that the default image already pays
for, plus a GPLv3 base userland Alpine's busybox and musl do not have (`bash`,
`coreutils-single`, `diffutils`, `findutils`, `gawk`, `grep`, `gzip`, `sed`,
`tar`, `readline`, `gnupg2-minimal`, `gnutls`) and the LGPL-3.0 samba record
stores. Whether
that breadth changes this project's distribution posture is a licensing call, not
a measurement, and it is open. The per-package inventory, the older reference
build's figures, and the caveats on all of them are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#measured-inventories).

The Node runtime is the other cost, and it is a supply-chain one rather than a
size one. Amazon Linux 2023 packages nodejs20, nodejs22 and nodejs24 only, so
the runtime comes from the official tarball at `nodejs.org` plus one extra
package (`libatomic`, without which the binary exits 127). Checking that tarball
against the release's own `SHASUMS256.txt` would be **an integrity check and not
a provenance one**, the manifest arriving over the same channel as the bytes it
vouches for, so a host serving a bad tarball serves a matching checksum. Two
things close that: verifying the detached `SHASUMS256.txt.sig` in the build,
which needs a keyring and a key-rotation story inside the image, or committing
the per-architecture tarball sha256 into the Dockerfile, which is the same trust
model as the base-image digest pin and needs neither. The second is what the
build does, and the values are in
[CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#the-fips-variant-images-pins);
what vouches for the tarball is
then this repository rather than the host that served it. The provider does not
share this gap either way: `dnf` verifies the vendor's RPM signatures against the
key the base image holds.

**The provenance act behind those two hashes.** A committed hash holds whatever
trust was placed in the bytes at pin time, so the signature is checked by hand
when the values are resolved. No build runs any of this.

The committed pair is v26.15.1, released 2026-12-17 and checked on 2026-12-19.
Both hashes match the `SHASUMS256.txt` lines for the two tarballs the
Dockerfile fetches, and `shasum -c` over the tarballs downloaded on the host
passed for both. The signature on `SHASUMS256.txt` was not verified for this
release, so this pair has the manifest's integrity check and not the
provenance check the earlier pairs below have. Both architectures' image builds
passed the committed `sha256sum -c` on 2026-12-19.

The pair before it, v26.15.0, was released 2026-12-09 and checked on
2026-12-10. Both hashes matched the `SHASUMS256.txt` lines for the two
tarballs, and `sha256sum -c` over the tarballs downloaded on the host passed
for both. The signature on `SHASUMS256.txt` was not verified for that release
either. Both architectures' image builds passed the committed `sha256sum -c`
on 2026-12-10 and again on 2026-12-11.

The pair before v26.15.0, v26.14.0, was checked on 2026-12-07, released 2026-11-30.
Its `SHASUMS256.txt.sig` is an EdDSA signature made 2026-11-30 by
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356` (Antoine du Hamel), a fingerprint
listed under the Node.js releasers in `nodejs/node`'s README. The signature
verified as `Good signature` under `gpgv` against the `gpg/pubring.kbx` keyring
of the `nodejs/release-keys` repository on GitHub. `keys.openpgp.org` was not
reachable from where the check ran, so this record has one channel. Both
hashes match the signed `SHASUMS256.txt` lines for the two tarballs the
Dockerfile fetches. `sha256sum` over the downloaded tarballs was checked on the
host on 2026-12-07 and was not re-run with the signature check, and both
architectures' image builds passed the committed `sha256sum -c` on 2026-12-07.

The pair before v26.14.0, v26.13.1, was checked on 2026-11-29. Its
`SHASUMS256.txt.sig` is an EdDSA signature made 2026-11-11 by
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356` (Antoine du Hamel), a fingerprint
listed under the Node.js releasers in `nodejs/node`'s README. The key came from
two channels, the `gpg/pubring.kbx` keyring of the `nodejs/release-keys`
repository on GitHub and `keys.openpgp.org` by fingerprint, and the signature
verified as `Good signature` under `gpgv` against each separately. Both hashes
also match `sha256sum` over the downloaded tarballs, and both architectures'
image builds passed the committed `sha256sum -c` on 2026-11-29.

The pair before v26.13.1, v26.13.0, was checked on 2026-10-29. Its
`SHASUMS256.txt.sig` is an RSA signature made 2026-10-28 by
`C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C` (Richard Lau), a fingerprint listed
under the Node.js releasers in `nodejs/node`'s README. The signature verified as
`Good signature` under `gpgv` against the `gpg/pubring.kbx` keyring of the
`nodejs/release-keys` repository on GitHub, run on a GitHub-hosted runner; both
hashes also match `sha256sum` over the tarballs that runner downloaded, and both
architectures' image builds passed the committed `sha256sum -c` on 2026-10-29.
`keys.openpgp.org` was not consulted, so this record has one channel.

The pair before v26.13.0, v26.12.1, was checked on 2026-10-25. Its
`SHASUMS256.txt.sig` is an EdDSA signature made 2026-10-21 by
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356` (Antoine du Hamel), a fingerprint
listed under the Node.js releasers in `nodejs/node`'s README. The key came from
the `nodejs/release-keys` repository on GitHub and the signature verified as
`Good signature` in a throwaway `GNUPGHOME`; both hashes also match `sha256sum`
over the downloaded tarballs, and both architectures' image builds passed the
committed `sha256sum -c` on 2026-10-25.
`keys.openpgp.org` was not reachable from where the check ran, so this record
also has one channel.

The pair before v26.12.1, v26.12.0, was checked on 2026-10-19. Its
`SHASUMS256.txt.sig` is an RSA signature made 2026-10-14 by
`C82FA3AE1CBEDC6BE46B9360C43CEC45C17AB93C` (Richard Lau), a fingerprint listed
under the Node.js releasers in `nodejs/node`'s README. The key came from the
`nodejs/release-keys` repository on GitHub and the signature verified as
`Good signature` in a throwaway `GNUPGHOME`; both hashes also match `sha256sum`
over the downloaded tarballs, and both architectures' image builds passed the
committed `sha256sum -c`. `keys.openpgp.org` was not reachable from where the
check ran, so this record also has one channel.

The pair before v26.12.0, v26.10.0, was checked on 2026-10-17. Its
`SHASUMS256.txt.sig` is an EdDSA signature made 2026-09-22 by the same key as
below, `5BE8A3F6C8A5C01D106C0AD820B1A390B168D356` (Antoine du Hamel). The key
came from the `nodejs/release-keys` repository on GitHub and the signature
verified as `Good signature` in a throwaway `GNUPGHOME`; both hashes also match
`sha256sum` over the downloaded tarballs. `keys.openpgp.org` was not reachable
from where the check ran, so this record has one channel rather than the two
described next.

The earlier pair, v26.7.0, was resolved on 2026-08-06. Its
`SHASUMS256.txt.sig` is an EdDSA signature made 2026-08-05 by

    5BE8A3F6C8A5C01D106C0AD820B1A390B168D356   Antoine du Hamel
    ed25519 [SC], created 2025-06-28

and that key was obtained from two channels distinct from nodejs.org --
`keys.openpgp.org` by fingerprint, and the `nodejs/release-keys` repository on
GitHub -- with the signature verified separately under each in its own throwaway
`GNUPGHOME`. Both gave `Good signature`, and the two copies agree on the primary
fingerprint and on the cv25519 encryption subkey
`0A178CD0FE03CB4F8780980A039F94E89826F891`. That the key is a releaser's rather
than merely a key is corroborated by the same fingerprint appearing under
"Primary GPG keys for Node.js Releasers" in `nodejs/node`'s README, and by the
key file entering `nodejs/release-keys` on 2025-07-18, roughly twelve months
before the release it signed.

The limit is easy to overstate. This is independent of the *host* that served
the tarball: neither github.com nor keys.openpgp.org is nodejs.org, and a
compromise of nodejs.org alone cannot forge the signature. It is not
independent of the *project*: `nodejs/release-keys` and the `nodejs/node`
README are Node-controlled, and keys.openpgp.org attests control of an email
address, never releaser status. The Node project is the right trust anchor for
a Node runtime, so this is the correct shape of answer rather than a weak one
-- but it is a provenance record, not a runtime claim, and nothing re-checks it
on a rebuild.

Both v26.7.0 hashes were confirmed a second time on 2026-08-06, from a
different machine than the one that resolved them, against the same signed
manifest and a key fetched from `nodejs/release-keys`: the manifest verified
`Good signature` and both literals matched it. Two environments agreeing rules
out a transcription slip between resolution and commit, which is the failure a
pinned hash cannot otherwise show. The base-image digest has no such second
reading -- neither ECR Public nor Docker Hub is reachable from the development
container and no `docker` is installed there -- so it rests on the resolving
host alone.

## What is not settled

- **A second reading of the module version, the tested environments, and the
  algorithm tables.** The certificate page corroborates the standard revision,
  the security level, the status and the sunset date, and renders none of those
  three sections (above), so they rest on the security policy alone.
- **Whether `openssl-libs` 3.5.x loading the certified 3.2.2 module is inside
  the validation.** It is measured to load, self-test and serve, and AWS's own
  packaging permits the pairing -- the `dnf swap` resolves and completes on both
  architectures with `openssl-libs` at `3.5.7-2.amzn2023.0.1` installed beside
  it (the image's `openssl` library later read 3.5.8, as above) -- but the module's security policy names an
  `openssl-3.2.2-1.amzn2023.0.1` RPM as its distribution vehicle rather than a
  required host libcrypto, a package this image installs under no such name
  ([CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md#what-certificate-5438-attests)),
  and has no porting clause and no user-affirmation clause. That is a policy
  question, not a measurable one, and there is no policy text that narrows it in
  either direction.
- **Whether the GPL-3.0 breadth changes the distribution posture.** Measured and
  listed; the call is not a measurement's to make.
- **`x86_64`.** Every measurement behind this note was taken on `aarch64`. Both
  certified packages are published for `x86_64` at the same NVRs, and nothing
  was executed there; the CI job added with this image builds and runs on
  `amd64`, so it is the first execution of this stack on that architecture.
- **A single scanner.** The certificate comparison used Trivy 0.73.0 plus AWS's
  own advisory metadata, which agreed on 56 of 56. That is one scanner and the
  vendor rather than two scanners.

## See also

- [fips-provider-surface.md](fips-provider-surface.md) -- what a FIPS provider
  holds and reaches in an Alcove image, the four-leg engagement attribution,
  and what the OpenSSL Project's own certificates approve.
- [key-establishment-fips-boundary.md](key-establishment-fips-boundary.md) and
  [receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md) -- the two
  algorithm migrations behind what a claim about this image may say.
- [CONTAINER_IMAGES.md](../spec/CONTAINER_IMAGES.md) -- the variant's pins, its
  OS package inventory beside the Alpine image's, and the checks that hold both.
- [COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md#fips-140) -- the FIPS claims an agency
  reviewer reads.
- [CLI.md](../CLI.md#configuration) -- `connection.provider_options`, the
  operator-tunable pass-through the SFTP key-exchange remedy above goes through.
