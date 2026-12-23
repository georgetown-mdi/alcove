---
title: "Narrowing the signaling broker's runtime closure"
---

# Narrowing the signaling broker's runtime closure

_Status: decided and built. The broker reads three
`@alcove/untrusted-text` modules that reach no third-party package, and takes
the sink its diagnostics are written to from whoever builds it. This note
records why its closure is held narrow, why the logger is not among those
modules, and what holds the narrowing in place. See
[docs/notes/README.md](README.md)._

This is design rationale. The escaping, capping and rate-limiting the sink
applies are specified in
[docs/spec/SIGNALING_SERVER_BOUNDS.md](../spec/SIGNALING_SERVER_BOUNDS.md), and this note does
not restate them.

## Why the closure is held narrow

`packages/peerjs-broker` is the one process here that listens on the internet
with no application around it: the standalone runner is a broker and nothing
else. A closure here is the packages it can reach at run time: those its built
code loads and executes, as distinct from those its manifest declares. A package
the broker never calls is no exploitable path, but an advisory against it still
forces a redeploy. `@alcove/core`, whose dependencies include a schema
validator, parsers and the PSI bindings, is a development dependency of the
broker, for its tests alone.

The host unit (`infra/broker/alcove-broker.service`) runs the broker as one
built file, `services/broker.mjs`, which holds the standalone runner, the
workspace sources it reaches and `ws`, and imports Node's own modules alone. So
the packages in that file are the whole production closure. The TypeScript
loader is not among them: `tsx` and the esbuild service it starts run only where
the broker runs from source, by `npm start -w packages/peerjs-broker`, in
development and in tests.

## The modules it reads

The broker imports each library module it calls by its path, and
`BROKER_LIBRARY_MODULES` in `eslint.boundaries.mjs` lists the ones it may, all
in `@alcove/untrusted-text`: the two that escape untrusted text for an operator,
and the one that parses untrusted JSON under structural bounds. ESLint refuses
a static import of every other module of every library package, core's included.
That refusal matches package names, so the rule in `eslint.declared-imports.mjs`
also refuses the broker, the WebSocket service and both relays an import by a
path into another workspace.

A module is only as narrow as what it imports, so what is held is the built file
rather than the import list alone. `scripts/service-bundles.test.mjs` builds a
file that re-exports everything the listed modules have, as the broker's own
file is built, and fails when that file holds a package at all. Its canary does
the same with a core module that imports a package and fails unless the build is
refused.

The broker's request refusal, standalone runner and pre-upgrade bounds are in
`packages/websocket-service`, which the relays and, for the bounds, the console
server read too. It is held to the same list of library modules, and its modules are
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
- The shipped wiring, the standalone runner, passes a stderr writer with no
  flag in front of it, and the CLI's WebRTC integration suite spawns the runner
  with no configuration at all, drives a real parse failure at it, and reads the
  attributed line off stderr.

## What is still open

- The vendored server subset still reaches `ws`, which is a runtime dependency
  rather than a helper, and no narrowing here touches it.
