---
title: "Alcove Accessibility Conformance Report"
---

<!-- Generated from docs/ACCESSIBILITY.md. Edit that file, then run: npm run check:accessibility-report -- --write -->

# Alcove Accessibility Conformance Report

Revised Section 508 Edition

(Based on VPAT® Version 2.5Rev)

**This is a self-assessment, and no screen reader has been used for it yet.** [Notes](#notes) says more.

## Name of Product/Version

Alcove, in the version this report is published with. The first release to include it is the one after 0.9.0-beta.2 ([releases](https://github.com/georgetown-mdi/alcove/releases)).

## Report Date

December 26, 2026

## Product Description

Alcove finds the records two agencies have in common without either one revealing the rest of its data.
It is open-source software, and the report covers these parts of it:

- **The web application**, used in a browser at psi.alcoveproject.org.
- **The console**, a local browser interface for setting up and running one exchange on the user's own machine. It is built from the web application's code.
- **The command line application**, which runs in a terminal and has no graphical interface.
- **The documentation and support channels.**

## Contact Information

Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "evaluation" in its title ([Getting support](../SUPPORT.md))

## Notes

- **This is a self-assessment.** The project that makes Alcove wrote it, and no third party has audited it.
- **No screen reader has been used yet.** Passes with NVDA on Windows and VoiceOver on a Mac are planned before release 0.9.0 and have not been run. A remark says so where a criterion depends on how a screen reader speaks a page.
- **"Partially Supports" is used more widely than the template defines it.** It also marks a criterion that part of the product has not been shown to meet, with no failure known. The remark in each such row says what has not been shown.
- **What each table answers for.** Tables 1 and 2 answer for the web application and the console only. The command line application is answered in Chapters 3 and 5, and the documentation and support channels in Chapter 6; neither has been assessed against each WCAG criterion. So 501.1 and 602.3, which the template answers through the WCAG tables, have answers of their own here. Where one row covers several parts, its level is that of the part that meets the criterion least, and a part the provision does not reach is left out.
- **WCAG 2.1.** Tables 1 and 2 answer WCAG 2.1 Level A and Level AA. They hold every Level A and Level AA criterion of WCAG 2.0, the version the Section 508 standards ask for, and the 12 criteria WCAG 2.1 added, each marked. 4.1.1 Parsing, which WCAG 2.2 dropped, is in both versions and is answered; its remark gives the rule both now apply to it.
- **Section 508.** Chapter 4 has one row, since Alcove includes no hardware.

## Evaluation Methods Used

- **Automated tests in a real browser (Chromium).** They run the axe-core accessibility rules and the project's own checks of names, structure, contrast, reflow, and text spacing on the screens of the web application and the console. They run again on changes to those applications.
- **Keyboard-only tests.** Without a pointer, they create and accept an invitation, directly between browsers and over SFTP, verify a record, save a recurring exchange, and run the console's exchanges, and they check that focus is visible at every stop. No keyboard test reaches these parts of the web application:
  - the home and start pages, the list of recurring exchanges with the signing keys kept there, and the pages shown for a quick exchange, an unknown address, and an invitation that cannot be read;
  - running a saved recurring exchange, its question about an SFTP server's key included, and its schedule and settings;
  - resuming an open invitation;
  - an exchange's connection settings, the SFTP relay setting, and signing key, and typing an SFTP password again after a failed run;
  - the optional matching and data cleaning screens.
- **Reading the code**, for a criterion no automated check can decide and for the command line application.
- **An automated scan of the documentation site**, on December 26, 2026.

No person who uses assistive technology took part.
Screen magnifiers, speech input, and the high contrast modes of operating systems were not tried.

## Applicable Standards/Guidelines

| Standard/Guideline | Included In Report |
| --- | --- |
| Web Content Accessibility Guidelines 2.0 | Level A (Yes), Level AA (Yes), Level AAA (No) |
| Web Content Accessibility Guidelines 2.1 | Level A (Yes), Level AA (Yes), Level AAA (No) |
| Revised Section 508 standards published January 18, 2017 and corrected January 22, 2018 | (Yes) |

## Terms

These are the template's definitions of the conformance levels. [Notes](#notes) says where this report uses one more widely.

- **Supports**: The functionality of the product has at least one method that meets the criterion without known defects or meets with equivalent facilitation.
- **Partially Supports**: Some functionality of the product does not meet the criterion.
- **Does Not Support**: The majority of product functionality does not meet the criterion.
- **Not Applicable**: The criterion is not relevant to the product.

## Summary

| Table | Supports | Partially Supports | Does Not Support | Not Applicable |
| --- | --- | --- | --- | --- |
| Table 1: WCAG 2.1 Level A | 24 | 0 | 0 | 6 |
| Table 2: WCAG 2.1 Level AA | 18 | 0 | 0 | 2 |
| Chapter 3: Functional Performance Criteria (FPC) | 4 | 2 | 0 | 3 |
| Chapter 4: Hardware | 0 | 0 | 0 | 1 |
| Chapter 5: Software | 2 | 1 | 0 | 24 |
| Chapter 6: Support Documentation and Services | 0 | 4 | 0 | 1 |

## WCAG 2.1 Report

Notes: Tables 1 and 2 answer for the web application and the console only. A criterion with no mark is also in WCAG 2.0, which the Section 508 standards ask for.

### Table 1: Success Criteria, Level A

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.1.1 Non-text Content (Level A) | Supports | Images and icons that carry meaning have a text name, and decorative icons are hidden from assistive technology. This was checked in the page's code and has not been confirmed by listening with a screen reader. |
| 1.2.1 Audio-only and Video-only (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.2 Captions (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.3.1 Info and Relationships (Level A) | Supports | Headings, lists, tables, and the labels and descriptions of fields are marked up as what they are. This was checked in the page's code and has not been confirmed by listening with a screen reader. |
| 1.3.2 Meaningful Sequence (Level A) | Supports | The order of the content in the page's code is the order in which it is meant to be read, at wide and narrow window sizes. |
| 1.3.3 Sensory Characteristics (Level A) | Supports | Instructions name a control by its label, not only by its shape, color, position, or sound. |
| 1.4.1 Use of Color (Level A) | Supports | Links are underlined, and status messages and alerts state their meaning in words as well as in color. |
| 1.4.2 Audio Control (Level A) | Not Applicable | The applications play no sound. |
| 2.1.1 Keyboard (Level A) | Supports | Creating and accepting an invitation, directly between browsers and over SFTP, verifying a record, saving a recurring exchange, and the console's exchanges were each completed in tests with the keyboard alone. The screens no keyboard test reaches are described under Evaluation Methods Used. |
| 2.1.2 No Keyboard Trap (Level A) | Supports | Focus can leave every control with the keyboard. Escape closes a dialog and returns focus to the control that opened it. |
| 2.1.4 Character Key Shortcuts (Level A, added in WCAG 2.1) | Not Applicable | The applications define no keyboard shortcuts. |
| 2.2.1 Timing Adjustable (Level A) | Supports | The user sets how long an invitation can be accepted, up to one year. During a live exchange the page states the time until which it waits for the partner. That wait cannot be changed on the page, because both parties must be present at the same time, and a run that ends without the partner can be started again without losing the setup. |
| 2.2.2 Pause, Stop, Hide (Level A) | Supports | The only moving content is the spinner and progress bar of a run in progress. They stop when the run ends, and do not move when the operating system is set to reduce motion. |
| 2.3.1 Three Flashes or Below Threshold (Level A) | Supports | Nothing in the applications flashes. |
| 2.4.1 Bypass Blocks (Level A) | Supports | Each page marks its main content and its navigation as landmarks and has headings, so assistive technology can go straight to the content. |
| 2.4.2 Page Titled (Level A) | Supports | Every page has a title that describes it. |
| 2.4.3 Focus Order (Level A) | Supports | The keyboard moves through controls in reading order. Focus goes to the new heading when a step changes, and into and back out of dialogs. |
| 2.4.4 Link Purpose (In Context) (Level A) | Supports | Each link's purpose is clear from its text or the sentence it is in. A link that opens a new tab says so in its name. |
| 2.5.1 Pointer Gestures (Level A, added in WCAG 2.1) | Supports | No control needs a multi-finger or path-based gesture. A file can be chosen with a button as well as dragged. |
| 2.5.2 Pointer Cancellation (Level A, added in WCAG 2.1) | Supports | Controls act when the pointer is released, so a press can be cancelled by moving off the control. |
| 2.5.3 Label in Name (Level A, added in WCAG 2.1) | Supports | The name a control gives to assistive technology contains the text shown on it. |
| 2.5.4 Motion Actuation (Level A, added in WCAG 2.1) | Not Applicable | The applications do not respond to moving the device. |
| 3.1.1 Language of Page (Level A) | Supports | Every page states that its language is English. |
| 3.2.1 On Focus (Level A) | Supports | Moving focus to a control never changes the page or submits anything. |
| 3.2.2 On Input (Level A) | Supports | Choosing a file or an option updates the current step. The step changes only when the user presses a button. |
| 3.3.1 Error Identification (Level A) | Supports | An error is described in text, beside the field it is about or in an alert. This was checked in the page's code and has not been confirmed by listening with a screen reader. |
| 3.3.2 Labels or Instructions (Level A) | Supports | Every field has a visible label, and fields that need more explanation have a description. |
| 4.1.1 Parsing (Level A) | Supports | This criterion is always met for pages written in HTML: the September 2023 errata to WCAG 2.0 say so for WCAG 2.0 and the Section 508 standards, and WCAG 2.1 has the same rule. Alcove's pages also have no duplicate ids. |
| 4.1.2 Name, Role, Value (Level A) | Supports | Controls have a name, a role, and a state that assistive technology can read. This was checked in the page's code and has not been confirmed by listening with a screen reader. |

### Table 2: Success Criteria, Level AA

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.2.4 Captions (Live) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.2.5 Audio Description (Prerecorded) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.3.4 Orientation (Level AA, added in WCAG 2.1) | Supports | The pages work in portrait and landscape and lock neither. |
| 1.3.5 Identify Input Purpose (Level AA, added in WCAG 2.1) | Supports | Every field that asks for the user's own account name on an SFTP server identifies its purpose to the browser, so the browser can fill it in. The other fields about the user, such as the name or agency, match no purpose on the WCAG list. |
| 1.4.3 Contrast (Minimum) (Level AA) | Supports | Text meets the 4.5:1 contrast ratio (3:1 for large text) in the light and dark color schemes on the screens and states the project measures. Some later steps of both applications were measured in the light scheme only, and their dark colors were judged from the same colors measured on other screens. |
| 1.4.4 Resize Text (Level AA) | Supports | The browser's zoom is left on, and the pages were checked at a width equal to 400% zoom on a 1280-pixel-wide window without loss of content. |
| 1.4.5 Images of Text (Level AA) | Supports | The applications show no images of text. |
| 1.4.10 Reflow (Level AA, added in WCAG 2.1) | Supports | At a width of 320 CSS pixels the pages need no sideways scrolling, apart from data tables and blocks of commands, which scroll on their own. |
| 1.4.11 Non-text Contrast (Level AA, added in WCAG 2.1) | Supports | The borders of fields, checkboxes, radio buttons, and switches, the focus indicator, and icon buttons meet the 3:1 contrast ratio in the light and dark color schemes. |
| 1.4.12 Text Spacing (Level AA, added in WCAG 2.1) | Supports | Content stays readable and unclipped with the line, paragraph, letter, and word spacing the criterion sets. |
| 1.4.13 Content on Hover or Focus (Level AA, added in WCAG 2.1) | Supports | Tooltips open on hover and on keyboard focus, close with Escape, and stay open while the pointer moves onto them. |
| 2.4.5 Multiple Ways (Level AA) | Supports | Each page outside the steps of an exchange can be reached in more than one way. The other pages are steps in a process, which the criterion excepts. |
| 2.4.6 Headings and Labels (Level AA) | Supports | Each page has one main heading, and headings and field labels say what they are for. |
| 2.4.7 Focus Visible (Level AA) | Supports | Every control the tests reached with the keyboard shows a visible focus indicator. |
| 3.1.2 Language of Parts (Level AA) | Supports | The interface is in English throughout. Text a partner supplies, such as an agency or column name, is shown as the partner wrote it, and its language is not known to the application. |
| 3.2.3 Consistent Navigation (Level AA) | Supports | The top bar and the footer have the same contents in the same order on every screen of an exchange. |
| 3.2.4 Consistent Identification (Level AA) | Supports | Controls that do the same thing, such as copying a command, have the same name and look across screens. |
| 3.3.3 Error Suggestion (Level AA) | Supports | An error message says what happened and what to do about it. |
| 3.3.4 Error Prevention (Legal, Financial, Data) (Level AA) | Supports | Data goes to a partner only after a review step, and an accepting party must also give consent. Removing a saved exchange asks for confirmation first. |
| 4.1.3 Status Messages (Level AA, added in WCAG 2.1) | Supports | Progress, results, and errors are marked as status messages or alerts, so they can be announced without moving focus. This was checked in the page's code and has not been confirmed by listening with a screen reader. |

## Revised Section 508 Report

### Chapter 3: Functional Performance Criteria (FPC)

Notes: Each row answers for the web application, the console, and the command line application together.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 302.1 Without Vision | Partially Supports | The main tasks of the web application and the console were completed in tests with the keyboard alone, and their controls and messages have the names and roles a screen reader needs. The command line application reads and writes plain text; its one line that redraws itself during a long run can be turned off. No screen-reader pass has been run on any of them, so use without vision is not confirmed. |
| 302.2 With Limited Vision | Supports | Text and controls meet the minimum contrast ratios, the pages work at 400% zoom and with wider text spacing, and they follow the operating system's light or dark setting. The command line application's text takes the terminal's size and colors. Screen magnifiers and high contrast modes have not been tried. |
| 302.3 Without Perception of Color | Supports | No information is given by color alone. The command line application prints no color. |
| 302.4 Without Hearing | Not Applicable | Alcove has no audible mode of operation. Everything it reports is text. |
| 302.5 With Limited Hearing | Not Applicable | Alcove has no audible mode of operation. |
| 302.6 Without Speech | Not Applicable | Alcove does not use speech for input, control, or operation. |
| 302.7 With Limited Manipulation | Supports | The main tasks of the web application and the console were completed in tests with the keyboard alone, and the command line application is used by keyboard. No control needs a gesture, a drag, or keys of Alcove's own held down together. A command's settings can be saved in a file so that later commands are short. Speech input and switch devices have not been tried. |
| 302.8 With Limited Reach and Strength | Supports | Alcove needs no more reach or strength than the user's own keyboard, pointer, or touch screen does. |
| 302.9 With Limited Language, Cognitive, and Learning Abilities | Partially Supports | An exchange is split into numbered steps with a review before anything is sent, sample data to practice with, messages that say what to do next, and step-by-step guides. The subject has technical terms, and nobody with these disabilities has tested the applications. |

### Chapter 4: Hardware

Notes: Alcove includes no hardware, so one row answers the whole chapter.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| Chapter 4 Hardware | Not Applicable | Alcove is software and includes no hardware. |

### Chapter 5: Software

Notes: Section 501.1 excepts a web application from 502 and 503 on two conditions: neither it nor any of its components has access to platform accessibility services, and it conforms to the Level A and Level AA success criteria and the conformance requirements of WCAG 2.0. The web application and the console meet the first: they are pages a browser displays, with no plug-in or other component that reaches those services. They meet the second on this project's own assessment, since every WCAG 2.0 row of Tables 1 and 2 is Supports or Not Applicable. No screen reader has confirmed that, and a failure found later would end the exception, so 502 and 503 would then need answers for both. The exception does not cover the command line application, which every row below answers for.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 501.1 Scope - Incorporation of WCAG 2.0 AA | Partially Supports | The web application and the console meet the WCAG 2.0 Level A and Level AA criteria that apply to them, as the WCAG tables show. The command line application has not been assessed against each criterion. |
| 502 Interoperability with Assistive Technology | Heading cell - no response required | Heading cell - no response required |
| 502.2.1 User Control of Accessibility Features | Not Applicable | This applies to platform software, which Alcove is not. |
| 502.2.2 No Disruption of Accessibility Features | Supports | Alcove changes no accessibility setting of the browser, the terminal, or the operating system. During a long run the command line application redraws one line each second, which can interrupt a screen reader; the documentation says how to turn it off. |
| 502.3 Accessibility Services | Heading cell - no response required | Heading cell - no response required |
| 502.3.1 Object Information | Not Applicable | On this self-assessment the web application and the console meet both conditions of the exception for web applications, stated in the notes above, so 502.3 does not apply to them. The command line application has no interface objects; the terminal gives its text to assistive technology. |
| 502.3.2 Modification of Object Information | Not Applicable | As for 502.3.1. |
| 502.3.3 Row, Column, and Headers | Not Applicable | As for 502.3.1. |
| 502.3.4 Values | Not Applicable | As for 502.3.1. |
| 502.3.5 Modification of Values | Not Applicable | As for 502.3.1. |
| 502.3.6 Label Relationships | Not Applicable | As for 502.3.1. |
| 502.3.7 Hierarchical Relationships | Not Applicable | As for 502.3.1. |
| 502.3.8 Text | Not Applicable | As for 502.3.1. The terminal, not Alcove, exposes the text on screen. |
| 502.3.9 Modification of Text | Not Applicable | As for 502.3.1. The terminal, not Alcove, takes the text the user types. |
| 502.3.10 List of Actions | Not Applicable | As for 502.3.1. |
| 502.3.11 Actions on Objects | Not Applicable | As for 502.3.1. |
| 502.3.12 Focus Cursor | Not Applicable | As for 502.3.1. The terminal, not Alcove, shows the cursor. |
| 502.3.13 Modification of Focus Cursor | Not Applicable | As for 502.3.1. |
| 502.3.14 Event Notification | Not Applicable | As for 502.3.1. |
| 502.4 Platform Accessibility Features | Not Applicable | This applies to platform software, which Alcove is not. |
| 503 Applications | Heading cell - no response required | Heading cell - no response required |
| 503.2 User Preferences | Supports | 503.2 excepts web applications, which the browser isolates from the platform, so it does not apply to the web application and the console. The command line application sets no colors or fonts, so the user's terminal settings apply. |
| 503.3 Alternative User Interfaces | Not Applicable | Alcove provides no alternative interface that acts as assistive technology. |
| 503.4 User Controls for Captions and Audio Description | Heading cell - no response required | Heading cell - no response required |
| 503.4.1 Caption Controls | Not Applicable | Alcove plays no video. |
| 503.4.2 Audio Description Controls | Not Applicable | Alcove plays no video. |
| 504 Authoring Tools | Heading cell - no response required | Heading cell - no response required |
| 504.2 Content Creation or Editing | Not Applicable | Alcove is not an authoring tool. The files it writes are data and settings, not documents or pages to publish. |
| 504.2.1 Preservation of Information Provided for Accessibility in Format Conversion | Not Applicable | Alcove is not an authoring tool. |
| 504.2.2 PDF Export | Not Applicable | Alcove is not an authoring tool and exports no PDF files. |
| 504.3 Prompts | Not Applicable | Alcove is not an authoring tool. |
| 504.4 Templates | Not Applicable | Alcove is not an authoring tool. |

### Chapter 6: Support Documentation and Services

Notes: Each row answers for the documentation site and the project's support on GitHub. 602.3 rests on an automated scan of the documentation, not on Tables 1 and 2, which do not cover it.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 601.1 Scope | Heading cell - no response required | Heading cell - no response required |
| 602 Support Documentation | Heading cell - no response required | Heading cell - no response required |
| 602.2 Accessibility and Compatibility Features | Partially Supports | The command line guide explains how to turn off the line that redraws itself, for use with a screen reader. The guides to the web application and the console do not describe their accessibility features, such as use by keyboard. |
| 602.3 Electronic Support Documentation | Partially Supports | The documentation is published as web pages. An automated scan of all 100 pages in the light and dark color schemes found no failure and no page that scrolls sideways at high zoom. The scan did not open the search results or menus, and the documentation has not been assessed against the criteria a scan cannot decide. |
| 602.4 Alternate Formats for Non-Electronic Support Documentation | Not Applicable | Alcove has no printed documentation. |
| 603 Support Services | Heading cell - no response required | Heading cell - no response required |
| 603.2 Information on Accessibility and Compatibility Features | Partially Supports | Questions about accessibility can be asked through the project's public issue page, where maintainers answer as time allows. The information they can point to is incomplete, as 602.2 says. |
| 603.3 Accommodation of Communication Needs | Partially Supports | Support is by text on GitHub, so it needs no speech or hearing. It needs a GitHub account, and no other channel is offered to a person who cannot use that site. |

## Evidence

The evidence for each level, and the gaps still open, are in the [accessibility self-assessment](ACCESSIBILITY.md) this report is generated from.

"Voluntary Product Accessibility Template" and "VPAT" are registered service marks of the Information Technology Industry Council (ITI).
