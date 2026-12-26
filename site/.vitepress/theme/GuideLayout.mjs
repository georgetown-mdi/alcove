// @ts-check
// The layout of the guides under site/guides/ and the project pages under
// site/: a top bar, the rail of pages, the page on its sheet and the page
// ledger beside it. The home page has no rail and takes the full width. The menus list those pages and, under About, one link to
// the documentation; site/.vitepress/guides.mjs writes the page markup and the
// ledger's HTML, and config.mjs passes the menu as `themeConfig.guideSections`.

import { Content, useData, useRouter } from "vitepress";
import { computed, defineComponent, h } from "vue";

/**
 * @typedef {{ title: string, link: string, path: string }} GuidePage
 * @typedef {{ group: string, topNav: boolean, pages: GuidePage[] }} GuideSection
 */

/** The link to the reference documentation, listed last in the About group. */
const DOCUMENTATION_LINK = { title: "Documentation", link: "/docs/" };

/** @param {GuideSection} section */
function hasDocumentationLink(section) {
  return section.group === "About";
}

/** The end of the accessible name of a link that opens a new tab. */
function newTab() {
  return h("span", { class: "visually-hidden" }, " (opens in a new tab)");
}

/** @param {string} href @param {string} text */
function externalLink(href, text) {
  return h("a", { href, target: "_blank", rel: "noopener" }, [text, newTab()]);
}

export default defineComponent({
  name: "GuideLayout",
  setup() {
    const { frontmatter, theme } = useData();
    const router = useRouter();
    const guide = computed(() => frontmatter.value.guide);
    /** @type {import("vue").ComputedRef<GuideSection[]>} */
    const sections = computed(() => theme.value.guideSections ?? []);
    function topBar() {
      return h("header", { class: "top" }, [
        h("div", { class: "band stripe" }),
        h("div", { class: "inner" }, [
          h("a", { class: "wordmark", href: "/" }, [
            h("span", { class: "mark" }),
            "Alcove",
          ]),
          h(
            "nav",
            { class: "topnav", "aria-label": "Sections" },
            sections.value
              .filter((section) => section.topNav)
              .map((section) =>
                h(
                  "a",
                  {
                    href: section.pages[0].link,
                    "aria-current":
                      section.group === guide.value.group ? "true" : "false",
                  },
                  section.group,
                ),
              ),
          ),
          h("span", { class: "spacer" }),
          h(
            "a",
            {
              class: "btn fill",
              href: theme.value.webAppUrl,
              target: "_blank",
              rel: "noopener",
            },
            ["Open the web app", newTab()],
          ),
        ]),
      ]);
    }

    function rail() {
      return h(
        "aside",
        { class: "rail", "aria-label": "Pages" },
        sections.value.map((section) =>
          h("div", { class: "group" }, [
            h("h2", section.group),
            h("ul", [
              ...section.pages.map((page) =>
                h("li", [
                  h(
                    "a",
                    {
                      href: page.link,
                      "aria-current":
                        page.path === guide.value.path ? "page" : "false",
                    },
                    page.title,
                  ),
                ]),
              ),
              ...(hasDocumentationLink(section)
                ? [
                    h("li", [
                      h(
                        "a",
                        {
                          href: DOCUMENTATION_LINK.link,
                          "aria-current": "false",
                        },
                        DOCUMENTATION_LINK.title,
                      ),
                    ]),
                  ]
                : []),
            ]),
          ]),
        ),
      );
    }

    function picker() {
      return h("div", { class: "picker" }, [
        h("label", { class: "eyebrow", for: "guide-page-picker" }, "Page"),
        " ",
        h(
          "select",
          {
            id: "guide-page-picker",
            onChange: (/** @type {Event} */ event) => {
              const select = /** @type {HTMLSelectElement} */ (event.target);
              void router.go(select.value);
            },
          },
          sections.value.map((section) =>
            h("optgroup", { label: section.group }, [
              ...section.pages.map((page) =>
                h(
                  "option",
                  {
                    value: page.link,
                    selected: page.path === guide.value.path,
                  },
                  page.title,
                ),
              ),
              ...(hasDocumentationLink(section)
                ? [
                    h(
                      "option",
                      { value: DOCUMENTATION_LINK.link, selected: false },
                      DOCUMENTATION_LINK.title,
                    ),
                  ]
                : []),
            ]),
          ),
        ),
      ]);
    }

    function footer() {
      const REPOSITORY_URL = theme.value.repositoryUrl;
      return h("footer", { class: "foot" }, [
        h(
          "span",
          "Alcove is built at Georgetown University's Massive Data Institute.",
        ),
        h("a", { href: "/about" }, "About"),
        h("a", { href: "/contact" }, "Contact"),
        externalLink(REPOSITORY_URL, "GitHub"),
        externalLink(`${REPOSITORY_URL}/releases`, "Releases"),
        h("a", { href: "/CHANGELOG" }, "Changelog"),
        h("a", { href: "/SECURITY" }, "Security"),
        h("a", { href: "/CONTRIBUTING" }, "Contributing"),
        h("a", { href: "/LICENSE" }, "Apache License 2.0"),
      ]);
    }

    return () => {
      const ledger = guide.value.ledger;
      const isHome = guide.value.pageClass === "home";
      return h("div", { class: "guide-site" }, [
        h(
          "a",
          {
            class: "skip-link",
            href: "#guide-main",
            onClick: () => document.getElementById("guide-main")?.focus(),
          },
          "Skip to content",
        ),
        topBar(),
        h(
          "div",
          { class: isHome ? "frame home" : ledger ? "frame" : "frame wide" },
          [
            isHome ? null : rail(),
            h("main", { class: "sheet", id: "guide-main", tabindex: -1 }, [
              picker(),
              h(Content, {
                class: ["doc", guide.value.pageClass],
              }),
              footer(),
            ]),
            ledger
              ? h("aside", {
                  class: "ledger-col",
                  "aria-label": "This page",
                  innerHTML: ledger,
                })
              : null,
          ],
        ),
      ]);
    };
  },
});
