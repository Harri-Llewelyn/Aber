# Accessibility

This page says how accessible Aber's dashboard is today. It is for two readers: someone deciding
whether Aber suits their site, and a contributor about to change a component. It is a statement of
what is true and where each fact is kept, not a claim of conformance.

## What it covers

**The dashboard**, its sign-in page included, and **its help centre**.

A site also reaches other projects' pages from Aber: Grafana, Node-RED, the forge (Gitea), the API
reference (Swagger UI) and Supabase Studio. Their accessibility is their own, and this page does
not cover them.

## The aim

The aim is [WCAG 2.2](https://www.w3.org/TR/WCAG22/) at level AA. **The dashboard has not been
audited against it.** What follows is what is done and checked so far, and what is not.

## What is checked, and by what

Each item names what holds it. A test or a lint rule fails the build when the item stops being
true. An item held only by a rule in [`frontend/README.md`](frontend/README.md) is a practice that
review keeps, not a check.

- **Contrast.** The theme's text colours meet WCAG AA in both themes: 4.5:1, or 3:1 for large
  text and icons. `themeContrast.test.js` computes the ratios from `App.css`.
  `railDangerContrast.test.js` does the same for the sidebar's alert counts. The first test also
  holds a floor for text size: nothing is set smaller than 11px. See
  [*Theming*](frontend/README.md#theming).
- **Dialogs keep the focus.** A dialog takes the focus when it opens, and gives it back to what
  opened it when it closes. `modalFocus.test.jsx` holds both. While it is open, Tab and Shift+Tab
  stay inside it, and the page behind cannot be reached. That part is the browser's: a dialog is a
  native `<dialog>` opened with `showModal()`. The same test holds that it opens that way, but no
  test runs a real browser to watch the focus stay inside. See
  [*A dialog takes focus*](frontend/README.md#a-dialog-takes-focus).
- **The keyboard sees what the pointer sees.** Keyboard focus opens the sidebar at once, and shows
  a control's tooltip at once. `sidebar.test.jsx` and `tooltipWrapper.test.jsx` hold both. See
  [*The rail opens when the pointer rests on it*](frontend/README.md#the-rail-opens-when-the-pointer-rests-on-it)
  and [*Tooltips*](frontend/README.md#tooltips).
- **The markup names, labels and roles what it draws.** `npm run lint:js` runs
  `eslint-plugin-jsx-a11y`'s recommended rules over `frontend/src`. They fail an image with no alt
  text, a link with no content, a role with a required attribute missing, and an ARIA attribute its
  role does not take. Seven rules the dashboard still breaks only warn for now: see *Known gaps*.
  `jsx-a11y.test.mjs` holds which rules are on. And `sharedComponentsAxe.test.jsx` runs axe-core over
  each shared component a page builds on, such as the dialog, the drawer and the tab strip, as it
  renders. Both read the markup. Neither can tell whether a page makes sense to someone using a
  screen reader, so neither is an audit. See [`docs/static-analysis.md`](docs/static-analysis.md)
  and [`docs/testing.md`](docs/testing.md).
- **A greyed button says why, to the keyboard too.** A button held for a reason keeps its Tab stop,
  shows the reason on hover and on focus, and does nothing when pressed: it is `aria-disabled`, not
  `disabled`. `heldButtonSaysWhy.test.jsx` holds it, and drift check 726 fails a button with a
  tooltip that is `disabled` for anything but its own running work. See
  [*A dialog says why it cannot go ahead*](frontend/README.md#a-dialog-says-why-it-cannot-go-ahead).
- **No browser tooltips.** A `title` tooltip never shows to a keyboard or on a touch screen, and
  screen readers read it unevenly. `npm run lint:js` fails a `title` on an HTML element in
  `frontend/src`, and `browser-tooltip.test.mjs` fails a file that turns the rule off. See
  [`docs/static-analysis.md`](docs/static-analysis.md).
- **Not colour alone.** A state is shown by an icon, a shape, a number or a word as well as its
  colour. In a drawer, a warning's icon has a shape of its own, and a screen reader hears
  *Problem* or *Warning*. `drawerOrder.test.jsx` holds the drawer. Elsewhere this is a practice:
  see [*Words and rules*](frontend/README.md#words-and-rules) and
  [*What sits where in a drawer*](frontend/README.md#what-sits-where-in-a-drawer).
- **Cut text is all there.** A line too long for its place ends in an ellipsis, and slides to show
  the rest on hover or keyboard focus. The whole text stays in the page, so a screen reader hears
  all of it. `overflowText.test.jsx` holds this, and drift check 614 holds that every cut line is
  drawn this way. See
  [*Cut text slides on hover or focus*](frontend/README.md#cut-text-slides-on-hover-or-focus).
- **Single-key shortcuts can be turned off.** `?`, `/`, `[` and `]` act on one key press, and speech
  input can type them by mistake (WCAG success criterion 2.1.4). Turn them off in Profile, under Appearance. The
  choice follows the person to any browser. `tabShortcuts.test.jsx` and `profile.test.jsx` hold
  it. See [*The toolbar*](frontend/README.md#the-toolbar) and the
  [Profile help](help/pages/profile.md).
- **Less motion when the system asks for it.** With the system's reduce-motion setting on, these
  stop moving:
  - the pulse of a firing alert, on the top bar's alert counter and on a plan's pin;
  - the progress line under the top bar, which stays as a still line;
  - the slide of a toast, and of the sidebar as it opens;
  - cut text, which no longer slides. A tooltip carries the whole text instead, or the line wraps:
    the sidebar's tabs, the top bar's search results and the schema picker;
  - the moving lines behind the sign-in page, drawn as one still picture.

  Tests hold four of these: the progress line (`asyncFeedback.test.jsx`), the alert counter
  (`navigationShell.test.jsx`), cut text (`overflowText.test.jsx`) and the sign-in page
  (`ambientPipeline.test.jsx`). The rest are rules in `App.css` that no test reads. **Some motion
  stays:** a dialog still slides up and fades in, a drawer still widens as it opens, and a few
  controls ease as they change, each in a quarter of a second or less. A loading spinner still
  turns.
- **The Audit Trail has a List view.** It is a table with a caption and column headers, an event a
  row, so a screen reader reads the events in order. `auditTrailListView.test.jsx` holds it. See
  [*The Audit Trail's views*](frontend/README.md#the-audit-trails-views).
- **A header that sorts shows its arrow at rest,** so the pointer is not needed to find it.
  `sortableTables.test.js` holds that no rule hides the arrow, and `themeContrast.test.js` that it
  meets 3:1. See [*Table and Row Conventions*](frontend/README.md#table-and-row-conventions).

## Known gaps

- **Seven of jsx-a11y's rules only warn, and only the shared components run axe.** The dashboard
  still breaks those rules, for example with a focusable element that has no role, or a label tied
  to no field. No page's own test runs axe yet
  ([#1873](https://github.com/Harri-Llewelyn/Aber/issues/1873)).
- **No review against WCAG 2.2 AA as a whole, and no screen-reader walkthrough on record**
  ([#1828](https://github.com/Harri-Llewelyn/Aber/issues/1828)).
- **Some motion stays when the system asks for less:** a dialog's entrance, a drawer's widening and
  the loading spinner (above)
  ([#1828](https://github.com/Harri-Llewelyn/Aber/issues/1828)).
- **The dashboard is in English only**
  ([#446](https://github.com/Harri-Llewelyn/Aber/issues/446)).

## Reporting a barrier

If something in the dashboard stops you, open a
[bug report](https://github.com/Harri-Llewelyn/Aber/issues/new?template=bug_report.yml) and choose
**React dashboard** under *Which part*. Say:

- what you were using: the browser, and the screen reader or other assistive technology, with
  their versions;
- what you were trying to do, and what stopped you.

## For contributors

A change to a component follows [`frontend/README.md`](frontend/README.md). Read
[*Words and rules*](frontend/README.md#words-and-rules) first, then the section for what you are
changing: [*Tooltips*](frontend/README.md#tooltips),
[*A dialog takes focus*](frontend/README.md#a-dialog-takes-focus),
[*Cut text slides on hover or focus*](frontend/README.md#cut-text-slides-on-hover-or-focus),
[*What sits where in a drawer*](frontend/README.md#what-sits-where-in-a-drawer) or
[*Theming*](frontend/README.md#theming) for a colour. A new colour passes `themeContrast.test.js` in
both themes. Drift check 700 fails if a test, drift check or section this page names is renamed or
removed.
