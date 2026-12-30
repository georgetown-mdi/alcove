# Files a served build wrote

Each directory is a served build: `v<version>/` a shipped release, and `page-<commit>/` a page production served.
A release directory holds `alcove.yaml` and key files as that release's CLI wrote them,
and a page directory holds the ones that page wrote.
`shippedStoredFormats.repository.test.ts` in `packages/exchange-file/test/` (the `alcove.yaml` files)
and `shippedStoredFormats.test.ts` in `packages/session/test/` (the key files) read every one at the current build
([EXCHANGE_FILE.md](../../../docs/spec/EXCHANGE_FILE.md#reading-what-a-shipped-build-wrote)).
Beside each file, `<name>.expected` is what every build must read from it,
so a reader change that still parses the file but reads a field differently fails too.
A failure there is a change to how one of the two files is read, not a fixture to edit.
The one exception is a field a later build adds with a default for its absence:
that field is added by hand to each expected file it appears in, and nothing else changes.

The test also reads the release headings of `CHANGELOG.md`,
and fails for each release from `0.9.0-beta.1` on that has no directory here.
To add a release:

1. Build the CLI from the release branch's head, which is the code the release tags ([RELEASES.md](../../../docs/RELEASES.md#5-add-the-releases-stored-files)).
2. Run it as the section below does for `v0.9.0-beta.1`, and copy the files it writes into `v<version>/`, replacing secrets and the scratch folder as that section states.
3. Run `npx vitest run --root packages/exchange-file test/shippedStoredFormats.repository.test.ts` outside CI, and `npx vitest run --root packages/session test/shippedStoredFormats.test.ts`; each writes the missing expected files of the kind it reads and compares the rest. Then check that each field the release wrote appears in the new ones with the value it wrote.
   Never add `-u`, which rewrites the earlier releases' expected files to match the current build. In CI a missing expected file fails the test.
4. Add a section for the release below.

No check names a missing page directory: a production deploy is a push to `main`, which no file here records.
When a promotion of `main` changes what the page writes, add a `page-<commit>/` directory for the promoted commit:

1. Export that commit into a scratch folder outside the repository (`git archive`) and install it with `npm ci`. Every package is read as TypeScript source, so none is built.
2. In that tree, call the page's own writers from a test file under `apps/web/test/unit/` with the inputs the sections below list, run it with `npx vitest run --project unit` from `apps/web`, and copy the files it writes into `page-<commit>/`.
3. Write and check the expected files as step 3 above does.
4. Add a section below naming every served commit the directory covers.

## v0.9.0-beta.1

Written by the release's CLI, built from the `v0.9.0-beta.1` tag and run on the two CSVs in `test_data/`:

- `init-filedrop.alcove.yaml`: `alcove init --channel filedrop`.
- `invite-offline-sftp.alcove.yaml`: `alcove init` with an `sftp://` URL and a CSV, then an offline `alcove invite`.
- `accept-offline.alcove.yaml`, `accept-offline.alcove.key`: an offline `alcove accept` of a filedrop invitation, whose connection block the release writes as an sftp placeholder.
- `invite-offline.alcove.key`: the offline `alcove invite` of that invitation.
- `exchanged-inviter-filedrop.alcove.yaml`, `exchanged-acceptor-filedrop.alcove.yaml`, and their key files: each party's files after one `alcove exchange` over a shared folder.
  The acceptor's connection block was replaced by hand with that folder before the run, as an operator fills it in.
- `initiator-rotation.alcove.key`: the release's `serializeKeyFile` on the fields its initiator's rotation write composes under a `token_max_age_days` policy, before the partner's confirmation, with a relay registration pending.
- `rotation-in-flight.alcove.key`: the same serializer on the accepted key file with the responder's marker added.

Two kinds of value were replaced after the run, and no field:
each shared secret and history verifier by an obviously fake value of the same form,
and the run's scratch folder by `/srv/alcove/exchange`.
No webrtc `alcove.yaml` is here: the release's online accept could not reach its own broker on loopback in the container these were made in.

## v0.9.0-beta.2

Written by the release's CLI, built from the release branch's head and run on the two CSVs in `test_data/`, as `v0.9.0-beta.1` was.
It holds the same eleven files, made the same way, and the accepting side's `accept-offline.alcove.yaml` was made with the second CSV given.
The key files differ from `v0.9.0-beta.1`'s in one way: a key file that came from an invitation holds `invitationVerifier` and is written at `version` 2, so `invite-offline`, `accept-offline`, `exchanged-inviter`, `exchanged-acceptor`, `initiator-rotation` and `rotation-in-flight` all hold it.
The last two come from `serializeKeyFile` with the fields a rotation write composes, as `v0.9.0-beta.1`'s did, and keep the verifier a rotation carries forward.
Each verifier and shared secret was replaced as in `v0.9.0-beta.1`, and the run's scratch folder by `/srv/alcove/exchange`.

Three more files hold the entries only that release wrote, which every later build reads past ([Removed settings](../../../docs/spec/EXCHANGE_FILE.md#removed-settings)).
They were written by the release's own code, exported from the tag and run in Node, for two parties named Agency A and Agency B:

- `upgraded.signing-key.json`: Agency B's P-256-only key after `alcove signing fingerprint --upgrade`, holding `succession`.
  Its keys were made for this file and sign nothing else.
- `moved-pin-filedrop.alcove.yaml`: `exchanged-inviter-filedrop.alcove.yaml` with a `signing` block, after `persistPartnerCertificateMove` recorded the move to that key, holding `signing.partner_predecessor`.
- `moved-pin.saved-exchange.json`: the web app's saved exchange with Agency B, after `applyManagedExchangePartnerCertificateMove` recorded the same move, holding `partnerPredecessor`.
  Its backup (`serializeManagedExchangeArtifact`) is the same document.

## v0.9.0-beta.3

Written by the release's CLI, built from the release branch's head and run on the two CSVs in `test_data/`, as `v0.9.0-beta.1` was.
It holds the same eleven files, made the same way, with these differences:

- The offline pair (`invite-offline.alcove.key`, `accept-offline.alcove.yaml` and its key file) comes from an invitation that names no connection, for which the release writes the sftp placeholder.
  From a filedrop invitation it writes the shared folder's name alone, which it refuses to read until the operator gives its full path.
- `initiator-rotation.alcove.key` takes its fields from the CLI's `rotationWriteContents`, on obviously fake secrets, before `serializeKeyFile`.

Two more files hold what only this release writes, each at the `format_version` it needs:

- `accept-common-id.alcove.yaml`: an offline `alcove accept` of terms with a `common_id` field, on `fake_data_2.csv` with a made-up `Medicaid ID` column added, at version 4.
  The inviter's terms had the field and a key that reads it added by hand.
- `invite-allowed-blank-column.alcove.yaml`: an offline `alcove invite --allow-blank-column Zip` on `fake_data_1.csv` with that column emptied, at version 5, holding `allowed_blank_columns`.

Each verifier and shared secret was replaced as in `v0.9.0-beta.1`, and the run's scratch folder by `/srv/alcove/exchange`.

## The page's files

Each page directory holds the same six files, written by that commit's own page code run in Node, on the CSVs in its `test_data/`.
Each shared secret and fingerprint was passed in as an obviously fake value of its form, so nothing was replaced after the run.

- `inviter-download-sftp.alcove.yaml`, `inviter-download-filedrop.alcove.yaml`: the exchange file the inviter's page downloads for a command-line run.
  `generateInvitation` on `fake_data_1.csv` with an sftp or filedrop endpoint, then `mintExchangeFile` on `exchangeFileInputFor` of that invitation.
- `cron-export-inviter.alcove.yaml`, `cron-export-inviter.alcove.key`: the command-line export of a saved webrtc exchange, `composeManagedCronExport` on the record `buildManagedDeposit` and `buildManagedExchangeRecord` make for the inviting side, with no relay and no max age.
- `cron-export-acceptor.alcove.yaml`, `cron-export-acceptor.alcove.key`: the same export for the accepting side, terms from `fake_data_2.csv`, under an invitation naming a relay and registrar, with allowed relays, an own TURN relay, a 90-day max age, a retention note, a signed run's fingerprints, and a relay registrar enrollment pending.
  The `0.9.0-beta.1` page writes no `signing` block for that deposit.

### page-a13324ef6

The `v0.9.0-beta.1` tag's commit, which production served from the release's deploy and its push to `main`.
Production then served `df99b9e14` and `d6d0dab17`, whose page sources differ from it only in `packages/linkage-terms/src/linearRegex.ts`, which no writer reaches, and whose lockfiles hold the same `yaml` and `zod`, so this directory covers them too.

### page-b88e017e1

The build production served from the push to `main` of 2026-12-07, as that commit's `pages_deploy.yaml` run and its signed manifest name it.

### page-fa83f9ffc

The build production served from the push to `main` of 2026-12-27.
`buildManagedDeposit` here also takes `retiredInvitationSecret`, the history entry of the invitation's secret.
Each side passed an obviously fake verifier that expires at `2026-12-10T13:00:00.000Z`, an hour after the deposit's instant, and each key file holds it in `rotationHistory`.
Between `page-b88e017e1`'s commit and this one, production also served `cdf6531e2`, `31e03189c`, `b7f64e1bd`, `3aa874632`, and `ee235166c`.
Each of them, given this directory's inputs and date, wrote the same six files byte for byte, so this directory covers them too.
All but `ee235166c` read `@alcove/core` (the library, then one package) and `@alcove/cli-contract` as built output, so those two packages were built in each tree before its writers ran.
