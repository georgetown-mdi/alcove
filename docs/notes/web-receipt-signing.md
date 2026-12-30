---
title: "Signing Receipts in the Web App"
---

# Signing receipts in the web app: the key, the certificate, and the pin

_Status: built, for the library signer (section 5), the browser's store of signing identities (parts 2 and 3), the exchange screens' signed-receipt setting (stage 3b), the certificate-refusal and re-pin copy (stage 3c), the identity file load on a resumed invitation and the Verify page's check of this party's own certificate (stage 3d), and the saved exchange that signs (stages 4a, 4b, and 4c).
The maintainer ruled that the hosted web app signs exchange receipts, one-off and recurring, as the CLI and console do under `signing.mode: certificate`.
Every part states the maintainer's choice (owner ruling, 2026-12-01): parts 1 and 4 as a design review settled them and the maintainer ratified them, parts 2 and 3 as the maintainer ruled them.
The saved exchange's record (stage 4a) names the identity by fingerprint and keeps the partner pin. Stage 4b runs such an exchange on a schedule, files each scheduled run's receipt with its results, and adds the exchange page's receipt setting; it has no partner fingerprint setting, since the pin comes from the invitation and a different certificate is trusted only from the refusal that shows its fingerprint. A command-line exchange that signs imports with its key file and the identity the operator chooses for it, and the command-line export writes its signing block back with the pin and an `identity_file` (stage 4c); such an exchange runs on a schedule as one saved from a signed run does.
The normative rows are in [SIGNED_RECEIPT.md](../spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning), [EXCHANGE_RECORD.md](../spec/EXCHANGE_RECORD.md#signed-receipt) and [CREDENTIAL_STORAGE.md](../spec/CREDENTIAL_STORAGE.md#browser-signing-identities); this note does not restate them.
See [docs/notes/README.md](README.md)._

At `256e68cf8` the web app signed nothing.
Its exchanges pass no signing identity to the library (`packages/exchange/src/exchange.ts:1286-1295`, and the `runExchange` call at `apps/web/src/psi/exchangeLifecycle.ts:593`, which passes no signer, session key or pin).
A CLI or console party that signs stops at the terms exchange against a web partner, with a remedy the web partner cannot follow (`packages/exchange/src/signingChecks.ts:266-273`).

The work is in four stages: this model, a library signer over a key handle, the browser identity and its controls, and the saved-exchange format.
This note decides what the later three build on.

The configuration once named a second kind of receipt, `session-derived`: a MAC under the session key, which either party could forge. It was dropped before it was built, because few agencies have a use for it once a signed receipt is easy to make.

Line references are to `staging` at `256e68cf8`.

## What was measured

Driven in Node v26.14.0 on 2026-12-01, against the library as then built, with a probe script not kept in the repository:

- `crypto.subtle.generateKey` for ECDSA P-256 with `extractable: false` returns a private key with `extractable` false and a public key with `extractable` true.
- `exportKey` on that private key is refused, as `jwk` and as `pkcs8`, with `InvalidAccessError`.
- The public key exports as a JWK with 32-byte `x` and `y`, the form the certificate body pins.
- An `alcove-signing-cert/v1` certificate self-signed by the non-extractable key, over the signature bytes rebuilt from the spec, is accepted by `parseCertificate`.
- A receipt signature made by that key, over the signer-bound bytes rebuilt from the spec, verifies under `verifyReceiptSignature`, and fails under the other role.
- A CLI identity from `generateSigningIdentity`, signing the same content through `signReceiptContent`, still verifies.
- `structuredClone` of the non-extractable key keeps `extractable` false: the path IndexedDB stores a `CryptoKey` by.
- A v1 certificate given a fifth body member is accepted by `parseCertificate` with the member dropped, and its fingerprint is unchanged.

So `@alcove/records`'s verifier needs no change to accept a browser-signed receipt, and a v1 certificate from the browser is the same format as one from the CLI.
What has to change is the signing side, which reads the private key as a JWK.
The last measurement bears on part 1: a member outside the versioned body is invisible to the fingerprint and discarded on read, so a certificate can state nothing more about its key without a new certificate version.

Browser behavior was not driven here.
The non-extractable key in IndexedDB is measured in Chromium for the SFTP client key (`CREDENTIAL_STORAGE.md`, A saved exchange's SFTP sign-in), and the browser suite runs `@alcove/signing`'s signing path in Chromium.
Stage 2's own unit test makes the first two signing measurements a check.

## 1. Whether a certificate records how its key is held

### The facts

- The certificate body is exactly `version`, `algorithm`, `identity` and `publicKey` (`packages/signing/src/signingIdentity.ts:93-100`, `:219-231`), and nothing in it says how the private key is held.
- The fingerprint covers the body, including its `version` (`signingIdentity.ts:240-245`, `:259-263`), so any member added to the body changes the fingerprint, and a pinned certificate can never be migrated to a new body.
- `SIGNING_CERTIFICATE_VERSION` is one of the six record-format literals reset at 0.9.0, and the canonical release version is `0.9.0-beta.1`, so a change to it bumps its version and adds a migration step (`docs/RELEASES.md:38`, `:48`, `:212`).
- The signed receipt's `version` moves with the certificate format it embeds (`packages/records/src/signedReceipt.ts:49-54`), and a receipt migration step may move only what no signature covers (`signedReceipt.ts:56-71`).
- The receipt's signed bytes name each signer by fingerprint, not by certificate body (`signedReceipt.ts:257-275`), so the receipt content domain does not depend on the body's members.
- WebCrypto offers no key attestation: nothing the platform provides lets a verifier confirm how a key is held.
- A browser key and a CLI key differ in who can sign with them.
  The browser key can be used by any script the app's origin serves and by anyone who opens the profile, and Chromium writes its bytes unencrypted to disk (`docs/spec/CREDENTIAL_STORAGE.md:630-637`).
  The CLI key is a plaintext file under owner-only permissions (`docs/SECURITY_DESIGN.md`, Custody and persistence).
  The browser build also has no validated module beneath its signing path (`docs/spec/SIGNED_RECEIPT.md`, Module boundary).

### The options

- **A. No field.**
  The v1 body is unchanged, and the docs state that a receipt does not say how either key is held.
  No format change.
  A verifier cannot tell a browser-signed receipt from a CLI one.
- **B. A member in the certificate body, under a new certificate version.**
  The value is fixed when the key is created and covered by the fingerprint a partner pins.
- **C. A member in each signer's block of the receipt.**
  Changes the receipt's signed bytes and its content domain, and is written per run by whoever has the key, so anyone who can sign can also state any value.
- **D. A member in the receipt's unsigned envelope.**
  Covered by no signature, so it is evidence of nothing.

### The choice: A

Certificates and receipts stay at v1, for the CLI, the console and the browser alike.
A design review settled this choice, and the maintainer ratified it (owner ruling, 2026-12-01: "Ratify both.").

- **What the docs state.** A signed receipt proves that each signer held the private key of the certificate its partner pinned, bound to the agreed identity.
  It does not state how either key is held, and the docs that describe the receipt say so, together with the cost below.
- **What a verifier shows.** `alcove record verify` and the web app's verify page are unchanged.
- **If a custody member is ever added.** It goes in the certificate body, under a new certificate version that the CLI, the console and the web app all issue.
  A v1 certificate is then treated as "not stated", never as file-held, since browsers will have issued v1 certificates by then.

Why A:

- **Any value is self-asserted.**
  With no key attestation, the value is whatever the software that creates the key writes: a CLI user can state "browser", and modified web software can state "file".
  Under B the fingerprint fixes the value; it does not make it true.
- **Custody changes after creation.**
  A value fixed when the key is made cannot follow the key: a file is copied, and Chromium writes the key bytes unencrypted to disk.
- **B's cost is permanent, for a claim with no evidence behind it.**
  A new certificate version after 0.9.0 changes every fingerprint, and since pinned v1 certificates cannot be migrated, v1 stays readable for good beside it.
  It also takes a migration step, two body versions in the bounded wire schema, the verifier, new vectors, and the spec.
- **C and D are weaker still.**
  Both state a property of the key on an artifact of the run, where anyone with the key writes any value, and D's is covered by no signature.

The cost of A: a third party cannot tell a browser-signed receipt from a CLI-signed one.
Any script the hosted origin serves can sign with a browser key, so a compromised deploy could sign receipts for every web user without the key leaving the browser, and the browser path has no validated module beneath it.
An auditor or agency whose claim rests on file custody or on FIPS may give such a receipt more weight than it warrants.
The docs state this limit where they describe what a receipt proves.

## 2. Moving the identity between browsers and the CLI

### The facts

- The browser key is created non-extractable, so no page or script can export it (measured above; `CREDENTIAL_STORAGE.md:623-628` for the SFTP key's same rule).
- Browser storage is lost without warning: Safari deletes a site's IndexedDB after about seven days of Safari use without an interaction on the site, `navigator.storage.persist()` is best-effort, storage pressure evicts, and clearing site data removes it (`docs/MANAGED_EXCHANGE.md:1365-1392`).
  The app already asks for persistent storage (`apps/web/src/psi/managed/managedExchangeStore.ts:226-240`).
- The managed-exchange backup restores records and never a key (`CREDENTIAL_STORAGE.md:610-617`).
- A partner whose pin no longer matches refuses at the terms exchange with `PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON` (`packages/connection/src/partnerAbortFrame.ts:167`), before it sends any linkage key or payload row, and leaves its pin unchanged (`SIGNED_RECEIPT.md`, Certificate presentation and first-contact pinning).
- The browser maps no certificate abort reason to its own copy: `partnerRefusalCopy` knows two PSI reasons and nothing else (`apps/web/src/exchange/useInviterExchange.ts:356-376`).

### The options

- **A. One key per browser profile, never exported or imported.**
  A lost key is a new key, and partners re-pin.
- **B. An exportable key, written into the backup.**
  The key survives a restore, and script in the origin can read the private key and use it anywhere.
  A readable key changes what an injected script gains, from signing in this profile while it is open to signing as the party from anywhere, indefinitely; the SFTP client key refused the same trade.
- **C. Import a CLI identity file into the browser as a non-extractable key.**
  One key for both, so partners pin once, and a file kept by the operator survives a lost browser profile.
  The key is then held in two places, and a CLI key comes under the browser's weaker custody.

### The design review

Three reviewers split between A and A with C; none chose B.

- **Key custody: A.**
  Non-extractable is the one property the browser enforces; a lost key fails closed at the partner's terms check, and the gap to close is the browser's copy for that refusal.
- **User experience: A by default, plus C.**
  The import gives a durable copy the operator keeps, and each recurring exchange records this party's fingerprint, so a lost key is named before the run rather than at the partner's refusal.
- **Architecture: A.**
  C puts a long-lived CLI key under the weaker custody; it is the fallback if re-pinning after lost browser storage proves frequent.

### The choice: A with C, and a file written at creation

The maintainer ruled on this part together with part 3 (owner ruling, 2026-12-01): "We can use your recommendation, but we will absolutely need easy ways to transition from CLI to browser and back again."
The ruling on part 3 then allowed loading an identity from a file.

- **The browser never exports a key.**
  Its private key is held non-extractable once stored, and B is declined.
- **The CLI's identity file loads into the browser (C).**
  The file is the CLI's own, `alcove-signing-identity/v1`.
  Its key is checked against its certificate and imported non-extractable, so a party moving from the CLI to the browser keeps its fingerprint.
- **A new browser identity is offered as a file once, when it is made.**
  The page can read the private key for that write only, and the stored key is non-extractable.
  The file is the CLI's format, so `alcove` loads it under the same fingerprint, and a party moving from the browser to the CLI or to another browser keeps its fingerprint.
- **A lost or switched key with no file is a new fingerprint**, which the party sends to its partners.
  The browser, the CLI and the console each support that process.

Where and how the browser holds the key, and its limits: [CREDENTIAL_STORAGE.md](../spec/CREDENTIAL_STORAGE.md#browser-signing-identities).

Every path to a new key needs the re-key path explained where it is met ([CONTRIBUTING.md](../../CONTRIBUTING.md#code-conventions), Whole features):

- **This browser re-keyed.** The browser maps the divergent abort reason to its own copy: the partner has a different signing key on file for this party; a browser whose data was cleared, a different browser, or a restored backup signs with a new key; send the partner this browser's fingerprint, or load the identity file the partner pinned.
  Retry is withheld, since running again stops the same way until the partner re-pins.
- **The partner re-keyed.** A recurring exchange whose pin the partner's new certificate does not match refuses in the browser, showing both fingerprints; once the partner confirms the new value, **Trust presented fingerprint** on the refusal replaces the pin. A CLI party sets `signing.partner_fingerprint` instead.
- **CLI and console messages.** The divergent and absent messages name how a web partner re-keys and how it turns signing on.

## 3. Identities and party names

### The facts

- A certificate authorizes exactly the identity it states, compared over the full canonical string, and a party using another name needs another certificate (`SIGNED_RECEIPT.md`, Identity binding).
- The CLI refuses a run whose own certificate does not authorize the name in its terms, before any linkage key or payload row crosses (`signingChecks.ts:167`).
- The console keeps one identity per mount, bound when it is created, and meets a different name in the terms with a refusal that states both remedies, using the bound name or re-keying, and offers neither as a button ([console-signing-identity-custody.md](console-signing-identity-custody.md#why-a-name-the-terms-do-not-state-is-refused-too-and-guided-rather-than-re-bound)).
- The web app takes the party's name on each exchange, trimmed, as its terms identity (`apps/web/src/console/DirectExchangeScreen.tsx`; the acceptor's "Your name or agency" field, `apps/web/src/exchange/AcceptorConsentStep.tsx`).
- The SFTP client key is one per saved exchange, stored under the record's `id` and deleted with the record (`CREDENTIAL_STORAGE.md:610-628`).

### The options

- **A. One identity per browser profile**, bound to the name entered when it is created, on the console's shape.
  A different name is refused on this party's own screen before the run, with the remedies: enter the bound name, run without a receipt, or replace the key, which every partner must re-pin.
  A party that signs under two names uses two profiles.
- **B. One identity per party name** in the profile, a new one created for each new name.
  No name-mismatch refusal; a typing variant, "Dept. of Health" for "Department of Health", creates a new key and fingerprint, which a pinned partner refuses.
  The profile needs a list of identities to show and delete.
- **C. One identity per exchange**, as the SFTP client key is.
  A changed name is a new key, and a lost key touches one partnership.
  A partner pinning this party in one exchange has nothing to reuse in the next, where the spec models one identity reused across exchanges and partners (`SIGNED_RECEIPT.md`, Signing identity and certificate pinning).

### The design review

Three reviewers split between B and a form of C; none chose A.

- **Key custody: B,** offering the existing names when a name is entered.
  The certificate then always matches the terms identity, and a typo's new key is refused by any partner holding a pin.
- **User experience: B,** keyed by the name as the terms field normalizes it.
  The console's mismatch refusal suits one deliberate operator, not one-off users who type a different name each time; the one new control is a settings list of name, fingerprint and delete.
- **Architecture: C, per saved exchange.**
  The identity is stored beside the SFTP client key under the record id and deleted with it; a one-off run keeps its key in memory and stores it only if the exchange is saved.

### The choice: a setting on each exchange, over a list of identities

The maintainer declined keying an identity by a name that "is not otherwise required to be meaningful", and one identity per browser profile, which "removes a lot of control", and asked for an identity that is "per-exchange but easy to reuse"; the ruling on the design that answered was "Use what you described" (owner ruling, 2026-12-01).

- **Each exchange has a signing-identity setting:** make a new identity, reuse one already in this browser, or load one from a file.
- **The name comes from the certificate.**
  Choosing an identity fills the exchange's party name from its certificate.
  A different name means a new identity, and the screen says so; no identity is looked up by a typed name.
- **The browser keeps a list of its identities,** each with its name and fingerprint, a copy of the fingerprint, and a delete.
  An identity is stored once, under its fingerprint, and no exchange owns it, so deleting an exchange leaves it.
- **A recurring exchange records the identity chosen for it** and this browser's fingerprint for it, so a lost or switched key is named before the run rather than at the partner's refusal.

A, one identity bound to the profile, is declined.

## 4. How a one-off exchange pins

### The facts

- Every web exchange runs the authenticated key exchange, so a one-off has the session key the signed-receipt step needs (`apps/web/src/psi/exchangeLifecycle.ts:582-587`).
- With no pin on file, a party adopts the fingerprint presented at the terms exchange, after checking that the certificate verifies and authorizes the partner's agreed identity, and reports it (`SIGNED_RECEIPT.md`, Certificate presentation and first-contact pinning).
  Its anchor is the channel the invitation and shared secret travelled, and nothing else (`SECURITY_DESIGN.md`, Pinned self-signed trust model).
- A one-off web exchange stores nothing (`exchangeLifecycle.ts:565-567`).
- The trust rule: a second out-of-band message is no more trustworthy than the invitation, so it adds no protection ([SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality)).

### The options

- **A. Adopt at first contact, always.** No pin field on the one-off screens.
- **B. An optional partner-fingerprint field** on invite and accept, as the CLI's `signing.partner_fingerprint` allows a pin before the first run.
- **C. The inviter's fingerprint in the invitation.** An invitation format change.

### The choice: A

A one-off adopts the partner's certificate at the terms exchange and keeps its fingerprint for that run only, with no pin field.
A design review settled this choice, and the maintainer ratified it (owner ruling, 2026-12-01: "Ratify both.").
That choice also made no change to the invitation; C replaced that part (owner ruling, 2026-12-04), as amended below.

- **What the operator sees.** The finished exchange lists both fingerprints, this party's and the partner's adopted one, as details of the receipt beside its download, which is what a third party needs to verify it.
  The screen does not ask the operator to compare fingerprints.
- **Saving the exchange as recurring.** The adopted fingerprint becomes the recurring exchange's partner pin, so the next run checks the partner against it.
- **A CLI partner that already pinned this party.** Its pin is checked on its own side, and keeps matching while this party reuses the identity the partner pinned (part 3).

Why A:

- **The invitation channel is the anchor either way.**
  B asks the operator for a value that, under the trust rule above, protects no better than the invitation, and C puts the value inside the invitation, where it protects no better than the first contact already does.
- **No field to explain** on two screens whose whole job is to get an exchange started.
- **Pinning ahead stays available to a CLI partner**, with its own `signing.partner_fingerprint`.
  A saved web exchange re-pins with **Trust presented fingerprint** (part 2).

### Amended: the invitation carries the inviter's fingerprint

The maintainer adopted C after this choice (owner ruling, 2026-12-04: "OK, let's use the new design then, with the caveats you noted.").
An invitation states the inviter's signing fingerprint, and the acceptance pins it, so the pin is fixed when the invitation is accepted rather than at the first signed run, and a re-invite keeps it.
The library, CLI, web and console sides are built (`INVITATION_TOKEN.md`, The inviter's signing fingerprint).
A web acceptance of an invitation that states no fingerprint, such as one minted unsigned, pins at first contact, as under A.

## 5. The stage 2 interface

Signing goes through a key handle and never reads a private key as a JWK.
The CLI's identity file, its loading, and its permissions are unchanged; only the value it hands to `@alcove/signing` changes.
The certificate, the signed receipt, and the identity file all stay at v1.

Parts 2 and 3 do not change this interface: every identity the browser holds, made there or loaded from a CLI file, is the same handle over a certificate and a `CryptoKey`.

### The new type

In `packages/signing/src/signingIdentity.ts`, exported from `main.ts`:

```ts
/** This party's signer: its certificate, and the platform key that signs for it. */
export interface SigningKeyHandle {
  certificate: SigningCertificate;
  /** ECDSA P-256 private key with the "sign" usage, extractable or not. */
  privateKey: CryptoKey;
}
```

### New functions

- **`createSigningCertificate(identity, keyPair)`** builds and self-signs a v1 certificate from a `CryptoKeyPair`, exporting only the public key.
  It checks the exported coordinates' encoding through `importPublicSigningKey`, the check generation makes now by importing the private JWK (`signingIdentity.ts:295-299`).
  The browser calls it with a non-extractable pair from `generateKey`.
- **`signingKeyHandleFromIdentity(identity: SigningIdentity)`** imports the file's private key once, non-extractable, through `importPrivateSigningKey` (`packages/signing/src/signingKeys.ts:179-206`), and returns the handle.
  It is also the browser's import path for a CLI identity file (part 2).
- **`assertSigningKeyHandle(handle)`** checks the key's algorithm, curve and `sign` usage, then signs the keypair probe and verifies it under the certificate's public key.
  It is `assertPrivateKeyMatchesPublic` (`signingKeys.ts:248-269`) without the JWK coordinate comparison, and the browser runs it whenever it loads its stored key.

### What it replaces

| Site | Today | Stage 2 |
| ---- | ----- | ------- |
| `generateSigningIdentity`, `signingIdentity.ts:286-314` | builds the v1 certificate from a JWK | `generateP256PrivateJwk` plus `createSigningCertificate`; still returns the `SigningIdentity` file document |
| `signReceiptContent`, `signedReceipt.ts:294-305` | takes `SigningIdentity`, imports `identity.privateKey` per call | takes `SigningKeyHandle`, signs with `handle.privateKey` |
| `SignedReceiptExchangeInputs.identity`, `signedReceipt.ts:605-620`; `exchangeSignedReceipt`, `:659-667` | `SigningIdentity` | `signer: SigningKeyHandle` |
| `RunExchangeOptions.signingIdentity`, `exchange.ts:1295`; its reads at `:1586-1588`, `:1660`, `:1762`, `:2238`, `:2257` | `SigningIdentity`, of which only `.certificate` and the private key are read | `signer?: SigningKeyHandle` |
| `SigningPersist.identity`, `apps/cli/src/protocol.ts:204`, threaded at `:517` | `SigningIdentity` | `signer: SigningKeyHandle` |
| `resolveSigningPersist`, `apps/cli/src/commands/exchange.ts:632` | passes the loaded document on | converts it with `signingKeyHandleFromIdentity` |

Unchanged: the certificate body and its schemas, `SIGNING_CERTIFICATE_VERSION`, `SIGNED_RECEIPT_VERSION` and `SIGNING_IDENTITY_VERSION`, `parseSigningIdentity`, `serializeSigningIdentity`, `loadSigningIdentity` and `saveSigningIdentity` (`packages/party-files/src/signingIdentityFile.ts:179-238`), `alcove signing fingerprint`'s create-or-reuse (`apps/cli/src/commands/fingerprint.ts:260-392`), every verifier and its report, and every refusal.

### Its tests

- A receipt signed through a non-extractable key verifies with `verifyDualSignedRecord`, beside a CLI-signed counterpart.
- A certificate from `createSigningCertificate` over a non-extractable pair is accepted by `parseCertificate` as v1.
- A CLI identity file still loads, signs and verifies.
- The existing certificate and receipt vectors pass unchanged.

## 6. Sizes

Projected non-test changed lines, estimated from the call sites above and the size of what each stage touches; working figures, not measurements.

- **Stage 2, the library signer over a key handle: about 300.**
  The library about 200, the CLI about 50, spec and docs about 50.
  No split.
- **Stage 3, browser identity, controls and re-pinning: about 1,750 for 3a to 3c, split in four.**
  - **3a, about 700:** the browser's identity store, making a new identity and offering its file, loading a CLI identity file, and the list of identities.
  - **3b, about 500:** the signed-receipt offer and the per-exchange identity setting on invite and accept, one-off and recurring, the party name from the certificate, and the receipt details with both fingerprints.
  - **3c, about 550:** the browser's copy for the certificate refusals, the absent and divergent reasons first, with Retry withheld, and the re-pin copy in the browser, the CLI and the console.
  - **3d, not sized:** the identity file load on a resumed invitation, and the Verify page's check of this party's own certificate, which takes its fingerprint.
- **Stage 4, the saved exchange: about 1,150 as first sized, split in three.**
  - **4a, about 950:** the record's signing identity and partner pin under `alcove-managed-exchange/v7` with a step from v4, the backup under `alcove-managed-exchange-backup/v4` with a step from v3, a signed run saved to run again keeping its signing, and a run the operator starts that loads the identity before connecting, adopts or checks the pin, and offers its receipt. An exchange that signs cannot run on a schedule until 4b.
  - **4b, about 450:** a scheduled run that signs and files its receipt, a recurring exchange's receipt setting, the list's state for a missing identity, and the docs the item names. The partner fingerprint setting first sized here was dropped after the owner's ruling of 2026-12-04 that the invitation carries the inviter's fingerprint: no normal screen shows a pin field, and a re-invite keeps the pin.
  - **4c, about 400:** a signing command-line exchange imported with its identity, and the command-line exports writing the signing block back.

The recurring exchange's receipt setting is in 4b rather than 3: offering it before the record can keep it would ship a setting that does nothing.

## Not decided here

- **What the FIPS claim says about a browser-signed receipt.**
  Stage 3b stated it in [COMPLIANCE_CRYPTOGRAPHY.md](../COMPLIANCE_CRYPTOGRAPHY.md#where-an-unqualified-claim-fails), under the web application, from [receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md#what-a-scoped-fips-claim-may-and-may-not-say-about-receipt-signing), which already says the browser build has no module beneath it.

## See also

- [SIGNED_RECEIPT.md](../spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning) - the certificate, the pin, and identity binding
- [EXCHANGE_RECORD.md](../spec/EXCHANGE_RECORD.md#signed-receipt) - the signed receipt's bytes and file
- [CREDENTIAL_STORAGE.md](../spec/CREDENTIAL_STORAGE.md#browser-signing-identities) - how the browser holds its signing identities, on the pattern of its SFTP client key
- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#receipt-signing-keys) - custody and the pinned self-signed trust model
- [signing-identity-custody.md](signing-identity-custody.md) - the CLI's identity resolution
- [console-signing-identity-custody.md](console-signing-identity-custody.md) - the console's identity, and its bound-name refusal
- [receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md) - the module boundary of receipt signing
