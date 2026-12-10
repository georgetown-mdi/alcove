# Files a shipped release wrote

Each directory is a shipped release.
It holds `alcove.yaml` and key files as that release's CLI wrote them,
and `shippedStoredFormats.test.ts` reads every one at the current build
([EXCHANGE_FILE.md](../../../../../../docs/spec/EXCHANGE_FILE.md#reading-what-a-shipped-build-wrote)).
A failure there is a change to how one of the two files is read, not a fixture to edit.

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
