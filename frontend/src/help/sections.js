/**
 * The sections of help, as Home lists them. Each folder of help/ is one, under a `## ` heading of
 * help/README.md: `title` is the heading's text and `heading` its id. This page is the open page's
 * own help, which Home draws first. A file's section is its place in help, which the breadcrumb
 * names (helpSection in ./index.js). Plain data, so drift check 741 reads it too.
 */
export const HELP_SECTIONS = [
  { folder: 'site', title: 'Site', heading: 'site' },
  { folder: 'guides', title: 'Guides', heading: 'guides' },
  { folder: 'pages', title: 'Pages', heading: 'pages' },
]

export const THIS_PAGE_SECTION = { title: 'This page', heading: 'this-page' }
