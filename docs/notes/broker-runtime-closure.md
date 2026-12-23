---
title: "Narrowing the signaling broker's runtime closure"
---

# Narrowing the signaling broker's runtime closure

_Status: decided and built. The broker reads three core modules that reach no
package, and takes the sink its diagnostics are written to
from whoever builds it. This note records what the wide closure cost, why the
logger is not among those modules, and what holds the
narrowing in place. See [docs/notes/README.md](README.md)._

This is design rationale. The escaping, capping and rate-limiting the sink
applies are specified in
[docs/spec/SIGNALING_SERVER_BOUNDS.md](../spec/SIGNALING_SERVER_BOUNDS.md), and this note does
not restate them.

## What the wide closure cost

`packages/peerjs-broker` is the one process here that listens on the internet
with no application around it: the standalone runner is a broker and nothing
else. Its runtime
closure was `ws` alone until it took a `@alcove/core` dependency for the display
and redaction helpers its diagnostics write through.

The host unit (`infra/broker/alcove-broker.service`) runs the broker as one
built file, `services/broker.mjs`, which holds the standalone runner, the
workspace sources it reaches and `ws`, and imports Node's own modules alone. So
the packages in that file are the whole production closure. The TypeScript
loader is not among them: `tsx` and the esbuild service it starts run only where
the broker runs from source, by `npm start -w packages/peerjs-broker`, in
development and in tests.

Core then had one entry file, which reached everything core declares, so the
broker's closure became core's: the schema validator, the regex engine, the CSV and YAML parsers,
the id generator, the event emitter and the PSI bindings. None
of that is an exploitable path -- the broker calls none of it -- and that is the
point. A closure here is the packages it can reach at run time: the packages its
built code actually loads and executes, as distinct from the packages its
manifest declares. Narrowing it leaves the manifest and the tooling that reads
it unchanged -- `packages/peerjs-broker/package.json` still declares
`@alcove/core` as a runtime dependency, and `npm audit`, the SBOM, and
Dependabot still resolve core's own dependencies under the broker.

## The modules it reads

The broker imports each core module it calls by its path, and
`BROKER_LIBRARY_MODULES` in `eslint.boundaries.mjs` lists the ones it may: the two
that escape untrusted text for an operator, and the one that parses untrusted
JSON under structural bounds. ESLint refuses every other core module.

A module is only as narrow as what it imports, so what is held is the built file
rather than the import list alone. `scripts/service-bundles.test.mjs` builds a
file that re-exports everything the listed modules have, as the broker's own
file is built, and fails when that file holds a package at all. Its canary does
the same with a core module that imports a package and fails unless the build is
refused.

The broker's request refusal, standalone runner and pre-upgrade bounds are in
`packages/websocket-service`, which the relays and, for the bounds, the console
server read too. It is held to the same list of core modules, and its modules are
part of each built file. The build refuses a file that holds any package but
`ws` (`scripts/lib/serviceBundle.mjs`), and `scripts/service-bundles.test.mjs`
reads the files it writes for what they import and hold.

## Why the logger stayed behind

The obvious third passenger was the logger the diagnostics are written through,
and it is not on the list. The broker takes an injected sink instead: a
function that writes one already-escaped line, handed in by whoever builds the
server.

What decided it is where the broker is going rather than what listing the logger would
have cost. Its trajectory is a provisioned service whose production embedding is
the standalone runner shipped in this package, so the on-by-default writing
moves into that runner without being lost, and the library itself becomes
logging-agnostic -- the boundary a provisioned deployment and any first-party
rewrite of the vendored server both want. The closure narrows further as a side
effect: `loglevel` is not in it either.

The property this could have cost is the one the diagnostics were built for. An
unattended broker is exactly the case the reports exist for, so an opt-in nobody
sets would not be a remedy for it. Two things hold it now that the policy is the
caller's:

- The sink is a required argument of the single builder every embedding goes
  through, not an option with a default. A wiring that supplies none does not
  typecheck.
- Both shipped wirings pass one with no flag in front of it -- the web app's
  mount a prefixed core logger, the standalone runner a stderr writer -- and the
  CLI's WebRTC integration suite spawns the runner with no configuration at all,
  drives a real parse failure at it, and reads the attributed line off stderr.

## What is still open

- The vendored server subset still reaches `ws`, which is a runtime dependency
  rather than a helper, and no narrowing here touches it.
