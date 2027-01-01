---
title: "Announcing an Outcome in the Console"
---

# Announcing an outcome: one polite region, and focus reserved for repair

_Status: decided and built, by a 3-panelist design panel deciding 2-1. The convention is realized in `apps/web/src/components/useDeferredAnnouncement.ts` and its callers, including the SFTP authoring form's host-key probe (`apps/web/src/console/SftpAuthoringForm.tsx`). The structural properties that probe's failure surface has to hold are specified in [SFTP_CONNECTION.md](../spec/SFTP_CONNECTION.md#sftp-host-key-verification); this note records why the mechanism is the one it is. See [docs/notes/README.md](README.md)._

An outcome surface in the console -- a probe result, a listing settle, a verdict -- has to reach an operator who is not looking at it. Two mechanisms had grown up side by side: a visually-hidden polite live region owned by the component holding the outcome, and, on the SFTP authoring form's host-key probe, a `role="alert"` on the visible alert plus a programmatic focus move onto it. Both are defensible in isolation; having both meant the same class of event announced by different means on different screens, and neither reading of the DOM told a reviewer which one a new surface should adopt. This note records the settlement.

## The convention

- **One channel announces.** A single always-mounted, visually-hidden polite live region (`role="status" aria-live="polite" aria-atomic="true"`), owned by the component that holds the outcome state, rendered in every phase -- empty before there is an outcome -- and placed ahead of the outcome surface's subtree. Its text is written in after mount, which is what `useDeferredAnnouncement` exists to guarantee.
- **A live region is always mounted ahead of its content.** A conditionally-mounted element never has a live role. A region that appears together with its text is a freshly inserted node rather than a change to something being observed, and what an assistive technology does with that is the browser's special-casing rather than the region's own semantics.
- **The region's text must transit a distinct value on every phase change** -- the in-flight sentence, or `""`. Setting a region to the string it already holds is not a change, so without that transit a second identical outcome is silent.
- **Programmatic focus is reserved for focus repair.** It moves only when the settle destroys the operator's focus anchor -- the anchor unmounted, or the control was disabled for the duration and the browser dropped focus to `<body>` -- and never as the announcer, except where the table of sites below says so. A move is guarded on `document.activeElement` still being the anchor or `document.body`, so an operator who moved on during a long-running settle keeps their place.

## Why the region rather than the focus move

The focus move announces as a side effect: moving focus onto a container makes an assistive technology read that container. It is appealing here, because the probe's failure needs a keyboard user moved to the outcome anyway, and one mechanism doing both jobs is one mechanism to keep correct.

The majority's answer was that the two jobs fail differently. A focus move is a runtime action that can be blocked (a browser refusing focus to an element it does not consider focusable, a competing focus call arriving after it) or quietly unwired (a component library that stops forwarding its `ref` to the focusable root -- exactly what the previous `role="alert"` alert's move rested on). When it does not happen, the outcome is not announced at all and nothing else is holding the message. A stable pre-mounted region has no such single point: the text is in the DOM whether or not focus moved, and it is the mechanism the rest of the app's outcome surfaces already use, so conforming the remaining one is cheaper than diverging.

Splitting the jobs also makes the focus rule statable. Once the region announces, a focus move has exactly one remaining justification -- repair -- which is a condition a reader can check against the code, where "focus moves to announce" was a rule with no boundary and no answer for the operator who had moved on.

### The dissent

One panelist argued the opposite: that the focus move alone should announce, on the grounds that it both announces and moves the keyboard user in one action, and that a second channel is a second thing to keep in sync with the copy on screen. The majority did not dispute the coupling cost; it answered that a blocked or unwired focus call then leaves the outcome unannounced with no fallback, which is the worse of the two failures.

### The acknowledged risk

`role="alert"` on insertion is the form browsers and screen readers most reliably special-case -- it is the oldest and most widely implemented of the live-region behaviors. Swapping it for a polite region that is already mounted trades that special-casing for the general mechanism. No assistive technology is driven anywhere in this repository ([SFTP_CONNECTION.md](../spec/SFTP_CONNECTION.md#sftp-host-key-verification) states this), so the swap is asserted against the DOM -- the region is present, mounted ahead of its content, and holds the console's sentence; the discarded mechanism is gone -- and not measured against any screen reader. Two things bound the risk. The focus-repair path is retained, so a keyboard user still lands on a presented result. And assertiveness is a property of the stable region: a maintainer who wants interruption sets `aria-live="assertive"` on it, without reintroducing a conditionally-mounted live role.

## Applied to the host-key probe

What the convention comes to on the SFTP authoring form's probe surface:

- The probe's own polite region is mounted in every phase, first in the result's DOM order, and holds fixed console sentences for each phase, and for each cause of a failure. They interpolate nothing, which is what makes the containment property [SFTP_CONNECTION.md](../spec/SFTP_CONNECTION.md#sftp-host-key-verification) specifies structural rather than an escaping argument: no byte a peer chose can be in the announced run because no value reaches it at all.
- The visible failure alert has no live role. An `Alert` defaults to a live role (`role="status"`, set for every Alert by the app theme in `apps/web/src/theme.ts`), so the surface passes `role="presentation"` to displace that default rather than merely not passing it -- an attribute the convention makes inert is removed, never left in place asserting a behavior nothing holds. What holds the property is the ABSENCE of an alert or live role rather than the presentational role applying: ARIA's presentational-role-conflict resolution ignores `role="presentation"` on an element with global `aria-*` attributes, which Mantine sets on the alert root, so the element is exposed as generic. The prop stays required all the same -- drop it and the live-role default returns -- and the browser test measures that outcome (no alert or live role anywhere in the probe result) together with the assumption this reasoning rests on (the alert root does have those global attributes), rather than the presentational role itself.
- The probe trigger keeps the focus while the probe runs and after a failure (`components/BusyButton.tsx`). A failure gives it the focus only where the focus was on nothing, as after a click that gave the button none.
- The presented-result panel has no live semantics either, but keeps its focus move, because that move is repair in the strict sense -- the trigger the operator pressed unmounts when the panel replaces it. The panel is named from its own visible lead line, so what focus lands on is not an anonymous `div`.

The region says why a read failed, not only that it did. A summary alone left a VoiceOver user with a failure and no reason. The reason is a fixed sentence for each cause, so the containment property still holds by structure. Two texts stay on the visible surfaces only: the bytes the peer sent, and the console server's own words for a request it refused, which the region names with a fixed sentence.

### `outline: "none"` on a focus target is by design

The presented-result panel, which takes programmatic focus, sets `tabIndex={-1}` and `style={{ outline: "none" }}`. `tabIndex={-1}` makes an element focusable by script only -- it is not in the tab order and not keyboard operable -- so WCAG 2.4.7 Focus Visible, which is about the keyboard focus indicator on the interactive controls a keyboard user tabs through, does not apply to it. Suppressing the outline is what keeps a scripted move from painting a focus ring around a whole panel that the user never navigated to; every control inside the panel keeps its own indicator.

## The polite regions in the web app

A region mounts ahead of its content and takes its text after mount, through
`useDeferredAnnouncement` where the content can already be there in the owner's
own mount commit. Where the visible text is itself the announcement,
`StatusRegion` is the region around it, and waits as long at its own mount.
These are the sites that had grown up around the other shape -- a live role on
an element that appeared together with what it said -- and what each settled on;
a test on each surface holds the choice.

| Site | Choice |
| --- | --- |
| `console/SftpCredentialWarnings.tsx` | Mount ahead. The region renders whether or not the connection drew warnings and announces the alert's title alone; the visible Alert takes `role="presentation"`, so the warnings themselves are read in reading order rather than announced twice. On a card with a `SavedConnectionAnnouncement` (`spoken={false}`), that region stays empty, and the card's own region says the connection was saved and names the warning to read. |
| `exchange/RunSurface.tsx`, `RunWarningsAlert` | Mount ahead. The region stands through the whole run and announces the count ("The exchange reported 3 warnings"), which is what makes each further arrival a distinct value; the visible Alert takes `role="presentation"`. Once the run completes the region is empty, and the completion line has the count in it (`completionLine`). |
| `exchange/RunSurface.tsx`, the re-attachment notices | Mount ahead, in `ReattachNotice`: the region is rendered beside the two notices in every phase of a console run column, and each notice's own live role is gone. It announces the notice's lead line; the body stays in reading order. |
| `exchange/AcceptorScreen.tsx`, "Reading your invitation..." | Role dropped. The decode runs once on mount, so the sentence is initial page content that no later change reaches, and the settle moves focus to the terms, the block, or the error alert. A live role there asserted an announcement nothing performs. |
| `components/AnswerInPlace.tsx` | An exception: the focus move speaks. The pressed button leaves the page as the answer takes its place, so the move is a repair. The answer itself is what gets the focus, so the move also speaks it, and a region beside it would speak it twice. Where the focus is already elsewhere, a `StatusRegion` speaks it. |
| `web/SignedReceiptCard.tsx` and `components/SigningIdentities.tsx`, a new signing key | Mount ahead, last of the page's lines (`AFTER_EVERY_LINE_MS`): the step's own line changes as the key is made, and VoiceOver spoke that line and not this one, which says what can only be done now. The region is empty before each key and each save, since a second one can have the words of the first. |
| `components/AppShellStatus.tsx` | Mount ahead. The region lives as long as the shell rather than being rebuilt on each online or update-ready flip, and holds the strip's title; each Alert takes `role="presentation"`. |
| `components/QuestionDialog.tsx`, the confirm dialogs | No region. The focus opens on the text the dialog asks about, which the move has read: from the Close button, VoiceOver read the title alone. The dialog has no `aria-describedby`, so that the same text is not also its description. A question a recurring exchange's run asks over another page (`recurring/managedRunQuestions.tsx`) is the same dialog, and a page that opens beneath it leaves the focus there (`utils/focusHeadingOnNavigation.ts`). |
| `components/SpokenReadyLine.tsx`, the line that says a step can be left | Mount ahead, through `useSpokenAfterOthers` and only while no field is being typed in. It waits until the name of a file just chosen has been spoken (`AFTER_FILE_NAMED_MS`), since choosing the file is often what makes the step ready. The visible line has no live role. |
| `web/VerifyReceiptScreen.tsx`, a refused file | Mount ahead, in the drop zone's own region, after the file's name (`alsoSaid`): an alert there is cut off as the file dialog closes. The visible Alert takes `role="presentation"`, and the focus stays on the file button. |
| `console/RelayCheckPanel.tsx`, a refusal like the last one | Mount ahead. The press empties the region, and the answer waits until that has been a change of its own (`afterRegionEmptied`). |
| `console/mountListing.tsx`, Refresh in the console's file lists | No focus move. The button and the list stay on the page while the folder is read again (`console/useListing.ts`). |
| `exchange/MatchingSharingSection.tsx`, a blank matching column | Mount ahead, through `useSpokenAfterOthers`, after the other lines the step speaks as it arrives (`AFTER_OTHER_LINES_MS`): the last one said is the one heard whole. |
| `exchange/AcceptorColumnsStep.tsx`, the verdict on the columns and what holds Start | Mount ahead, as above. One region holds both, as the page shows them: they can change in the same commit, when one region could cut the other off. The reason waits while a field is being typed in. |
| `console/ConsoleVerifyScreen.tsx`, the line beside Verify | Mount ahead, in two regions: one for what the inputs lack or that they are ready, which a check does not change, and one for the check under way. In one region, "Ready to verify." would be spoken again over each verdict. The inputs' line waits while a field is being typed in. |
| `components/FileDropzone.tsx`, and the import control in `recurring/SavedExchanges.tsx` | Mount ahead, and speak a second after the file dialog closes (`AFTER_FILE_DIALOG_MS`): the browser gives the focus back to the button then, and reading the button cuts off what is said at once. The zone's region speaks the reason a file was refused the same way. A file the page takes later, by any route, ends the refusal and is named; one chosen before the refused file and read after it is named with "before that", beside the refusal. A refused invitation file (`exchange/Lobby.tsx`), a refused private key file (`web/SftpSignInFields.tsx`) and a loaded signing key (`components/SigningIdentities.tsx`) wait the same second. |
| `recurring/ManagedRunSurface.tsx`, an import that opens the exchange's page | Mount ahead, on the page that opens. The import leaves its own page, so it notes the exchange (`recurring/importedExchange.ts`) and the next page's region says that it was imported, once. |
| A notice a tick or a choice shows, such as the schedule's in `recurring/ManagedExchangeDetail.tsx` | Mount ahead, with the notice's title alone through `useSpokenAfterOthers`, since another region of the page can change in the same commit; the visible Alert takes `role="presentation"`. |
| `components/SpokenAlert.tsx`, an error notice that does not take the focus | An exception to mounting ahead: the hidden region arrives with the notice, empty, and takes the title, where there is one, and the reason a second later (`AFTER_OTHER_LINES_MS`), so the text is still a change in a region already there. The visible Alert takes `role="presentation"`: as an alert, VoiceOver spoke its title alone. Buttons inside the notice (`controls`) are not spoken, and a retry under way (`retrying`) empties the region. On 1 January 2027 VoiceOver recorded the title and the reason from this markup in both built applications. |
| `components/FocusedAlert.tsx`, a failed run (`exchange/RunSurface.tsx`, `FailureAlert`) and the other boxes that take the focus | An exception: the focus speaks. The box is a `group` named by its title and described by its body, and not a live region: as an alert, VoiceOver spoke its title alone, and NVDA spoke it twice. Where the page leaves the focus with a person who has moved on, a hidden region speaks the box, as for a `SpokenAlert`. |
| `components/FieldError.ts`, a field in error | An exception: the error is an alert, and the element the field is described by stands inside it with no role. VoiceOver leaves out a description that is itself an alert. An error whose field takes the focus is no alert (the refused saves below). |
| `recurring/ManagedRunSurface.tsx`, a run that stops | Mount ahead, through `useSpokenAfterOthers`: the focus does not move there, and VoiceOver spoke only the title of an alert. The region says the title and the reason; the visible Alert takes `role="presentation"`. |
| `utils/focusClickedButton.ts` | No region. Safari gives a clicked button no focus, so a repair that starts from the pressed button found none. The router gives a clicked button the focus before the page answers the click. |
| `console/SftpAuthoringForm.tsx`, fields in error on Save | An exception: the first wrong field takes the focus, which has it read with its error. None of the errors is an alert: with several inserted as the focus moved, VoiceOver spoke some of the other fields' errors and not the focused field's. Each of the others is read on entering its field. |
| `console/SftpAuthoringForm.tsx`, a save the console refused | An exception: a `FocusedAlert`, since VoiceOver speaks only the title of a live alert and the reason is in its body. It does so only while the focus is still on Save or on nothing (`focusNotMovedFrom`). |
| `console/SignalingServerCard.tsx`, a refused address or relay | An exception: the refused field takes the focus, which has it read with the reason as its description, since a live alert is not relied on to speak the reason in VoiceOver. The same condition applies, from the button that sets them. The error is an alert only where the focus does not move: there, and on Done in the relay's fields. |
| `exchange/AcceptorConsentStep.tsx`, a press with no file chosen, or with one that cannot be read | An exception: a `FocusedAlert`, since VoiceOver speaks only the title of a live alert and what to do is in its body. The same condition applies, from Accept and continue: with no file the answer is immediate, so the focus has not moved, and with one that cannot be read a person who has moved on keeps their place. |
| `exchange/YourFileSection.tsx`, a file that is refused or cannot be read | An exception: a `FocusedAlert`, since VoiceOver speaks only the title of a live alert and the reason is in its body. The file button keeps the focus while the file is read, so the condition differs: a person who has moved on to the name or the separator keeps their place. After a file dialog, the focus and that condition wait until a second after the choice (`fileDialogWaitMs`): with the focus taken as the dialog closed, VoiceOver spoke of the closing dialog and not of the notice. A file that cannot be matched is kept, so the drop zone also speaks its name, a second after the choice or as the read ends if that is later. That notice follows the name by a second (`fileNamedWaitMs`), for a dropped file too. No screen reader has been heard with either wait. |
| `web/ResumeInvitation.tsx`, a missing signing key loaded | The focus moves to the next field or button a second after the choice (`fileDialogWaitMs`), and only while it is still on the button or on nothing (`focusNotMovedFrom`). The line that says the key is loaded is mounted ahead and follows the move (`AFTER_EVERY_LINE_MS`), which would cut it off. No screen reader has been heard with this. |

What a screen reader spoke of such a region was measured on 28 December 2026,
with NVDA and Edge on Windows 11, on the saved exchange pages:

- A text changed in a region already on the page was spoken each time, the first
  and the later ones: settings saved, connection settings saved, receipt setting
  saved, a schedule filled in from the partner's, and the start of a run.
- The text for a new signing key, which arrived together with its region, was
  spoken in 3 of 12 tries.

`components/StatusRegion.tsx` rests on this: it stays on the page, and text
already there at its mount moves into it after a delay. The host-key probe was
not part of the measurement.

An Alert's own live role is outside this: the app theme gives every Alert
`role="status"`, and an error Alert with no title sets `role="alert"` itself. The convention
displaces that role where a polite region or the focus takes the announcement
over (above),
and leaves the alerts that announce on their own -- for an error, the mechanism
the acknowledged risk above names as the most reliably special-cased.

## Considered and left alone

- **The peer-bytes excerpt's control-like chrome.** The field the peer's own first bytes render in is a read-only `Textarea`, which looks like something to type into. That is a separate question about how the excerpt presents, not about how the outcome announces, and the properties that attribute those bytes are specified and checked independently.
- **A lint or check enforcing the convention** -- for instance, one rejecting a live role on a conditionally-mounted element. Enforcement of a convention this new should be scoped on its own rather than built alongside the first surface that conforms to it.
