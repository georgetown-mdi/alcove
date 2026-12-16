// @ts-check
// The markup the guides under site/guides/ and the project pages under site/
// are written in, rendered for the project site: a `::: tabs <group>` switcher
// with `== <name>` pane lines, step headings (`### N. <text>`) drawn as a
// timeline with the acting party's mark, `Screen:`, `You should see:` and
// `More detail:` paragraphs, the choice and "What you get" tables, the page
// ledger built from the front matter, the home page's landing, link buttons
// and cards, the guides' chooser and the About page's person rows. Only pages under those two
// directories are touched; every other page renders in the default theme.

import { readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The directory the guides live in, relative to the repository root. */
export const GUIDES_DIR = "site/guides/";

/**
 * The directory of the project pages -- home, who it is for, about and
 * contact -- relative to the repository root.
 */
export const SITE_DIR = "site/";

/**
 * The files in GUIDES_DIR that are text the guides include
 * (`<!--@include: ./_name.md#region-->`), not pages.
 */
export const GUIDE_INCLUDES = `${GUIDES_DIR}_*.md`;
const isGuideInclude = (name) => name.startsWith("_");
const HOME = `${SITE_DIR}index.md`;
const GUIDES_HOME = `${GUIDES_DIR}index.md`;
const ABOUT = `${SITE_DIR}about.md`;

/** The address the guides' home page is served at, without the leading `/`. */
const GUIDES_HOME_ADDRESS = "guides.md";

const guide = (stem) => `${GUIDES_DIR}${stem}.md`;
const sitePage = (stem) => `${SITE_DIR}${stem}.md`;

/**
 * The menu: each group's pages in order, by repository path and title. A group
 * with `topNav: false` is left out of the top bar.
 */
export const GUIDE_SECTIONS = [
  {
    group: "Start",
    topNav: false,
    pages: [
      [HOME, "Home"],
      [GUIDES_HOME, "Choose a guide"],
      [guide("agree-on-terms"), "Agree on terms"],
    ],
  },
  {
    group: "Web app",
    pages: [
      [guide("web-invite"), "Invite with the web app"],
      [guide("web-accept"), "Accept with the web app"],
      [guide("web-schedule"), "Run it on a schedule"],
    ],
  },
  {
    group: "Console",
    pages: [
      [guide("console-start"), "Start the console"],
      [guide("console-invite"), "Invite from the console"],
      [guide("console-accept"), "Accept in the console"],
      [guide("console-schedule"), "Move it to a schedule"],
    ],
  },
  {
    group: "Command line",
    pages: [
      [guide("cli-install"), "Install and run"],
      [guide("cli-invite"), "Invite a partner"],
      [guide("cli-accept"), "Accept an invitation"],
      [guide("cli-schedule"), "Schedule it"],
      [guide("cli-other"), "Other ways to exchange"],
    ],
  },
  {
    group: "About",
    pages: [
      [ABOUT, "About"],
      [sitePage("who-it-is-for"), "Who it is for"],
      [sitePage("contact"), "Contact"],
    ],
  },
];

/** The Markdown pages directly in a directory, relative to the repository root. */
function pagesIn(dir) {
  return readdirSync(resolve(repoRoot, dir))
    .filter((name) => name.endsWith(".md") && !isGuideInclude(name))
    .map((name) => ({ path: `${dir}${name}`, name }));
}

/**
 * Each guide and each project page is served at the site root under its file
 * stem, the home page at the root itself and the guides' home page at
 * `/guides`: a VitePress rewrite for every Markdown page in GUIDES_DIR and
 * SITE_DIR. Two pages given one address throw.
 * @returns {Record<string, string>}
 */
export function guideRewrites() {
  const rewrites = Object.fromEntries(
    [...pagesIn(GUIDES_DIR), ...pagesIn(SITE_DIR)].map(({ path, name }) => [
      path,
      path === GUIDES_HOME ? GUIDES_HOME_ADDRESS : name,
    ]),
  );
  const byAddress = new Map();
  for (const [path, address] of Object.entries(rewrites)) {
    const other = byAddress.get(address);
    if (other) {
      throw new Error(
        `${other} and ${path} would both be served at /${address.replace(/\.md$/, "")}. Rename one of them.`,
      );
    }
    byAddress.set(address, path);
  }
  return rewrites;
}

/** The menu group a page is listed under, if any. */
function groupOf(path) {
  return GUIDE_SECTIONS.find((section) =>
    section.pages.some(([page]) => page === path),
  )?.group;
}

/** The front-matter keys shown in a guide's ledger, with their labels. */
const LEDGER_ROWS = [
  ["reader", "For"],
  ["needs", "You need"],
  ["before", "Before this"],
  ["partner", "Your partner reads"],
];

const PARTIES = {
  You: "a",
  "Your partner": "b",
  "Each of you": "both",
  "Both of you": "both",
};

/** @param {string} text */
function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\{\{/g, "&#123;&#123;");
}

/** The repository-relative path of the page being rendered, if any. */
function pagePath(env) {
  const path = env?.realPath ?? env?.path;
  return typeof path === "string"
    ? relative(repoRoot, path).split(sep).join("/")
    : undefined;
}

/** Whether a repository-relative path is a page drawn in the guide layout. */
function isGuideLayoutPage(path) {
  return path.startsWith(GUIDES_DIR) || path.startsWith(SITE_DIR);
}

function isGuide(env) {
  const path = pagePath(env);
  return path !== undefined && isGuideLayoutPage(path);
}

/** The plain text of an inline token, without its emphasis markup. */
function inlineText(inline) {
  return (inline?.children ?? [])
    .filter((child) => child.type === "text" || child.type === "code_inline")
    .map((child) => child.content)
    .join("")
    .trim();
}

/**
 * Remove `pattern` from the start of an inline token's first text child.
 * Returns the index the text child had, or -1 when it does not start so.
 */
function stripLeadingText(inline, pattern) {
  const children = inline.children ?? [];
  const index = children.findIndex((child) => child.type === "text");
  if (index === -1 || !pattern.test(children[index].content)) return -1;
  children[index].content = children[index].content.replace(pattern, "");
  return index;
}

/** A block token of raw HTML. */
function htmlBlock(state, html) {
  const token = new state.Token("html_block", "", 0);
  token.content = html;
  return token;
}

function htmlInline(state, html) {
  const token = new state.Token("html_inline", "", 0);
  token.content = html;
  return token;
}

/** Whether a top-level heading token opens an h1, h2 or h3. */
function isSectionHeading(token) {
  return (
    token.type === "heading_open" &&
    token.level === 0 &&
    /^h[1-3]$/.test(token.tag)
  );
}

// `::: tabs <group>`, then `== <name>` lines each opening a pane, then `:::`.
// Lines inside fenced code are not markers.
function tabsBlock(state, startLine, endLine, silent) {
  const line = (n) =>
    state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const open = /^:::[ \t]*tabs[ \t]+(\w+)[ \t]*$/.exec(line(startLine));
  if (!open || !isGuide(state.env)) return false;

  const panes = [];
  let close = -1;
  let fence = "";
  for (let n = startLine + 1; n < endLine; n++) {
    const text = line(n);
    if (fence) {
      if (text.startsWith(fence) && /^[`~]*\s*$/.test(text)) fence = "";
      continue;
    }
    const fenceOpen = /^(`{3,}|~{3,})/.exec(text);
    if (fenceOpen) {
      fence = fenceOpen[1];
      continue;
    }
    if (/^:::[ \t]*$/.test(text)) {
      close = n;
      break;
    }
    const pane = /^==[ \t]+(.+?)[ \t]*$/.exec(text);
    if (pane) panes.push({ name: pane[1], line: n });
  }
  if (close === -1 || panes.length === 0) return false;
  if (silent) return true;

  const oldParent = state.parentType;
  const oldLineMax = state.lineMax;
  state.parentType = "guide_tabs";
  const openToken = state.push("guide_tabs_open", "div", 1);
  openToken.block = true;
  openToken.map = [startLine, close + 1];
  openToken.meta = { group: open[1], names: panes.map((pane) => pane.name) };
  panes.forEach((pane, index) => {
    const end = index + 1 < panes.length ? panes[index + 1].line : close;
    const paneOpen = state.push("guide_pane_open", "template", 1);
    paneOpen.block = true;
    paneOpen.meta = { index };
    state.lineMax = end;
    state.md.block.tokenize(state, pane.line + 1, end);
    state.push("guide_pane_close", "template", -1).block = true;
  });
  state.push("guide_tabs_close", "div", -1).block = true;
  state.parentType = oldParent;
  state.lineMax = oldLineMax;
  state.line = close + 1;
  return true;
}

// Paragraphs that open with one of the guide markers take its class.
function markParagraphs(state) {
  const { tokens } = state;
  tokens.forEach((token, index) => {
    if (token.type !== "paragraph_open") return;
    const inline = tokens[index + 1];
    const text = inlineText(inline);
    if (/^More detail:/.test(text)) {
      token.attrJoin("class", "guide-more");
    } else if (/^You should see:/.test(text)) {
      token.attrJoin("class", "guide-checkpoint");
      const at = stripLeadingText(inline, /^\s*You should see:/);
      if (at !== -1) {
        const strongOpen = new state.Token("strong_open", "strong", 1);
        const label = new state.Token("text", "", 0);
        label.content = "You should see:";
        const strongClose = new state.Token("strong_close", "strong", -1);
        inline.children.splice(at, 0, strongOpen, label, strongClose);
      }
    }
  });
}

// Every table is wrapped so it scrolls on its own. One headed `Option` or
// `Default option` is a choice table, its `Usual:` row marked; one headed
// `File` is a "What you get" table, its private rows marked. The guides' home
// page's first table is the chooser.
function markTables(state, isGuidesHome) {
  const { tokens } = state;
  const wraps = [];
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].type !== "table_open") continue;
    const close = tokens.findIndex(
      (token, at) =>
        at > index &&
        token.type === "table_close" &&
        token.level === tokens[index].level,
    );
    if (close === -1) continue;
    const firstHeader = tokens.findIndex(
      (token, at) => at > index && token.type === "th_open",
    );
    const head = inlineText(tokens[firstHeader + 1]);
    const kind =
      head === "Option" || head === "Default option"
        ? "choice"
        : head === "File"
          ? "files"
          : undefined;
    const classes = ["guide-table"];
    if (kind) classes.push(`guide-${kind}`);
    if (isGuidesHome && wraps.length === 0) classes.push("guide-chooser");
    wraps.push({ open: index, close, classes });
    if (!kind) continue;
    let rowCells = [];
    let row;
    for (let at = index; at < close; at++) {
      const token = tokens[at];
      if (token.type === "tr_open") {
        row = token;
        rowCells = [];
      } else if (token.type === "td_open") {
        rowCells.push(at);
      } else if (token.type === "tr_close" && rowCells.length > 0) {
        const last = rowCells[rowCells.length - 1];
        const lastInline = tokens[last + 1];
        if (kind === "choice") {
          const badgeAt = stripLeadingText(lastInline, /^\s*Usual:\s*/);
          if (badgeAt !== -1) {
            row.attrJoin("class", "guide-usual");
            lastInline.children.splice(
              badgeAt,
              0,
              htmlInline(state, '<span class="guide-badge">Usual</span>'),
            );
          }
        } else if (/private/i.test(inlineText(lastInline))) {
          tokens[last].attrJoin("class", "guide-private");
        }
      }
    }
  }
  for (const { open, close, classes } of wraps.reverse()) {
    tokens.splice(close + 1, 0, htmlBlock(state, "</div>\n"));
    tokens.splice(
      open,
      0,
      htmlBlock(state, `<div class="${classes.join(" ")}">\n`),
    );
  }
}

/** The step number and party of a `### N. <text>` heading, if it is one. */
function stepOf(tokens, index) {
  const token = tokens[index];
  if (token.type !== "heading_open" || token.tag !== "h3" || token.level !== 0)
    return undefined;
  const text = inlineText(tokens[index + 1]);
  const step = /^(\d+)\.\s+(.*)$/.exec(text);
  if (!step) return undefined;
  const who = /^(You|Your partner|Each of you|Both of you):/.exec(step[2]);
  return { number: step[1], party: who ? PARTIES[who[1]] : "", who: who?.[1] };
}

// Each step runs from its heading to the next h1-h3 heading, wrapped in a
// section the timeline is drawn on. A `Screen:` paragraph right under the
// heading moves above it.
function wrapSteps(state) {
  const { tokens } = state;
  const out = [];
  const steps = [];
  const labels = {};
  let open;
  const closeStep = (last) => {
    if (!open) return;
    open.last = last;
    out.push(new state.Token("guide_step_close", "section", -1));
    open = undefined;
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const isBoundary = isSectionHeading(token);
    const step = isBoundary ? stepOf(tokens, index) : undefined;
    if (isBoundary) closeStep(!step);
    if (!step) {
      out.push(token);
      continue;
    }
    const stepOpen = new state.Token("guide_step_open", "section", 1);
    stepOpen.meta = {
      party: step.party,
      first: out.at(-1)?.type !== "guide_step_close",
      last: false,
      screen: false,
      nextScreen: false,
    };
    open = stepOpen.meta;
    steps.push(stepOpen);
    if (step.who) labels[step.party] ??= step.who;
    out.push(stepOpen);

    const inline = tokens[index + 1];
    const numberAt = stripLeadingText(inline, /^\s*\d+\.\s+/);
    if (numberAt !== -1) {
      inline.children.splice(
        numberAt,
        0,
        htmlInline(state, `<span class="guide-num">${step.number}</span>`),
      );
    }
    const after = index + 3;
    if (
      tokens[after]?.type === "paragraph_open" &&
      /^Screen:/.test(inlineText(tokens[after + 1]))
    ) {
      const screenAt = stripLeadingText(tokens[after + 1], /^\s*Screen:\s*/);
      if (screenAt !== -1) {
        tokens[after + 1].children.splice(
          screenAt,
          0,
          htmlInline(state, '<span class="visually-hidden">Screen: </span>'),
        );
      }
      tokens[after].attrJoin("class", "guide-screen");
      out.push(tokens[after], tokens[after + 1], tokens[after + 2]);
      stepOpen.meta.screen = true;
      out.push(tokens[index], tokens[index + 1], tokens[index + 2]);
      index = after + 2;
    } else {
      out.push(token);
    }
  }
  closeStep(true);
  if (steps.length === 0) return;

  // A step followed by one with a screen header draws its line further down.
  steps.forEach((step, index) => {
    const next = steps[index + 1];
    if (next && out[out.indexOf(next) - 1]?.type === "guide_step_close") {
      step.meta.nextScreen = next.meta.screen;
    }
  });

  const used = new Set(steps.map((step) => step.meta.party).filter(Boolean));
  if (used.has("b") || used.has("both")) {
    for (const step of steps) step.meta.party ||= "a";
    const keys = [
      ["a", labels.a ?? "You"],
      ["b", labels.b],
      ["both", labels.both],
    ].filter(([party]) => party === "a" || used.has(party));
    const key = keys
      .map(
        ([party, label]) =>
          `<span><i class="guide-mark" data-party="${party}"></i>${escapeHtml(label)}</span>`,
      )
      .join("");
    out.splice(
      out.indexOf(steps[0]),
      0,
      htmlBlock(state, `<div class="guide-party-key">${key}</div>\n`),
    );
  } else {
    for (const step of steps) step.meta.party = "";
  }
  state.tokens = out;
}

/** Whether an inline token holds one image and nothing else. */
function isSoleImage(inline) {
  const children = (inline?.children ?? []).filter(
    (child) => !(child.type === "text" && child.content.trim() === ""),
  );
  return children.length === 1 && children[0].type === "image";
}

// The About page: the institute's logo on a plate, and each `###` person with
// their portrait beside their text.
function aboutLayout(state) {
  const { tokens } = state;
  const logo = tokens.findIndex(
    (token, index) =>
      token.type === "paragraph_open" &&
      token.level === 0 &&
      isSoleImage(tokens[index + 1]) &&
      /mdi-logo\.png$/.test(
        tokens[index + 1].children
          .find((child) => child.type === "image")
          ?.attrGet("src") ?? "",
      ),
  );
  if (logo !== -1) {
    tokens[logo].tag = "div";
    tokens[logo].attrJoin("class", "guide-logo-plate");
    tokens[logo + 2].tag = "div";
  }

  const out = [];
  for (let index = 0; index < tokens.length;) {
    const token = tokens[index];
    if (!(isSectionHeading(token) && token.tag === "h3")) {
      out.push(token);
      index++;
      continue;
    }
    let end = index + 1;
    while (end < tokens.length && !isSectionHeading(tokens[end])) end++;
    const section = tokens.slice(index, end);
    const portrait =
      section[3]?.type === "paragraph_open" && isSoleImage(section[4])
        ? section.splice(3, 3)
        : [];
    for (const paragraph of [portrait[0], portrait[2]]) {
      if (paragraph) paragraph.hidden = true;
    }
    out.push(
      htmlBlock(state, '<div class="guide-person">\n'),
      ...portrait,
      htmlBlock(state, "<div>\n"),
      ...section,
      htmlBlock(state, "</div>\n</div>\n"),
    );
    index = end;
  }
  state.tokens = out;
}

/** Whether an inline token holds links and nothing else. */
function isOnlyLinks(inline) {
  let depth = 0;
  let links = 0;
  for (const child of inline?.children ?? []) {
    if (child.type === "link_open") {
      depth++;
      links++;
    } else if (child.type === "link_close") {
      depth--;
    } else if (depth === 0 && !/^(text|softbreak)$/.test(child.type)) {
      return false;
    } else if (depth === 0 && child.content.trim() !== "") {
      return false;
    }
  }
  return links > 0;
}

// The home page: each run of `###` sections under a `##` heading is a row of
// cards, one card for each section.
function homeLayout(state) {
  const { tokens } = state;
  const isCardHeading = (token) =>
    token !== undefined && isSectionHeading(token) && token.tag === "h3";
  const out = [];
  for (let index = 0; index < tokens.length;) {
    if (!isCardHeading(tokens[index])) {
      out.push(tokens[index]);
      index++;
      continue;
    }
    out.push(htmlBlock(state, '<div class="guide-cards">\n'));
    while (isCardHeading(tokens[index])) {
      let end = index + 1;
      while (end < tokens.length && !isSectionHeading(tokens[end])) end++;
      out.push(
        htmlBlock(state, '<div class="guide-card">\n'),
        ...tokens.slice(index, end),
        htmlBlock(state, "</div>\n"),
      );
      index = end;
    }
    out.push(htmlBlock(state, "</div>\n"));
  }
  state.tokens = out;
}

// The figure beside the home page's title: each organization's list as a
// circle, the people on both lists in the overlap, and under it the three
// results an exchange can return.
function figureSvg() {
  const sans = 'font-family="var(--sans)"';
  const label = `${sans} font-size="11" font-weight="650" letter-spacing="0.6" fill="var(--secondary)"`;
  const name = `${sans} font-size="13" fill="var(--secondary)" text-anchor="middle"`;
  const note = `${sans} font-size="11.5" fill="var(--secondary)"`;
  const lock = (x, y) =>
    `<path d="M${x + 2.5} ${y + 6}v-2.5a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="var(--accent)" stroke-width="1.6"/><rect x="${x}" y="${y + 6}" width="12" height="9" rx="1.5" fill="var(--accent)"/>`;
  const results = [
    ["How many", "A count, no names", 5, 118],
    ["Who they are", "Your matching records", 129, 130],
    ["Plus agreed fields", "Who and specified columns", 265, 150],
  ];
  const parts = [
    `<rect x="14" y="4" width="10" height="10" fill="var(--accent)"/><text x="31" y="13" ${label}>YOUR LIST</text>`,
    `<rect x="251" y="5" width="9" height="9" fill="none" stroke="var(--accent)" stroke-width="2"/><text x="267" y="13" ${label}>YOUR PARTNER'S LIST</text>`,
    '<circle cx="150" cy="130" r="104" fill="var(--column)" stroke="var(--rule)" stroke-width="1.5"/>',
    '<circle cx="270" cy="130" r="104" fill="var(--column)" stroke="var(--rule)" stroke-width="1.5"/>',
    '<circle cx="270" cy="130" r="104" fill="var(--accent)" clip-path="url(#guide-figure-overlap)"/>',
    '<circle cx="150" cy="130" r="104" fill="none" stroke="var(--rule)" stroke-width="1.5"/>',
    `<text x="100" y="124" ${name}>Ana R.</text><text x="100" y="148" ${name}>Lee T.</text>`,
    `<text x="320" y="124" ${name}>Priya N.</text><text x="320" y="148" ${name}>Joe M.</text>`,
    `<text x="210" y="135" ${sans} font-size="13.5" font-weight="650" fill="var(--on-accent)" text-anchor="middle">Sam O.</text>`,
    `${lock(14, 246)}<text x="32" y="259" ${note}>Encrypted on your machine</text>`,
    `${lock(232, 246)}<text x="250" y="259" ${note}>Encrypted on their machine</text>`,
    '<path d="M210 222V276M64 312V302H340V312M194 302V312" fill="none" stroke="var(--accent)" stroke-width="1.5"/>',
    `<rect x="106" y="279" width="208" height="18" fill="var(--column)"/><text x="210" y="292" ${note} text-anchor="middle">You and your partner choose one:</text>`,
    ...results.map(([title, detail, x, width]) => {
      const middle = x + width / 2;
      return (
        `<rect x="${x}" y="312" width="${width}" height="54" rx="2" fill="var(--surface)" stroke="var(--rule)"/>` +
        `<text x="${middle}" y="335" ${sans} font-size="12.5" font-weight="650" fill="var(--ink)" text-anchor="middle">${title}</text>` +
        `<text x="${middle}" y="353" ${sans} font-size="10.5" fill="var(--secondary)" text-anchor="middle">${detail}</text>`
      );
    }),
  ];
  return (
    '<figure class="guide-figure"><svg viewBox="0 0 420 372" role="img" aria-labelledby="guide-figure-title guide-figure-desc">' +
    '<title id="guide-figure-title">Two lists compared</title>' +
    "<desc id=\"guide-figure-desc\">Two overlapping circles, one for each organization's list. The overlap is the people on both lists. Each list is encrypted on its owner's machine, and the two organizations choose one result: how many people are on both lists, who they are, or who they are plus the fields you agreed to share.</desc>" +
    '<defs><clipPath id="guide-figure-overlap"><circle cx="150" cy="130" r="104"/></clipPath></defs>' +
    parts.join("") +
    "</svg><figcaption>Each list is encrypted on its owner's machine. The comparison finds the people on both lists, and everyone else's records stay where they are.</figcaption></figure>"
  );
}

/** The ledger: the front-matter rows, the page's sections and what is next. */
function ledgerHtml(state, md, group) {
  const frontmatter = state.env?.frontmatter ?? {};
  const row = (label, html) =>
    `<div class="guide-ledger-row"><dt>${label}</dt><dd>${html}</dd></div>`;
  const rows = LEDGER_ROWS.filter(
    ([key]) => typeof frontmatter[key] === "string",
  ).map(([key, label]) => {
    const value = frontmatter[key];
    return row(
      label,
      key === "reader" ? escapeHtml(value) : md.renderInline(value, state.env),
    );
  });
  const contents = [];
  state.tokens.forEach((token, index) => {
    const id = token.attrGet("id");
    if (token.type !== "heading_open" || token.level !== 0) return;
    if (token.tag !== "h2" || !id) return;
    const text = inlineText(state.tokens[index + 1]);
    contents.push(
      `<li><a href="#${escapeHtml(id)}">${escapeHtml(text)}</a></li>`,
    );
  });
  if (contents.length > 0) {
    rows.push(
      row("On this page", `<ul class="guide-toc">${contents.join("")}</ul>`),
    );
  }
  if (typeof frontmatter.next === "string") {
    rows.push(row("Next", md.renderInline(frontmatter.next, state.env)));
  }
  if (rows.length === 0) return "";
  const heading = group ? `<h2>${escapeHtml(group)}</h2>` : "";
  return `<div class="guide-ledger">${heading}<dl>${rows.join("")}</dl></div>`;
}

// Above the title, the page's group; the paragraph under the title is its
// lede, and below that the ledger, shown there only on a narrow screen. The
// ledger's HTML is kept in the front matter for the layout's ledger column.
// The home page's title and lede sit beside the figure instead, with a
// paragraph of links under the lede drawn as buttons, the first one filled.
function insertHeader(state, md, path) {
  const { tokens } = state;
  const title = tokens.findIndex(
    (token) =>
      token.type === "heading_open" && token.tag === "h1" && token.level === 0,
  );
  if (title === -1) return;
  let after = title + 3;
  if (tokens[after]?.type === "paragraph_open") {
    if (tokens[after].tag === "p")
      tokens[after].attrJoin("class", "guide-lede");
    after += 3;
  }
  if (path === HOME) {
    if (
      tokens[after]?.type === "paragraph_open" &&
      isOnlyLinks(tokens[after + 1])
    ) {
      tokens[after].attrJoin("class", "guide-actions");
      tokens[after + 1].children
        .filter((child) => child.type === "link_open")
        .forEach((link, at) =>
          link.attrJoin("class", at === 0 ? "btn fill" : "btn"),
        );
      after += 3;
    }
    tokens.splice(
      after,
      0,
      htmlBlock(state, `</div>\n${figureSvg()}\n</div>\n`),
    );
    tokens.splice(
      title,
      0,
      htmlBlock(
        state,
        '<div class="guide-landing"><div><p class="guide-eyebrow">Open-source software from Georgetown University</p>\n',
      ),
    );
    return;
  }
  const group = groupOf(path);
  const ledger = ledgerHtml(state, md, group);
  state.env.frontmatter = { ...state.env.frontmatter, guideLedger: ledger };
  if (ledger) {
    tokens.splice(
      after,
      0,
      htmlBlock(state, `<div class="guide-inline-ledger">${ledger}</div>\n`),
    );
  }
  if (group) {
    tokens.splice(
      title,
      0,
      htmlBlock(state, `<p class="guide-eyebrow">${escapeHtml(group)}</p>\n`),
    );
  }
}

/** Add the guide markup to a markdown-it instance. */
export function guideMarkdown(md) {
  md.block.ruler.before("fence", "guide_tabs", tabsBlock, {
    alt: ["paragraph", "reference", "blockquote", "list"],
  });
  md.renderer.rules.guide_tabs_open = (tokens, index) => {
    const { group, names } = tokens[index].meta;
    return `<GuideTabs group="${escapeHtml(group)}" names="${escapeHtml(names.join("|"))}">\n`;
  };
  md.renderer.rules.guide_tabs_close = () => "</GuideTabs>\n";
  md.renderer.rules.guide_pane_open = (tokens, index) =>
    `<template #pane-${tokens[index].meta.index}>\n`;
  md.renderer.rules.guide_pane_close = () => "</template>\n";
  md.renderer.rules.guide_step_open = (tokens, index) => {
    const { party, first, last, screen, nextScreen } = tokens[index].meta;
    const classes = ["guide-step"];
    if (first) classes.push("first");
    if (last) classes.push("last");
    if (screen) classes.push("has-screen");
    if (nextScreen) classes.push("next-screen");
    const partyAttribute = party ? ` data-party="${party}"` : "";
    return `<section class="${classes.join(" ")}"${partyAttribute}>\n`;
  };
  md.renderer.rules.guide_step_close = () => "</section>\n";
  md.core.ruler.push("alcove_guides", (state) => {
    if (state.inlineMode || !isGuide(state.env)) return;
    const path = pagePath(state.env) ?? "";
    markParagraphs(state);
    markTables(state, path === GUIDES_HOME);
    wrapSteps(state);
    if (path === ABOUT) aboutLayout(state);
    if (path === HOME) homeLayout(state);
    insertHeader(state, md, path);
  });
}

/**
 * Page data for a page in the guide layout: the `guide` front-matter entry the
 * layout is drawn from, holding the page's path, group, class and ledger. The
 * `next` row is the guide's own and shown in its ledger.
 */
export function guidePageData(pageData) {
  const source = pageData.filePath ?? pageData.relativePath;
  if (!isGuideLayoutPage(source)) return;
  const { guideLedger, ...frontmatter } = pageData.frontmatter;
  delete frontmatter.next;
  frontmatter.guide = {
    path: source,
    group: groupOf(source) ?? "",
    pageClass: source === ABOUT ? "about" : source === HOME ? "home" : "",
    ledger: typeof guideLedger === "string" ? guideLedger : "",
  };
  pageData.frontmatter = frontmatter;
}
