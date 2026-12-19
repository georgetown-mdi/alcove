# Security

## Reporting a vulnerability

Report a vulnerability privately, through georgetown-mdi/alcove's private
vulnerability reporting, as its [SECURITY.md](../SECURITY.md) sets out. Do
not open a public issue or pull request for it.

This directory is the source of the `@openmined/psi.js` package that
georgetown-mdi/alcove vendors. If the vulnerability is also in upstream
OpenMined/PSI, say so in the report.

## Caveats

Several caveats should be carefully considered before using PSI.

### Information assumed public

1. Server set size
2. Client set size (Note that Each of these can be turned into upper bounds by
   adding dummy elements.)

### Security Limitations for the PSI protocol

The match gives the client the actual **intersection**: which of its elements
are in the server's set, as pairs of positions, and their count. An application
that shows only the **size** (cardinality) of the intersection does so above the
engine; the client's process still learns the intersection.

Where only the size is shown, coordinated clients could get the actual
intersection. However, server set items not in any of the client sets will
never be uncovered.
Situations where it’s feasible for clients to send one request per element in
the domain - there is a possbility that coordinated clients could uncover server
set.

Presence of new client set members or absence of former client set members can
be detected by server/eavesdroppers if client secret is reused.

In the absence of any rate limiting and assuming the client and server have
enough computing power and bandwidth, small domains may be brute-forceable.
However, a query needs to be performed for each brute-force attempt. An example
for this situation would be suppose you were trying to limit sending antibody
tests to people based on whether they’d been in an infected location, so that
people would have to share their location history to prove they’d been somewhere
infected, and you were using PSI so people wouldn’t have to share their location
history without good reason. If your health authority only covers 10 possible
geohashes, people could sidestep the PSI step entirely and submit location
histories which unlock tests by brute force.

A potential limitation with the PSI approach is the communication complexity,
which scales linearly with the size of the larger set. This is of particular
concern when performing PSI between a constrained device (cellphone) holding a
small set, and a large service provider (e.g. WhatsApp), such as in the Private
Contact Discovery application. The setup carries every encrypted server
element, sorted, so it has linear size in the server's set, and the client
looks up each of its elements in it.
