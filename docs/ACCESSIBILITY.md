---
title: "Accessibility Self-Assessment"
---

# Accessibility self-assessment

This document maps each WCAG 2.1 Level A and Level AA success criterion to the evidence the project holds for the public web application and the console.
It answers each WCAG 2.0 criterion at those levels for the [command line application](#the-command-line-application).
It also holds the project's answers to the Revised Section 508 Standards' own provisions, for those applications, the command line application, and the documentation.
It is a self-assessment record kept by the project, not an audit.
Two accessibility conformance reports (VPAT®, self-assessed) are generated from it for procurement offices:

- The [Section 508 report](ACCESSIBILITY_REPORT.md) answers WCAG 2.0, the version Section 508 asks for, and the Section 508 provisions.
- The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) answers WCAG 2.1.

The [NVDA pass](#the-nvda-pass) and the [VoiceOver pass](#the-voiceover-pass) were run on 2026-12-28, and a [check with VoiceOver](#the-voiceover-pass) of the last fixes on 2026-12-29.
A second screen-reader pass, over the screens the 1.0.0 review changes, comes during that review ([ROADMAP.md](ROADMAP.md)).

## Conformance reports

This section and the `Conformance` and `Remarks` columns of the criteria tables below are the source of [ACCESSIBILITY_REPORT.md](ACCESSIBILITY_REPORT.md) and [ACCESSIBILITY_REPORT_WCAG.md](ACCESSIBILITY_REPORT_WCAG.md).
The generator copies the three subsections into both reports, except that text under a heading naming one report goes into that report only, and text under a heading naming a level goes into a report only while one of its rows has that level.
It copies the `Notes:` paragraph under each Section 508 chapter into the Section 508 report.
The reports use the VPAT® name, which its owner allows only for a report that keeps the template's required fields, field names, level definitions, and mark, and that reports only the standards its edition covers.
So the field names below are the template's, and the rows for the [criteria added in WCAG 2.1](#criteria-added-in-wcag-21) go into the WCAG 2.1 report only.
For 4.1.1 Parsing, the WCAG 2.1 report prints the template's own remark in place of the one below.
The first paragraph under Notes is also printed under each report's title.

| Detail | Value |
| --- | --- |
| Name of Product/Version | Alcove, in the version this report is published with. The first release to include it is 0.9.0-beta.3 ([releases](https://github.com/georgetown-mdi/alcove/releases)). |
| Report Date | 2026-12-29 |
| Contact Information | Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "evaluation" in its title or, if you cannot use GitHub, email [vincent.dorie@georgetown.edu](mailto:vincent.dorie@georgetown.edu) ([Getting support](../SUPPORT.md)) |

### Product Description

Alcove finds the records two agencies have in common without either one revealing the rest of its data.
It is open-source software, and the report covers these parts of it:

- **The web application**, used in a browser at psi.alcoveproject.org.
- **The console**, a local browser interface for setting up and running one exchange on the user's own machine. It is built from the web application's code.

#### In the Section 508 report

- **The command line application**, which runs in a terminal and has no graphical interface.
- **The documentation and support channels.**

### Notes

This is a self-assessment. Two screen readers, NVDA and VoiceOver, have been used for it. The main faults they found are fixed in this version and some smaller ones are left. Many of the fixes were heard with the same screen reader; the others were checked by tests only.

- **Who wrote it.** The project that makes Alcove wrote it, and no third party has audited it. AI agents working for the project read the code, ran the tests, and wrote the answers.
- **Screen readers.** On December 28, 2026, AI agents went through the web application and the console with NVDA 2026.3.3 and Microsoft Edge on Windows 11, and with VoiceOver and Safari 27.2 on macOS 27.2.1. They completed exchanges by keyboard and speech with each. On December 29, 2026, they checked later fixes with VoiceOver. They read a record of what the screen reader said; no person listened.
- **Screens not heard.** Neither pass completed an SFTP exchange in the web application, or heard an exchange that was accepted there and stopped on a blank matching column.
- **Faults found.** Many of the fixes were heard the same day or the next, with the screen reader that found the fault. The other fixes rest on automated tests. A criterion that a remaining fault fails is rated Partially Supports, and its remark in Table 1 or 2 names the fault.

#### In a report with a "Partially Supports" row

- **"Partially Supports" is used more widely than the template defines it.** It also marks a criterion that part of the product has not been shown to meet, with no failure known. The remark in each such row says which it is: a known fault, or what has not been shown.

#### In the Section 508 report

- **What each table answers for.** Tables 1 and 2 answer for the web application and the console only. The command line application is answered in Chapters 3 and 5, and the documentation and support channels in Chapter 6. The command line application was assessed against each WCAG 2.0 criterion, and 501.1 sums up the result; the documentation was not. So 501.1 and 602.3, which the template answers through the WCAG tables, have answers of their own here. Where one row covers several parts, its level is that of the part that meets the criterion least, and a part the provision does not reach is left out.
- **WCAG 2.0.** Tables 1 and 2 answer every Level A and Level AA criterion of WCAG 2.0, the version the Section 508 standards ask for. 4.1.1 Parsing is among them, and its remark gives the rule W3C's errata set for it. The 12 Level A and Level AA criteria WCAG 2.1 added are not part of this report. The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) answers them, with those of WCAG 2.0.
- **Section 508.** Chapter 4 has one row, since Alcove includes no hardware.

#### In the WCAG report

- **What the tables answer for.** Tables 1 and 2 answer for the web application and the console only. The command line application was assessed against WCAG 2.0 only, and the documentation has not been assessed against each criterion.
- **WCAG versions.** Tables 1 and 2 answer every Level A and Level AA criterion of WCAG 2.1, which include those of WCAG 2.0. WCAG 2.2 is not included, and the template's rows for the criteria it added are left out. 4.1.1 Parsing has the level and remark the template sets for WCAG 2.0 and 2.1.
- **Section 508.** This report does not answer the Section 508 standards. The [Section 508 report](ACCESSIBILITY_REPORT.md) answers them, with WCAG 2.0, and also covers the command line application, the documentation, and the support channels.
- **Conformance requirements.** The notes to [Chapter 5 of the Section 508 report](ACCESSIBILITY_REPORT.md#chapter-5-software) say what the project holds for each of WCAG 2.0's five conformance requirements. The fourth, using technologies only in accessibility-supported ways, has been tried with two screen readers and browsers only, NVDA with Microsoft Edge and VoiceOver with Safari.

### Evaluation Methods Used

- **Automated tests in a real browser (Chromium).** They run the axe-core accessibility rules and the project's own checks of names, structure, contrast, reflow, and text spacing on the screens of the web application and the console. They run again on changes to those applications. The checks of contrast, reflow, and text spacing do not reach these parts:
  - the optional matching, data cleaning, and legal agreement screens;
  - resuming an open invitation;
  - a saved recurring exchange while it runs and after a run ends, other than one that stopped on a blank column;
  - a recurring exchange that holds only an imported configuration;
  - open menus, most dialogs, and sections that start closed and that no test opens, such as the web application's signed receipt settings.
- **Keyboard-only tests.** Without a pointer, they create and accept an invitation, directly between browsers and over SFTP, verify a record, save a recurring exchange, and run the console's exchanges, and they check that focus is visible at every stop. No keyboard test reaches these parts of the web application:
  - the home and start pages, the list of recurring exchanges with the signing keys kept there, and the pages shown for a quick exchange, an unknown address, and an invitation that cannot be read;
  - running a saved recurring exchange, its question about an SFTP server's key included, and its schedule and settings, other than allowing a column to be blank;
  - resuming an open invitation;
  - an exchange's connection settings, the SFTP relay setting, and signing key, and typing an SFTP password again after a failed run;
  - the optional matching and data cleaning screens, other than opening them and turning matching keys on and off.
- **Passes with two screen readers**, NVDA and VoiceOver, on December 28, 2026, and a check with VoiceOver on December 29, 2026, as Notes describes.
- **A measurement of two texts** that the pass with NVDA met cut off, on December 28, 2026, in Chromium at windows 1280, 640, 390, and 320 pixels wide. Neither is cut off in this version.

#### In the Section 508 report

- **Reading the code**, for a criterion no automated check can decide and for the command line application.
- **Running the command line application** on December 26, 2026, in terminals 80 and 40 characters wide, and reading what it printed. The runs covered help, setting up and running exchanges over a shared folder, checking a configuration and a folder, interrupted questions, and refused input. No run used an SFTP server or a direct connection between the parties.
- **An automated scan of the documentation site**, on December 26, 2026.

#### In the WCAG report

- **Reading the code**, for a criterion no automated check can decide.

#### In both reports

No person who uses assistive technology took part.
Screen magnifiers, speech input, and the high contrast modes of operating systems were not tried.

## Scope

The tables under Principles 1 to 4 cover both builds of `apps/web`:

- The public web application (the hosted build) and every screen it serves.
- The console, the same code built with the console profile and served by the container image ([CONSOLE.md](CONSOLE.md)).
  Its checks run with the console's cards configured: the client reads the console profile, and the console server's job API answers from a stub (`browser/consoleStates.ts`).

The console's own screens are the working folder's file picker and configuration, the SFTP connection form, the coordination server card, the cards on Review & create, the quick exchange, and the views of a run the console conducts.
On the console the browser runs no exchange, so the in-browser transport is withheld and the recurring exchange pages redirect.
Each criterion in those tables covers both builds unless its entry says otherwise.
The command line application (`apps/cli`) has [a table of its own](#the-command-line-application).

## How to read the mapping

Each criterion has one of four kinds of evidence:

- **Test**: a test that existed before this assessment decides the criterion, or the part of it a machine can decide.
- **New check**: a check added with this assessment. Each one fails when the property it holds regresses.
- **Judgment**: a written reason, for a criterion no check can decide. A judgment names the code or test it rests on.
- **Not applicable**: the app has none of the content the criterion governs. Where that claim is about code, a source check holds it.

The `Conformance` column is the level the conformance reports state, one of Supports, Partially Supports, Does Not Support, and Not Applicable, and `Remarks` is the reports' explanation of it, written for a reader who has not seen the code.

Automated checks find only part of what a criterion asks.
A passing check is evidence for the criterion, not proof that a person using assistive technology can complete the task.

Test paths below are relative to `apps/web/test/` unless they start with `apps/`.

## Screens and states

The browser checks mount every route the router declares, at the states `browser/routeStates.ts` lists, and fail when a declared route has no state.
The keyboard-only journeys reach the states that need a run or a loaded file, and run the rule scan, axe, the control boundary sweep, and the layout checks on each one (`browser/stepChecks.ts`). The step checks measure text contrast and the control boundaries in both color schemes: in the one the page is rendered in, then with the page switched to the other.

| Screen | States checked | Reached by |
| --- | --- | --- |
| Home (`/`) | no saved exchanges; a saved exchange | route states |
| Start page (`/quick`) | landing | route states |
| Create an invitation (`/exchange`) | your file; matching and sharing; review; invitation ready; result; failed run; a blank matching column, not allowed and allowed, and the review it holds | route states, invite journey, blank column journey |
| The same, over SFTP | the SFTP form, empty and filled in; the question about the server's key; invitation ready; the "Save your exchange file" screen, before and after saving | hosted SFTP journey |
| Accept an invitation (`/accept`) | terms review; unreadable invitation; consent and your file; columns; result; a blank matching column, not allowed and allowed; a run stopped on one | route states, accept journey, blank column journey |
| The same, over SFTP | columns, with the SFTP account; the question about the server's key; in progress; the server's key refused | hosted SFTP journey |
| Verify an exchange record (`/verify`) | nothing loaded; record and keys loaded; verified; failed verdict | route states, verify journey |
| Quick exchange (`/direct`) | not offered by this deployment | route states |
| Recurring exchanges (`/saved`) | a saved exchange | route states |
| A recurring exchange (`/saved/$id`) | ready to run; recorded runs and a relay; on a schedule; not stored; after saving from an accepted exchange; its last run stopped on a blank column, before and after allowing it | route states, accept journey, blank column journey |
| Page not found | an address no route matches | route states |
| The strip above every page (`AppShellStatus`) | offline; a new version ready; one held back by each thing that can hold it; being applied; applied before a scheduled run | route states; Reload and Dismiss from the keyboard, `browser/appShellUpdateHold.test.ts` |
| The page shown after an unexpected error (`DefaultCatchBoundary`) | online and offline, each with a long error message open; the message closed | route states, `browser/defaultCatchBoundary.test.ts` |
| Confirm dialogs | open, then closed with Escape | `browser/dialogKeyboard.test.ts` |
| The chosen file's first rows (`FirstRows`), in both apps | open over a wide table; could not be read | `browser/firstRows.test.ts` |

### Console screens and states

The console checks mount every route the router declares except the recurring exchange pages, at the console states `browser/consoleStates.ts` lists, and fail when a declared route has no state.
That file also lists the empty, error, and running states a console card shows from what the console answers alone.
The console keyboard-only journeys reach the states that need input, and run the same step checks on each one.

| Card or screen | Empty | Error | Running and other states | Reached by |
| --- | --- | --- | --- | --- |
| Working folder file picker (`ServerFilePicker`) | no usable files; no input folder configured; console started without a folder | folder cannot be read; listing failed | one file listed; a file's confirm stage; a file selected | console states, invite, quick exchange and accept journeys |
| Sample files (`ConsoleSampleData`, the start page) | not applicable | the console could not write them, on the file step and the start page | added, on the file step | invite journey |
| An exchange from an earlier visit (`RecoveredExchangePanel`) | nothing to recover | stopped | still running; finished | console states |
| Configuration in the working folder (`MountedConfigurationCard`) | not yet opened | refused by the console | opened, with its notices | console states, invite journey |
| SFTP connection (`SftpConnectionCard`, `SftpAuthoringForm`) | none set up | a field error; a save the console refused; a fingerprint the console could not read, with the bytes that answered | form open; the fingerprint the server presented; browsing the secrets folder; a credential file chosen; authored and ready; authored, with a credential file warning; a saved connection a quick exchange refuses | invite and quick exchange journeys |
| The partner's SFTP server, accepting (`AcceptorSftpConnectionCard`) | not set up | field errors; a save the console refused | form open; authored and ready | accept journey |
| Coordination server (`SignalingServerCard`) | no address | an address the console refused | address set | invite journey |
| The shared folder notice (`SharedFolderExposureNotice`) | not shown where the shared folder is separate | not applicable | the shared folder is also the working folder | quick exchange journey |
| How files are handled, connection tuning, diagnostics and recovery, receipts and record keeping | collapsed | a tuning value the run cannot use; a sweep not confirmed; file-handling settings that cannot be used together | open; keeping every file; writing without renaming; a signed receipt's setup, with its command lines and its two notices before a run; a signing identity picked from the secrets folder | invite and quick exchange journeys |
| The relay check (`RelayCheckPanel`), after a failed WebRTC run | offered, closed; the working folder's files rule it out | the files cannot be read | the hosts it contacts; running; a verdict; ended without a verdict | invite journey |
| How a WebRTC invitation connects, accepting (`AcceptorSignalingServerNotice`) | not applicable | not applicable | terms review of a WebRTC invitation | console states |
| Accepting over the partner's SFTP server | not applicable | not reached | terms review; consent and your file; columns | console states, accept journey |
| Quick exchange (`/direct`) | file step | stopped, with Start over; stopped on a blank column, with its checkbox | the agreed server; confirm and start; in progress; complete | console states, quick exchange journey, blank column journey |
| A run the console conducts, inviting | not applicable | failed, with Try again; stopped on the partner's changed terms; a run of the opened configuration stopped on them, with the control that applies them, and an apply refused with its command lines; a run of the opened configuration stopped on a blank column | invitation ready; in progress; a warning; complete, with the recurring hand-off; the partner's changed terms applied to alcove.yaml | invite journey, blank column journey |
| Matching columns, inviting and accepting | not applicable | a blank column not allowed to be blank | the column allowed, inviting | blank column journey |
| A run the console conducts, accepting | not applicable | failed | in progress; complete | accept journey |
| The strip above every page (`AppShellStatus`), which reports no new version on the console | not shown while online | not applicable | offline | console states |
| The page shown after an unexpected error (`DefaultCatchBoundary`) | not applicable | online, with a long error message open | not applicable | console states |

## The checks

| Check | What it decides | Where |
| --- | --- | --- |
| axe-core, WCAG 2.1 A and AA rules | the rules axe tags for each criterion, run over the mounted page | `browser/axeScan.ts`, run by `browser/accessibilityRuleScan.test.ts`, `browser/consoleAccessibility.test.ts`, and the keyboard journeys |
| In-house rule scan | unique ids, resolving references, named controls and images, nesting, tab order, heading order, list structure, one h1 and one main landmark per page | `browser/accessibilityRules.ts`, run with axe |
| Contrast sweep | every rendered text element, field value, and empty field's placeholder against the AA floor, and the resting boundary of each enabled text field, text area, select, checkbox, radio, and switch track against 3:1, light and dark schemes; at each journey step, the boundary part in both schemes and the text part in the scheme the page is not rendered in. On 2026-12-28 the invite, accept, verify, SFTP, and console journeys that existed then, and the console state checks, were also run by hand with the browser in the dark scheme, so that axe's `color-contrast` and the text part read the dark page as rendered, and every check passed | `browser/contrastSweep.ts`, `browser/themeContrastSweep.test.ts`, `browser/themeContrastSweepConsole.test.ts` (the console states), `browser/verifyReceiptContrast.test.ts`, `browser/alertFieldContrast.test.ts` (the fields in a failure alert) |
| Console state checks | the rule scan, axe, the control boundary sweep, and the layout checks on each console state, contrast in both schemes | `browser/consoleAccessibility.test.ts`, `browser/consoleStates.ts`, `browser/stepChecks.ts` |
| Console keyboard-only journeys | invite (the working folder and its sample files, the configuration, the SFTP connection and its host-key probe and secrets folder, the coordination server, the Review & create cards, the run, a run of the opened configuration and its terms apply, and the relay check, with the relay check, the signed receipt, and the terms apply states also swept for text contrast in both schemes), quick exchange (with the agreed server's states, swept the same way), accept over SFTP through its run, and a blank matching column on each of them, held to the same checks as the keyboard-only journeys | `browser/keyboardConsoleInviteJourney.test.ts`, `browser/keyboardConsoleDirectJourney.test.ts`, `browser/keyboardConsoleAcceptJourney.test.ts`, `browser/keyboardConsoleBlankColumnJourney.test.ts` |
| Theme contrast | filled controls at rest, hovered, and pressed, icon button glyphs, checkmark, status tokens, dropzone border, and the focus ring's colors on each page background | `browser/themeContrast.test.ts`, `unit/themeContrast.test.ts` |
| Keyboard-only journeys | invite and accept (each over SFTP as well), verify, recurring setup, and a blank matching column, from the keyboard alone; where focus lands; a focus indicator at every Tab stop; the rule scan, axe, the control boundary sweep, and the layout checks at each step, contrast in both schemes | `browser/keyboardInviteJourney.test.ts`, `browser/keyboardAcceptJourney.test.ts`, `browser/keyboardVerifyJourney.test.ts`, `browser/keyboardHostedSftpJourney.test.ts`, `browser/keyboardBlankColumnJourney.test.ts`, `browser/keyboardOnly.ts`, `browser/stepChecks.ts` |
| Focus indicator | the journeys' focus-indicator check against fixtures | `browser/focusIndicator.test.ts` |
| Reflow and text spacing | no content past the viewport edge and no clipped text, at 320 CSS pixels and under the WCAG text-spacing overrides, on every route state, each console state, each journey step, and two dialogs (a confirm and the question about an SFTP server's key) | `browser/reflowChecks.ts`, `browser/reflow.test.ts`, `browser/textSpacing.test.ts`, `browser/consoleAccessibility.test.ts`, `browser/dialogKeyboard.test.ts`, the keyboard journeys |
| Hover and focus content | tooltips opened by hover or by focus dismiss with Escape, and stay open while the pointer moves onto them; the cleaning preview's badges open their detail on focus | `browser/hoverContent.test.ts` |
| Dialogs | a confirm opened from the keyboard holds focus, passes both scans and the layout checks, and closes with Escape back to its trigger | `browser/dialogKeyboard.test.ts` |
| Unexpected-error page | a heading that takes focus and a page title that say what happened; each action and the message's show and hide control from the keyboard; on the built site, the language, title, and viewport setting of the document that replaces the failed one | `browser/defaultCatchBoundary.test.ts`, `integration/unexpectedErrorPage.test.ts` |
| Source checks | page titles, page language, zoom, links that open a new tab, and what the app does not have (media, shortcuts, motion input, dialogs Escape cannot close) | `unit/wcagSourceChecks.test.ts` |

axe runs inside the mounted page, not the whole document, because the test runner owns the document.
The document-level facts axe would check there (title, language, viewport) are read from source by `unit/wcagSourceChecks.test.ts` instead, and for the page shown after an unexpected error from the built site.
Those source checks read every file under `apps/web/src`, the console's cards included, so a criterion they decide holds for both builds.

### The NVDA pass

AI agents ran this pass on 2026-12-28 with NVDA 2026.3.3, Microsoft Edge 159, and Windows 11, on a build of commit d4f30fa1c: the hosted build, and the console from the native Windows install.
It is a record of what NVDA sent to be spoken, taken from its log, so it does not show whether a voice would be cut off or come late.

- **Completed by keyboard and speech:** a live exchange in the web application, both sides; in the console, inviting over a shared folder, accepting over SFTP, and a quick exchange.
- **Not reached:** in the web application, an SFTP exchange past its empty form, a new version applied before a scheduled run, and the page shown after an unexpected error; in the console, that page, a working folder that is missing or cannot be read, and a few refusals.
- **Not covered:** screens changed after that commit, the checkbox for a column that may be blank among them; the command line application; the documentation.
- **What it found:** file buttons without a name, finished steps that did not say so, changes on screen that were not announced, and focus lost after a button, among others.

The agents listened again the same day, with the same versions, to builds that held the fixes: the web application at commit d107667e4, then both applications at 6040d5c66.

- **Heard fixed:** the names of file buttons; the steps in the top bar; a finished run and its number of matches; progress at a few keys instead of all; settings saved, a run started, and a new signing key; focus kept after a button; the field separator changed with the arrow keys; which exchange a button in the list is for; a saved exchange's configuration as a list; the titles of the pages for an unknown address and a missing exchange; in the console, a refused configuration with its button kept, a failure message not read again, and a tuning error at its field.
- **Fixed since and not heard:** a file the page has dropped was still named, a sample file's button gave the file's name and then "No file chosen", and importing a saved exchange said nothing (`browser/spokenPieces.test.ts`, `browser/savedExchangeOpenFocus.test.ts`). A failure was spoken twice, by focus and as an alert; the box that takes the focus is no longer an alert (`browser/failureReportedCause.test.ts`).
- **Left:** a few refusals that take the focus are still alerts too, such as a connection the console could not save, so they may be spoken twice; a wrong tuning value's message is spoken twice; a configuration file the console keeps is listed by the file's own setting names.
- **Not heard again:** the console's screens for accepting over the partner's SFTP server, and a saved SFTP connection.

### The VoiceOver pass

AI agents ran this pass on 2026-12-28 with the VoiceOver of macOS 27.2.1 and Safari 27.2.
The web application was the staging site at commits d4f30fa, d064a78, and 26307c0; the console was the container image built from commit d4f30fa1c.
It is a record of VoiceOver's last phrase, read many times a second, so a phrase that another followed at once can be missing.

- **Completed by keyboard and speech:** in the web application, inviting, accepting, and two runs of a saved recurring exchange; in the console, inviting, accepting over SFTP, and a quick exchange.
- **Heard:** 36 of the 58 states listed above for the web application, and 77 of the 84 for the console.
- **Not reached:** in the web application, an SFTP exchange past its forms and failure alert, so neither the question about the server's key nor its refusal; the strip above every page, in both applications; the page shown after an unexpected error in the web application, and a long message on it in the console; the console without an input folder.
- **Not covered:** the command line application; the documentation.
- **What it found:** 36 findings, none of which stopped a task. The most common was a change on screen that nothing announced.

The agents listened again the same day, with the same versions, to builds that held the fixes: the web application on the staging site at commit f82ce6c, and the console built from commit f4198b7ba.

- **Heard fixed:** the stages and the outcome of a relay check; a partner's terms applied, refused, and not confirmed in the console; the end of a run and its number of matches; a new signing key; a saved connection and its warning; the name of a chosen file; a configuration and a data file that cannot be read, with the reason; a wrong tuning value, on leaving its field; the warning that files are deleted; a recovered exchange; the finished setup steps; which exchange a button in the list is for; and the focus after a page change and after a button that leaves the page, some of them pressed by a click.
- **A blank matching column:** 11 of its 12 states were heard. The checkbox gave the column, what is wrong with it, and what ticking it does. The 12th, an exchange accepted in the web application and stopped on one, was not reached.

The agents checked later fixes on 2026-12-29, with the same versions, on builds of commit 7340871a1.

- **Heard right:** six walks. On arriving at the matching step, its heading, then the problem with a blank matching column, and the warning in a confirm dialog; "Ready to continue." and "Ready to verify.", each after the name of the file that made the step ready; the console's Refresh, with the focus kept; the same refusal of a relay check at each of three presses; and the console's verdict on a record, once.
- **Heard on a test page, not in the application:** the markup for a field in error and for a stopped run. A field spoke its error on entering it only where the element that describes it is not itself an alert. A stopped run was spoken with its reason where the box that takes the focus is a group and not an alert, or, where the focus does not move, where a hidden status line says both. The console's verdict on a record has since become such a group as well. The application uses the markup that was heard; tests in Chromium hold it (`browser/spokenPieces.test.ts`, `browser/failureReportedCause.test.ts`, `browser/managedRunRecordedFailure.test.ts`).
- **Left:** the old value, spoken after a choice in a menu, whose cause is not known; error notices with a title that appear without taking the focus, whose markup had VoiceOver speak the title and not the text below it; empty stops spoken as "menu" after closed sections, which may come from Safari; and notices and a switch whose whole text is read as a name or read twice.

## Criteria added in WCAG 2.1

WCAG 2.1 added 12 Level A and Level AA criteria to those of WCAG 2.0.
They are answered in the tables below with the rest. The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) includes them, and the [Section 508 report](ACCESSIBILITY_REPORT.md) does not:

- 1.3.4 Orientation
- 1.3.5 Identify Input Purpose
- 1.4.10 Reflow
- 1.4.11 Non-text Contrast
- 1.4.12 Text Spacing
- 1.4.13 Content on Hover or Focus
- 2.1.4 Character Key Shortcuts
- 2.5.1 Pointer Gestures
- 2.5.2 Pointer Cancellation
- 2.5.3 Label in Name
- 2.5.4 Motion Actuation
- 4.1.3 Status Messages

## Principle 1: Perceivable

| Criterion | Level | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- | --- |
| 1.1.1 Non-text Content | A | The rule scan's `image-name` and `control-name` rules and axe's `image-alt`, `svg-img-alt`, and `role-img-alt` on every state, the console states included. Decorative icons are `aria-hidden`, the alert icons on the console's folder listing and server file picker among them (`apps/web/src/console/mountListing.tsx`, `apps/web/src/console/ServerFilePicker.tsx`); badges that carry meaning have a text name. A finished step in the top bar (`apps/web/src/exchange/TopBar.tsx`) says "completed" beside its hidden tick (`browser/spokenPieces.test.ts`), which NVDA spoke. The VoiceOver pass met menu arrows spoken as unnamed images; they are hidden (`browser/menuArrows.test.ts`). | Test | Supports | Images and icons that carry meaning have a text name or stand beside text that says the same, such as "completed" for a finished step. Decorative icons are hidden from assistive technology. The arrows of menus, which VoiceOver spoke as images without a name, are hidden as well; tests check this. |
| 1.2.1 Audio-only and Video-only (Prerecorded) | A | The app has no audio or video. `unit/wcagSourceChecks.test.ts` fails if an `audio` or `video` element is added. | Not applicable | Not Applicable | The applications contain no audio or video. |
| 1.2.2 Captions (Prerecorded) | A | No audio or video, as 1.2.1. | Not applicable | Not Applicable | The applications contain no audio or video. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) | A | No audio or video, as 1.2.1. | Not applicable | Not Applicable | The applications contain no audio or video. |
| 1.2.4 Captions (Live) | AA | No live audio or video. | Not applicable | Not Applicable | The applications contain no audio or video. |
| 1.2.5 Audio Description (Prerecorded) | AA | No audio or video, as 1.2.1. | Not applicable | Not Applicable | The applications contain no audio or video. |
| 1.3.1 Info and Relationships | A | The rule scan's `duplicate-id`, `broken-reference`, `heading-skip`, and `list-children` rules; axe's list, definition-list, ARIA parent and child, and table rules; `browser/inputDescriptionA11y.test.ts` for option descriptions. File buttons and their labels: `browser/spokenPieces.test.ts`. A saved exchange's configuration and run history as lists: `browser/savedExchangeSpoken.test.ts`. A kept configuration's headings: `browser/keptConfigurationSettings.test.ts`. Left: bold paragraphs that look like headings (`apps/web/src/recurring/SavedExchanges.tsx`, `apps/web/src/recurring/ManagedRunSurface.tsx`), and the hint under a file button that no attribute ties to it (`apps/web/src/web/VerifyReceiptScreen.tsx`). | Test | Partially Supports | Headings, lists, tables, fields, and file buttons are marked up as what they are, with their labels. Known faults: a few short titles on the recurring exchange pages, such as "Import an exchange.", look like headings and are marked up as plain text, and on the page that verifies a record, the hint for a file button is not tied to the button. |
| 1.3.2 Meaningful Sequence | A | Judgment: the DOM order is the reading order. The layout places columns with CSS grid in source order, and at a narrow width the share bar comes first in both the DOM and the view. The keyboard journeys move through each screen in that order. | Judgment | Supports | The order of the content in the page's code is the order in which it is meant to be read, at wide and narrow window sizes. |
| 1.3.3 Sensory Characteristics | A | Judgment: instructions name a control by its label ("use the Customize list in the This exchange panel"), never by shape, color, position, or sound alone. | Judgment | Supports | Instructions name a control by its label, not only by its shape, color, position, or sound. |
| 1.3.4 Orientation | AA | `unit/wcagSourceChecks.test.ts` fails on an orientation lock in the code or the web app manifest. | New check | Supports | The pages work in portrait and landscape and lock neither. |
| 1.3.5 Identify Input Purpose | AA | Judgment: the "Your name or agency" field takes either a person's name or an organization's, so no single input purpose from the WCAG list applies to it. The web application's SFTP form (`apps/web/src/web/HostedSftpConnectionFields.tsx`) and its "Save your exchange file" screen (`apps/web/src/exchange/SaveExchangeSection.tsx`) ask for a username, the user's own account on that server, and declare `autocomplete="username"` on it, which `browser/keyboardHostedSftpJourney.test.ts` asserts on both. The relay registration secret is a shared credential, not the user's own password. The console's SFTP form asks for the server address (shown read-only on the accept side, where the partner names it), a username, the server's fingerprint, and a credential: a password or a private key, chosen under "How Alcove signs in", given as a file reference or, as a fallback, pasted into the "Paste value" field (`apps/web/src/console/SftpAuthoringForm.tsx`). The Username field is the operator's own account on that server and declares `autocomplete="username"`, which `browser/keyboardConsoleAcceptJourney.test.ts` asserts. The "Paste value" field declares `autocomplete="new-password"` rather than `current-password`: what it takes is the remote server's password or a private key, never a password the browser saved for the console's own address. | Judgment | Supports | Every field that asks for the user's own account name on an SFTP server identifies its purpose to the browser, so the browser can fill it in. The other fields about the user, such as the name or agency, match no purpose on the WCAG list. |
| 1.4.1 Use of Color | A | axe's `link-in-text-block` on every state, which found links in body text marked by color alone; every link is underlined (`apps/web/src/theme.ts`). Status lines and alerts state their meaning in text and icon as well as color. | New check | Supports | Links are underlined, and status messages and alerts state their meaning in words as well as in color. |
| 1.4.2 Audio Control | A | The app plays no audio (`unit/wcagSourceChecks.test.ts`). | Not applicable | Not Applicable | The applications play no sound. |
| 1.4.3 Contrast (Minimum) | AA | The contrast sweep over every state in both schemes, the console states included (`browser/themeContrastSweepConsole.test.ts`), `browser/verifyReceiptContrast.test.ts` for the verify screen's loaded states, the theme contrast tests, and axe's `color-contrast`. `browser/themeContrast.test.ts` reads the filled primary button label and action-icon glyph at rest, hovered, and pressed in both schemes, which found the light hover fill at 4.35:1; it takes a darker hover fill (`apps/web/src/theme.ts`, 7.09:1). On the console, axe's `color-contrast` at the console journeys' steps found the teal "Ready to try" badge of an authored SFTP connection and the muted note on the partner's SFTP server under 4.5:1; the badge takes the green status color the hosted app's badges use, and the note the body text color (`apps/web/src/console/`). The quick exchange's agreed server step is swept in both schemes for two shared folders whose files are not kept, a saved connection a quick exchange refuses, and the shared folder notice (`browser/keyboardConsoleDirectJourney.test.ts`); the red "Needs a change" badge measures 5.12:1 in light and 5.48:1 in dark. The relay check's states, the signed receipt's setup and notices, and the terms apply on a run of the opened configuration are swept in both schemes as well (`browser/keyboardConsoleInviteJourney.test.ts`). The other steps of the console and web application journeys get axe's `color-contrast` in the light scheme and the contrast sweep's text measurement in the dark one (`browser/stepChecks.ts`). The run by hand of 2026-12-28 under [The checks](#the-checks) adds axe's reading of those steps in the dark scheme, with no failure. | New check | Supports | Text meets the 4.5:1 contrast ratio (3:1 for large text) in the light and dark color schemes on the screens and states the project measures. |
| 1.4.4 Resize Text | AA | `browser/reflow.test.ts` at 320 CSS pixels, the width of a 1280-pixel window zoomed to 400%; `unit/wcagSourceChecks.test.ts` holds a viewport setting that leaves zoom on. Measured by hand on 2026-12-28 at 640 CSS pixels, the width at 200%, after the NVDA pass met both cut off: the button of a chosen file's card with a 47-character file name, and the settings of a configuration the console keeps, every section open. Neither lost text. `browser/reflow.test.ts` and `browser/keptConfigurationSettings.test.ts` hold them at a narrow width. | New check | Supports | The browser's zoom is left on, and the pages the reflow check reaches lose no content at a width equal to 400% zoom on a 1280-pixel-wide window. The screens Evaluation Methods Used lists as not reached by the reflow check were not checked. |
| 1.4.5 Images of Text | AA | Judgment: the app shows no images of text. The wordmark is text and the icons are glyphs. | Judgment | Supports | The applications show no images of text. |
| 1.4.10 Reflow | AA | `browser/reflow.test.ts` on every route state and the keyboard journeys at each step (`browser/stepChecks.ts`). They found the step buttons clipping their labels at 320 pixels, the save-as-recurring button running past the edge, and the review table's hidden text widening the page; the labels wrap (`.workFoot`, `.wrapLabel`) and the table's scroll box holds its text (`.tableScroll`, both in `apps/web/src/styles/app.module.css`). A code block with a long line scrolls on its own, and is a tab stop so the keyboard can scroll it. `browser/consoleAccessibility.test.ts` and the console journeys run the same layout checks on each console state. They found the recovered exchange's Stop button clipping its label, the configuration's notices clipping a long setting name, and the coordination server's address widening the transport choice past the edge; the label wraps (`.wrapLabel`), and the notices and the address break mid-word (`.wrapLongText`, in `apps/web/src/styles/app.module.css`). The console's other long button labels wrap (`.wrapLabel`, in `apps/web/src/console/` and in the screens it shares from `apps/web/src/exchange/`), the partner's server notice and the credential warning wrap long words (`.wrapLongText`), the server file picker's listing scrolls in `.tableScroll`, and the folder listing's command block is a tab stop. At 320 pixels the console journeys also found the fingerprint the server presented, a run warning that names a fingerprint, a partner's changed column name, the credential file chosen from the secrets folder, the relay check's hosts and buttons, and the file-handling card's notices widening or clipping their cards. Each breaks mid-word (`.wrapLongText`) and the relay check's buttons wrap (`.wrapLabel`); the run warning and the terms change are shared with the hosted site (`apps/web/src/exchange/RunSurface.tsx`, `apps/web/src/components/TermsChangeDelta.tsx`). They found the control that applies a partner's changed terms widening the failure alert, and the copy button beside the picked signing identity's command squeezed until its label clipped. That control wraps (`.wrapLabel`, `apps/web/src/console/TermsChangeRecovery.tsx`). A command row keeps its copy button at full width and its block shrinks and scrolls (`.handoffCodeRow`, shared with the hosted site). The checks skip what is inside an element that scrolls on its own. On the states above, those with content wider than themselves at 320 pixels are the data tables, the command blocks, and the one-line preview of an invitation's link or code (`.copyPreview`). The checks set the window's width and do not use the browser's zoom, and a dialog is measured only where `browser/dialogKeyboard.test.ts` and `browser/keyboardHostedSftpJourney.test.ts` open one. Screenshots of the NVDA pass at 390 pixels showed two texts cut off. The measurement 1.4.4 describes, repeated at 390 and 320 pixels, found neither cut off in this version. | New check | Supports | On the screens the automated checks reach, at a width of 320 CSS pixels, the pages need no sideways scrolling, apart from data tables, blocks of commands, and the box that shows an invitation's link or code, which scroll on their own. Some screens were not measured, such as the optional matching and data cleaning screens and a saved recurring exchange while it runs; Evaluation Methods Used lists them. |
| 1.4.11 Non-text Contrast | AA | `sweepControlBoundaries` (`browser/contrastSweep.ts`) measures the resting boundary of each enabled text field, text area, select, checkbox, radio, and switch track against 3:1, on every route state in both schemes, on each console state, and at each keyboard journey step (`browser/stepChecks.ts`); a control whose background it cannot resolve fails. It found unchecked checkboxes at 1.3:1 (light) and 1.5:1 (dark), and unchecked radios at 1.49:1 (light) and 1.67:1 (dark); both take `--app-field-border` (`apps/web/src/styles/app.module.css`), held in both schemes by `browser/themeContrast.test.ts`. The journey steps are swept in both schemes. A dark-scheme run of the journeys found one boundary under 3:1: the password field in the failure alert of an SFTP run in the browser (`apps/web/src/web/useRunSecretRetry.tsx`), at 2.90:1 on the alert's dark tint. The dark `--app-field-border` was made lighter for every field, and `browser/alertFieldContrast.test.ts` measures that field and the one that asks for a TURN key's API token again, in the alert in both schemes. `unit/themeContrast.test.ts` holds the border to 3:1 on every status tint. The theme contrast tests cover the checkmark, the dropzone border, the glyphs of the icon button variants the apps use, and the colors of the focus ring and focused input border. They measure samples, against the page and field backgrounds; whether each control shows a focus indicator is 2.4.7. No check measures other graphics, such as the step indicators, the progress bar, and the icons of alerts and menus. | New check | Supports | On the screens measured, the borders of fields, checkboxes, radio buttons, and switches meet the 3:1 contrast ratio in the light and dark color schemes. The colors of the focus indicator and of icon buttons were measured on samples, where they meet the ratio, and not on each screen. Other graphics, such as the step indicators and the progress bar, and the screens Evaluation Methods Used lists were not measured. |
| 1.4.12 Text Spacing | AA | `browser/textSpacing.test.ts` applies the WCAG spacing overrides to every route state, and `browser/consoleAccessibility.test.ts` and the keyboard journeys to each console state and step (`browser/stepChecks.ts`); axe's `avoid-inline-spacing`. On the console they found the start command in the notice that the console has no folder widening and clipping its notice; the notice shrinks to its card and the command scrolls in its own block (`.wrapLongText`, `apps/web/src/console/mountListing.tsx`). They also found the shared folder notice and the signed receipt's command lines widening and clipping their notices, and the bytes that answered the host-key probe clipped in their field. The notices shrink to their cards (`.wrapLongText`, on the receipt card's two other notices that hold command lines as well), and the field scrolls once the spacing outgrows the height it measured (`.peerBytes`). A refused terms apply's command lines widened the failure alert past the page; the failure alert's body shrinks to its card (`.wrapLongText`, `apps/web/src/exchange/RunSurface.tsx`, shared with the hosted site). A button in its loading state is not measured for a clipped label (`browser/reflowChecks.ts`): it hides the label on purpose and shows a spinner instead, and the same button is measured while idle. The spacing is measured in a window 1280 pixels wide, not at 320, and the checks skip what is inside an element that scrolls on its own. | New check | Supports | On the screens measured, content stays readable and unclipped with the line, paragraph, letter, and word spacing the criterion sets. This was measured in a window 1280 pixels wide. Content inside areas that scroll on their own, such as data tables, and the screens Evaluation Methods Used lists were not measured. |
| 1.4.13 Content on Hover or Focus | AA | `browser/hoverContent.test.ts`: a tooltip opened by hover or by focus closes on Escape, and stays open while the pointer moves from its trigger onto it, from the theme default (`apps/web/src/theme.ts`); the same move closes a tooltip without that setting. The cleaning preview's badges open their detail on keyboard focus (`apps/web/src/components/StandardizationPreview.tsx`). The other tests use a sample tooltip with the theme's defaults. The explanations beside the headings of the This exchange panel (`apps/web/src/exchange/Ledger.tsx`) take the same defaults and are not tested themselves. | New check | Supports | Tooltips open on hover and on keyboard focus, close with Escape, and stay open while the pointer moves onto them. This was tested on a sample tooltip with the applications' settings and, for keyboard focus, on the data cleaning preview. The other tooltips use the same settings and were not tested one by one. |

## Principle 2: Operable

| Criterion | Level | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- | --- |
| 2.1.1 Keyboard | A | The keyboard-only journeys complete invite and accept, each over SFTP as well (`browser/keyboardHostedSftpJourney.test.ts`), verify, and recurring setup without the pointer, and the console journeys the console's invite (with the host-key probe, the secrets folder, the relay check through each state, the signing identity picked from the secrets folder, and the terms apply on a run of the opened configuration), quick exchange, and accept over SFTP through its run; axe's `scrollable-region-focusable`, which found a code block only the pointer could scroll. The cleaning preview's badges, whose detail only a tooltip shows, are Tab stops that open it (`browser/hoverContent.test.ts`). | Test | Supports | Creating and accepting an invitation, directly between browsers and over SFTP, verifying a record, saving a recurring exchange, and the console's exchanges were each completed in tests with the keyboard alone. The screens no keyboard test reaches are described under Evaluation Methods Used. |
| 2.1.2 No Keyboard Trap | A | `browser/dialogKeyboard.test.ts`: Escape leaves a confirm dialog and focus returns to its trigger. `unit/wcagSourceChecks.test.ts` fails on a dialog that turns Escape off. The journeys tab past every stop on each screen. | New check | Supports | Focus can leave every control with the keyboard. Escape closes a dialog and returns focus to the control that opened it. |
| 2.1.4 Character Key Shortcuts | A | The app defines no keyboard shortcuts (`unit/wcagSourceChecks.test.ts`). | Not applicable | Not Applicable | The applications define no keyboard shortcuts. |
| 2.2.1 Timing Adjustable | A | Judgment: the inviter chooses how long an invitation lasts, up to a year, before it is sent. The wait for the partner is bounded at 10 minutes on a live exchange between two parties, and a failed run offers Try again without losing the setup (`browser/keyboardInviteJourney.test.ts`). | Judgment | Supports | The user sets how long an invitation can be accepted, up to one year. During a live exchange the page states the time until which it waits for the partner. That wait cannot be changed on the page, because both parties must be present at the same time, and a run that ends without the partner can be started again without losing the setup. |
| 2.2.2 Pause, Stop, Hide | A | Judgment: the only motion is a run's spinner and progress stripes, shown only while the run is live, which is the content the user waits on. Both stop when the run ends and under the reduced-motion setting (`apps/web/src/styles/app.module.css`). | Judgment | Supports | The only moving content is the spinner and progress bar of a run in progress. They stop when the run ends, and do not move when the operating system is set to reduce motion. |
| 2.3.1 Three Flashes or Below Threshold | A | Judgment: nothing flashes. The spinner turns once every 0.9 seconds with no change in brightness. | Judgment | Supports | Nothing in the applications flashes. |
| 2.4.1 Bypass Blocks | A | The rule scan's `page-main` rule holds one main landmark per page; the exchange screens' top bar is a named navigation landmark. | New check | Supports | Each page marks its main content and its navigation as landmarks and has headings, so assistive technology can go straight to the content. |
| 2.4.2 Page Titled | A | `unit/wcagSourceChecks.test.ts` requires a title on every route; it found the recurring exchange page without one. `integration/unexpectedErrorPage.test.ts` does the same for the page shown after an unexpected error, and found it without one. `browser/notFound.test.ts` holds the title of the page for an unknown address (`apps/web/src/components/NotFound.tsx`), which NVDA spoke. | New check | Supports | Every page has a title that describes it. |
| 2.4.3 Focus Order | A | The rule scan's `positive-tabindex` rule; the journeys assert where focus lands at each step; `browser/useOpenCloseFocus.test.ts`; `browser/dialogKeyboard.test.ts`. The question about an SFTP server's key opens by itself during a run: a yes returns focus to the run's heading, and a no or Escape puts it on the failure (`browser/keyboardHostedSftpJourney.test.ts`). A confirm dialog opens on the text it asks about (`apps/web/src/components/QuestionDialog.tsx`). The NVDA pass found focus lost where a button is disabled while it works. Such buttons keep it (`browser/busyButton.test.ts`, `browser/workingButtons.test.ts`, `browser/savedExchangeSpoken.test.ts`, `browser/verify.test.ts`, `browser/consoleVerifyScreen.test.ts`), the one that reads an SFTP server's key among them (`browser/consoleSftpAuthoring.test.ts`), and NVDA followed the focus on some. The console's Refresh keeps the focus and the list (`browser/consoleSpokenAnswers.test.ts`), which VoiceOver followed. Focus after a click in Safari: `browser/focusClickedButton.test.ts`, run in Chromium. | Test | Supports | The keyboard moves through controls in reading order. Focus goes to the new heading when a step changes, into and back out of dialogs, and stays on a button while it works. |
| 2.4.4 Link Purpose (In Context) | A | The rule scan's `control-name` rule and axe's `link-name`. A link that opens a new tab ends its name with "(opens in a new tab)" (`apps/web/src/components/NewTabLink.tsx`); `unit/wcagSourceChecks.test.ts` fails on one that does not. | New check | Supports | Each link's purpose is clear from its text or the sentence it is in. A link that opens a new tab says so in its name. |
| 2.4.5 Multiple Ways | AA | Each page outside an exchange's steps has more than one way in. The start page links to the verify and recurring exchange pages (`browser/accessibilityRuleScan.test.ts`). A finished run's record note (`apps/web/src/exchange/RunSurface.tsx`) and a recurring exchange's run accounting (`apps/web/src/recurring/ManagedExchangeDetail.tsx`) also link to the verify page. The confirmation after saving an exchange links to the recurring exchanges (`apps/web/src/web/ManageExchangeOffer.tsx`). The console has no recurring exchange pages; its start page links to the verify page and quick exchange (`apps/web/src/exchange/Lobby.tsx`), which `browser/consoleAccessibility.test.ts` asserts. Every other page is a step of an exchange, which the criterion excepts. | New check | Supports | Each page outside the steps of an exchange can be reached in more than one way. The other pages are steps in a process, which the criterion excepts. |
| 2.4.6 Headings and Labels | AA | The rule scan's `page-h1`, `heading-skip`, and `control-name` rules. That each heading and label describes its topic is a judgment the review of each screen makes. The NVDA pass bears on names, not on the visible labels this criterion is about. | Test | Supports | Each page has one main heading, and headings and visible labels say what they are for. |
| 2.4.7 Focus Visible | AA | Every element a Tab press focuses in the journeys, the control a journey then activates included, must look different focused from how it looked before the press (`browser/keyboardOnly.ts`, held against fixtures by `browser/focusIndicator.test.ts`). The console's SFTP form journey found that a field showing an error drew no focus indicator, since Mantine keeps the error border on focus; such a field takes the focus ring (`apps/web/src/styles/app.module.css`). | New check | Supports | Every control the tests reached with the keyboard shows a visible focus indicator. |
| 2.5.1 Pointer Gestures | A | Judgment: no control needs a path or multipoint gesture. The file drop target also opens a file chooser, which the journeys reach by Tab. | Judgment | Supports | No control needs a multi-finger or path-based gesture. A file can be chosen with a button as well as dragged. |
| 2.5.2 Pointer Cancellation | A | Judgment: controls act on click, when the pointer is released. The one down-event handler, on the number field's step buttons, only keeps focus in the field (`apps/web/src/components/NamedStepNumberInput.tsx`). | Judgment | Supports | Controls act when the pointer is released, so a press can be cancelled by moving off the control. |
| 2.5.3 Label in Name | A | axe's `label-content-name-mismatch`, enabled in `browser/axeScan.ts`. On the console it found the secrets folder's "Use this file" buttons named "Use" and the file's name; their label is "Use" (`apps/web/src/console/SecretsFilePicker.tsx`). It does not compare a file button's name, which is its label, with the text in the box that opens it (`apps/web/src/components/FileDropzone.tsx`). | New check | Partially Supports | The name a control gives to assistive technology contains the text shown on it, except the file buttons of the web application and of the page that verifies a record. Their name is their label, such as "Your data file", and does not contain the words in the box, such as "select to browse". |
| 2.5.4 Motion Actuation | A | No device motion or orientation input (`unit/wcagSourceChecks.test.ts`). | Not applicable | Not Applicable | The applications do not respond to moving the device. |

## Principle 3: Understandable

| Criterion | Level | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- | --- |
| 3.1.1 Language of Page | A | `unit/wcagSourceChecks.test.ts`: each document declares `lang="en"`. `integration/unexpectedErrorPage.test.ts` checks the page shown after an unexpected error, and found it without one when the error came after the first page had loaded. | New check | Supports | Every page states that its language is English. |
| 3.1.2 Language of Parts | AA | Judgment: the interface is English throughout. Text a partner supplies, such as an agency name or column label, is shown as data in whatever language the partner wrote it, which the app cannot know. | Judgment | Supports | The interface is in English throughout. Text a partner supplies, such as an agency or column name, is shown as the partner wrote it, and its language is not known to the application. |
| 3.2.1 On Focus | A | Judgment: focus never navigates or submits. The journeys tab across every stop of each screen, and would leave the screen if one did. | Judgment | Supports | Moving focus to a control never changes the page or submits anything. |
| 3.2.2 On Input | A | Judgment: choosing a file or an option updates the current step in place. A step changes only when the user presses its Continue button. The NVDA pass found that changing the field separator could move the focus to a failure; the focus stays on the separator (`browser/exchange.test.ts`), which NVDA followed. | Judgment | Supports | Choosing a file or an option updates the current step, and the step changes only when the user presses a button. |
| 3.2.3 Consistent Navigation | AA | Judgment, from reading every screen of both builds: every page draws the site footer from one component (`apps/web/src/components/SiteFooter.tsx`, through `apps/web/src/components/AppPage.tsx`), with the same links in the same order; on the console its Instructions link opens the console's own guide. Creating an invitation, resuming one, accepting one, and the console's quick exchange draw their top bar from one component (`apps/web/src/exchange/TopBar.tsx`): the wordmark, the steps, the connection note once the channel is fixed, and Help. At 600 pixels or narrower the wordmark is text and not a link, the steps are one line, and Help is below the bar (`apps/web/src/exchange/WorkShell.tsx`). The accept page has no top bar until it has read the invitation, and the verify page, the home and start pages, and the recurring exchange pages have none. | Judgment | Supports | The footer has the same links in the same order on every page. On the screens that create, resume, or accept an invitation, and in the console's quick exchange, the top bar shows the product name, the steps, how the exchange connects once that is set, and Help, in that order; in a narrow window, Help moves below the bar. The other pages have no top bar, among them the recurring exchange pages, the page that verifies a record, and the page for an invitation that cannot be read. |
| 3.2.4 Consistent Identification | AA | Judgment: a function shared across screens comes from one component with one name, such as the copy button (`apps/web/src/components/CopyableCode.tsx`) and the confirm button (`apps/web/src/components/ConfirmedActionButton.tsx`). | Judgment | Supports | Controls that do the same thing, such as copying a command, have the same name and look across screens. |
| 3.3.1 Error Identification | A | `browser/alertRole.test.ts` (an error is announced as an alert, unless it takes the focus); `browser/failureReportedCause.test.ts` and `browser/cleaningErrorBoundary.test.ts` (a failure is stated in text and takes focus). On the console, `browser/keyboardConsoleInviteJourney.test.ts` reaches the SFTP form's field error, a refused save, a fingerprint the console could not read, a refused coordination server address, a refused configuration, the sample files the console could not write, a failed run, a run stopped on changed terms, a refused terms apply, and a relay check whose files cannot be read or rule it out; `browser/keyboardConsoleDirectJourney.test.ts` the file-handling settings that cannot be used together; `browser/keyboardConsoleAcceptJourney.test.ts` the accepting side's field errors, refused save, and failed run; and the console states the folder and listing errors, each under the step checks. The VoiceOver pass found errors that were shown and not spoken. Tests hold the fixes: `browser/consoleSettingsSpoken.test.ts`, `browser/consoleSpokenAnswers.test.ts`, `browser/consoleSftpAuthoring.test.ts`, `browser/connectionTuningCard.test.ts`, and `browser/accept.test.ts`. A file refused on the page that verifies a record is spoken once the file dialog has closed (`browser/verify.test.ts`), and a blank matching column on both sides' matching step (`browser/keyboardBlankColumnJourney.test.ts`). Any other file a drop zone refuses is spoken the same way (`browser/spokenPieces.test.ts`). VoiceOver said "invalid data" without the error on fields described by an alert, such as those of the SFTP forms. The alert is now the element around the description, for every field (`apps/web/src/components/FieldError.ts`, `browser/spokenPieces.test.ts`), which VoiceOver spoke on a test page. | Test | Supports | An error is described in text, beside the field it is about or in a message, and a wrong field is marked as wrong and tied to its error. NVDA spoke all the errors of the console's SFTP form. VoiceOver left out the error on entering some fields; their markup was changed to one it spoke on a test page, and tests check that the fields have it. |
| 3.3.2 Labels or Instructions | A | The rule scan's `control-name` rule; axe's `label`, `select-name`, and `form-field-multiple-labels`; `browser/inputDescriptionA11y.test.ts`. | Test | Supports | Every field has a visible label, and fields that need more explanation have a description. |
| 3.3.3 Error Suggestion | AA | Judgment: a failure message states what happened and what to do, by the convention in `CONTRIBUTING.md` (Failure messages) and [the failure-cause catalog](notes/failure-cause-catalog.md). The NVDA pass found two exceptions, both fixed: the button that opens a refused configuration again stays (`apps/web/src/console/mountedConfiguration.ts`), which NVDA spoke, and the message for a file that can no longer be read says to choose it again (`unit/exchange/fileReadFailure.test.ts`). | Judgment | Supports | Error messages say what happened and what to do about it. |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | Judgment: an exchange sends data to a partner only after a review step and, on the accepting side, an explicit consent (`browser/keyboardAcceptJourney.test.ts`, and on the console `browser/keyboardConsoleAcceptJourney.test.ts`); a console quick exchange runs only after its confirm step (`browser/keyboardConsoleDirectJourney.test.ts`). Removing a saved exchange asks first (`browser/dialogKeyboard.test.ts`). | Judgment | Supports | Data goes to a partner only after a review step, and an accepting party must also give consent. Removing a saved exchange asks for confirmation first. |

## Principle 4: Robust

| Criterion | Level | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- | --- |
| 4.1.1 Parsing | A | The rule scan's `duplicate-id` rule; React writes the DOM, so no markup is hand-parsed. The errata W3C published for WCAG 2.0 in September 2023, and WCAG 2.1 itself, treat the criterion as satisfied for any content in HTML or XML. | Test | Supports | This criterion is always met for pages written in HTML: the September 2023 errata to WCAG 2.0 say so for WCAG 2.0 and the Section 508 standards. Alcove's pages also have no duplicate ids. |
| 4.1.2 Name, Role, Value | A | The rule scan's `control-name`, `nested-interactive`, and `hidden-focusable` rules; axe's ARIA, `button-name`, and field-name rules. `browser/dialogKeyboard.test.ts` found the dialogs' close button unnamed; it is named Close (`apps/web/src/theme.ts`). The screen-reader passes found what these rules do not. Tests hold the names of file buttons and the steps that are buttons only where they can be chosen (`browser/spokenPieces.test.ts`), and NVDA spoke both. They also hold that the input of a sample or dropped file has a file of that name, so that the browser does not add "No file chosen", and `browser/dialogKeyboard.test.ts` that a confirm dialog opens on its warning, which VoiceOver spoke. Left: what the [VoiceOver pass](#the-voiceover-pass) lists. | Test | Partially Supports | NVDA and VoiceOver spoke a name, a role, and a state for fields, lists, checkboxes, radio buttons, and dialogs. Known faults: VoiceOver read the whole text of some notices as their name, stopped at empty items it called "menu" after closed sections, and said the old value after a choice in a menu. |
| 4.1.3 Status Messages | AA | `browser/alertRole.test.ts` (a status is polite, an error is an alert); `browser/psiProgressLine.test.ts` (the run's progress line). On the console, the sample files' messages on the file step and the start page's refusal are polite regions (`apps/web/src/console/ConsoleSampleData.tsx`, `apps/web/src/console/ConsoleLobby.tsx`), both reached by `browser/keyboardConsoleInviteJourney.test.ts`. That journey also reaches the polite regions for a running relay check, its outcome, and a terms apply's result (`apps/web/src/console/RelayCheckPanel.tsx`, `apps/web/src/console/TermsChangeRecovery.tsx`). The screen-reader passes found messages that were not spoken. Tests hold the fixes (`browser/savedExchangeSpoken.test.ts`, `browser/signingIdentities.test.ts`, `browser/consoleSettingsSpoken.test.ts`, `browser/consoleSpokenAnswers.test.ts`, `browser/savedExchangeOpenFocus.test.ts`, `browser/relayCheckPanel.test.ts`, `browser/verify.test.ts`). The line beside a step's button that says the step is ready is spoken after the name of the file that made it so (`apps/web/src/components/SpokenReadyLine.tsx`, `browser/spokenPieces.test.ts`), which VoiceOver spoke. A stopped run is spoken by the box that takes the focus (`apps/web/src/components/FocusedAlert.tsx`, `browser/failureReportedCause.test.ts`), or on a recurring exchange's page by a status region (`browser/managedRunRecordedFailure.test.ts`). | Test | Partially Supports | Progress, a finished run and its number of matches, failures, saved settings, a new signing key, and copying are announced without moving focus or by moving it to the message, and NVDA spoke them. VoiceOver spoke most of those it had missed, after they were fixed. A stopped run uses markup whose title and reason VoiceOver spoke on a test page. Known fault: of some other error notices, those that appear without taking the focus, VoiceOver speaks the title and not the reason, which is in the text below it. |

## The command line application

This table answers the 38 Level A and Level AA criteria of WCAG 2.0 for the command line application.
A criterion written about web pages is read as being about the application and the text it prints.
The reports do not copy this table; row 501.1 of the [Section 508 report](ACCESSIBILITY_REPORT.md) sums it up.
"Run" means the built command line was run on 2026-12-26 in a terminal 80 characters wide.
Some runs were repeated at 40 characters, the room left when that terminal's text is doubled in size.

| Criterion | Level | Evidence | Kind | Answer |
| --- | --- | --- | --- | --- |
| 1.1.1, 1.2.1 to 1.2.5, 1.4.2, 1.4.5 | A, AA | It prints text only: no pictures, audio, or video. | Not applicable | Not Applicable |
| 1.3.1 Info and Relationships | A | Run: headings and labels end in a colon, list items start with a dash, and `alcove doctor` starts each check with OK, WARN, FAIL, or SKIP. The invitation outline shows its levels by indenting, and labels such as "elements:" and "transform:" name them in words. | Judgment | Supports |
| 1.3.2 Meaningful Sequence | A | Run: read line by line, help gives each option's name and then its description. The run at 40 characters found long names broken up among the descriptions; below 80 characters each entry is one line that the terminal wraps, which `apps/cli/test/unit/cliParser.test.ts` holds. | New check | Supports |
| 1.3.3 Sensory Characteristics | A | Messages name an option, file, or setting. "Above" means earlier in the text. | Judgment | Supports |
| 1.4.1 Use of Color | A | It prints no color (`apps/cli/test/unit/terminalText.test.ts`). | Test | Supports |
| 1.4.3 Contrast (Minimum) | AA | It sets no color (the same test), so the text has the colors and contrast of the user's terminal. | Test | Supports |
| 1.4.4 Resize Text | AA | The terminal sets the text size. The run at 40 characters found the live line of a long run cut off before its time left; such a line loses its first words instead (`apps/cli/test/unit/psiProgressDisplay.test.ts`), and the log line above it states the key number. Other lines wrap, help as in 1.3.2. | New check | Supports |
| 2.1.1 Keyboard | A | Everything is typed, and nothing depends on the timing of keys. | Judgment | Supports |
| 2.1.2 No Keyboard Trap | A | Run: Ctrl-C and Ctrl-D each left a yes or no question with nothing changed, and Ctrl-C ended a waiting run. At the one question that hides what is typed, Ctrl-C ends the command (`apps/cli/src/util/prompt.ts`). | Judgment | Supports |
| 2.2.1 Timing Adjustable | A | The inviter sets how long an invitation lasts (`--expires-in`, up to a year), and `--peer-timeout` and `--inactivity-timeout` set the waits for a partner, up to about 24 days. No question has a time limit of its own. One limit the user cannot extend runs while a run asks about a partner's columns or changed terms, and the question does not state it: the partner's run waits an hour, unless that party set another limit. No exception fits: it is under 20 hours by default, and a longer wait would not change what the exchange does, so the limit is not essential to it or required by a real-time event. A user who knows what the partner will send can settle both questions before the run ([CLI.md](CLI.md#when-your-partners-terms-change)). | Judgment | Partially Supports |
| 2.2.2 Pause, Stop, Hide | A | A long run redraws one line each second. `--log-file` or `TERM=dumb`, given as the run starts, turns it off ([CLI.md](CLI.md#progress-while-a-long-run-works)), which `apps/cli/test/unit/psiProgressDisplay.test.ts` holds. Run with each: nothing was redrawn. | Test | Supports |
| 2.3.1 Three Flashes or Below Threshold | A | Nothing flashes. The redrawn line changes once a second. | Judgment | Supports |
| 2.4.1 Bypass Blocks; 3.2.3 Consistent Navigation | A, AA | It has no menu, banner, or other navigation repeated from one command to the next. | Not applicable | Not Applicable |
| 2.4.2 Page Titled | A | Each command has a name that says what it does, and its help starts with that name. | Judgment | Supports |
| 2.4.3 Focus Order | A | Run: questions come one at a time, each after the text it is about. | Judgment | Supports |
| 2.4.4 Link Purpose (In Context) | A | A web address is printed as text, in a sentence that says what is there. At 80 characters, help breaks some long addresses across two lines. | Judgment | Supports |
| 2.4.5 Multiple Ways | AA | A command can be found in `alcove --help` or by task in [CLI.md](CLI.md#find-your-task). | Judgment | Supports |
| 2.4.6 Headings and Labels | AA | Run: the headings of help and of the invitation outline say what is under them. | Judgment | Supports |
| 2.4.7 Focus Visible | AA | An answer is typed at the terminal's own cursor, which nothing hides (`apps/cli/test/unit/terminalText.test.ts`). | Test | Supports |
| 3.1.1 Language of Page | A | The text is English throughout, but nothing it prints states the language to assistive technology. | Judgment | Does Not Support |
| 3.1.2 Language of Parts | AA | As for the web application: only text a partner supplies can be in another language, and it is shown as data. | Judgment | Supports |
| 3.2.1 On Focus; 3.2.2 On Input | A | A question does nothing until the user presses Enter, or leaves it (`apps/cli/src/util/prompt.ts`). | Judgment | Supports |
| 3.2.4 Consistent Identification | AA | Options that commands share have one name, most declared once in `apps/cli/src/optionDefinitions.ts`. | Judgment | Supports |
| 3.3.1 Error Identification | A | Run with an unknown option and command, refused values, a setting not filled in, and an unreadable record: each message names what was wrong, in text. | Judgment | Supports |
| 3.3.2 Labels or Instructions | A | Run: a question says what to type, and a yes or no question ends in `[y/N]`. Help shows the form of a value, such as `45s` or `2h`. | Judgment | Supports |
| 3.3.3 Error Suggestion | AA | Run: a refused value's message gives the values or the form it takes, and a mistyped command's names the nearest one. The convention is in `CONTRIBUTING.md` (Failure messages). | Judgment | Supports |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | Run: `alcove accept` shows the terms and asks before it writes, and `alcove init` asks before it overwrites. Where `alcove accept` runs the exchange itself, its question covers that run too. The other commands that send do not ask first: a quick exchange and `alcove exchange` list the columns they will send and go on, and an online `alcove invite` prints the invitation and goes on once the partner accepts. A configuration written by `alcove init` or an offline `alcove invite` can be reviewed before `alcove exchange` is run. | Judgment | Partially Supports |
| 4.1.1 Parsing | A | It prints no markup. | Not applicable | Not Applicable |
| 4.1.2 Name, Role, Value | A | It draws no interface object, as under [Chapter 5](#chapter-5-software). | Not applicable | Not Applicable |

## Revised Section 508 Standards

The WCAG criteria above answer the parts of the Revised Section 508 Standards (36 CFR Part 1194) that incorporate WCAG.
These tables answer the standards' own provisions, for the web application, the console, the command line application, and the documentation.
In this section a path starting `apps/`, `docs/`, or `site/` is relative to the repository.

### Chapter 3: Functional Performance Criteria (FPC)

Notes: Each row answers for the web application, the console, and the command line application together.

| Criterion | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- |
| 302.1 Without Vision | Names, roles, and status messages are checked in the DOM (1.1.1, 4.1.2, 4.1.3) and the main tasks run by keyboard (2.1.1, with the screens no keyboard test reaches under [Evaluation Methods Used](#evaluation-methods-used)). Exchanges in both applications were also completed in the [NVDA pass](#the-nvda-pass) and the [VoiceOver pass](#the-voiceover-pass). The command line has not been tried with a screen reader. The command line writes text to a terminal. Its one redrawn line is off with `--log-file` or `TERM=dumb` (`apps/cli/src/psiProgressDisplay.ts`, [CLI.md](CLI.md#progress-while-a-long-run-works)). | Judgment | Partially Supports | The main tasks of the web application and the console were completed in tests with the keyboard alone. AI agents also completed exchanges in both with the screen readers NVDA and VoiceOver, except over SFTP in the web application. The main faults they found are fixed, and the remarks in Tables 1 and 2 name those that are left. Many of the fixes were heard with the same screen reader; the others were checked by tests only. The command line application reads and writes plain text; its one line that redraws itself during a long run can be turned off. It has not been tried with a screen reader, and nobody who uses one has tested any of the three. |
| 302.2 With Limited Vision | 1.4.3, 1.4.4, 1.4.10, 1.4.11, and 1.4.12 above, with the limits each states. No test runs under a high contrast mode or a screen magnifier. | Judgment | Partially Supports | On the screens measured, text and controls meet the minimum contrast ratios, and pages work at a width equal to 400% zoom and with wider text spacing. Evaluation Methods Used lists the screens that were not measured. The pages follow the operating system's light or dark setting. The command line application's text takes the terminal's size and colors. Screen magnifiers and high contrast modes have not been tried. |
| 302.3 Without Perception of Color | 1.4.1 above. The command line writes no color (`apps/cli/test/unit/terminalText.test.ts`), and `alcove doctor` labels each check OK, WARN, FAIL, or SKIP (`apps/cli/src/doctor/verdict.ts`). | New check | Supports | No information is given by color alone. The command line application prints no color. |
| 302.4 Without Hearing | No audio or video (1.2.1, 1.4.2 above). The command line does not ring the terminal bell (`apps/cli/test/unit/terminalText.test.ts`). | Not applicable | Not Applicable | Alcove has no audible mode of operation. Everything it reports is text. |
| 302.5 With Limited Hearing | As 302.4. | Not applicable | Not Applicable | Alcove has no audible mode of operation. |
| 302.6 Without Speech | No part of Alcove takes speech as input. | Not applicable | Not Applicable | Alcove does not use speech for input, control, or operation. |
| 302.7 With Limited Manipulation | 2.1.1, 2.1.4, 2.5.1, and 2.5.2 above. A command's options can be kept in `alcove.yaml` ([EXCHANGE_REFERENCE.md](EXCHANGE_REFERENCE.md)). | Judgment | Supports | The main tasks of the web application and the console were completed in tests with the keyboard alone, and the command line application is used by keyboard. No control needs a gesture, a drag, or keys of Alcove's own held down together. A command's settings can be saved in a file so that later commands are short. Speech input and switch devices have not been tried. |
| 302.8 With Limited Reach and Strength | Software only; it is operated through the user's own keyboard, pointer, or touch screen. | Judgment | Supports | Alcove needs no more reach or strength than the user's own keyboard, pointer, or touch screen does. |
| 302.9 With Limited Language, Cognitive, and Learning Abilities | The numbered steps (`apps/web/src/exchange/TopBar.tsx`), the review step and confirms (3.3.4), messages written to state what to do (3.3.3), and the step-by-step guides (`site/guides/`). No usability test with these users. | Judgment | Partially Supports | An exchange is split into numbered steps with a review before anything is sent, sample data to practice with, messages that say what to do next, and step-by-step guides. The subject has technical terms, and nobody with these disabilities has tested the applications. |

### Chapter 4: Hardware

Notes: Alcove includes no hardware, so one row answers the whole chapter.

| Criterion | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- |
| Chapter 4 Hardware | The project ships software and container images only ([RELEASES.md](RELEASES.md)). | Not applicable | Not Applicable | Alcove is software and includes no hardware. |

### Chapter 5: Software

Notes: Section 501.1 excepts a web application from 502 and 503 on two conditions: neither it nor any of its components has access to platform accessibility services, and it conforms to the Level A and Level AA success criteria and the conformance requirements of WCAG 2.0.
The web application and the console meet the first: they are pages a browser displays, with no plug-in or other component that reaches those services.
They do not meet the second: 1.3.1 and 4.1.2 are Partially Supports in Tables 1 and 2.
So the exception does not apply to them, and the rows of 502 and 503 below answer for them.
It does not cover the command line application either, which every row below answers for.
This is what the project holds for each of WCAG 2.0's five conformance requirements:
- **Conformance level**: not met, because of the two criteria above.
- **Full pages**: the automated checks ran on whole screens, with no part left out, and the title, language, and zoom setting of the pages were checked in the code.
- **Complete processes**: browser tests followed creating and accepting an invitation directly between browsers, verifying a record, and the console's exchanges from the first step to the result, and checked the screens on the way. Over SFTP in the web application they stop before the result. They did not follow running a saved recurring exchange or resuming an open invitation, or open the other screens Evaluation Methods Used lists as not reached.
- **Only accessibility-supported ways of using technologies**: the pages are built from HTML and ARIA, and their names, roles, and states were checked in one browser, Chromium. NVDA could use them in Microsoft Edge, and VoiceOver in Safari, with the exceptions the remarks name. No other screen reader was tried.
- **Non-interference**: the four criteria that apply to all content on a page are answered in Table 1: 1.4.2 is Not Applicable, since nothing plays sound, and 2.1.2, 2.2.2, and 2.3.1 are Supports.

The rows of 502.3 answer for the web application and the console: the browser gives their HTML and ARIA to assistive technology, and what NVDA got from it in Microsoft Edge is the main evidence, with what VoiceOver got in Safari where a row says so.
They are not applicable to the command line application, which draws no interface object: the terminal shows its text and exposes it to assistive technology.

| Criterion | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- |
| 501.1 Scope - Incorporation of WCAG 2.0 AA | The WCAG tables above for the web application and the console, and the command line's [own table](#the-command-line-application). | Judgment | Partially Supports | The web application and the console meet most of the WCAG 2.0 Level A and Level AA criteria that apply to them. They support 1.3.1 and 4.1.2 in part, as Tables 1 and 2 say. The command line application was assessed against all 38: it supports 23, and 12 do not apply. It supports 2.2.1 Timing Adjustable and 3.3.4 Error Prevention in part, and does not support 3.1.1 Language of Page. For 2.2.1, a run that asks about a partner's columns or changed terms has a limited time for the answer, which the user cannot extend. For 3.3.4, accepting an invitation shows its terms and asks before anything is written, but a quick exchange, a recurring exchange, and an invitation that runs the exchange itself send data without asking first. For 3.1.1, the text it prints is English and does not state its language to assistive technology. The [self-assessment](ACCESSIBILITY.md#the-command-line-application) has the answer to each criterion. |
| 502.2.1 User Control of Accessibility Features | Alcove is not platform software. | Not applicable | Not Applicable | This applies to platform software, which Alcove is not. |
| 502.2.2 No Disruption of Accessibility Features | The command line reads lines and writes text (`apps/cli/src/util/prompt.ts`) and changes no system setting. The redrawn line is off with `--log-file` or `TERM=dumb`. | Judgment | Supports | Alcove changes no accessibility setting of the browser, the terminal, or the operating system. During a long run the command line application redraws one line each second, which can interrupt a screen reader; the documentation says how to turn it off. |
| 502.3.1 Object Information | 4.1.2 above. The command line draws no interface objects. | Judgment | Partially Supports | NVDA and VoiceOver got the name, role, and state of fields, lists, checkboxes, radio buttons, and dialogs. A few objects give a wrong or incomplete name or description, such as some notices, whose whole text VoiceOver read as their name. 4.1.2 describes these. |
| 502.3.2 Modification of Object Information | 2.1.1 and 4.1.2 above. The command line draws no interface objects. | Judgment | Partially Supports | Checkboxes, radio buttons, and lists are the browser's own controls or follow the ARIA patterns for them, and they were changed from the keyboard with NVDA running. Changing them through the browser's accessibility interface instead of the keyboard was not tried. |
| 502.3.3 Row, Column, and Headers | axe's table rules (1.3.1 above) and the [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Supports | Data tables are HTML tables with marked headers, and NVDA spoke the row and column of a cell. |
| 502.3.4 Values | The [NVDA pass](#the-nvda-pass); the progress bar in `apps/web/src/exchange/StatusPanel.tsx`; `apps/web/src/components/NamedStepNumberInput.tsx`, which Chromium exposes as a text box with no range. The command line draws no interface objects. | Judgment | Partially Supports | NVDA spoke the value of fields, and the progress bar gives its value and range. A field for a number does not give its lowest and highest allowed value to assistive technology. |
| 502.3.5 Modification of Values | The [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Partially Supports | Values can be typed or chosen from the keyboard with NVDA running. Setting them through the browser's accessibility interface was not tried. |
| 502.3.6 Label Relationships | 1.3.1 and 4.1.2 above; `browser/inputDescriptionA11y.test.ts`, `browser/spokenPieces.test.ts`. The command line draws no interface objects. | Judgment | Supports | Fields and file buttons are tied to their labels, and NVDA spoke them together. |
| 502.3.7 Hierarchical Relationships | axe's list and ARIA parent and child rules (1.3.1 above) and the [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Supports | Lists, groups of options, and tables are marked up as containers of their parts, and NVDA spoke them so. |
| 502.3.8 Text | 1.4.5 above and the [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Supports | All text is HTML text, not an image, and NVDA read it. The browser gives its attributes and position to assistive technology. The terminal, not Alcove, exposes the command line application's text. |
| 502.3.9 Modification of Text | The [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Partially Supports | Text fields are the browser's own, and text was typed into them with NVDA running. Setting text through the browser's accessibility interface was not tried. The terminal, not Alcove, takes the text the user types for the command line application. |
| 502.3.10 List of Actions | `apps/web/src/exchange/TopBar.tsx`, held by `browser/spokenPieces.test.ts` (4.1.2 above). The command line draws no interface objects. | Judgment | Supports | The browser derives a control's actions from its role. The steps in the bar at the top have the role of a button only where they can be chosen. |
| 502.3.11 Actions on Objects | The [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Partially Supports | Exchanges were completed with NVDA by keyboard. Whether assistive technology can press each control through the browser's accessibility interface, as speech input does, was not tried. |
| 502.3.12 Focus Cursor | The [NVDA pass](#the-nvda-pass). The command line draws no interface objects. | Judgment | Partially Supports | NVDA followed the focus from control to control. Whether it can follow the text insertion point and selected text was not checked. The terminal, not Alcove, shows the command line application's cursor. |
| 502.3.13 Modification of Focus Cursor | 2.1.1 above. The command line draws no interface objects. | Judgment | Partially Supports | Focus, the insertion point, and the selection can be moved from the keyboard. Moving them through the browser's accessibility interface was not tried. |
| 502.3.14 Event Notification | The [NVDA pass](#the-nvda-pass), the [VoiceOver pass](#the-voiceover-pass), and 4.1.3 above. The command line draws no interface objects. | Judgment | Partially Supports | NVDA was notified of changes of focus and state, of failures, of progress, and of a finished run. VoiceOver did not speak many changes on screen; most of the fixes were heard with it, and the others were checked by tests only. It speaks the title of some error notices and not the reason, as 4.1.3 says. |
| 502.4 Platform Accessibility Features | Alcove is not platform software. | Not applicable | Not Applicable | This applies to platform software, which Alcove is not. |
| 503.2 User Preferences | The command line sets no color or font (`apps/cli/test/unit/terminalText.test.ts`). 503.2 has its own exception for applications designed to be isolated from their platform, web applications included, with no condition on WCAG. | New check | Supports | 503.2 excepts web applications, which the browser isolates from the platform, so it does not apply to the web application and the console. The command line application sets no colors or fonts, so the user's terminal settings apply. |
| 503.3 Alternative User Interfaces | None provided. | Not applicable | Not Applicable | Alcove provides no alternative interface that acts as assistive technology. |
| 503.4.1 Caption Controls | No video (1.2.1 above). | Not applicable | Not Applicable | Alcove plays no video. |
| 503.4.2 Audio Description Controls | No video (1.2.1 above). | Not applicable | Not Applicable | Alcove plays no video. |
| 504.2 Content Creation or Editing | The files Alcove writes are data and configuration (CSV, JSON, YAML, key files). | Not applicable | Not Applicable | Alcove is not an authoring tool. The files it writes are data and settings, not documents or pages to publish. |
| 504.2.1 Preservation of Information Provided for Accessibility in Format Conversion | As 504.2. | Not applicable | Not Applicable | Alcove is not an authoring tool. |
| 504.2.2 PDF Export | As 504.2; nothing writes PDF. | Not applicable | Not Applicable | Alcove is not an authoring tool and exports no PDF files. |
| 504.3 Prompts | As 504.2. | Not applicable | Not Applicable | Alcove is not an authoring tool. |
| 504.4 Templates | As 504.2. | Not applicable | Not Applicable | Alcove is not an authoring tool. |

### Chapter 6: Support Documentation and Services

Notes: Each row answers for the documentation site and the project's support, on GitHub and by email. 602.3 rests on an automated scan of the documentation, not on Tables 1 and 2, which do not cover it.

The scan 602.3 rests on ran axe-core's WCAG 2.1 A and AA rules and its `label-content-name-mismatch` rule on 2026-12-26 over the 100 pages the site build made that day, each as it first loads, in the light and dark schemes and at widths of 1280 and 320 CSS pixels, and measured each page's width at 320.
It was run once by hand and is not a check in this repository.

| Criterion | Evidence | Kind | Conformance | Remarks |
| --- | --- | --- | --- | --- |
| 602.2 Accessibility and Compatibility Features | [CLI.md](CLI.md#progress-while-a-long-run-works) explains turning off the redrawn line for a screen reader. No page explains keyboard use, zoom, or the light and dark schemes of the web application or the console. | Judgment | Partially Supports | The command line guide explains how to turn off the line that redraws itself, for use with a screen reader. The guides to the web application and the console do not describe their accessibility features, such as use by keyboard. |
| 602.3 Electronic Support Documentation | The scan above: no rule failed, no page scrolled sideways, and the text of code samples and their language labels measured 4.5:1 or more. The highlighter themes are chosen for that contrast (`site/.vitepress/config.mjs`), and the reference pages' language label takes a darker color (`site/.vitepress/theme/reference.css`). The search box's results and the menus a narrow screen opens were not scanned. | Judgment | Partially Supports | The documentation is published as web pages. An automated scan on December 26, 2026, of all 100 pages published then, in the light and dark color schemes, found no failure and no page that scrolls sideways at high zoom. The scan did not open the search results or menus, and the documentation has not been assessed against the criteria a scan cannot decide. |
| 602.4 Alternate Formats for Non-Electronic Support Documentation | All documentation is electronic. | Not applicable | Not Applicable | Alcove has no printed documentation. |
| 603.2 Information on Accessibility and Compatibility Features | [SUPPORT.md](../SUPPORT.md) names no accessibility topic and points to the documentation, which 602.2 finds incomplete. | Judgment | Partially Supports | Questions about accessibility can be asked through the project's public issue page or, by a person who cannot use GitHub, by email. Maintainers answer as time allows. The information they can point to is incomplete, as 602.2 says. |
| 603.3 Accommodation of Communication Needs | [SUPPORT.md](../SUPPORT.md): GitHub issues, and email for a person who cannot use GitHub, with no service-level agreement. | Judgment | Supports | Support is by text, so it needs no speech or hearing. It is offered through GitHub issues and, for a person who cannot use GitHub, by email, which needs no account on that site. Maintainers respond on a best-effort basis. |

## Totals

These count the WCAG criteria for the web application and the console by kind of evidence; each conformance report counts the criteria it answers by level.

| Kind | Criteria |
| --- | --- |
| Test | 10 |
| New check | 16 |
| Judgment | 16 |
| Not applicable | 8 |
| All A and AA criteria | 50 |

## Open gaps

These are known and not yet closed:

- **Screens no keyboard test reaches.** They are listed under [Evaluation Methods Used](#evaluation-methods-used).
- **Screens the contrast, reflow, and text spacing checks do not reach.** They are listed there too.
- **Graphics other than control borders, icon buttons, and the focus ring (1.4.11).** The step indicators, the progress bar, and the icons of alerts and menus are not measured.
- **The documentation site (602.3).** The search results and menus are not scanned, and the criteria a scan cannot decide are not assessed.
- **The guides (602.2).** None describes the accessibility features of the web application or the console.
- **The command line (501.1).** Its output does not state its language (3.1.1). The time to answer a question during a run is limited and cannot be extended (2.2.1). A quick exchange, `alcove exchange`, and an online `alcove invite` send data without asking first (3.3.4).
- **High contrast modes, screen magnifiers, and speech input.** None has been tried.
- **Faults the screen-reader passes found.** The remarks of the criteria rated Partially Supports in the tables under Principles 1 to 4 name those that are left, with the lists under [The NVDA pass](#the-nvda-pass) and [The VoiceOver pass](#the-voiceover-pass).
- **What assistive technology can change through the browser (502.3).** Setting values, text, choices, and focus, and pressing controls, other than from the keyboard, has not been tried.
- **Screen-reader passes.** The fixes listed as not heard under the NVDA pass have been checked by tests only, the markup for a field in error and for a stopped run has been heard on a test page only, and neither screen reader has been heard on what both passes did not reach, an SFTP exchange in the web application among it. A second screen-reader pass, over the screens the 1.0.0 review changes, comes during that review.

## Keeping this current

- A route added to the router fails the route-state checks until `browser/routeStates.ts` gives it a state, and every check above then runs on it.
- A route the console renders fails the console state checks until `browser/consoleStates.ts` gives it a state; a console card's new empty, error, or running state is added to its card states there.
- A change to what a criterion rests on updates its row here, its level and remark included, and sets the `Report Date` under [Conformance reports](#conformance-reports).
- `npm run check:accessibility-report` fails while [ACCESSIBILITY_REPORT.md](ACCESSIBILITY_REPORT.md) or [ACCESSIBILITY_REPORT_WCAG.md](ACCESSIBILITY_REPORT_WCAG.md) differs from what this document generates, or a criterion has no level or remark. `npm run check:accessibility-report -- --write` regenerates both.
