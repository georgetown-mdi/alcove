---
title: "Alcove Accessibility Conformance Report, WCAG Edition"
---

<!-- Generated from docs/ACCESSIBILITY.md. Edit that file, then run: npm run check:accessibility-report -- --write -->

# Alcove Accessibility Conformance Report

WCAG Edition

(Based on VPAT® Version 2.5Rev)

**This is a self-assessment. One screen reader, NVDA, has been used for it, and the faults it found are not fixed in this version.** [Notes](#notes) says more.

## Name of Product/Version

Alcove, in the version this report is published with. The first release to include it is 0.9.0-beta.3 ([releases](https://github.com/georgetown-mdi/alcove/releases)).

## Report Date

December 28, 2026

## Product Description

Alcove finds the records two agencies have in common without either one revealing the rest of its data.
It is open-source software, and the report covers these parts of it:

- **The web application**, used in a browser at psi.alcoveproject.org.
- **The console**, a local browser interface for setting up and running one exchange on the user's own machine. It is built from the web application's code.

## Contact Information

Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "evaluation" in its title or, if you cannot use GitHub, email [vincent.dorie@georgetown.edu](mailto:vincent.dorie@georgetown.edu) ([Getting support](../SUPPORT.md))

## Notes

This is a self-assessment. One screen reader, NVDA, has been used for it, and the faults it found are not fixed in this version.

- **Who wrote it.** The project that makes Alcove wrote it, and no third party has audited it. AI agents working for the project read the code, ran the tests, and wrote the answers.
- **Screen readers.** On December 28, 2026, AI agents went through the web application and the console with NVDA 2026.3.3 and Microsoft Edge on Windows 11, and completed exchanges by keyboard and speech. They read from NVDA's log what it sent to be spoken; no person listened. Some screens were not reached, among them the web application's SFTP connection. The checkbox for a column that may be blank was added after the version they used. A pass with VoiceOver on a Mac is planned before release 0.9.0 and has not been run.
- **Faults found with NVDA.** The remarks in Tables 1 and 2 name the main ones. A criterion that one of them fails is rated Partially Supports.
- **"Partially Supports" is used more widely than the template defines it.** It also marks a criterion that part of the product has not been shown to meet, with no failure known. The remark in each such row says which it is: a known fault, or what has not been shown.
- **What the tables answer for.** Tables 1 and 2 answer for the web application and the console only. The command line application was assessed against WCAG 2.0 only, and the documentation has not been assessed against each criterion.
- **WCAG versions.** Tables 1 and 2 answer every Level A and Level AA criterion of WCAG 2.1, which include those of WCAG 2.0. WCAG 2.2 is not included, and the template's rows for the criteria it added are left out. 4.1.1 Parsing has the level and remark the template sets for WCAG 2.0 and 2.1.
- **Section 508.** This report does not answer the Section 508 standards. The [Section 508 report](ACCESSIBILITY_REPORT.md) answers them, with WCAG 2.0, and also covers the command line application, the documentation, and the support channels.
- **Conformance requirements.** The notes to [Chapter 5 of the Section 508 report](ACCESSIBILITY_REPORT.md#chapter-5-software) say what the project holds for each of WCAG 2.0's five conformance requirements. The fourth, using technologies only in accessibility-supported ways, has been shown for one screen reader and browser only, NVDA with Microsoft Edge.

## Evaluation Methods Used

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
- **A pass with one screen reader**, NVDA, on December 28, 2026, as Notes describes.
- **A measurement of two texts**, on December 28, 2026, in Chromium at windows 1280, 640, 390, and 320 pixels wide, after the pass with NVDA met them cut off.
- **Reading the code**, for a criterion no automated check can decide.

No person who uses assistive technology took part.
Screen magnifiers, speech input, and the high contrast modes of operating systems were not tried.

## Applicable Standards/Guidelines

| Standard/Guideline | Included In Report |
| --- | --- |
| Web Content Accessibility Guidelines 2.1 | Level A (Yes), Level AA (Yes), Level AAA (No) |

## Terms

These are the template's definitions of the conformance levels. [Notes](#notes) says where this report uses one more widely.

- **Supports**: The functionality of the product has at least one method that meets the criterion without known defects or meets with equivalent facilitation.
- **Partially Supports**: Some functionality of the product does not meet the criterion.
- **Does Not Support**: The majority of product functionality does not meet the criterion.
- **Not Applicable**: The criterion is not relevant to the product.

## Summary

| Table | Supports | Partially Supports | Does Not Support | Not Applicable |
| --- | --- | --- | --- | --- |
| Table 1: WCAG 2.1 Level A | 17 | 7 | 0 | 6 |
| Table 2: WCAG 2.1 Level AA | 14 | 4 | 0 | 2 |

## WCAG 2.x Report

Note: When reporting on conformance with the WCAG 2.x Success Criteria, they are scoped for full pages, complete processes, and accessibility-supported ways of using technology as documented in the WCAG 2.0 Conformance Requirements.

### Table 1: Success Criteria, Level A

Notes: This table answers for the web application and the console only.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.1.1 Non-text Content (Level A) | Partially Supports | Images and icons that carry meaning have a text name, with one exception: in the bar at the top, the tick that marks a finished step has none, so NVDA did not say that a step was finished. Decorative icons are hidden from assistive technology. NVDA met no image or icon button without a name. |
| 1.2.1 Audio-only and Video-only (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.2 Captions (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.3.1 Info and Relationships (Level A) | Partially Supports | Headings, lists, tables, and most fields are marked up as what they are, and NVDA spoke them so. Not marked up: which label belongs to a file button in the web application, which label goes with which value in a saved recurring exchange's configuration and run history, and a few titles in the console that look like headings. Some neighboring labels are read with no space between them. |
| 1.3.2 Meaningful Sequence (Level A) | Supports | The order of the content in the page's code is the order in which it is meant to be read, at wide and narrow window sizes. |
| 1.3.3 Sensory Characteristics (Level A) | Supports | Instructions name a control by its label, not only by its shape, color, position, or sound. |
| 1.4.1 Use of Color (Level A) | Supports | Links are underlined, and status messages and alerts state their meaning in words as well as in color. |
| 1.4.2 Audio Control (Level A) | Not Applicable | The applications play no sound. |
| 2.1.1 Keyboard (Level A) | Supports | Creating and accepting an invitation, directly between browsers and over SFTP, verifying a record, saving a recurring exchange, and the console's exchanges were each completed in tests with the keyboard alone. The screens no keyboard test reaches are described under Evaluation Methods Used. |
| 2.1.2 No Keyboard Trap (Level A) | Supports | Focus can leave every control with the keyboard. Escape closes a dialog and returns focus to the control that opened it. |
| 2.1.4 Character Key Shortcuts (Level A 2.1 and 2.2) | Not Applicable | The applications define no keyboard shortcuts. |
| 2.2.1 Timing Adjustable (Level A) | Supports | The user sets how long an invitation can be accepted, up to one year. During a live exchange the page states the time until which it waits for the partner. That wait cannot be changed on the page, because both parties must be present at the same time, and a run that ends without the partner can be started again without losing the setup. |
| 2.2.2 Pause, Stop, Hide (Level A) | Supports | The only moving content is the spinner and progress bar of a run in progress. They stop when the run ends, and do not move when the operating system is set to reduce motion. |
| 2.3.1 Three Flashes or Below Threshold (Level A) | Supports | Nothing in the applications flashes. |
| 2.4.1 Bypass Blocks (Level A) | Supports | Each page marks its main content and its navigation as landmarks and has headings, so assistive technology can go straight to the content. |
| 2.4.2 Page Titled (Level A) | Partially Supports | Every page has a title that describes it, except the page shown for an unknown address, which has the start page's title. |
| 2.4.3 Focus Order (Level A) | Partially Supports | The keyboard moves through controls in reading order. Focus goes to the new heading when a step changes, and into and back out of dialogs. After some buttons, such as Run exchange and Save settings on a saved recurring exchange, focus falls back to the top of the page, so the user must find the place again. |
| 2.4.4 Link Purpose (In Context) (Level A) | Supports | Each link's purpose is clear from its text or the sentence it is in. A link that opens a new tab says so in its name. |
| 2.5.1 Pointer Gestures (Level A 2.1 and 2.2) | Supports | No control needs a multi-finger or path-based gesture. A file can be chosen with a button as well as dragged. |
| 2.5.2 Pointer Cancellation (Level A 2.1 and 2.2) | Supports | Controls act when the pointer is released, so a press can be cancelled by moving off the control. |
| 2.5.3 Label in Name (Level A 2.1 and 2.2) | Partially Supports | The name a control gives to assistive technology contains the text shown on it, except the web application's file buttons, whose name has none of the text shown. |
| 2.5.4 Motion Actuation (Level A 2.1 and 2.2) | Not Applicable | The applications do not respond to moving the device. |
| 3.1.1 Language of Page (Level A) | Supports | Every page states that its language is English. |
| 3.2.1 On Focus (Level A) | Supports | Moving focus to a control never changes the page or submits anything. |
| 3.2.2 On Input (Level A) | Partially Supports | Choosing a file or an option updates the current step, and the step changes only when the user presses a button. One control moves focus: changing the field separator with the arrow keys, while its list is closed, can move focus to a failure message. |
| 3.3.1 Error Identification (Level A) | Supports | An error is described in text, beside the field it is about or in an alert, and NVDA spoke most errors. In the console, a wrong value for connection tuning is described at the end of its card instead of beside the field; the description names the setting, so the error is identified. |
| 3.3.2 Labels or Instructions (Level A) | Supports | Every field has a visible label, and fields that need more explanation have a description. |
| 4.1.1 Parsing (Level A) / WCAG 2.0 and 2.1 - Always answer 'Supports' / WCAG 2.2 (obsolete and removed) - Does not apply | Supports | For WCAG 2.0 and 2.1, the September 2023 errata update indicates this criterion is always supported. See the WCAG 2.0 Editorial Errata and the WCAG 2.1 Editorial Errata. |
| 4.1.2 Name, Role, Value (Level A) | Partially Supports | NVDA spoke a name, a role, and a state for fields, lists, checkboxes, radio buttons, and dialogs. In the web application, file buttons are named only by "No file chosen", and after going back from a saved exchange file, the choices no longer change and do not say so. In both applications, the steps in the bar at the top are spoken as buttons, and most do nothing. |

### Table 2: Success Criteria, Level AA

Notes: This table answers for the web application and the console only.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.2.4 Captions (Live) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.2.5 Audio Description (Prerecorded) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.3.4 Orientation (Level AA 2.1 and 2.2) | Supports | The pages work in portrait and landscape and lock neither. |
| 1.3.5 Identify Input Purpose (Level AA 2.1 and 2.2) | Supports | Every field that asks for the user's own account name on an SFTP server identifies its purpose to the browser, so the browser can fill it in. The other fields about the user, such as the name or agency, match no purpose on the WCAG list. |
| 1.4.3 Contrast (Minimum) (Level AA) | Supports | Text meets the 4.5:1 contrast ratio (3:1 for large text) in the light and dark color schemes on the screens and states the project measures. |
| 1.4.4 Resize text (Level AA) | Partially Supports | The browser's zoom is left on, and the pages the reflow check reaches lose no content at a width equal to 400% zoom on a 1280-pixel-wide window. At 200% zoom in such a window, two texts it does not reach are cut off: the button that replaces the chosen file when accepting an invitation, when the file's name is long, and, in the console, the settings of a configuration file it keeps. The screens Evaluation Methods Used lists as not reached by the reflow check were not checked. |
| 1.4.5 Images of Text (Level AA) | Supports | The applications show no images of text. |
| 1.4.10 Reflow (Level AA 2.1 and 2.2) | Partially Supports | On the screens the automated checks reach, at a width of 320 CSS pixels, the pages need no sideways scrolling, apart from data tables, blocks of commands, and the box that shows an invitation's link or code, which scroll on their own. Two texts are cut off at that width: the button that replaces the chosen file when accepting an invitation and, in the console, the settings of a configuration file it keeps. Some screens were not measured, such as the optional matching and data cleaning screens and a saved recurring exchange while it runs; Evaluation Methods Used lists them. |
| 1.4.11 Non-text Contrast (Level AA 2.1 and 2.2) | Supports | On the screens measured, the borders of fields, checkboxes, radio buttons, and switches meet the 3:1 contrast ratio in the light and dark color schemes. The colors of the focus indicator and of icon buttons were measured on samples, where they meet the ratio, and not on each screen. Other graphics, such as the step indicators and the progress bar, and the screens Evaluation Methods Used lists were not measured. |
| 1.4.12 Text Spacing (Level AA 2.1 and 2.2) | Supports | On the screens measured, content stays readable and unclipped with the line, paragraph, letter, and word spacing the criterion sets. This was measured in a window 1280 pixels wide. Content inside areas that scroll on their own, such as data tables, and the screens Evaluation Methods Used lists were not measured. |
| 1.4.13 Content on Hover or Focus (Level AA 2.1 and 2.2) | Supports | Tooltips open on hover and on keyboard focus, close with Escape, and stay open while the pointer moves onto them. This was tested on a sample tooltip with the applications' settings and, for keyboard focus, on the data cleaning preview. The other tooltips use the same settings and were not tested one by one. |
| 2.4.5 Multiple Ways (Level AA) | Supports | Each page outside the steps of an exchange can be reached in more than one way. The other pages are steps in a process, which the criterion excepts. |
| 2.4.6 Headings and Labels (Level AA) | Supports | Each page has one main heading, and headings and visible labels say what they are for. The buttons in the list of recurring exchanges have the same words for every exchange, and each stands beside its exchange's name. The web application's file buttons have a visible label that a screen reader does not get, which 1.3.1 and 4.1.2 answer for. |
| 2.4.7 Focus Visible (Level AA) | Supports | Every control the tests reached with the keyboard shows a visible focus indicator. |
| 3.1.2 Language of Parts (Level AA) | Supports | The interface is in English throughout. Text a partner supplies, such as an agency or column name, is shown as the partner wrote it, and its language is not known to the application. |
| 3.2.3 Consistent Navigation (Level AA) | Supports | The footer has the same links in the same order on every page. On the screens that create, resume, or accept an invitation, and in the console's quick exchange, the top bar shows the product name, the steps, how the exchange connects once that is set, and Help, in that order; in a narrow window, Help moves below the bar. The other pages have no top bar, among them the recurring exchange pages, the page that verifies a record, and the page for an invitation that cannot be read. |
| 3.2.4 Consistent Identification (Level AA) | Supports | Controls that do the same thing, such as copying a command, have the same name and look across screens. |
| 3.3.3 Error Suggestion (Level AA) | Partially Supports | Most error messages say what happened and what to do about it. Two do not give a step that works. When the console refuses a configuration file, it says to open the file again, and the button for that is gone until the page is reloaded. When a chosen file can no longer be read, the web application gives the browser's reason and no next step. |
| 3.3.4 Error Prevention (Legal, Financial, Data) (Level AA) | Supports | Data goes to a partner only after a review step, and an accepting party must also give consent. Removing a saved exchange asks for confirmation first. |
| 4.1.3 Status Messages (Level AA 2.1 and 2.2) | Partially Supports | Progress, failures, copying, and update notices are marked so that they can be announced without moving focus, and NVDA spoke them. Some messages are not: a saved recurring exchange's settings being saved and a new signing key say nothing, and a finished run is announced only as "Done". Progress is announced for every matching key, and in the console a failure message is read again whenever something in it changes. |

## Evidence

The evidence for each level, and the gaps still open, are in the [accessibility self-assessment](ACCESSIBILITY.md) this report is generated from.

"Voluntary Product Accessibility Template" and "VPAT" are registered service marks of the Information Technology Industry Council (ITI).
