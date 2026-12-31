---
title: "Alcove Network and Firewall Requirements"
---

# Network and firewall requirements

This page is for the network or firewall team of an organization where someone runs Alcove, software by which two organizations find the records they have in common. It lists what each way of running it connects to, by host, port, protocol and direction, and what works behind an HTTP proxy or with only TCP 443 out.

Every link an Alcove deployment opens, by role. "Out" means the named party opens the connection; "in" means it accepts one. A default port is the one used when the configuration names none. Each row links to the field or command that sets it, which is the authoritative statement. What each service's operator can observe is in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe), and which links have the application-layer encryption is in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security).

Not documented for any role: the ports and transports of a direct (non-relayed) WebRTC path between the two parties, and whether a WebRTC exchange works on an IPv6-only network. What works behind an explicit HTTP proxy, or with only TCP 443 out, is in [Behind an HTTP proxy, or with only TCP 443 out](#behind-an-http-proxy-or-with-only-tcp-443-out). How a coordination-server certificate failure is reported when the connection went through a proxy is in [WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect).

To restrict the container's outbound traffic for an SFTP or shared-folder exchange, see [Restricting the container's outbound network access](RUNNING_THE_CONTAINER.md#restricting-the-containers-outbound-network-access); no tested allowlist for a WebRTC exchange is documented. What to set on a network that intercepts TLS is in [When a WebRTC exchange does not connect](WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect).

## Installing and updating

Getting Alcove, a newer release of it, or the means to check one opens these, all out on TCP 443.

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Docker Hub: `registry-1.docker.io`, `auth.docker.io`, `production.cloudfront.docker.com` | HTTPS, TCP 443 | Out | The container image, which the Windows setup scripts ask for here first, and the Helm chart | [Install and run](../site/guides/cli-install.md#install), [Installing with Helm](RUNNING_THE_CONTAINER.md#installing-with-helm) |
| GitHub Container Registry: `ghcr.io`, `pkg-containers.githubusercontent.com` | HTTPS, TCP 443 | Out | The same image and chart, in place of Docker Hub | [Install and run](../site/guides/cli-install.md#install); for the setup scripts, `ALCOVE_IMAGE_REGISTRY` ([The image download is refused](../support/windows-network-filedrop/troubleshooting.md#the-image-download-is-refused)) |
| GitHub: `github.com`, `release-assets.githubusercontent.com` | HTTPS, TCP 443 | Out | The native Windows installer, the Windows setup scripts, the release's other files, and the source for a tag check | [Installing on Windows without a container](NATIVE_INSTALL.md#for-your-account), [Get it and run it](../support/windows-network-filedrop/README.md#get-it-and-run-it), [Source integrity](VERIFYING_A_RELEASE.md#source-integrity) |
| GitHub's API and attestations: `api.github.com`, `tuf-repo.github.com`, `tmaproduction.blob.core.windows.net` | HTTPS, TCP 443 | Out | The attestation `gh attestation verify` checks, and the maintainers' signing keys | [Build provenance](VERIFYING_A_RELEASE.md#build-provenance), [Source integrity](VERIFYING_A_RELEASE.md#source-integrity) |
| Sigstore: `tuf-repo-cdn.sigstore.dev` | HTTPS, TCP 443 | Out | The trust root Cosign checks signatures against, unless `--trusted-root` names a file that holds it. `gh attestation verify` asks for it too | [Verifying without internet access](VERIFYING_A_RELEASE.md#verifying-without-internet-access) |
| The tools' own downloads: `www.docker.com`, `cli.github.com` | HTTPS, TCP 443 | Out | Docker Desktop and the GitHub CLI. The GitHub CLI's installers are release downloads, from the hosts in the GitHub row | [Install and run](../site/guides/cli-install.md#install), [Check the installer](NATIVE_INSTALL.md#check-the-installer) |

`release-assets.githubusercontent.com`, `tuf-repo.github.com` and `tmaproduction.blob.core.windows.net` were seen on 2026-12-30, by following release downloads with `curl` and running `gh attestation verify` on the Windows installer, and `production.cloudfront.docker.com` in a Docker Hub download in December 2026. The list has not been tried behind a firewall.

`github.com`, `api.github.com`, `cli.github.com` and `pkg-containers.githubusercontent.com` answered on 2026-12-31, though no download from them was followed that day. `registry-1.docker.io`, `auth.docker.io`, `ghcr.io`, `www.docker.com` and `tuf-repo-cdn.sigstore.dev` have not been checked: the network this list was made on blocks them. GitHub explains [how to get a list of its domain names](https://docs.github.com/en/get-started/using-github/allowing-access-to-githubs-services-from-a-restricted-network), and warns that the list is not complete.

The registries and GitHub can use further hosts that are not listed here, so also allow a host your firewall or proxy log shows as refused. No host is listed here for Docker Engine, Podman, Cosign, or the Windows Subsystem for Linux that Docker Desktop asks to install.

A machine without internet access can be given the files another way: [Verifying without internet access](VERIFYING_A_RELEASE.md#verifying-without-internet-access) says how to carry an image to it and check it there, though not how to load it into Docker, and the Windows setup scripts [do not use an image loaded from a file](../support/windows-network-filedrop/troubleshooting.md#an-image-file-from-your-partner-does-not-replace-the-download).

## CLI over SFTP

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| SFTP server | SSH, TCP 22 | Out | The SSH session and the exchange's files | [`connection.server`](EXCHANGE_REFERENCE.md#connectionserver) |
| DNS resolver | DNS, UDP and TCP 53 | Out | The server's name; nothing when the server is named by address | The host, or `--dns` ([An allowlist for an SFTP exchange](RUNNING_THE_CONTAINER.md#an-allowlist-for-an-sftp-exchange)) |
| Provisioning endpoint | HTTPS, 443 | Out, before each run, online invite, accept or quick exchange | A request to start the server, with optional credentials | [On-demand server provisioning](EXCHANGE_REFERENCE.md#on-demand-server-provisioning) |

`alcove doctor host-key` dials the same SFTP endpoint and sends no credential ([CLI.md](CLI.md#reading-a-host-key-with-doctor-host-key)).

## CLI over a shared folder

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| The shared folder | A mount; the host performs any network file access | None from the container | The exchange's files | [`connection.path`](EXCHANGE_REFERENCE.md#connectionpath) |
| SMB file server, for `alcove doctor probe` only | SMB, TCP 445 | Out | The account's credentials and test file operations | [Checking a network shared folder](CLI.md#checking-a-network-shared-folder) |

## CLI over WebRTC

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Coordination server | `wss:`, TCP 443; `ws:` and 80 with `secure: false` | Out | Rendezvous ids derived from the shared secret, session descriptions, candidate addresses | [`connection.server`](EXCHANGE_REFERENCE.md#connectionserver) |
| Web app's `/alcove.json` | HTTPS, or HTTP for an `http://` address; the address's port | Out, once, on `alcove invite` given a web app's address | One request; nothing about the exchange | [Inviting over WebRTC](CLI.md#inviting-over-webrtc) |
| STUN server | STUN, the url's port; default `stun:stun.l.google.com:19302`; transport not documented | Out | A query for the host's public address | [STUN, and what it discloses](CLI.md#stun-and-what-it-discloses) |
| TURN relay | `turn:` 3478, UDP then TCP (TCP alone with `?transport=tcp`); `turns:` 5349, TLS | Out, on the first TURN url the run lists | A derived or configured credential, and the WebRTC channel when relayed | [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn), [`connection.allowed_relays`](EXCHANGE_REFERENCE.md#connectionallowed_relays) |
| Cloudflare's TURN credential API, `rtc.live.cloudflare.com` | HTTPS, 443 | Out, only where a `turn` entry names Cloudflare as its provider: as the run is prepared, before a later connection attempt that would outlast the credential, and on `alcove relay check` | Your own Cloudflare account's TURN key id and API token; the credential it issues | [`connection.turn`](EXCHANGE_REFERENCE.md#connectionturn) |
| WebSocket relay | `wss:`, 443 | Out, as the run starts waiting for the partner | The exchange id and role; the exchange's messages when no WebRTC path opens | [`connection.websocket_relay`](EXCHANGE_REFERENCE.md#connectionwebsocket_relay) |
| Relay registrar | HTTPS, 443; the url's port when it names one (the reference registrar's own is 8443) | Out: `alcove relay enroll`; after each run that rotates the key; before contacting the partner when the last registration is unconfirmed; before connecting at an invitation's registrar; and on `alcove relay check` where the run would enroll there | The exchange id and its relay key (a rotation signed with the key it replaces); the relay-owner token on `relay enroll` only | [Registering the relay key at your relay](CLI.md#registering-the-relay-key-at-your-relay) |
| Provisioning endpoint | HTTPS, 443 | Out, before each run, online invite, accept or quick exchange | A request to start the server, with optional credentials | [On-demand server provisioning](EXCHANGE_REFERENCE.md#on-demand-server-provisioning) |
| Partner's computer | WebRTC data channel; ports not documented | Both, by ICE | The exchange, under application-layer encryption | -- |

To find which of these a failed run could not reach, see [When a WebRTC exchange does not connect](WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect) and [Checking the relay of a WebRTC exchange](CLI.md#checking-the-relay-of-a-webrtc-exchange).

## Console

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Operator's browser | HTTP, `127.0.0.1:3000` on the host to container port 3000 | In | The web page and the job API, including any pasted SFTP credential | `-p`, `PORT` ([Running the container](CONSOLE.md#running-the-container)) |
| Each endpoint of the exchange's channel | As the CLI rows above | Out | As above | [Authoring the SFTP connection](CONSOLE.md#authoring-the-sftp-connection), [Running a WebRTC exchange](CONSOLE.md#running-a-webrtc-exchange) |

Given a web app's address, the console reads that app's `/alcove.json` once, as `alcove invite` does. Who can reach the inbound port is decided by the publish binding ([Reachable only where you publish it](CONSOLE.md#reachable-only-where-you-publish-it)).

## Browser

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Web application host | HTTPS, or HTTP for a site served over `http` | Out | The static site | The site's address |
| Coordination server | `wss:` for a site served over `https`, `ws:` over `http` | Out | As for the CLI | `VITE_SIGNALING_SERVER_URL` ([Coordination server](DEPLOYMENT.md#coordination-server)), the exchange's Connection settings, or the invitation |
| STUN server | Default `stun:stun.l.google.com:19302`, only where the run lists no STUN server: neither the exchange's Connection settings nor the invitation names one, or the only one named is the default relay's and the Allowed relays leave its TURN relay out | Out | A query for the browser's public address | [Connection settings](WEB_APP.md#connection-settings) |
| TURN relay, WebSocket relay, registrar | As for the CLI | Out | As for the CLI | [Connection settings](WEB_APP.md#connection-settings), [The default relay](DEPLOYMENT.md#the-default-relay), the invitation |
| Partner's computer | WebRTC data channel; ports not documented | Both, by ICE | The exchange, under application-layer encryption | -- |
| SFTP relay, for an SFTP exchange | `wss:`, 443 unless the url names a port | Out, as each SFTP run starts | The SSH session to the SFTP server, and inside it the sign-in and the exchange's files | The browser's own SFTP relay setting, the invitation, or the saved exchange ([WebSocket-to-TCP proxy](DEPLOYMENT.md#websocket-to-tcp-proxy)) |

A browser that cannot reach its TURN relay reports it as in [A relay that could not be reached](DEPLOYMENT.md#a-relay-that-could-not-be-reached). A browser opens no connection to an SFTP server itself: it reaches the server through the SFTP relay.

## The project's coordination server and relays

An exchange that uses the project's own services reaches them at these names, all on one host. It uses the relays and the registrar only on the terms in [PRIVACY.md](../PRIVACY.md#hosted-web-application).

| Name | Protocol and port | Service |
| ---- | ----------------- | ------- |
| `signal.alcoveproject.org` | `wss:`, TCP 443 | Coordination server |
| `turn.alcoveproject.org` | `turns:`, TCP 443; STUN, UDP 3478 | TURN relay and its STUN server |
| `relay.alcoveproject.org` | `wss:`, TCP 443 | WebSocket relay |
| `registrar.alcoveproject.org` | HTTPS, TCP 443 | Relay registrar |

**On a network that allows hosts by name, allow the earlier names too.** `signal.data-bridge.org`, `turn.data-bridge.org`, `relay.data-bridge.org` and `registrar.data-bridge.org` lead to the same host on the same ports. They still answer for invitations, saved exchanges and `alcove.yaml` files made earlier, and will be withdrawn 90 days after 0.9.0 is published. Allow both sets until then.

**Before then, change what names the earlier addresses.** Both sets of names reach the same services, so you and your partner need not change at the same time.

- **An `alcove.yaml`:** in its `connection:` block, change `data-bridge.org` to `alcoveproject.org` wherever it appears. It can be in `server.host`, `stun`, `turn`, `websocket_relay`, `relay_registrar`, `invitation_relay` and `allowed_relays`.
- **A saved exchange in the web application:** it keeps the coordination server it was made with. On the exchange's page, change **Coordination server** under **Connection settings**, any earlier relay address entered there, and any earlier name in its Allowed relays. A relay address that came from your partner's invitation changes only when you accept a new invitation. **Use this site's relay server** needs no change: it follows the site.
- **An invitation:** it keeps the addresses it was made with. For the new ones, the inviter makes the changes above and then creates a new invitation.

**If a browser exchange that names the earlier relay cannot connect,** turn on **Use this site's relay server** in its Connection settings, or accept a new invitation that names the new addresses. With that setting off, the browser does not register the exchange at a relay named by its earlier address, so the relay admits it only if the partner's side registered it.

## Coordination-server operator

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Parties, browsers and CLIs | `wss:` through a TLS reverse proxy; the broker itself listens on `--port` or `ALCOVE_BROKER_PORT`, default an ephemeral port on `127.0.0.1` | In | Signaling messages | [packages/peerjs-broker/README.md](../packages/peerjs-broker/README.md), [Hardening the coordination server](DEPLOYMENT.md#hardening-the-coordination-server) |

The project's own broker is reached on TCP 443 through its relay host's front and on 8443 ([The project's hosted web deployment](../infra/hosted/README.md#the-projects-hosted-web-deployment)).

## Relay operator

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| TURN clients | The port the published TURN url names; the reference relay takes TURN over TLS on its 443 front | In | Allocations, and the relayed WebRTC channel | [infra/relay/README.md](../infra/relay/README.md#the-443-front) |
| Registrar clients | HTTPS, 443 under a name of its own, otherwise `ALCOVE_RELAY_REGISTRAR_PORT` (8443 where unset; 8444 in `relay.env.example`, beside the broker) | In | Enrollments, rotations, revocations | [infra/relay/README.md](../infra/relay/README.md#the-registrar) |
| Peers of a relayed allocation | UDP, 49152-49200 in the reference (`ALCOVE_RELAY_MIN_PORT`, `ALCOVE_RELAY_MAX_PORT`) | In and out | The relayed WebRTC channel | [infra/relay/aws/provision.md](../infra/relay/aws/provision.md#ports) |
| WebSocket relay clients | `wss:`, 443, behind the 443 front | In | Paired parties' messages | [infra/relay/README.md](../infra/relay/README.md#the-websocket-relay) |
| STUN clients | UDP 3478 | In | A query for the party's public address, and the answer | [infra/relay/README.md](../infra/relay/README.md#stun-over-udp) |

TURN clients of the reference relay reach it over TLS on the 443 front. UDP 3478 answers STUN, which a party uses to learn its public address, and its relay range carries peer traffic whatever transport the client arrived on.

## SFTP relay operator

| Endpoint | Protocol and default port | Direction | What crosses it | Where configured |
| -------- | ------------------------- | --------- | --------------- | ---------------- |
| Browser parties | `wss:` through a TLS reverse proxy on 443; the relay's image listens on 8080 | In; an upgrade from any other origin is refused | The SSH session, forwarded unread | `--allowed-origin` ([The relay's reference configuration](DEPLOYMENT.md#the-relays-reference-configuration)) |
| The SFTP server | SSH, the port `--target` names | Out, one connection for each browser party | The same SSH session | `--target` |

## Behind an HTTP proxy, or with only TCP 443 out

These are WebRTC exchanges measured on local container networks, with one party restricted and the other on an open network. A browser invited and the command line app accepted. The proxy passed `CONNECT` to port 443 and did not open TLS.

| Restricted party | Its only way out | Outcome | Path | What to set |
| ---------------- | ---------------- | ------- | ---- | ----------- |
| Command line app | An explicit HTTP proxy | Completes | WebSocket relay | `HTTPS_PROXY` |
| Browser | An explicit HTTP proxy | Completes | TURN over TLS | The proxy, in the browser's settings |
| Command line app | TCP 443 | Completes | TURN over TLS | No setting |
| Browser | TCP 443 | Completes | TURN over TLS | No setting |

What the network and the exchange need:

- **Every service on 443.** In these runs the web app, the coordination server, the relay registrar, TURN over TLS, and the WebSocket relay were all on port 443. [The project's relay](../infra/hosted/README.md#the-projects-hosted-web-deployment) serves TURN over TLS and the WebSocket relay there.
- **The network rule.** Behind a proxy, allow `CONNECT` to port 443 of those hosts; the proxy looks up their names. With only TCP 443 out, allow it to those hosts and keep name lookups working.
- **A relay the exchange names.** The browser's invitation named the TURN relay, its registrar, and its WebSocket relay. On a site that offers [its default relay](DEPLOYMENT.md#the-default-relay) switched off, the inviter turns on **Use this site's relay server** in Connection settings.

The command line app behind a proxy:

- **Set `HTTPS_PROXY`** to the proxy's address ([what goes through it, and the line that names it](WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect)). In a container, pass it with `--env HTTPS_PROXY=http://proxy.example:8080`. The measured run also set `HTTP_PROXY` to the same address and `NODE_USE_ENV_PROXY=1`, Node's own switch for the same proxy. The exchange moved to the WebSocket relay about 40 s after the run started, and its TURN connection did not go through the proxy.
- **List internal hosts in `NO_PROXY`.** Vault, a coordination server or a relay on your own network is otherwise asked for through the proxy.
- **With no proxy used** it does not connect. It exits 69 with `Could not connect to the coordination server.` after its `--peer-timeout`, which the run set to two minutes.
- **The console** passes the proxy variables on to the command line app and uses them itself ([CONSOLE.md](CONSOLE.md#running-the-container)).

Not measured:

- an SFTP or shared-folder exchange behind a proxy;
- a proxy that opens TLS or asks for a password;
- both parties restricted at once;
- an exchange from a real restricted network, such as an agency's, through the project's own relay;
- `HTTPS_PROXY` with no WebSocket relay in the exchange;
- a command line party that invites, a browser that accepts, or a browser other than Chromium;
- the command line app's other HTTPS requests: a web app's `/alcove.json`, a provisioning endpoint, and Cloudflare's TURN credential API;
- a console run behind a proxy, or with only TCP 443 out.
