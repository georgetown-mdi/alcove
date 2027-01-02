---
title: "App-Shell Service Worker"
---

# The app-shell service worker: caching strategy, and why it is hand-written

_Status: decided and built. The worker ships as `apps/web/public/serviceWorker.js`, whose header states the mechanism; the operator-facing behavior is in [MANAGED_EXCHANGE.md](../MANAGED_EXCHANGE.md#installing-the-app). This note records why the two open choices were settled the way they were. See [docs/notes/README.md](README.md)._

Making the hosted web application installable needed two decisions the work could not avoid: what to cache and how, and whether to adopt PWA build tooling or write the worker by hand. Both had defensible answers in more than one direction, so the reasoning is recorded here rather than left implicit in the code.

## What the worker is for, and what it is not for

The installed app is the primary runtime for an unattended recurring exchange: the exchange runs in the app's own window, because WebRTC is unavailable to a service worker and Periodic Background Sync's opportunistic windows cannot sustain a live session. Installability, in a browser, requires a service worker with a fetch handler. So the worker exists to make the app installable and its shell renderable offline -- not to run, resume, or schedule anything.

That framing is what keeps its scope of impact small. It caches the app document and the build's static assets. It never touches the API routes, cross-origin requests, or non-GET requests, so no exchange traffic can reach a cache.

## Caching strategy

A service worker's classic failure is pinning an old deployment: a naive cache-first over everything serves last month's code until someone clears storage. The application is continuously deployed and an app upgrade can invalidate a stored managed-exchange record -- whose recovery is a re-invite, a two-party action -- so stale code is not a cosmetic problem here.

The strategy is chosen per request class, against the shape of what `vite build` actually emits:

- **The app document: network-first.** Whenever the network is reachable the served deployment wins; the cache is only ever a fallback. An installed app's start URL is the origin root, so every launch is also what refreshes the fallback.
- **Build assets: cache-first.** Vite emits them content-hashed under `/assets/`, so a URL names its bytes and a hit cannot be stale. A new deployment's document references new URLs, which miss and are fetched. A miss takes the browser's HTTP cache's copy where it has one, which keeps a file a deployment has removed. That cache can also hold a root document under the file's name, from a host that answered a missing file with one, so an answer that is not the file is asked for again with `cache: "no-cache"`.
- **The manifest and icons: cache-first with a background refresh.** Their URLs are stable and they are tiny, and an install prompt raised offline needs them present.

Two consequences follow. First, "cache-first" is safe here only because of the content hashing; it would be the wrong default for any unhashed asset, which is why the set that gets it is an enumerated list rather than a catch-all. Second, the asset cache is capped and trimmed oldest-first, because a continuously deployed origin otherwise accumulates every past deployment's chunks.

A URL names its bytes only when the server sent those bytes. A static host can answer a path it does not have, such as a previous deployment's chunk, with its fallback document as 200 `text/html`; the hosted site answers a missing asset with [a 404](hosted-static-build.md#a-missing-asset-is-a-404) and a missing icon with that document. Stored under an `/assets/` URL, that document would be served in place of the code until the trim reached it. So every write of a build asset, icon, or the manifest stores a response only when its content type is the one its file extension names. A mismatch is served to the page and not stored. A stored entry is held to the same rule when it is read: one whose content type does not match is not served, and the file is fetched in its place.

### One cached document, not one per route

Every route of the app renders client-side from the root document, so a single cached document answers an offline navigation to any path: the client router resolves the route from the address bar. This was verified against a built server rather than assumed -- the root document served at a `/saved/<id>` URL renders that route's surface.

Caching only the root's own response is also the more conservative choice. A deeper route's URL holds its parameters, so storing a response under it would put a saved exchange's id at rest in a second place, beside the record store that already holds it. A query string could hold anything at all. Neither is stored.

### How much of the app is precached, and when

Caching the shell's own asset graph is not enough for the app to open offline: every route past the front page loads its own code chunk, and a chunk never fetched is a chunk not cached. Measured against the hosted static build on 2026-10-06, the shell's graph is 28 files and 4.1 MB; the union across every route is 50 files and 4.8 MB (uncompressed). At that measurement the exchange machinery was in the shell's graph, so the other routes added 0.7 MB. The files a page loads only when it uses them, the matching engine among them, are in neither graph; the page has those stored itself ([below](#a-page-left-open-across-a-deployment)).

Measured on the static host, a tab that warms nothing cannot open a route it has not visited once its network goes, which is the case an operator meets first. So the warm runs in a tab as well as in an installed app, and the split is by timing, not by how the app is being used:

- **Install** caches the shell's graph only, which the page has just loaded anyway.
- **Every page load**, in a tab or an installed app, asks the worker to cache every route's code once the worker controls the page. Already-cached assets are skipped, so after the first warm of a deployment a load costs one small document per route.

When a route's code is missing anyway -- storage refused, or the network went before the warm finished -- the route's error screen says the device is offline and names the recovery.

The route list is hand-written in the worker (`SHELL_ROUTES`), which is exactly the kind of list that goes stale. A unit test reads the route paths out of the route files' own `createFileRoute` calls and fails when one is uncovered, so a new route cannot ship offline-broken unnoticed. What those entries pull out of a real deployment is a second question, and an integration spec answers it against the built server: it runs the worker's own extraction over each warmed route's served document and fails when a route brings back nothing the shell's install-time graph does not already hold.

### A page left open across a deployment

A page loads some of its build only when it is used: the matching engine (`apps/web/src/psi/webPsiEngine.ts`), the PSI worker, the CSV workers, the scheduler, and the SFTP connection. After a deployment the host answers a request for a file only the earlier build had with 404, so a page still open from that build cannot load its engine.

Measured in Chromium on 2026-12-24, in the built app on a host that answered such a request with 200 and its root document, with an acceptor's page opened before the deployment and its exchange started after it:

| The file the host no longer has | What happened |
| ------------------------------- | ------------- |
| The engine | The run failed before it contacted the partner, whose page went on waiting |
| The PSI worker | The run failed after the two parties had connected and checked their settings. Both pages ended with a failed exchange |

An inviter's page loads the engine when it creates the invitation and starts the PSI worker only once its partner has connected, so a deployment while it waits puts it in the second row.

So each page has its own build's files stored in the background:

- **Which files.** The hosted build lists in every document the asset files that no document links (`hosted/routeDocuments.ts`), so the list is the build's own. On 2026-12-24 it was seven files, 1.07 MB, or 0.39 MB compressed. The engine is in two of them, one for the page and one for the PSI worker, and a run loads both.
- **When.** Once the page has loaded and a worker controls it, the page sends that worker its list. A page that finds a new worker waiting sends it to the outgoing one as well: the new worker may take over only after a further deployment has removed the files. The first time, this can hold that takeover back while they download.
- **What it costs.** The page's start is unchanged: over 30 loads each on a loopback host, its heading showed after a median of 132 ms, against 130 ms for the build before. No file was requested from the host twice in any of the 30. A reload made before they are stored can ask the host for some again: in two sets of 120 reloads on 2026-12-25, each made as soon as the first load showed its heading, one set had 76 files sent a second time and the other none.
- **What keeps them.** The trim drops the entry stored longest ago, which would be a file that many deployments have left unchanged. So a file already stored is written again from its stored copy when a page asks for it, which makes it the newest.

`apps/web/test/integration/openPageAfterDeploy.test.ts` holds that a page has its whole build stored after its first load, each file requested once, that a worker starts again from the HTTP cache once its stored copy and the host's file are gone, and that an exchange between two pages opened before the deployment then completes.

What this does not cover:

- **A browser that does not store the files.** For a file its HTTP cache does not have either, the page runs as in the table above, and says nothing about it. Measured on 2026-12-25 on a loopback host, on a second and third load of the front page: with storage switched off, no build file was requested; with storage full, each load downloaded the seven files the page lists (1.07 MB uncompressed), since the request to store them is `no-store`.
- **A deployment that lands before the files are stored**, which took under half a second from opening the page on the loopback host.
- **A page left open while later loads in the same browser store so many files that the trim reaches the ones it has had stored.** At 66 files a build and a cap of 240, that is about three deployments that change every file. The page's other code files, including ones a stored file imports, are not renewed and can be dropped sooner.
- **A wrong script in the browser's HTTP cache.** One that a harmful deploy leaves there under a build file's name is used and stored by any later build that has a file of that name, for as long as the browser keeps it. So the emergency build and the build that follows it name their files anew ([below](#the-emergency-worker)). A page left there keeps its address, and what the emergency worker does not reach of those is in [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#what-it-protects-and-from-whom): "The browser's own HTTP cache is only partly covered."

### The update path

A new worker does **not** call `skipWaiting()` on install. Taking over immediately would purge, on activate, the very asset cache the already-loaded page lazily fetches from -- on an application whose sessions are long-running, interactive exchanges. So a new worker waits, and takes over at the next cold start; a client that has told its operator an update is ready can post a message to shorten that wait.

The banner's Reload does that in one of two orders, by whether the operator can still decline it:

- **A leave-page prompt is armed in this tab: the reload first.** It starts the reload and posts the message from the page's own `pagehide`, the first moment the reload is known to be going through -- so an operator who answers the beforeunload confirmation with Stay keeps the page, its code, and the pending update exactly as they were, and the banner's Reload applies it whenever they are ready. A persisted `pagehide` is skipped: that is the back/forward cache freezing the page, which can be restored still running this code.
- **None is armed: the takeover first.** Nothing can stop the reload, so it posts the message at once, waits for the new worker to control the page, and then reloads, with the scheduled runner's own takeover and wait. From the press until the page unloads, the banner states that the app is updating, unless when the wait ends a prompt is armed or no update is left to apply. If the wait runs out it reloads anyway, posting again at `pagehide`.

The second order exists because Chromium can leave a takeover posted at `pagehide` waiting, and the reloaded page then offers the same update again. Measured on 2026-12-24 in the built app, in full Chromium with no DevTools client attached to the workers, four browsers at a time, one click each: with the reload first, 28 of 64 clicks left the update waiting 15 s later; with the takeover first, none of 64 did, and the page had reloaded 1.0 to 1.3 s after the click. A Reload pressed with the prompt armed, and then confirmed, can still be left waiting that way. A second press then applies the update, but slowly: forced the same way, 11 of 11 waited out the full 10 seconds, and the reload that followed landed the takeover.

A takeover is origin-wide while the banner is per tab, and an installed PWA holding recurring exchanges is ordinarily open in more than one place, so the tab that applies an update is not the only one announcing it. In either order that takeover claims every other tab, which goes on running its code without a reload, and clears its waiting worker, leaving those banners with no worker left to message. Applying one falls back to a plain reload, which loads the code the takeover already activated. The waiting worker is read first, so an update that superseded the announced one is still messaged rather than skipped past by the fallback.

The waiting worker is therefore the accurate form of "an update is available", not a way to defer one indefinitely: the network-first document means an online client already renders the current deployment's HTML.

### Applying an update between scheduled runs

An installed app left open to run its schedule may go weeks without a navigation. Measured in Chromium, a page that makes requests but no navigation is not told of a redeployed worker, while a navigation or `registration.update()` finds it at once (`apps/web/test/integration/serviceWorkerUpdateCheck.test.ts`; the browser's longer timers, such as its 24-hour staleness rule, are not measured). Such an app would otherwise run one deployment's code for as long as it stays open. The scheduled runner closes that gap itself: it asks for a look once an hour, and applies a waiting version just before a window's first attempt, by having the waiting worker take over and then reloading. The rule, what holds it back, and how long an app can trail a deployment are in [MANAGED_EXCHANGE_SCHEDULE.md](../spec/MANAGED_EXCHANGE_SCHEDULE.md#applying-a-waiting-app-version-between-windows).

Four choices shaped it:

- **Before a window's first attempt, not at any idle moment.** The runner's window reloads only when a run would start anyway, which is when it is acting with nobody present, rather than in front of an operator working in it right after a deployment. It does not reload between two attempts at one window: the reloaded page would occupy the window from zero, losing the absence evidence, the miss count, and the retry pacing the earlier attempts built up.
- **Two reaches for a hold.** The reload loses only its own window's state, so a view showing what the page holds only in memory holds the apply back in that window alone; a view in another tab is not lost by it. The takeover reaches every window, so a run, a re-invite, or an armed leave-page prompt anywhere holds it back, read through Web Locks across windows.
- **The takeover first, then the reload.** The reload first, with the takeover posted at `pagehide`, was the first shape, and it failed in Chromium: the outgoing worker holds a takeover back until its in-flight work ends, such as the route warm a page asks for, so the reloaded page could load and register while the new worker was still waiting. It then found an update to apply, and each wake reloaded again without an attempt; with a route warm slowed on purpose, three wakes in a row did. With nobody present there is no reload to decline, so the runner posts the takeover, waits for the controller to change, and only then reloads, into a page under the new worker. The wait is bounded, so a takeover held back costs the window its update, never its attempt; the bound's basis is in the spec section linked above.
- **Readiness read when asked.** Whether an update is ready is read off the registration at the moment of asking, not kept as a flag set when a worker was found, which is what left that reloaded page believing an update was still waiting after the takeover had landed. The one state kept is a takeover this page asked for that has since landed, since the page then runs code older than its controller.

The update banner's Reload ignores both holds: the operator's own choice is the operator's. It reads only whether its own tab's leave-page prompt is armed, to choose its order. Its readiness is read the same way, so a tab whose controller another tab's takeover replaced, without this tab having asked, stops offering the reload, and takes the new version at its next navigation.

With the reload first, one load lags a worker-logic change, by construction: the confirming reload's own navigation is dispatched while the outgoing worker is still the controller -- the takeover message posts at `pagehide`, after that navigation has begun -- so the first page after a confirmation is fetched under the old worker's rules until the new one activates and claims it. The network-first document and content-hashed assets make that invisible for content; only a change to the worker's own fetch handling arrives one step late, governing from the claim onward and fully at the next load. Where the prompt is armed no in-page ordering removes this: posting before the reload would apply the update under an operator who then declines the reload.

## The emergency worker

A stored build file is served without a check of its contents, so script that ran in the origin can leave a copy of itself there and be served after a fixed build is deployed. Per-deployment storage does not end it: until the new worker takes over the old one still serves the script, which copies itself into the new storage. So a second worker, `apps/web/hosted/emergencyServiceWorker.js`, is kept for that case and deployed at the normal worker's URL by two constants (`apps/web/hosted/deployedServiceWorker.ts`). The steps are in [INCIDENT_RESPONSE.md](../INCIDENT_RESPONSE.md#clear-stored-files-from-users-browsers).

What shaped it:

- **It takes over at once.** Every other rule on this page keeps a new worker waiting for the sake of open pages; here the open pages are what runs the script. It asks to take over every second until it has, for as long as the browser keeps it running while it waits, about 30 s. Chromium can otherwise leave it waiting when a page loads just as it installs. That was forced in full Chromium with no DevTools client attached, on 2026-12-24: asking once, 7 of 36 runs waited about 31 s and the rest under 5 s; asking every second, all 36 took over within 5 s, after two requests at most. With the processor heavily overloaded, one run was still waiting when the asking stopped.
- **Playwright changes that wait.** It attaches as a DevTools client, which keeps workers running. With it attached, on 2026-12-23, 29 of 120 forced runs were still waiting after 25 s when the worker asked once, a wait that lasted 300 s where it was followed to its end, and 1 of 120 when it asked every second. In 5 of the 120 runs that asked once and 4 of the 120 that asked every second, the loading page did not open within 30 s; such a page has to be loaded again. Without it, the page opened in all 72 runs.
- **It deletes storage on every request, not only at the takeover.** A page can write as it unloads. It stops once a successor is installing, which would otherwise lose what it has just stored.
- **It opens each page at the address it was first loaded at, without the fragment.** That address is the one the browser gives a worker, and it does not follow in-app navigation. With the fragment kept, a page opened from an invitation link, whose fragment the app then removes, was not loaded again and its script went on. The accept page keeps its own copy of the invitation for a reload; a page that had moved on from it does not.
- **It sends each page it moved a message.** Chromium can keep the page a navigation replaces in its back/forward cache and run it again on Back. It drops a kept page that a service worker sends a message to. The message follows the new page's load, so with the message alone a user who goes back before it is sent, within about a second on a loaded machine, runs the script again. In Chromium the header below covers that.
- **It fetches pages and build files past the HTTP cache.** A forged upload can give a page a long lifetime, and the harmful copy would otherwise answer at an address the emergency build also uses. The build's files have names of their own, so for them this matters only where two builds share a name. Redirects, fragments, forms, downloads, a 404, and an unknown path's fallback document behaved as they do with no worker. Two things differ: the request has no `Referer`, which the site's own policy leaves out anyway, and a page opened offline shows the browser's error page for a general failure rather than the one for a lost connection.
- **The normal worker returns under a new storage name.** Its install keeps an entry it finds already stored, so a copy left under the old name would be served.
- **Its build names every script and style file with an id of its own**, `BUILD_FILE_ID`, the worker bundles included. A page of that build then loads nothing stored from another build, whether or not the emergency worker is in charge yet. The id is random and new for each incident, since a name that could be worked out from this repository could be stored under ahead of time.
- **The build that brings the normal worker back has a further id, which stays.** No page of the emergency build asks for an earlier build's file names, so nothing replaces what the HTTP cache has under them, and where the header does not clear that cache, a build using those names again would load it. The emergency build's id is not used again either, since a script in a tab left open can have read it.
- **The host sends `Clear-Site-Data: "cache", "cookies"` with everything while it is deployed** ([below](#the-clear-site-data-header)).

Measured in Chromium, headless, through Playwright, against the built app, on 2026-12-23. The cases marked "tested" are in `apps/web/test/integration/emergencyServiceWorker.test.ts`; the others were run once. Playwright switches the back/forward cache off, so the two rows about it were measured with it switched on, in full Chromium, and the other rows without it. The suite deploys a whole emergency build, its file names and `_headers` with the worker, except in its cases about the worker's own fetches past the HTTP cache, about files left over without the header, and about the message to a page kept for Back. The build it returns with is whole too, except in its cases about the storage name and about an earlier build's file names.

| The script | What happened |
| ---------- | ------------- |
| Copies itself into every store on a timer and as the page unloads, in two tabs | Ended in both; storage empty; each page reloaded once (tested) |
| Blocks its page for 1.5 s while unloading, then writes (tested), or blocks it 0.9 s of every second | Ended; the second took 22 s |
| Is in a page opened from an invitation link, or moved by in-app navigation since it was loaded | Ended; the page is back at its first address, without a fragment (tested) |
| Calls `window.stop()` every millisecond and cancels navigation events | Ended |
| Is in the back/forward cache at the takeover | Ended; Back loaded a clean page |
| Is in a page the takeover moves to another address, which the back/forward cache then keeps | Ended; Back loaded a clean page (tested), also where the page unloaded slowly or its user answered the leave-page prompt after 65 s. Without the message and the header below, Back ran the script again |
| Registers a planted file as a worker | Refused: the browser fetches a worker's script from the server (tested) |
| Registers `/serviceWorker.js` again with a query | Ended |
| Registers `/serviceWorker.js` for a narrower scope, with a page open in it | Survives in that page, which the emergency worker for the wider scope cannot reload, until the page is closed (tested), or until the browser looks for that scope's worker again, as it does after a load in the scope, and finds the emergency one |
| Asks to stay at the leave-page prompt, and the user does | Survives in that page until it is closed (tested) |
| Runs a script file the server has in an `about:blank` or `blob:` window it opened | Survives in that window until it is closed; `clients.matchAll` does not list the window, uncontrolled clients included (tested) |
| Keeps the old worker busy with route warms | Held the takeover back 305 s, then ended |
| Runs in a shared worker, plain | Ended with the page |
| Runs in a shared worker with an extended lifetime | Went on writing to storage for 296 s after the pages reloaded, then ended |
| Is left in storage after its registration was removed, and the normal worker returns | Runs under the same storage name, not under a new one, in a build with the earlier build's file names (tested) |
| Is in a browser that did not load the app while the emergency worker was deployed | Runs after the return while the site does not answer (tested). Once the browser loaded a returned build with file names of its own, it did not run, and its stored copies were gone (tested, 2027-01-01). Where the returned build had the earlier file names, it ran again under any storage name, in 9 of 10 runs that closed the page as soon as it had loaded |
| Was served by the deploy as a build file, which the HTTP cache keeps | Ended for a file the app loaded again under the same name (tested). One it did not load again stayed in that cache without the header, and not with it (tested). Left there, it did not run in a returned build with file names of its own, and ran in one with the earlier names (tested, 2027-01-01) |
| Is in a page the deploy served with a one-year lifetime | Ended for a page opened while the emergency worker was deployed (tested), and the clean page answered after the return. A page not opened in that time ran the script after the return without the header, and not with it (tested). Without it, the app's main screens stopped doing so once the app had been opened at another address, since the normal worker fetches their pages again |
| Came with a worker of its own at another path, such as `/saved/w.js` | Survives, also after every page is closed, until the emergency file is served at that path too |

The table is Chromium alone. What Firefox and Safari did with the header is below.

#### The file names and the header together

Measured on 2027-01-01 in the headless shell of Playwright's Chromium build 1260, with a real emergency build.

Firefox 162.0.2 and Safari 27.2 on macOS 27.2.1, measured the same day outside the suite with the same build over `http://localhost`:

- Firefox: the script did not run again in any run that finished, also after the return. One run with a tab left open did not finish.
- Safari: in 11 runs the emergency worker was served every time, the script did not run again, and the saved exchanges were kept. In 2 of them the page stopped loading, and opened once its own tab was closed. In 1 the two stored caches were still there under the emergency build. A tab left open behind another was not measured.

| The script | What happened |
| ---------- | ------------- |
| Runs in a tab that is then reloaded, in the four cases about cookies | Did not run again, also after the return; storage empty under the emergency build, and no harmful copy in it after the return; saved exchanges kept throughout (tested) |
| Runs in a tab left open, with a second one opened beside it | Did not run in the second. Once the first was closed, the next load cleared the browser (tested) |
| Runs in a tab left open, and stores itself under the new file names | Ran in tabs opened later, also after every tab was closed. A further deploy under another id, with every tab closed, cleared the browser (run once) |
| Is in a browser that gets no answer from the site | Not reached, for as long as its requests fail: the application opens from its stored files. Where the script had left the browser that way, closing every tab and then clearing the browser's data for the site and its domain ended it, and deleted the saved exchanges. With a tab left open, clearing did not always end it (run outside the suite) |

Neither part is enough alone. With the header and a normal build's file names, or with the new names and no header, the browser was not cleared in every case.

### The `Clear-Site-Data` header

_Status: built. While `EMERGENCY_WORKER_FILES` lists a file, the build's `_headers` sends the header on every path (`apps/web/hosted/headersFile.ts`)._

A response with this header asks the browser to drop what it has cached for the origin that sent it. `"cache"` is there for two things the emergency worker does not reach: files in the HTTP cache, and a page the browser keeps for Back. `"cookies"` clears any a script left behind; the application uses none. By the header's [draft](https://www.w3.org/TR/clear-site-data/) it clears them for the whole registered domain. The value never has `"storage"`, or `"*"` which includes it, since they delete saved exchanges.

The measurements below were made with `"cache"` alone in the header.

It goes on every response, not only the worker script's, because of Safari: it dropped a page kept for Back when the header came on the page the takeover loads or on a request that page makes, and not when it came on the script.

#### Chromium, one placement at a time

Measured on 2026-12-24 in full Chromium 161.0.8219.4, headless, through Playwright with the back/forward cache switched on. The emergency worker and the normal one were served over `http://localhost` with small test pages in place of the app. Each case ran 5 times, and all 5 agreed. One further run of each case without Playwright attached gave the same results.

**Files left in the HTTP cache: the header on the emergency script closes this.** The harmful deploy served a page and a build file with a one-year lifetime. The browser then ran the emergency worker without opening either, and opened the page after the normal worker returned.

| Header sent with | Harmful page and build file ran after the return |
| ---------------- | ------------------------------------------------ |
| Nothing | 5 of 5 |
| The emergency script, as the browser looks for a new worker | 0 of 5 |
| The page the takeover loads, or a request that page makes, both through the emergency worker | 0 of 5 each |

**The page a user goes back to at once: the header on the emergency script does not close this.** It drops a page the browser already keeps, but the takeover puts the harmful page there after the header has arrived. The emergency worker's message to the kept page dropped it in all 10 runs without the header, so the time before the message was measured with the message taken out of the worker.

| Header sent with | Harmful page ran again on Back, message taken out |
| ---------------- | ------------------------------------------------- |
| Nothing | 15 of 15 |
| The emergency script | 10 of 10 when going back by the time the new page had loaded, 0 of 5 when going back 4 s later. By then the browser had looked for a new worker again, about 2 s after it requested the new page |
| The page the takeover loads | 15 of 15 |
| A request that page makes | 0 of 15, going back once the request was answered |

Controls and side effects:

- **Where the header counts.** With no emergency worker, Chromium dropped a stored file and a kept page alike when the header arrived on the worker script's update fetch, with the script unchanged, on a page opened next, with or without a worker, or on a page's own `fetch()`.
- **Saved exchanges.** A record in IndexedDB and one in `localStorage` were still there after every `"cache"` run. `"storage"` deleted both and left the harmful file in the HTTP cache, so it is not a substitute.

#### Firefox and Safari, one placement at a time

Measured on 2026-12-25 in Firefox 162.0.2 and Safari 27.2 on macOS 27.2.1, with the same test pages over `http://localhost`, 3 runs each.

| What ran again | Header sent with | Firefox | Safari |
| -------------- | ---------------- | ------- | ------ |
| A harmful page and build file left in the HTTP cache, after the return | Nothing | 3 of 3 | 3 of 3 |
| | The emergency script | 0 of 3 | 3 of 3 |
| | The page the takeover loads, or a request that page makes | 0 of 3 each | 3 of 3 each |
| The harmful page on Back, emergency worker as shipped | Nothing | 0 of 3 | 3 of 3 |
| | The emergency script | 0 of 3 | 3 of 3 |
| | The page the takeover loads, or a request that page makes | 0 of 3 each | 0 of 3 each |
| The harmful page on Back, message taken out | Nothing | 3 of 3 | 3 of 3 |
| | The emergency script | 3 of 3 going back at once, 2 of 3 once the new page had loaded, 0 of 3 4 s later | 3 of 3 each |
| | The page the takeover loads | 3 of 3 | 0 of 3 |
| | A request that page makes | 0 of 3 | 0 of 3 |

- A record in IndexedDB and one in `localStorage` were still there after every `"cache"` run.
- Safari did not act on the header for a stored file, wherever it came, an ordinary request with no emergency worker included. That may be because the test used plain HTTP; HTTPS is not measured.
- Only these versions are measured. caniuse lists `"cache"` in Firefox 63 to 93 and from 138, so a Firefox between those would ignore it. Browsers on phones and tablets are not measured.
- With no emergency worker, Firefox's run without the header did not finish its Back step, so what the header alone does to a page Firefox keeps is not measured.

#### With the header on every response

Measured on 2026-12-25 in full Chromium 161.0.8219.4 with the same test pages, 5 runs each, the header on every response from the emergency deploy to the return.

| What ran again | With the header | Without it |
| -------------- | --------------- | ---------- |
| A harmful page and build file left in the HTTP cache, after the return | 0 of 5 | 5 of 5 |
| The harmful page on Back, emergency worker as shipped | 0 of 5 | 0 of 5 |
| The harmful page on Back, message taken out: going back at once, once the new page had loaded, or 4 s later | 0 of 5 each | 5 of 5 each |

Measured on 2026-12-25 in Firefox 162.0.2 and Safari 27.2 on macOS 27.2.1, with the same test pages over `http://localhost`, 3 runs each:

| What ran again | Header | Firefox | Safari |
| -------------- | ------ | ------- | ------ |
| A harmful page and build file left in the HTTP cache, after the return | On every response | 0 of 3 | 3 of 3 |
| | None | 3 of 3 | 3 of 3 |
| The harmful page on Back, emergency worker as shipped, going back at once | On every response | 1 of 3 | 0 of 3 |
| | None | 0 of 3 | 3 of 3 |
| The same, once the new page had loaded | On every response | 0 of 3 | 0 of 3 |
| | None | 0 of 3 | 3 of 3 |
| The harmful page on Back, message taken out, going back at once | On every response | 3 of 3 | 0 of 3 |
| | None | 3 of 3 | 3 of 3 |
| The same, once the new page had loaded, or 4 s later | On every response | 0 of 3 each | 0 of 3 each |
| | None | 3 of 3 each | 3 of 3 each |

In Firefox, then, neither the message nor the header reliably stops a user who goes back at once. Safari again kept its stored files, an ordinary request with the header included, so its stored-file rows say nothing about HTTPS.

Saved records were kept in every run that finished, in all three browsers.

The header needs a response to arrive on. Measured the same day in full Chromium, 3 runs with the built app and 3 with a minimal page: the harmful deploy gave the page and its files a one-year lifetime, and its script removed the service worker and kept it from registering again. Opening the page, 3 times during the emergency deploy and 2 times after the return, sent the host no request, and the script ran each time. In the cases where one request did reach the host, the page and its files were gone after the return.

Page loads were timed in the built app on a loopback host, the Pages emulator (wrangler 4.147.0), in headless Chromium, under the emergency worker with and without the header: 3 browser profiles each, with 10 reloads and 3 new tabs. Median times with the header against without: a reload 87 ms against 86 ms, a first visit 415 ms against 412 ms (one of the three with the header took 961 ms), a new tab 159 ms against 144 ms. No page loaded more often than without the header, and none stalled. A real network is not measured.

### What others do about the same limits

A survey on 2026-12-24 looked for a remedy for the limits in SECURITY_DESIGN.md, listed here in its order. Some of its pages were read through summaries, and only the `Clear-Site-Data` values `"cache"`, `"cookies"`, and `"storage"` have been measured here. Every project it found replaces the harmful worker with one that does nothing or deletes its caches, and stops there: [Workbox](https://developer.chrome.com/docs/workbox/remove-buggy-service-workers), [Angular](https://angular.dev/ecosystem/service-workers/devops), and [vite-plugin-pwa](https://vite-pwa-org.netlify.app/guide/unregister-service-worker).

| Limit | What the survey found |
| ----- | --------------------- |
| Reached only when it next loads the app online | Could be narrowed for a browser that returns late: keep the emergency file at the old address for good, as [Angular](https://angular.dev/ecosystem/service-workers/devops) advises for its own, and register the normal worker at a new one. No remedy for a browser that stays offline |
| Open pages reload | No remedy. Other replacements reload the pages too, or leave them running the old code |
| A script in a tab left open outlasts the emergency build | Not surveyed |
| A page that does not reload | No remedy. `Clear-Site-Data: "executionContexts"` was meant to reload every page, but [Firefox removed it](https://bugzilla.mozilla.org/show_bug.cgi?id=1548034), and caniuse lists it in no current browser |
| A worker registered from another path | Could be closed: answer a request with the `Service-Worker: script` header, at any address but the real one, with the emergency script. [Chromium's guidance](https://www.chromium.org/Home/chromium-security/security-faq/service-worker-security-faq/) is to refuse such a request, which stops a new registration but does not remove an old one. It needs code on the host that runs for every path |
| A script lasts about five minutes longer | No remedy that keeps saved exchanges. [`"storage"`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data) unregisters workers and deletes IndexedDB |
| Going back at once | `Clear-Site-Data: "cache"`, which [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data) says may clear the back/forward cache: measured above |
| A page that loads just as the worker arrives | No source found |
| The browser's HTTP cache | `Clear-Site-Data: "cache"`, which the [draft](https://www.w3.org/TR/clear-site-data/) counts on a worker's update fetch: measured above |
| What the script already did | No remedy. `"storage"` deletes what a script wrote and the saved exchanges with it |

## Hand-written, not generated

`vite-plugin-pwa` and Workbox are the obvious alternative, and their central benefit is a build-time precache manifest: the exact asset list, injected into a generated worker.

That benefit is available here without them. The worker fetches the app document at install and reads the asset graph out of it, so the precache is by construction the graph the deployment ships. A path the extraction misses costs one network fetch on first use; a path it invents fails its own precache and is skipped. Neither failure is silent breakage.

Against that, adopting the tooling costs a dependency and its transitive tree on the one surface in the application that intercepts every request the origin makes -- a surface a reviewer should be able to read end to end. The project's dependency policy asks for exactly that conservatism. The worker is a few hundred lines with no imports, its behavior is driven directly in a unit test against a fabricated service-worker global scope, and there is no generated artifact whose contents have to be trusted.

Deriving the graph at install rather than injecting it at build time does couple the worker to the markup the hosted build emits, and that is the one place the trade is worse. One path read wrongly is absorbed, as above; an extraction that stopped matching the emitted preloads altogether would not be, and it would be silent -- install and the warm would both succeed, holding nothing, and the offline promise would narrow to whatever the operator had already visited. A build-time manifest would fail loudly instead. So that failure is not left to the unit suite, which feeds the worker documents this repository writes and would stay green straight through it, but pinned against the production build the app deploys.

The decision would be worth revisiting if the shell's needs grow past caching -- background sync, navigation preload, precise runtime routing across many asset classes -- where re-deriving Workbox's machinery would be the poorer trade.
