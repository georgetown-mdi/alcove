---
title: "Alcove Roadmap"
---

# Alcove roadmap

This document lists planned work, grouped by the release in which it is targeted. Major functionality that has already shipped is summarized in [CHANGELOG.md](../CHANGELOG.md), not here. Project overview and architecture are in [DESIGN.md](DESIGN.md).

Targeting is aspirational; the maintainers do not commit to a release date for any item below.

## Version 0.9.0

0.9.0 is all of the work that AI agents do on Alcove.

Shipped in a published beta, 0.9.0-beta.3 or earlier:

- Browser SFTP in the public web application: a browser party runs an SFTP exchange with a CLI party through the first-party relay
- A published, signed image of the SFTP relay, the WebSocket-to-TCP proxy, so an operator need not build it from a checkout ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy))
- Signed exchange receipts in the web application, one-off and recurring, so a browser party can pair with a CLI or console party that signs
- Console invitations created by the CLI's `alcove invite`, so a console invitation can use a server provisioning endpoint as the CLI does, and console settings saved to the working folder's configuration file
- Post-quantum dual signing: certificates and receipts signed with ML-DSA-87 beside ECDSA wherever the runtime signs with ML-DSA-87, as the default image and Chromium-based browsers do, and with ECDSA alone in the same format elsewhere ([SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-formats-v2-ml-dsa-87-beside-ecdsa-over-p-256))
- Cloudflare TURN as a relay provider, with credentials minted from the operator's own Cloudflare account, in the CLI and the web application
- `alcove relay check` reporting a refused credential, an unreachable relay, and a certificate failure as separate causes, each with its own action
- Removal of the unused `connection.ice_provision` setting: a configuration that states it is refused at load
- The one-field key warning on the CLI's own displays
- P-384 in place of P-256 for the private set intersection's masking, on a rebuilt PSI engine, as a flag day: a party on an earlier build and one on 0.9.0 refuse each other before any linkage data moves, naming the side to update ([psi-p384-data-path.md](notes/psi-p384-data-path.md))
- Two accessibility conformance reports (VPAT®, self-assessed), generated from the [accessibility self-assessment](ACCESSIBILITY.md) and kept in step with it by a check: the [Section 508 report](ACCESSIBILITY_REPORT.md), answering WCAG 2.0 Level A and AA and the Section 508 provisions, and the [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md), answering WCAG 2.1 Level A and AA

Still to build, the user-facing work it waits on:

- Fewer warnings: a warning shown only where the operator has something to do, and failure advice written the same way on every path that ends a run
- Faster and lighter large exchanges in the browser: the answering party's PSI step spread across workers, and fewer copies of each frame in memory
- Fixes for what screen-reader passes with NVDA on Windows and VoiceOver on a Mac found in the web application and the console, with the conformance reports updated from both

## Version 1.0.0

1.0.0 comes from the human review of 0.9.0. The differences between them are what that review changes, mostly interface text, and a second screen-reader pass over the screens the review changed.

## Version 2.0.0

2.0.0 is the expansion to other cryptographic algorithms.

## Possible later work

These are research directions rather than committed work. [DESIGN.md#possible-extensions](DESIGN.md#possible-extensions) discusses the first; it also describes two things already built, the WebSocket relay and the installable web app.

- Threshold and weighted scoring via secure multi-party computation
- ML-KEM-1024 and ML-DSA-87 where a runtime does not yet offer them: in the `-fips` image once a validated module it can ship performs them, and in Firefox and Safari once a release offers them by default. Each trigger is re-checked monthly, and they are recorded in [key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md#the-dated-wait) and in the [post-quantum and FIPS plan](COMPLIANCE_CRYPTOGRAPHY.md#the-post-quantum-and-fips-plan), not in DESIGN.md
- Electron desktop distribution of the web application. The progressive-web-app half is built: the hosted application is installable and its shell renders offline (see [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#installing-the-app))

## See also

- [CHANGELOG.md](../CHANGELOG.md) - major functionality that has already shipped
- [DESIGN.md](DESIGN.md) - project overview and architecture
- [SECURITY.md](../SECURITY.md) - supported versions and end-of-life policy
