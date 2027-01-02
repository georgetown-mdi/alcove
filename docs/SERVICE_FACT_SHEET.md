---
title: "Services We Host"
---

# Services we host

This page is for a person deciding whether to use the services the project runs, and for their agency's counsel.
It says what we run, who uses each service, what each one sees, what it keeps and for how long, and the traffic limits, domains and certificates.

It states facts only and makes no determination under any law or regulation.
Where a check in the repository keeps a fact true, the fact links the check.

## What we run

The project runs three hosted sites of the web application, and four services beside them.

| Service | Address | What it does | Where it runs, and who operates it |
| ------- | ------- | ------------ | ---------------------------------- |
| [The hosted sites](#the-hosted-sites) | `psi.alcoveproject.org`, `staging.alcoveproject.org`, `demo.alcoveproject.org` | Deliver the web application's pages to a browser | Cloudflare Pages, a third party; the project builds and uploads the pages ([infra/hosted/README.md](../infra/hosted/README.md#the-projects-hosted-web-deployment)) |
| [Coordination server](#coordination-server) | `signal.alcoveproject.org` | Helps the two sides of a WebRTC exchange set up their connection | A host the project runs on Amazon Web Services (AWS), in `us-west-2` |
| [TURN relay](#turn-relay) | `turn.alcoveproject.org` | Carries a WebRTC exchange, encrypted, when the two sides cannot connect directly | The same host |
| [WebSocket relay](#websocket-relay) | `relay.alcoveproject.org` | Carries the exchange, encrypted, on a network that blocks connections through the TURN relay | The same host |
| [Relay registrar](#relay-registrar) | `registrar.alcoveproject.org` | Takes the key that lets an exchange use the relays | The same host |

AWS hosts the machine and holds its disk. Cloudflare carries none of its traffic.

The project also has a demonstration SFTP server on AWS, normally stopped. No exchange uses it unless someone sets one up with its address ([infra/relay/aws/provision.md](../infra/relay/aws/provision.md)).

## Who uses each service

- **The command line app and the console, over SFTP or a shared folder:** none of them.
- **The command line app and the console, over WebRTC:** only an exchange that goes through them. Inviting at a hosted site's address reads one public file from that site. The exchange then uses the project's coordination server, and the relays and registrar where the invitation or its own configuration names them ([PRIVACY.md, Container deployment](../PRIVACY.md#container-deployment-cli-and-local-console)).
- **The web application:** the hosted site it is opened from. A WebRTC exchange also uses the coordination server its invitation names, which is the project's unless the inviting user named another.
- **The relays and the registrar, from a browser:** on `demo.alcoveproject.org`, every browser exchange, unless its Allowed relays leave them out. On `psi.alcoveproject.org` and `staging.alcoveproject.org`, only an exchange that turned them on, that names them itself, or whose invitation names them. The full terms, and how to keep them out of an exchange, are in [PRIVACY.md, Hosted web application](../PRIVACY.md#hosted-web-application).

The project runs no SFTP relay: an SFTP exchange in the browser goes through one that someone else runs ([PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe)).

## What each service sees and keeps

None of these services sees exchange content, which is end-to-end encrypted under the application-layer encryption keyed by the two parties' shared secret ([SECURITY_DESIGN.md](SECURITY_DESIGN.md#channel-security)).
What each one can observe, beside the services the project does not run, is also in one table in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe).
What follows was verified on 2026-10-07 on the Cloudflare account, the AWS account and the host, at the services' [earlier names](#domains-and-certificates), except where an item gives its own date.

Every log line the project keeps is in one place, the host's system journal, and [How long it is kept](#how-long-it-is-kept) says for how long.
The settings behind each log are in the notes beside the code: [the coordination server's front](../infra/broker/README.md#logging) and [the relays, the registrar and the port 443 front](../infra/relay/README.md#what-a-relay-from-this-template-logs-keeps-and-does).

### The hosted sites

**What they see**

- Each page request: the client IP address, the path, and the time.
- From an installed app running a schedule, a request once an hour for a new version of its code ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#how-a-new-version-reaches-an-installed-app)).
- From the open page of a recurring exchange, a request for one small static file, sending no data, every 15 seconds ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#what-works-with-no-network)).
- No exchange data.

**What the project keeps:** nothing. The pages are static files with no server-side code, and the project keeps no log of page loads.

**What Cloudflare keeps** is under Cloudflare's own retention, not the project's:

- **Measured on the account:** the `data-bridge.org` zone has no Logpush job, and the Pages project serving `psi.alcoveproject.org` and `staging.alcoveproject.org` has no server-side functions, stores no log, and has Cloudflare Web Analytics turned off. The Pages project serving `demo.alcoveproject.org`, uploaded the same way with no server-side functions, has Cloudflare Web Analytics turned off too. Each Pages project serves the same deployment on its name in either zone.
- **Read in the dashboard on the `alcoveproject.org` zone** (the maintainer, 2026-12-14): the zone has no Logpush job in the project's account. Its Cloudflare Web Analytics had real user measurements enabled, excluding visitor data in the EU, and the maintainer turned them off.
- **Request analytics:** Cloudflare documents that its HTTP request analytics "retain at least 31 days of data" for a zone on the Free plan, which both zones are. That is a minimum; Cloudflare states no maximum, and does not state which fields of each request it stores for a Free plan zone.
- **Raw request logs:** Cloudflare documents that "By default, your HTTP request logs are not retained", and that when retention is turned on they can be retrieved going back at least 3 and up to 7 days. Whether it is turned on for either zone has not been checked.
- **Not established:** what Cloudflare keeps for a request made straight to a project's `pages.dev` address, such as `alcove-link.pages.dev`, which does not pass through either zone; and how long Cloudflare keeps its own internal edge logs.

### Coordination server

**What it sees**

- The setup messages between the two parties, the derived rendezvous identifiers, connection times, and client IP addresses.
- In those messages, each party's connection candidates: a command-line party's local network addresses, or by default an mDNS name in place of each for a browser. IPv6 host candidates and a server-reflexive candidate's related address were not measured.
- At the TLS front the project runs before it, the headers a browser sends with every request, such as the user agent and the page's origin.

**What its access log holds**

- **For each request:** the time, the client IP address, the method, the request path without its query string, the HTTP version, the status, the Upgrade header, the bytes sent, the duration, and the request's length in bytes. For a request passed to the coordination server, also that server's status, the time taken to connect to it, and the time it took to answer.
- **The address it names:** a request that arrives through port 443 is logged with the 443 front's address, `127.0.0.1`, in place of the client IP address; one made to port 8443 is logged with the client's.
- **For a connection to port 8443 that the front closes at its [limit for one IP address](#traffic-limits):** the time, the client IP address and a fixed label only.
- **What it never holds:** a user agent or an Origin header. Because the query string is not recorded, a signaling connection's line holds no rendezvous identifier and no client token.

Check: [`scripts/broker-front.test.mjs`](../scripts/broker-front.test.mjs).

**What its error log holds:** emergencies only. A request the coordination server refuses, resets or does not answer, a request body that is too large or is buffered to disk, a malformed request line, malformed headers and an oversized header line each write no line, so the error log holds no request line, no query string, and so no rendezvous identifier or client token, and no client IP address beside them. An emergency error can still write a line about the request or connection it concerns.

Check: [`scripts/check-broker-front-logs.mjs`](../scripts/check-broker-front-logs.mjs), run against the front's image on each pull request that changes its configuration or image, for each of those requests.

**What its own output holds:** start-up lines, faults, and warnings. The server itself writes no client IP address and no rendezvous identifier in them. A warning about a message it could not use can quote part of that message, and whoever sent the message chose what it says.

### TURN relay

**What it sees**

- Each party's IP address and port, connection times, and traffic volume, for every exchange that lists it. It sees the address whether or not traffic is relayed.
- Encrypted packets. It forwards encrypted traffic it cannot read and stores none of it.
- From a party whose run lists the relay's STUN server, `stun:turn.alcoveproject.org:3478`, which a hosted site's build can name ([DEPLOYMENT.md](DEPLOYMENT.md#the-default-relay)): that party's public address and that a session is starting, with no credential naming the exchange. The party asks over UDP port 3478, not through the 443 front, before connecting.

**What its log lines hold**

- **A failed login:** the credential's username. The username is an expiry time and a fixed label; it identifies no party and no exchange ([webrtc-relay-deployment.md](notes/webrtc-relay-deployment.md#what-the-relay-sees)).
- **A refused peer address:** an address a party asked to reach that the relay does not allow, which can be a party's private network address.
- **A socket error,** as when a connection fails: the client's address and port. The address is the client's: the 443 front passes the relay the client's IP address, and a client on UDP port 3478 reaches the relay directly.
- **A STUN request it answers:** no line. This was measured on 2026-12-25 on the relay's software image, not on the project's host ([webrtc-relay-deployment.md](notes/webrtc-relay-deployment.md#the-stun-listener-on-the-private-address)).

Check: [`scripts/relay-logging-posture.test.mjs`](../scripts/relay-logging-posture.test.mjs), for the settings these lines follow from; the lines themselves are measured ([webrtc-relay-deployment.md](notes/webrtc-relay-deployment.md#what-the-relay-host-keeps)).

### WebSocket relay

It is the WebSocket relay the hosted sites' builds name (checked 2026-10-25, at its earlier name).

**When an exchange uses it.** Each party that lists it connects as its run starts waiting for its partner. The exchange moves onto it when no WebRTC connection opens, or when the relay tells a party that its partner has moved there. Nothing checks that message, so the relay can move onto itself an exchange whose WebRTC connection would have opened, and it then sees the size and timing of each message ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#pairing-and-the-start)).

**What it sees**

- Each party's first message to it: the exchange id and a proof that the party holds the exchange's relay key, not the key itself ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#the-hello)).
- Each party's address, at the 443 front, which terminates the relay's TLS; the pairing time; and the volume each way.
- When it carries the exchange, the key-exchange messages, which hold no linkage identifier and no exchange data, and every later message encrypted, with its sequence number and size ([web-websocket-transport.md](notes/web-websocket-transport.md#what-the-relays-operator-sees-stated-for-the-disclosure-documents)). It forwards encrypted traffic it cannot read and stores none of it.

It reads each exchange's relay key from the relays' table and writes nothing to the table ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#the-key-table)).

**What its log lines hold:** a line when it starts, a warning when it cannot read the relays' key table, and its faults, each limited to one a minute. A fault with one exchange's key names that exchange's id. In a minute in which it refused connections at its limits, it also logs how many. The front passes it no client IP address, so its own lines name none ([infra/relay/README.md](../infra/relay/README.md#the-websocket-relay)). It also keeps two counts of refusals, with no exchange id and no address, in a file on the host.

### Relay registrar

**What it sees:** from each party of an exchange that uses the relays, before it connects: an exchange id and a relay key, both derived from the exchange's shared secret, the party's IP address, and the time. Never the shared secret ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)). That key is the exchange's one relay key: a party's own relay and registrar, where it has them, accept the same key until it rotates.

**What it keeps:** the exchange id and the relay key, in the relays' table, and the IP address in memory, for its rate limits only. It also keeps counts of enrollments and refusals, with no exchange id and no address, in a file on the host.

**What its log lines hold:** one line for each request, refused ones included, with its method, path and status, where the path names the exchange id, one for each enrollment, with the exchange id, the time and the outcome, and one for each key it revokes, with the exchange id. No line holds an IP address or a key ([infra/relay/README.md](../infra/relay/README.md#the-registrar)). The sweep that deletes lapsed rows from the relays' table writes one line for each row it deletes, which names the exchange id, and a count of the rows it deleted ([infra/relay/README.md](../infra/relay/README.md#what-a-relay-from-this-template-logs-keeps-and-does)).

Check: [`scripts/relay-registrar.test.mjs`](../scripts/relay-registrar.test.mjs) and [`scripts/relay-registrar-tokenless.test.mjs`](../scripts/relay-registrar-tokenless.test.mjs).

### The host they share

- **The port 443 front:** one listener on port 443 passes each connection to the TURN relay or to another service on the same host, the coordination server's TLS front among them, by the server name it asks for. It decrypts the TLS of a TURN connection itself, which holds only the TURN messages and the relayed traffic's own encryption, and of a WebSocket relay connection, which holds what the WebSocket relay sees, and passes every other connection on unopened.
- **The front's logs:** it keeps no access log. Its error log holds warnings and errors, which can name a client's IP address. When the service a connection asks for refuses it, does not accept it in time, or resets it, a line in its error log names the client IP address beside that service's local port, which identifies the service. For each connection it closes at a [limit for one IP address](#traffic-limits), it writes a line that names the client IP address beside the limit's name and the front's own port. For two of the three limits, the 64 and the 32, that does not identify the service.
- **The host's traffic totals:** the 24-hour total at the daily check of the relay and at each install or update of it, and each time the relays pause or start again. The host also keeps, in a file outside the journal, how many bytes it sent in each five minutes of the last 24 hours. Neither holds an IP address or an exchange id ([infra/relay/README.md](../infra/relay/README.md#the-traffic-budget)). The daily check also tests the front's limit, and can repeat the IP address of a connection the front closed in those seconds.
- **The host's own system lines,** including the SSH server's, which can hold the address of a machine that connected to it.

## How long it is kept

| What | Where | How long |
| ---- | ----- | -------- |
| Every log line above | The host's system journal, which nothing copies off the host | Until about 90 days after the newest entry in its file. A file can span more than a day (1 to 8 days, measured on 2026-10-09), so a line can be kept up to that many days beyond 90. The journal's size limits can only delete lines sooner |
| An exchange's id and relay key | The relays' table | 70 minutes after enrollment, then deleted within about 11 minutes ([`infra/relay/alcove-relay-sweep.timer`](../infra/relay/alcove-relay-sweep.timer)) |
| The IP address of a party that enrolled a key | The registrar's memory | Until its 10-minute window or 70-minute entry has ended and a later enrollment arrives, or the registrar restarts |
| Bytes sent in each five minutes | A file on the host | 24 hours |
| Cloudflare's request analytics | Cloudflare | At least 31 days, no maximum stated |
| Cloudflare's raw request logs | Cloudflare | Not kept unless turned on; not checked for these zones |

Check, for the 90 days: [`scripts/relay-logging-posture.test.mjs`](../scripts/relay-logging-posture.test.mjs).
What the project may save for a time while it handles abuse of the relay is in [PRIVACY.md](../PRIVACY.md#hosted-web-application).

### Log lines deleted early

Two kinds of line held more than the sections above state, and were deleted from the host:

- **Access log lines with the full request:** lines written before 14:00 UTC on 2026-10-07 also held the query string, which contains the rendezvous identifier and the client token beside the client IP address. Those lines were deleted from the host on 2026-10-09: 56 journal entries, which record 14 requests, all written before that time. None were written after it.
- **Error log lines with the request line:** before the error log was limited to critical errors, it held warnings and errors. A line about a request, written when the coordination server refuses, resets or does not answer the connection, or when a request body is too large or is buffered to disk, held the client IP address as the access log gives it, the request line with its query string, and so the rendezvous identifier and the client token, and the request's Host and Referer headers. It held no user agent and no Origin header (measured on 2026-10-26, [infra/broker/README.md](../infra/broker/README.md#logging)). The error log was limited to critical errors at 13:05 UTC on 2026-10-30, and later to [emergencies only](#coordination-server). Between the two, a critical error about a request, such as a failure to write a request body to temporary storage, could still write its request line. The lines that hold a request line were deleted from the host on 2026-10-30: 2 journal entries, which record 1 request, both written before 13:05 UTC that day. None had been written after it when they were deleted.

## Traffic limits

The host that runs the coordination server and relays limits what it spends on traffic:

- **The relays pause** once the host has sent about 10 GB in 24 hours, and exchanges that need a relay fail until they start again, about a day after a burst of traffic; exchanges that connect directly keep working.
- **The whole host stops itself** if it goes on to send about $1 of traffic in a day, and no new exchange that uses its coordination server or relays can start until the project turns it back on.

It also limits how many connections one IP address can hold open at once, and closes each further one:

- **On port 443:** 64 connections in all, at most 8 of them to the WebSocket relay, and at most 32 to the coordination server's TLS front and any other service routed the same way, counted together.
- **On port 8443,** straight to the coordination server's TLS front: 32 connections.

## Domains and certificates

The sites and services are at names in `alcoveproject.org`. Their earlier names are in `data-bridge.org`. Both zones are in the project's Cloudflare account.

- **The sites' earlier names redirect:** `data-bridge.org`, `www.data-bridge.org`, `psi.data-bridge.org`, `staging.data-bridge.org` and `demo.data-bridge.org` serve no page. Cloudflare answers every request on them with a permanent redirect to the same path and query on the matching `alcoveproject.org` name, `www` to the apex, and keeps its records of those requests as [above](#the-hosted-sites).
- **The other services are not carried by Cloudflare:** `signal.alcoveproject.org`, `turn.alcoveproject.org`, `relay.alcoveproject.org` and `registrar.alcoveproject.org` are DNS-only names in the `alcoveproject.org` zone. Cloudflare answers DNS lookups for them and carries none of their traffic.
- **The same services' earlier names:** `signal.data-bridge.org`, `turn.data-bridge.org`, `relay.data-bridge.org` and `registrar.data-bridge.org` are DNS-only names in the `data-bridge.org` zone. They lead to the same host, so what this page states about each service holds at either name. They still answer for invitations, saved exchanges and `alcove.yaml` files made earlier, and will be withdrawn 90 days after 0.9.0 is published. A network that allows hosts by name allows both until then. What to change before then, in an `alcove.yaml`, a saved exchange or an invitation, is in [NETWORK_REQUIREMENTS.md](NETWORK_REQUIREMENTS.md#the-projects-coordination-server-and-relays).
- **Measured on the `alcoveproject.org` zone** (2026-12-14): it is on the Free plan, with DNSSEC on and validating. Its apex and its `psi.`, `staging.` and `demo.` names each answer `200` with a certificate issued by Google Trust Services, and `www` answers a `301` to the apex with a certificate issued by Let's Encrypt.

## Third parties

- **Cloudflare** serves the pages, and keeps its own [records of the requests](#the-hosted-sites).
- **Amazon Web Services (AWS)** hosts the project's host, and can observe its network metadata and its disk.
- **Google** runs the STUN server a run asks where it lists no STUN server of its own, and learns the IP address of whoever asks. When that is, with one exception, is in [PRIVACY.md](../PRIVACY.md#hosted-web-application).

A repository check guards these statements against new hosts in the shipped source, within stated limits ([PRIVACY.md, The project's role](../PRIVACY.md#the-projects-role)).
