---
title: "Alcove Roadmap"
---

# Alcove roadmap

This document lists planned work, grouped by the release in which it is targeted. Major functionality that has already shipped is summarized in [CHANGELOG.md](../CHANGELOG.md), not here. Project overview and architecture are in [DESIGN.md](DESIGN.md).

Targeting is aspirational; the maintainers do not commit to a release date for any item below.

## Version 0.9.0

0.9.0 is the feature-complete release: all the work planned for any release goes into it. The user-facing work it waits on:

- Browser SFTP in the public web application: a browser party runs an SFTP exchange with a CLI party through the first-party relay
- A published, signed image of the SFTP relay, the WebSocket-to-TCP proxy, so an operator need not build it from a checkout ([DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy))
- Signed exchange receipts in the web application, one-off and recurring, so a browser party can pair with a CLI or console party that signs
- Console invitations created by the CLI's `alcove invite`, so a console invitation can use a server provisioning endpoint as the CLI does, and console settings saved to the working folder's configuration file
- Cloudflare TURN as a relay provider, with credentials minted from the operator's own Cloudflare account, in the CLI and the web application
- `alcove doctor relay` reporting a refused credential, an unreachable relay, and a certificate failure as separate causes, each with its own action
- Removal of the unused `connection.ice_provision` setting: a configuration that states it is refused at load
- Fewer warnings: a warning shown only where the operator has something to do, and failure advice written the same way on every path that ends a run
- On Matching keys, the action that switches to the built-in rules shown whenever the file's columns supply a built-in key, and the one-field key warning on the CLI's own displays
- Faster and lighter large exchanges in the browser: the answering party's PSI step spread across workers, and fewer copies of each frame in memory
- Screen-reader passes (NVDA on Windows, VoiceOver on a Mac) over the web application and the console, and a Voluntary Product Accessibility Template (VPAT) generated from the [accessibility self-assessment](ACCESSIBILITY.md) and kept current as the applications change

## Version 1.0.0

1.0.0 is 0.9.0 after a review by hand. The differences between them are what that review changes, mostly interface text, and a second screen-reader pass over the screens the review changed.

## Possible later work

Captured in [DESIGN.md#possible-extensions](DESIGN.md#possible-extensions). These are research directions rather than committed work:

- Threshold and weighted scoring via secure multi-party computation
- Post-quantum hybrid key establishment and dual signing, an open decision recorded only in [key-establishment-fips-boundary.md](notes/key-establishment-fips-boundary.md#post-quantum-horizon), not in DESIGN.md
- Electron desktop distribution of the web application. The progressive-web-app half is built: the hosted application is installable and its shell renders offline (see [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#installing-the-app))

## See also

- [CHANGELOG.md](../CHANGELOG.md) - major functionality that has already shipped
- [DESIGN.md](DESIGN.md) - project overview and architecture
- [SECURITY.md](../SECURITY.md) - supported versions and end-of-life policy
