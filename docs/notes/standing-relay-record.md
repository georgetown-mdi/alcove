---
title: "Standing Relay Run Record"
---

# How far the relay reference is verified

_Status: measured, with the parts that have not run on the project's relay host named as such.
This note records what ran, where and when, for the reference in [`infra/relay/`](../../infra/relay/README.md).
The measurement the reference implements is in [webrtc-relay-deployment.md](webrtc-relay-deployment.md), and the delivery decision is in [standing-relay-delivery.md](standing-relay-delivery.md).
A claim beyond this record is one to check in your own environment.
See [docs/notes/README.md](README.md)._

## The install paths

- The docker path runs end to end on an instance launched from [`aws/provision.md`](../../infra/relay/aws/provision.md), with `verify.sh` passing every probe.
- **The live run of 2026-09-03/04** was on the relay instance:
  - `verify.sh`, at the end of `install.sh`, gave 6 pass, 0 fail and 0 unclear.
  - `certs/renew.sh` obtained a real Let's Encrypt certificate by DNS-01 through Cloudflare, and `certs/deploy-hook.sh` deployed it.
  - `aws/external-ip.sh` ran on the instance.
- The podman/Quadlet path and the per-exchange secrets table run on stand-in hosts beside coturn 4.18.0, not on a relay instance.
- The registrar, the lapse sweep, and `max-allocate-lifetime` run beside coturn 4.18.0 on a docker host and a podman host, both installed by `install.sh`.

## The 443 front

- [The 443 front](../../infra/relay/README.md#the-443-front) is installed on the project's relay host and passed `verify.sh` through it (13 checks), with signaling answering on 443, in its one-hop form.
- Not yet measured there:
  - its route hop;
  - the registrar behind it with the client's address in the PROXY header;
  - its TURN server terminating TLS and passing the client's address to coturn;
  - a relayed exchange from a 443-only client.
- Driven in Docker on 2026-11-29:
  - coturn 4.19.1 taking a PROXY v1 header on its `tcp-proxy-port`, and using the header's address as the client's;
  - [coturn's settings](../../infra/relay/README.md#coturns-settings);
  - `verify.sh`'s TLS-floor probe against the front.
- Its tests under `scripts/` drive `render-front.sh` and hold the template to coturn's listener, not nginx.
- The registrar's tests drive its PROXY header reader with a header written by the test.
- `stun-binding.py`'s tests drive it against a STUN answer written by the test, not by nginx or coturn.
- `verify.sh`'s two UDP 3478 requests were measured on 2026-12-25 against coturn 4.19.2 built from its release tag in a dev container, not against the live relay or through its cloud firewall.

## The OS update

[The OS update](../../infra/relay/README.md#os-updates) has not yet run on the project's relay host, so where the host records its release lock, and what its first run restarted, are not yet recorded here.

## What `verify.sh` covers

`verify.sh` probes the allocation and its refusals, not exchange traffic, unless `ALCOVE_RELAY_VERIFY_PEER` names a responsive peer.
What a relayed exchange through this relay covers is in [standing-relay-delivery.md](standing-relay-delivery.md).

## The WebSocket relay

- **On the project's relay host, 2026-10-19.** [The WebSocket relay](../../infra/relay/README.md#the-websocket-relay), its unit, its route on the front and its `verify.sh` probe ran, installed from the promoted `main` by the host pull and `install.sh`.
  - The probe passed through the front (25 checks, none failing): two sockets paired and a 32-byte message crossed.
  - nginx loaded the front's WebSocket relay server there.
  - From the public internet the upgrade at `/relay` was answered 101 and at another path 404.
- **On the project's relay host, 2026-10-25.** The front's bound counted the address the PROXY header names.
  - 8 sockets from the host's private address and one from `127.0.0.1` were upgraded.
  - A ninth from the private address was closed during the TLS handshake.
  - With the bound removed, that ninth socket was upgraded.
- **In the tests.** They drive `websocket-pair.py` against the relay itself, started as its unit starts it, behind a TLS server the test runs in the front's place, with keys `register-exchange.sh` wrote.
  They drive `websocket-address-limit.py` against it behind such a server holding a bound for each address of its own.

## The counts publisher and the alarms

- [The counts publisher and the alarms](../../infra/relay/README.md#monitoring) ran on the project's relay host on 2026-10-15.
- [The playbook's responses](../../infra/relay/PLAYBOOK.md#responses) have not yet run there, and `alcove-relay-busy-refusals` is not yet created there.
- The tests drive the publisher against a stubbed `aws` and hold its timer out of the busy hours.

## The traffic budget

- [The traffic budget](../../infra/relay/README.md#the-traffic-budget) has not yet run on the project's relay host.
- Its tests drive the script with the clock, the counters and `systemctl` replaced.
- coturn's `stun-only` was measured on 2026-12-23 against 4.19.2 built from its release tag, not the pinned image.
