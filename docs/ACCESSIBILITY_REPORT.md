---
title: "Alcove Accessibility Conformance Report, Revised Section 508 Edition"
---

<!-- Generated from docs/ACCESSIBILITY.md. Edit that file, then run: npm run check:accessibility-report -- --write -->

# Alcove Accessibility Conformance Report

Revised Section 508 Edition

(Based on VPAT® Version 2.5Rev)

**This is a self-assessment. Two screen readers, NVDA and VoiceOver, have been used for it. The main faults they found are fixed in this version and some smaller ones are left. Many of the fixes were heard with the same screen reader; the others were checked by tests only.** [Notes](#notes) says more.

## Name of Product/Version

Alcove, in the version this report is published with. The first release to include it is 0.9.0-beta.3 ([releases](https://github.com/georgetown-mdi/alcove/releases)).

## Report Date

January 1, 2027

## Product Description

Alcove finds the records two agencies have in common without either one revealing the rest of its data.
It is open-source software, and the report covers these parts of it:

- **The web application**, used in a browser at psi.alcoveproject.org.
- **The console**, a local browser interface for setting up and running one exchange on the user's own machine. It is built from the web application's code.
- **The command line application**, which runs in a terminal and has no graphical interface.
- **The documentation and support channels.**

## Contact Information

Open a [GitHub issue](https://github.com/georgetown-mdi/alcove/issues) with "evaluation" in its title or, if you cannot use GitHub, email [vincent.dorie@georgetown.edu](mailto:vincent.dorie@georgetown.edu) ([Getting support](../SUPPORT.md))

## Notes

This is a self-assessment. Two screen readers, NVDA and VoiceOver, have been used for it. The main faults they found are fixed in this version and some smaller ones are left. Many of the fixes were heard with the same screen reader; the others were checked by tests only.

- **Who wrote it.** The project that makes Alcove wrote it, and no third party has audited it. AI agents working for the project read the code, ran the tests, and wrote the answers.
- **Screen readers.** On December 28, 2026, AI agents went through the web application and the console with NVDA 2026.3.3 and Microsoft Edge on Windows 11, and with VoiceOver and Safari 27.2 on macOS 27.2.1. They completed exchanges by keyboard and speech with each. On December 29, 2026, and January 1, 2027, they checked later fixes with VoiceOver. They read a record of what the screen reader said; no person listened.
- **Screens not heard.** Neither pass completed an SFTP exchange in the web application. An exchange that was accepted there and stopped on a blank matching column was heard with VoiceOver only, in a build whose own check of the file was turned off to reach that stop.
- **Faults found.** Many of the fixes were heard the same day or the next, with the screen reader that found the fault; the one for error notices with a title was heard on January 1, 2027, though one such notice, for a file with an unnamed column, was recorded in 1 of 3 runs. The other fixes rest on automated tests. A criterion that a remaining fault fails is rated Partially Supports, and its remark in Table 1 or 2 names the fault.
- **"Partially Supports" is used more widely than the template defines it.** It also marks a criterion that part of the product has not been shown to meet, with no failure known. The remark in each such row says which it is: a known fault, or what has not been shown.
- **What each table answers for.** Tables 1 and 2 answer for the web application and the console only. The command line application is answered in Chapters 3 and 5, and the documentation and support channels in Chapter 6. The command line application was assessed against each WCAG 2.0 criterion, and 501.1 sums up the result; the documentation was not. So 501.1 and 602.3, which the template answers through the WCAG tables, have answers of their own here. Where one row covers several parts, its level is that of the part that meets the criterion least, and a part the provision does not reach is left out.
- **WCAG 2.0.** Tables 1 and 2 answer every Level A and Level AA criterion of WCAG 2.0, the version the Section 508 standards ask for. 4.1.1 Parsing is among them, and its remark gives the rule W3C's errata set for it. The 12 Level A and Level AA criteria WCAG 2.1 added are not part of this report. The [WCAG 2.1 report](ACCESSIBILITY_REPORT_WCAG.md) answers them, with those of WCAG 2.0.
- **Section 508.** Chapter 4 has one row, since Alcove includes no hardware.

## Evaluation Methods Used

- **Automated tests in a real browser (Chromium).** They run the axe-core accessibility rules and the project's own checks of names, structure, contrast, reflow, and text spacing on the screens of the web application and the console. They run again on changes to those applications. The checks of contrast, reflow, and text spacing do not reach these parts:
  - the optional matching, data cleaning, and legal agreement screens;
  - resuming an open invitation;
  - a saved recurring exchange while it runs and after a run ends, other than one that stopped on a blank column;
  - a recurring exchange that holds only an imported configuration;
  - open menus, most dialogs, and sections that start closed and that no test opens, such as the web application's signed receipt settings.
- **Keyboard-only tests.** Without a pointer, they create and accept an invitation, directly between browsers and over SFTP, verify a record, save a recurring exchange, and run the console's exchanges, and they check that focus is visible at every stop. No keyboard test reaches these parts of the web application:
  - the home and start pages, the list of recurring exchanges with the signing keys kept there, and the pages shown for a quick exchange, an unknown address, and an invitation that cannot be read;
  - running a saved recurring exchange, its question about an SFTP server's fingerprint included, and its schedule and settings, other than allowing a column to be blank;
  - resuming an open invitation;
  - an exchange's connection settings, the SFTP relay setting, and signing key, and giving an SFTP password or key file again after a failed run;
  - the optional matching and data cleaning screens, other than opening them and turning matching keys on and off.
- **Passes with two screen readers**, NVDA and VoiceOver, on December 28, 2026, and checks with VoiceOver on December 29, 2026, and January 1, 2027, as Notes describes.
- **A measurement of two texts** that the pass with NVDA met cut off, on December 28, 2026, in Chromium at windows 1280, 640, 390, and 320 pixels wide. Neither is cut off in this version.
- **Reading the code**, for a criterion no automated check can decide and for the command line application.
- **Running the command line application** on December 26, 2026, in terminals 80 and 40 characters wide, and reading what it printed. The runs covered help, setting up and running exchanges over a shared folder, checking a configuration and a folder, interrupted questions, and refused input. No run used an SFTP server or a direct connection between the parties.
- **An automated scan of the documentation site**, on December 26, 2026.

No person who uses assistive technology took part.
Screen magnifiers, speech input, and the high contrast modes of operating systems were not tried.

## Applicable Standards/Guidelines

| Standard/Guideline | Included In Report |
| --- | --- |
| Web Content Accessibility Guidelines 2.0 | Level A (Yes), Level AA (Yes), Level AAA (No) |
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
| Table 1: WCAG 2.0 Level A | 19 | 2 | 0 | 4 |
| Table 2: WCAG 2.0 Level AA | 11 | 0 | 0 | 2 |
| Chapter 3: Functional Performance Criteria (FPC) | 3 | 3 | 0 | 3 |
| Chapter 4: Hardware | 0 | 0 | 0 | 1 |
| Chapter 5: Software | 7 | 10 | 0 | 10 |
| Chapter 6: Support Documentation and Services | 1 | 3 | 0 | 1 |

## WCAG 2.0 Report

Notes: Tables 1 and 2 answer for the web application and the console only.

### Table 1: Success Criteria, Level A

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.1.1 Non-text Content (Level A) | Supports | Images and icons that carry meaning have a text name or stand beside text that says the same, such as "completed" for a finished step. Decorative icons are hidden from assistive technology. The arrows of menus, which VoiceOver spoke as images without a name, are hidden as well; tests check this. |
| 1.2.1 Audio-only and Video-only (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.2 Captions (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) (Level A) | Not Applicable | The applications contain no audio or video. |
| 1.3.1 Info and Relationships (Level A) | Partially Supports | Headings, lists, tables, fields, and file buttons are marked up as what they are, with their labels. Known faults: a few short titles on the recurring exchange pages, such as "Import an exchange.", look like headings and are marked up as plain text, and on the page that verifies a record, the hint for a file button is not tied to the button. |
| 1.3.2 Meaningful Sequence (Level A) | Supports | The order of the content in the page's code is the order in which it is meant to be read, at wide and narrow window sizes. |
| 1.3.3 Sensory Characteristics (Level A) | Supports | Instructions name a control by its label, not only by its shape, color, position, or sound. |
| 1.4.1 Use of Color (Level A) | Supports | Links are underlined, and status messages and alerts state their meaning in words as well as in color. |
| 1.4.2 Audio Control (Level A) | Not Applicable | The applications play no sound. |
| 2.1.1 Keyboard (Level A) | Supports | Creating and accepting an invitation, directly between browsers and over SFTP, verifying a record, saving a recurring exchange, and the console's exchanges were each completed in tests with the keyboard alone. The screens no keyboard test reaches are described under Evaluation Methods Used. |
| 2.1.2 No Keyboard Trap (Level A) | Supports | Focus can leave every control with the keyboard. Escape closes a dialog and returns focus to the control that opened it. |
| 2.2.1 Timing Adjustable (Level A) | Supports | The user sets how long an invitation can be accepted, up to one year. During a live exchange the page states the time until which it waits for the partner. That wait cannot be changed on the page, because both parties must be present at the same time, and a run that ends without the partner can be started again without losing the setup. |
| 2.2.2 Pause, Stop, Hide (Level A) | Supports | The only moving content is the spinner and progress bar of a run in progress. They stop when the run ends, and do not move when the operating system is set to reduce motion. |
| 2.3.1 Three Flashes or Below Threshold (Level A) | Supports | Nothing in the applications flashes. |
| 2.4.1 Bypass Blocks (Level A) | Supports | Each page marks its main content and its navigation as landmarks and has headings, so assistive technology can go straight to the content. |
| 2.4.2 Page Titled (Level A) | Supports | Every page has a title that describes it. |
| 2.4.3 Focus Order (Level A) | Supports | The keyboard moves through controls in reading order. Focus goes to the new heading when a step changes, into and back out of dialogs, and stays on a button while it works. For some buttons, that the focus stays has been checked by tests only, not with a screen reader. |
| 2.4.4 Link Purpose (In Context) (Level A) | Supports | Each link's purpose is clear from its text or the sentence it is in. A link that opens a new tab says so in its name. |
| 3.1.1 Language of Page (Level A) | Supports | Every page states that its language is English. |
| 3.2.1 On Focus (Level A) | Supports | Moving focus to a control never changes the page or submits anything. |
| 3.2.2 On Input (Level A) | Supports | Choosing a file or an option updates the current step, and the step changes only when the user presses a button. |
| 3.3.1 Error Identification (Level A) | Supports | An error is described in text, beside the field it is about or in a message, and a wrong field is marked as wrong and tied to its error. VoiceOver spoke the error on entering a field, and the reason a chosen file was refused. When the console's SFTP form was saved with every field empty, it did not speak the error of the field that takes the focus. That has been changed since, and VoiceOver then spoke that field's error. It also spoke the title and the reason of the error notices tried on January 1, 2027, whether or not they take the focus, except one. The notice for a file with an unnamed column, on the page that creates an invitation, shows its reason in text and takes the focus, and was recorded in 1 of 3 runs. |
| 3.3.2 Labels or Instructions (Level A) | Supports | Every field has a visible label, and fields that need more explanation have a description. |
| 4.1.1 Parsing (Level A) | Supports | This criterion is always met for pages written in HTML: the September 2023 errata to WCAG 2.0 say so for WCAG 2.0 and the Section 508 standards. Alcove's pages also have no duplicate ids. |
| 4.1.2 Name, Role, Value (Level A) | Partially Supports | NVDA and VoiceOver spoke a name, a role, and a state for fields, lists, checkboxes, radio buttons, and dialogs. Known faults: VoiceOver read the whole text of some notices as their name, stopped at empty items it called "menu" after closed sections, and said the old value after a choice in some menus. |

### Table 2: Success Criteria, Level AA

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 1.2.4 Captions (Live) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.2.5 Audio Description (Prerecorded) (Level AA) | Not Applicable | The applications contain no audio or video. |
| 1.4.3 Contrast (Minimum) (Level AA) | Supports | Text meets the 4.5:1 contrast ratio (3:1 for large text) in the light and dark color schemes on the screens and states the project measures. |
| 1.4.4 Resize text (Level AA) | Supports | The browser's zoom is left on, and the pages the reflow check reaches lose no content at a width equal to 400% zoom on a 1280-pixel-wide window. The screens Evaluation Methods Used lists as not reached by the reflow check were not checked. |
| 1.4.5 Images of Text (Level AA) | Supports | The applications show no images of text. |
| 2.4.5 Multiple Ways (Level AA) | Supports | Each page outside the steps of an exchange can be reached in more than one way. The other pages are steps in a process, which the criterion excepts. |
| 2.4.6 Headings and Labels (Level AA) | Supports | Each page has one main heading, and headings and visible labels say what they are for. |
| 2.4.7 Focus Visible (Level AA) | Supports | Every control the tests reached with the keyboard shows a visible focus indicator. |
| 3.1.2 Language of Parts (Level AA) | Supports | The interface is in English throughout. Text a partner supplies, such as an agency or column name, is shown as the partner wrote it, and its language is not known to the application. |
| 3.2.3 Consistent Navigation (Level AA) | Supports | The footer has the same links in the same order on every page. On the screens that create, resume, or accept an invitation, and in the console's quick exchange, the top bar shows the product name, the steps, how the exchange connects once that is set, and Help, in that order; in a narrow window, Help moves below the bar. The other pages have no top bar, among them the recurring exchange pages, the page that verifies a record, and the page for an invitation that cannot be read. |
| 3.2.4 Consistent Identification (Level AA) | Supports | Controls that do the same thing, such as copying a command, have the same name and look across screens. |
| 3.3.3 Error Suggestion (Level AA) | Supports | Error messages say what happened and what to do about it. |
| 3.3.4 Error Prevention (Legal, Financial, Data) (Level AA) | Supports | Data goes to a partner only after a review step, and an accepting party must also give consent. Removing a saved exchange asks for confirmation first. |

## Revised Section 508 Report

### Chapter 3: Functional Performance Criteria (FPC)

Notes: Each row answers for the web application, the console, and the command line application together.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 302.1 Without Vision | Partially Supports | The main tasks of the web application and the console were completed in tests with the keyboard alone. AI agents also completed exchanges in both with the screen readers NVDA and VoiceOver, except over SFTP in the web application. The main faults they found are fixed, and the remarks in Tables 1 and 2 name those that are left. Many of the fixes were heard with the same screen reader; the others were checked by tests only. The command line application reads and writes plain text; its one line that redraws itself during a long run can be turned off. It has not been tried with a screen reader, and nobody who uses one has tested any of the three. |
| 302.2 With Limited Vision | Partially Supports | On the screens measured, text and controls meet the minimum contrast ratios, and pages work at a width equal to 400% zoom and with wider text spacing. Evaluation Methods Used lists the screens that were not measured. The pages follow the operating system's light or dark setting. The command line application's text takes the terminal's size and colors. Screen magnifiers and high contrast modes have not been tried. |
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

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 501.1 Scope - Incorporation of WCAG 2.0 AA | Partially Supports | The web application and the console meet most of the WCAG 2.0 Level A and Level AA criteria that apply to them. They support 1.3.1 and 4.1.2 in part, as Tables 1 and 2 say. The command line application was assessed against all 38: it supports 23, and 12 do not apply. It supports 2.2.1 Timing Adjustable and 3.3.4 Error Prevention in part, and does not support 3.1.1 Language of Page. For 2.2.1, a run that asks about a partner's columns or changed terms has a limited time for the answer, which the user cannot extend. For 3.3.4, accepting an invitation shows its terms and asks before anything is written, but a quick exchange, a recurring exchange, and an invitation that runs the exchange itself send data without asking first. For 3.1.1, the text it prints is English and does not state its language to assistive technology. The [self-assessment](ACCESSIBILITY.md#the-command-line-application) has the answer to each criterion. |
| 502 Interoperability with Assistive Technology | Heading cell - no response required | Heading cell - no response required |
| 502.2.1 User Control of Accessibility Features | Not Applicable | This applies to platform software, which Alcove is not. |
| 502.2.2 No Disruption of Accessibility Features | Supports | Alcove changes no accessibility setting of the browser, the terminal, or the operating system. During a long run the command line application redraws one line each second, which can interrupt a screen reader; the documentation says how to turn it off. |
| 502.3 Accessibility Services | Heading cell - no response required | Heading cell - no response required |
| 502.3.1 Object Information | Partially Supports | NVDA and VoiceOver got the name, role, and state of fields, lists, checkboxes, radio buttons, and dialogs. A few objects give a wrong or incomplete name or description, such as some notices, whose whole text VoiceOver read as their name. 4.1.2 describes these. |
| 502.3.2 Modification of Object Information | Partially Supports | Checkboxes, radio buttons, and lists are the browser's own controls or follow the ARIA patterns for them, and they were changed from the keyboard with NVDA running. Changing them through the browser's accessibility interface instead of the keyboard was not tried. |
| 502.3.3 Row, Column, and Headers | Supports | Data tables are HTML tables with marked headers, and NVDA spoke the row and column of a cell. |
| 502.3.4 Values | Partially Supports | NVDA spoke the value of fields, and the progress bar gives its value and range. A field for a number does not give its lowest and highest allowed value to assistive technology. |
| 502.3.5 Modification of Values | Partially Supports | Values can be typed or chosen from the keyboard with NVDA running. Setting them through the browser's accessibility interface was not tried. |
| 502.3.6 Label Relationships | Supports | Fields and file buttons are tied to their labels, and NVDA spoke them together. |
| 502.3.7 Hierarchical Relationships | Supports | Lists, groups of options, and tables are marked up as containers of their parts, and NVDA spoke them so. |
| 502.3.8 Text | Supports | All text is HTML text, not an image, and NVDA read it. The browser gives its attributes and position to assistive technology. The terminal, not Alcove, exposes the command line application's text. |
| 502.3.9 Modification of Text | Partially Supports | Text fields are the browser's own, and text was typed into them with NVDA running. Setting text through the browser's accessibility interface was not tried. The terminal, not Alcove, takes the text the user types for the command line application. |
| 502.3.10 List of Actions | Supports | The browser derives a control's actions from its role. The steps in the bar at the top have the role of a button only where they can be chosen. |
| 502.3.11 Actions on Objects | Partially Supports | Exchanges were completed with NVDA by keyboard. Whether assistive technology can press each control through the browser's accessibility interface, as speech input does, was not tried. |
| 502.3.12 Focus Cursor | Partially Supports | NVDA followed the focus from control to control. Whether it can follow the text insertion point and selected text was not checked. The terminal, not Alcove, shows the command line application's cursor. |
| 502.3.13 Modification of Focus Cursor | Partially Supports | Focus, the insertion point, and the selection can be moved from the keyboard. Moving them through the browser's accessibility interface was not tried. |
| 502.3.14 Event Notification | Partially Supports | NVDA was notified of changes of focus and state, of failures, of progress, and of a finished run. VoiceOver did not speak many changes on screen; most of the fixes were heard with it, and the others were checked by tests only. It spoke the title of some error notices and not the reason; after the change made for that, it spoke both. Neither the title nor the text of a note with a title was recorded, for the three tried, and the notice for a file with an unnamed column was recorded in 1 of 3 runs. |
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

Notes: Each row answers for the documentation site and the project's support, on GitHub and by email. 602.3 rests on an automated scan of the documentation, not on Tables 1 and 2, which do not cover it.

| Criteria | Conformance Level | Remarks and Explanations |
| --- | --- | --- |
| 601.1 Scope | Heading cell - no response required | Heading cell - no response required |
| 602 Support Documentation | Heading cell - no response required | Heading cell - no response required |
| 602.2 Accessibility and Compatibility Features | Partially Supports | The command line guide explains how to turn off the line that redraws itself, for use with a screen reader. The guides to the web application and the console do not describe their accessibility features, such as use by keyboard. |
| 602.3 Electronic Support Documentation | Partially Supports | The documentation is published as web pages. An automated scan on December 26, 2026, of all 100 pages published then, in the light and dark color schemes, found no failure and no page that scrolls sideways at high zoom. The scan did not open the search results or menus, and the documentation has not been assessed against the criteria a scan cannot decide. |
| 602.4 Alternate Formats for Non-Electronic Support Documentation | Not Applicable | Alcove has no printed documentation. |
| 603 Support Services | Heading cell - no response required | Heading cell - no response required |
| 603.2 Information on Accessibility and Compatibility Features | Partially Supports | Questions about accessibility can be asked through the project's public issue page or, by a person who cannot use GitHub, by email. Maintainers answer as time allows. The information they can point to is incomplete, as 602.2 says. |
| 603.3 Accommodation of Communication Needs | Supports | Support is by text, so it needs no speech or hearing. It is offered through GitHub issues and, for a person who cannot use GitHub, by email, which needs no account on that site. Maintainers respond on a best-effort basis. |

## Evidence

The evidence for each level, and the gaps still open, are in the [accessibility self-assessment](ACCESSIBILITY.md) this report is generated from.

"Voluntary Product Accessibility Template" and "VPAT" are registered service marks of the Information Technology Industry Council (ITI).
