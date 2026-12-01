---
title: "Signing Receipts in the Web App"
---

# Signing receipts in the web app: the key, the certificate, and the pin

_Status: open.
The maintainer ruled that the hosted web app signs exchange receipts, one-off and recurring, as the CLI and console do under `signing.mode: certificate`.
The model below is proposed for review before the core signer changes; the choices marked contested at the end are for the maintainer.
The normative rows are in [PROTOCOL.md](../spec/PROTOCOL.md#signing-identity-and-certificate-pinning), [EXCHANGE_RECORD.md](../spec/EXCHANGE_RECORD.md#signed-receipt) and [CREDENTIAL_STORAGE.md](../spec/CREDENTIAL_STORAGE.md#browser-sftp-client-key); this note does not restate them.
See [docs/notes/README.md](README.md)._

The web app signs nothing today.
Its exchanges pass no signing identity to core (`packages/core/src/exchange.ts:1286-1295`, and the `runExchange` call at `apps/web/src/psi/exchangeLifecycle.ts:593`, which passes no signer, session key or pin).
A CLI or console party that signs stops at the terms exchange against a web partner, with a remedy the web partner cannot follow (`packages/core/src/exchange/signingChecks.ts:266-273`).

The work is in four stages: this model, a core signer over a key handle, the browser identity and its controls, and the saved-exchange format.
This note decides what the later three build on.

Line references are to `staging` at `256e68cf8`.

## What was measured

Driven in Node v26.14.0 on 2026-12-01, against the built `@alcove/core`, with a probe script not kept in the repository:

- `crypto.subtle.generateKey` for ECDSA P-256 with `extractable: false` returns a private key with `extractable` false and a public key with `extractable` true.
- `exportKey` on that private key is refused, as `jwk` and as `pkcs8`, with `InvalidAccessError`.
- The public key exports as a JWK with 32-byte `x` and `y`, the form the certificate body pins.
- An `alcove-signing-cert/v1` certificate self-signed by the non-extractable key, over the signature bytes rebuilt from the spec, is accepted by `parseCertificate`.
- A receipt signature made by that key, over the signer-bound bytes rebuilt from the spec, verifies under `verifyReceiptSignature`, and fails under the other role.
- A CLI identity from `generateSigningIdentity`, signing the same content through `signReceiptContent`, still verifies.
- `structuredClone` of the non-extractable key keeps `extractable` false: the path IndexedDB stores a `CryptoKey` by.
- A v1 certificate given a fifth body member is accepted by `parseCertificate` with the member dropped, and its fingerprint is unchanged.

So core's verifier needs no change to accept a browser-signed receipt.
What has to change is the signing side, which reads the private key as a JWK, and, if the certificate is to say where its key is kept, the certificate format.
The last measurement rules out the cheap form of that: a member outside the versioned body is invisible to the fingerprint and discarded on read.

Browser behavior was not driven here.
The non-extractable key in IndexedDB is measured in Chromium for the SFTP client key (`CREDENTIAL_STORAGE.md`, Browser SFTP client key), and the browser suite runs core's signing path in Chromium.
Stage 2's own unit test makes the first two signing measurements a check.

## 1. How the certificate records where its key is kept

### The facts

- The certificate body is exactly `version`, `algorithm`, `identity` and `publicKey` (`packages/core/src/records/signingIdentity.ts:93-100`, `:219-231`), and nothing in it says where the private key is kept.
- The fingerprint covers the body, including its `version` (`signingIdentity.ts:240-245`, `:259-263`), so any member added to the body changes the fingerprint.
- `SIGNING_CERTIFICATE_VERSION` is one of the six record-format literals reset at 0.9.0, and the canonical release version is `0.9.0-beta.1`, so a change to it bumps its version and adds a migration step (`docs/RELEASES.md:38`, `:48`, `:212`).
- The signed receipt's `version` moves with the certificate format it embeds (`packages/core/src/records/signedReceipt.ts:49-54`), and a receipt migration step may move only what no signature covers (`signedReceipt.ts:56-71`).
- The receipt's signed bytes name each signer by fingerprint, not by certificate body (`signedReceipt.ts:257-275`), so the receipt content domain does not depend on the body's members.
- A browser key and a CLI key differ in who can sign with them.
  The browser key can be used by any script the app's origin serves and by anyone who opens the profile, and Chromium writes its bytes unencrypted to disk (`docs/spec/CREDENTIAL_STORAGE.md:630-637`).
  The CLI key is a plaintext file under owner-only permissions (`docs/SECURITY_DESIGN.md`, Custody and persistence).
  The browser build also has no validated module beneath its signing path (`docs/spec/PROTOCOL.md:1613`).

### The options

- **A. No field.**
  The v1 body is unchanged, and the docs state that a receipt does not say where either key is kept.
  No format change.
  A verifier cannot tell a browser-signed receipt from a CLI one.
- **B. A member in the certificate body, under a new certificate version.**
  The value is fixed when the key is created and covered by the fingerprint a partner pins.
- **C. A member in each signer's block of the receipt.**
  Changes the receipt's signed bytes and its content domain, and is written per run by whoever has the key, so anyone who can sign can also state any value.
- **D. A member in the receipt's unsigned envelope.**
  Covered by no signature, so it is evidence of nothing.

### The choice: B

The certificate body gains `keyStorage`, `"file"` or `"browser"`, under `alcove-signing-cert/v2`.

- **Who writes which.** The CLI and the console write `"file"` for every identity they create from then on.
  The web app writes `"browser"`.
  An existing v1 identity keeps working and is never re-keyed by the change.
- **The certificate's bytes.** v2 bodies have five members, so a v2 certificate has a different fingerprint from a v1 certificate over the same key.
  The signature and fingerprint domains stay at their `v2` labels, since the body's own `version` is inside the bytes both cover (`docs/spec/PROTOCOL.md`, The domain-separated bytes).
- **The receipt.** `SIGNED_RECEIPT_VERSION` moves to `alcove-signed-receipt/v2`, with a step from v1 that moves the version alone, which the receipt's migration rule allows because no signature covers it.
  `RECEIPT_CONTENT_DOMAIN` does not move.
- **The identity file.** `SIGNING_IDENTITY_VERSION` moves to `v2` for a file whose certificate is v2.
  A v1 file is read through a step that moves its version alone; the certificate inside is signed and is never rewritten.
- **The wire.** The terms envelope and the receipt frame admit v1 and v2 certificates; the wire takes no version bump before 1.0.0 (`docs/RELEASES.md:48`).
  A `0.9.0-beta.1` partner refuses a v2 certificate as unreadable, whose message already says to check that both parties run the same version (`signingChecks.ts:254-265`).
- **What a verifier shows.** `alcove verify-receipt` and the web app's verify page show, for each party, where its key is kept: in an identity file, in browser storage, or not stated, for a v1 certificate.
  The row is information, not a check: it changes no verdict, and no flag requires a value.

Why B:

- **What a receipt proves depends on who can sign.**
  A third party reading a receipt today gives a browser-signed one the weight of a file-signed one, which is the mistake the field prevents.
  The gap is one of degree, since the CLI key is a plaintext file too, and a receipt that states the weaker custody serves a mixed pair better than no receipt.
  B gives both the receipt and the statement.
- **Only B fixes the value where the partner pins it.**
  A script that can sign with a browser key cannot make its receipts say `"file"` without a new fingerprint, which the partner's pin refuses.
  Under C, the same script states whatever it likes on each receipt.
- **The value is the creating software's statement, not a proof.**
  A party running modified software can state `"file"` for a browser key.
  That party already controls its own key, so the field guards against a verifier's mistake, not against the signer (`.claude/product-principles.md`, Guard against mistakes, not against the partner).
- **Cost.** One body member and three version literals, each read path keeping the earlier version, against a format that from 0.9.0 has to keep every earlier version readable anyway.

Rejected:

- **A** leaves the verifier unable to see a difference that `CREDENTIAL_STORAGE.md` and `SECURITY_DESIGN.md` already state.
- **C** and **D** state a property of the key on an artifact of the run, where anyone with the key writes it.
- **A v1 body with an optional member**, keeping CLI fingerprints: measured above, the reader drops the member and the fingerprint ignores it.

## 2. Moving the identity between browsers and the CLI

### The facts

- The browser key is created non-extractable, so no page or script can export or copy it (measured above; `CREDENTIAL_STORAGE.md:623-628` for the SFTP key's same rule).
- Browser storage is lost without warning: Safari deletes a site's IndexedDB after about seven days of Safari use without an interaction on the site, `navigator.storage.persist()` is best-effort, storage pressure evicts, and clearing site data removes it (`docs/MANAGED_EXCHANGE.md:1365-1392`).
  The app already asks for persistent storage (`apps/web/src/psi/managed/managedExchangeStore.ts:226-240`).
- The managed-exchange backup restores records and never a key (`CREDENTIAL_STORAGE.md:610-617`).
- A partner whose pin no longer matches refuses at the terms exchange with `PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON` (`packages/core/src/partnerAbortFrame.ts:167`), before any linkage key or payload row moves, and leaves its pin unchanged (`PROTOCOL.md:1595`).
- The browser maps no certificate abort reason to its own copy: `partnerRefusalCopy` knows two PSI reasons and nothing else (`apps/web/src/exchange/useInviterExchange.ts:356-376`).

### The options

- **A. One key per browser profile, never exported or imported.**
  A lost key is a new key, and partners re-pin.
- **B. An exportable key, written into the backup.**
  The key survives a restore, and script in the origin can read the private key and use it anywhere.
- **C. Import a CLI identity file into the browser as a non-extractable key.**
  One key for both, so partners pin once.

### The choice: A

Each browser profile has its own identity, and so does each CLI identity file.
None moves to another.

- **Why not B.** A readable private key changes what an injected script gains from signing in this profile, while the profile is open, to signing as the party from anywhere, indefinitely.
  The SFTP client key took the same line for the same reason.
- **Why not C.** The certificate states `"file"`, and an imported key would then sign from a browser under a certificate that says otherwise, which is the misstatement part 1 exists to prevent.
  A key kept in two places also doubles where it can be read.
- **The cost, and how it is met.** A party who clears site data, changes browser, or restores a backup gets a new fingerprint, and each partner that pinned the old one refuses.
  The loss is explained where it is met, rather than prevented by weakening the key (`.claude/product-principles.md`, Ship the whole feature):
  - **This browser re-keyed.** The browser maps the divergent abort reason to its own copy: the partner has a different signing key on file for this party; a browser whose data was cleared, a different browser, or a restored backup signs with a new key; send the partner this browser's fingerprint over a channel you trust.
    Retry is withheld, since running again stops the same way until the partner re-pins.
  - **The partner re-keyed.** A recurring exchange whose pin the partner's new certificate does not match refuses in the browser, with copy naming the exchange's partner fingerprint setting as the place to replace it once the partner confirms the new value.
  - **A CLI exchange imported into the web app.** The import states that this browser signs with its own key, shows its fingerprint, and says the partner must replace the old one before the first run.
  - **CLI and console messages.** The divergent and absent messages name how a web partner re-keys and how it turns signing on.
- **The key's lifecycle.** The identity is kept in its own store, apart from the recurring exchanges, so clearing or deleting recurring exchanges does not re-key the party.
  It is covered by the same persistent-storage request.

## 3. One identity, one party name

### The facts

- A certificate authorizes exactly the identity it states, compared over the full canonical string, and a party using another name needs another certificate (`PROTOCOL.md:1620`).
- The CLI refuses a run whose own certificate does not authorize the name in its terms, before any linkage key or payload row crosses (`signingChecks.ts:167`).
- The console keeps one identity per mount, bound when it is created, and meets a different name in the terms with a refusal that states both remedies, using the bound name or re-keying, and offers neither as a button ([console-signing-identity-custody.md](console-signing-identity-custody.md#why-a-name-the-terms-do-not-state-is-refused-too-and-guided-rather-than-re-bound)).
- The web app takes the party's name on each exchange, trimmed, as its terms identity (`apps/web/src/exchange/DirectExchangeScreen.tsx:213`; the acceptor's "Your name or agency" field, `apps/web/src/exchange/AcceptorScreen.tsx:1619`).

### The options

- **A. One identity per browser profile**, bound to the name entered when it is created.
- **B. One identity per party name** in the profile, a new one created for each new name.
- **C. One identity per exchange**, as the SFTP client key is.

### The choice: A

One identity per browser profile, bound to one name, on the console's shape.

- **Creation.** The first exchange that asks for a signed receipt creates the identity under the name entered, and shows its fingerprint.
- **A different name.** With signing on, the screen compares the name entered with the bound name before the run starts.
  A difference refuses the signed receipt there, and states the remedies: enter the bound name, run without a receipt, or replace the key from its settings, which warns that every partner must re-pin.
- **More than one name.** A party that signs under two names uses two browser profiles, each with its own key: the browser's form of keeping two identity files.

Why A:

- **One fingerprint per party is what a partner pins.**
  A stable key lets a partner pin once across all of this party's exchanges, one-off and recurring alike.
  C gives every exchange a new fingerprint, so a CLI partner pinning a web party in one exchange has nothing to reuse in the next, and it contradicts the spec's model of one identity reused across exchanges and partners (`PROTOCOL.md:1581`).
- **A typed name should not create a key.**
  Under B a typing variant, "Dept. of Health" for "Department of Health", silently creates a new key and a new fingerprint, which a pinned partner refuses.
  Under A the same variant is caught on this party's own screen before anything is sent.
- **The fewest controls** (`.claude/product-principles.md`, Answer confusion by simplifying): one fingerprint to show, one key to replace, and no list of identities to manage.

The cost is the party that signs under several names from one profile.
That is a stated limit, with B as the follow-on if it is asked for.

## 4. How a one-off exchange pins

### The facts

- Every web exchange runs the authenticated key exchange, so a one-off has the session key the signed-receipt step needs (`apps/web/src/psi/exchangeLifecycle.ts:582-587`).
- With no pin on file, a party adopts the fingerprint presented at the terms exchange, after checking that the certificate verifies and authorizes the partner's agreed identity, and reports it (`PROTOCOL.md:1592`).
  Its anchor is the channel the invitation and shared secret travelled, and nothing else (`SECURITY_DESIGN.md`, Pinned self-signed trust model).
- A one-off web exchange stores nothing (`exchangeLifecycle.ts:565-567`).
- The product principle: a second out-of-band message is no more trustworthy than the invitation, so it adds no protection (`.claude/product-principles.md`, The invitation channel is trusted).

### The options

- **A. Adopt at first contact, always.** No pin field on the one-off screens.
- **B. An optional partner-fingerprint field** on invite and accept, as the CLI's `signing.partner_fingerprint` allows a pin before the first run.
- **C. The inviter's fingerprint in the invitation.** An invitation format change.

### The choice: A

A one-off adopts the partner's fingerprint at the terms exchange and keeps it for that run only.

- **What the operator sees.** The finished exchange shows both fingerprints, this party's and the partner's adopted one, beside the receipt download, which is what a third party needs to verify it.
- **Saving the exchange as recurring.** The adopted fingerprint becomes the recurring exchange's partner pin, so the next run checks the partner against it.
- **A CLI partner that already pinned this party.** Unaffected: its pin is checked on its own side, and this browser's stable key (part 3) is what lets that pin keep working across one-offs.

Why A:

- **The invitation channel is the anchor either way.**
  B asks the operator for a value that, under the principle above, protects no better than the invitation, and C puts the value inside the invitation, where it protects no better than the first contact already does.
- **No field to explain** on two screens whose whole job is to get an exchange started.
- **Recurring exchanges keep the option.**
  The recurring exchange's partner fingerprint setting, needed anyway for re-pinning (part 2), accepts a value before the first run.

## 5. The stage 2 interface

Core signs through a key handle and never reads a private key as a JWK.
The CLI's identity file, its loading, and its permissions are unchanged; only the value it hands to core changes.

### The new type

In `packages/core/src/records/signingIdentity.ts`, exported from `main.ts`:

```ts
/** This party's signer: its certificate, and the platform key that signs for it. */
export interface SigningKeyHandle {
  certificate: SigningCertificate;
  /** ECDSA P-256 private key with the "sign" usage, extractable or not. */
  privateKey: CryptoKey;
}

/** Where the certificate's private key is kept, fixed at creation. */
export type KeyStorage = "file" | "browser";
```

### New functions

- **`createSigningCertificate(identity, keyPair, keyStorage)`** builds and self-signs a v2 certificate from a `CryptoKeyPair`, exporting only the public key.
  It checks the exported coordinates' encoding through `importPublicSigningKey`, the check generation makes now by importing the private JWK (`signingIdentity.ts:295-299`).
  The browser calls it with a non-extractable pair from `generateKey`.
- **`signingKeyHandleFromIdentity(identity: SigningIdentity)`** imports the file's private key once, non-extractable, through `importPrivateSigningKey` (`packages/core/src/records/signingKeys.ts:179-206`), and returns the handle.
- **`assertSigningKeyHandle(handle)`** checks the key's algorithm, curve and `sign` usage, then signs the keypair probe and verifies it under the certificate's public key.
  It is `assertPrivateKeyMatchesPublic` (`signingKeys.ts:248-269`) without the JWK coordinate comparison, and the browser runs it whenever it loads its stored key.

### What it replaces

| Site | Today | Stage 2 |
| ---- | ----- | ------- |
| `generateSigningIdentity`, `signingIdentity.ts:286-314` | builds the v1 certificate from a JWK | `generateP256PrivateJwk` plus `createSigningCertificate(..., "file")`; still returns the `SigningIdentity` file document |
| `CertificateBody`, schemas, `signingIdentity.ts:93-100`, `:150-212` | four members, v1 only | v1 or v2 body, `keyStorage` in v2; the wire schema bounds `keyStorage` to the two literals |
| `signReceiptContent`, `signedReceipt.ts:294-305` | takes `SigningIdentity`, imports `identity.privateKey` per call | takes `SigningKeyHandle`, signs with `handle.privateKey` |
| `SignedReceiptExchangeInputs.identity`, `signedReceipt.ts:605-620`; `exchangeSignedReceipt`, `:659-667` | `SigningIdentity` | `signer: SigningKeyHandle` |
| `RunExchangeOptions.signingIdentity`, `exchange.ts:1295`; its reads at `:1586-1588`, `:1660`, `:1762`, `:2238`, `:2257` | `SigningIdentity`, of which only `.certificate` and the private key are read | `signer?: SigningKeyHandle` |
| `SigningPersist.identity`, `apps/cli/src/protocol.ts:204`, threaded at `:517` | `SigningIdentity` | `signer: SigningKeyHandle` |
| `resolveSigningPersist`, `apps/cli/src/commands/exchange.ts:632` | passes the loaded document on | converts it with `signingKeyHandleFromIdentity` |
| `SIGNED_RECEIPT_VERSION`, `SIGNING_CERTIFICATE_VERSION`, `SIGNING_IDENTITY_VERSION` | v1 | v2, each with the v1 read path in part 1 |
| `SignedReceiptPartyReport`, `SignedReceiptVerdictParty` in `signedReceiptVerification.ts` | no storage row | `keyStorage: KeyStorage \| "not-stated"`, rendered by `apps/cli/src/commands/verifyReceipt.ts` and `apps/web/src/exchange/verifyReceiptModel.ts` |
| `signReceiptContent` re-export, `packages/core/src/testing.ts:307` | identity | handle |

Unchanged: `parseSigningIdentity`, `serializeSigningIdentity`, `loadSigningIdentity` and `saveSigningIdentity` (`apps/cli/src/signingIdentityFile.ts:179-238`), `alcove fingerprint`'s create-or-reuse (`apps/cli/src/commands/fingerprint.ts:260-392`), every verifier, and every refusal.

### Its tests

- A receipt signed through a non-extractable key verifies with `verifyDualSignedRecord`, beside a CLI-signed counterpart.
- A CLI identity file of each version still loads, signs and verifies.
- A v1 certificate and a v1 receipt still read, and report `not-stated`.
- New vectors for a v2 certificate and a v2 receipt, from `generate-signing-cert-vectors.mjs` and `generate-signed-receipt-vectors.mjs`, beside the v1 vectors kept as read-only.

## 6. Sizes

Projected non-test changed lines, estimated from the call sites above and the size of what each stage touches; working figures, not measurements.

- **Stage 2, core signer and the v2 certificate: about 650.**
  Core about 350, the CLI about 120, the web verify page about 50, spec and docs about 130.
  No split.
- **Stage 3, browser identity and controls: about 1,250, split in two.**
  - **3a, about 750:** the browser key store, creating, showing and replacing the identity, the bound-name check, signing one-off invite and accept, and the receipt download with both fingerprints.
  - **3b, about 450:** the browser's copy for the certificate refusals, the absent and divergent reasons first, with Retry withheld; the CLI and console absent and missing-name messages naming how a web partner signs; `SECURITY_DESIGN.md`, `COMPLIANCE.md`, `WEB_APP.md` and `CREDENTIAL_STORAGE.md`.
- **Stage 4, the saved exchange: about 1,150, split in two.**
  - **4a, about 750:** the record's signing block and partner pin, the next record version (`alcove-managed-exchange/v7`, `docs/RELEASES.md:234`) and its migration step, lifting the refusal of a secret beside a signing block (`docs/spec/MANAGED_EXCHANGE_RECORD.md:162-169`), the import and export of the block, and a scheduled run that signs and files its receipt.
  - **4b, about 400:** a recurring exchange's receipt setting and partner fingerprint setting, the list's state for a pin the partner no longer matches, the import's statement of the new fingerprint, and the docs the item names.

The recurring exchange's receipt setting is in 4b rather than 3: offering it before the record can keep it would ship a setting that does nothing.

## Not decided here

- **A record of this party's own fingerprint in each recurring exchange.**
  It would let the browser warn before a run that its key changed since the last one, instead of at the partner's refusal.
  Not required by the work; proposed for the maintainer to scope or defer.
- **What the FIPS claim says about a browser-signed receipt.**
  Stage 3b states it, from [receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md#what-a-scoped-fips-claim-may-and-may-not-say-about-receipt-signing), which already says the browser build has no module beneath it.

## See also

- [PROTOCOL.md](../spec/PROTOCOL.md#signing-identity-and-certificate-pinning) - the certificate, the pin, and identity binding
- [EXCHANGE_RECORD.md](../spec/EXCHANGE_RECORD.md#signed-receipt) - the signed receipt's bytes and file
- [CREDENTIAL_STORAGE.md](../spec/CREDENTIAL_STORAGE.md#browser-sftp-client-key) - the browser key pattern this one follows
- [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#receipt-signing-identities) - custody and the pinned self-signed trust model
- [signing-identity-custody.md](signing-identity-custody.md) - the CLI's identity resolution
- [console-signing-identity-custody.md](console-signing-identity-custody.md) - the console's identity, and its bound-name refusal
- [receipt-signing-fips-boundary.md](receipt-signing-fips-boundary.md) - the module boundary of receipt signing
