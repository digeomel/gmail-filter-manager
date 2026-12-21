<img src="static/icons/icon.svg" alt="" width="96" height="96">

# Gmail Filter Manager for Thunderbird

Manage your Gmail **server-side** filters from inside Thunderbird: list, search, create, edit,
duplicate, delete, and import/export in Gmail's own `mailFilters.xml` format.

Homepage: <https://digeomel.github.io/gmail-filter-manager/> ·
[Privacy policy](PRIVACY.md)

- Toolbar button **Gmail Filters** opens the manager in a tab.
- Long `a OR b OR "Some Name"` lists are shown and edited as chips: type and press Enter, paste a
  whole list, double-click a chip to edit it, or switch the field to plain text. Fields that are
  more than a plain list of alternatives stay as text.
- **Also apply to existing messages** when creating or editing a filter: in the Inbox and/or
  any labels you pick (or All Mail). You see how many messages match and confirm before anything
  changes; the filter's label changes (archive, mark read, star, label, category, delete) are
  applied in one batch. Forwarding only affects new mail, as in Gmail.
- Right-click one or more messages → **Gmail filters**:
  - **Create filter from message…** pre-fills the sender (or the mailing list, when the message
    has a `List-Id`);
  - **Add sender address to a filter…** / **Add sender name to a filter…** pick an existing filter
    with a "From" list (filters sharing the sender's domain first) and add the sender(s) to it,
    for review before saving.
- Flags filters that share identical criteria; skips exact duplicates on import.
- Multiple Google accounts: connect each once, switch with the account picker. Gmail addresses
  configured in Thunderbird are offered as one-click sign-ins, the message context menu uses the
  account the message belongs to, and **Copy to…** copies a filter to another account
  (labels matched by name, created if missing).

## How it talks to Google

Each user connects the add-on to **their own Google Cloud OAuth client** ("bring your own client").
The add-on uses the OAuth authorization-code flow with PKCE through `browser.identity.launchWebAuthFlow`
and calls the Gmail API directly from Thunderbird. There is no server; tokens stay in the
extension's local storage.

Scopes: `gmail.settings.basic` (filters) and `gmail.labels` (label names / creating labels),
plus `openid email` to know which account signed in. `gmail.modify` is optional: it is requested
per account (incremental authorization) only the first time you apply a filter to existing
messages, and used only to list matching message IDs and change their labels. Tokens and granted
scopes are stored per account.

Thunderbird permissions: `identity`, `storage`, `menus`, `messagesRead` (sender and List-Id of the
right-clicked message) and `accountsRead` (which account a message belongs to, and which Gmail
addresses to offer for sign-in).

The default client type is **Desktop app**, using the loopback redirect
`http://127.0.0.1/mozoauth2/<hash>` that Gecko intercepts (no local server is involved).
**Web application** clients also work: register the `https://<hash>.extensions.allizom.org/` URL the
setup page shows. The hash is derived from the add-on ID in `manifest.json`; changing the ID changes
the redirect URL.

### Google Cloud setup (once per user, also shown in the add-on)

1. Create a project in the Google Cloud Console.
2. Enable the **Gmail API**.
3. Google Auth Platform → Branding: app name, your support email, and for
   **Application home page** `https://digeomel.github.io/gmail-filter-manager/` and
   **Application privacy policy link** `https://digeomel.github.io/gmail-filter-manager/privacy.html`.
   Then Audience: **External**, then **Publish app**.
   (In "Testing", only addresses listed under Audience → Test users can sign in, and Google
   expires their authorizations after 7 days.)
4. Data Access → Add or remove scopes → "Manually add scopes", paste the full URLs
   `https://www.googleapis.com/auth/gmail.settings.basic` and
   `https://www.googleapis.com/auth/gmail.labels`, add them to the table, tick and save.
   Optional, for applying filters to existing messages: also add
   `https://www.googleapis.com/auth/gmail.modify`.
5. Clients → create a **Desktop app** client → paste ID and secret into the add-on.

At sign-in Google shows "Google hasn't verified this app". That is expected for a personal client:
choose Advanced → Go to (app).

## Development

```sh
npm install
npm run typecheck   # tsc, no emit
npm test            # pure logic tests (filter model, descriptions, XML round trip)
npm run build       # esbuild → dist/
npm run watch       # rebuild on change
npm run package     # dist/ → web-ext-artifacts/gmail-filter-manager-<version>.xpi
```

Thunderbird only runs JavaScript: `src/*.ts` is bundled by esbuild into `dist/background.js` and
`dist/manager.js` (IIFE, target Firefox/Thunderbird 128). `static/` (manifest, HTML, CSS, icon) is
copied as-is.

**Try it:** Add-ons and Themes (Ctrl+Shift+A) → gear icon → *Debug Add-ons* →
*Load Temporary Add-on…* → pick `dist/manifest.json`. Use *Reload* there after `npm run build`
(or keep `npm run watch` running). Temporary add-ons are unloaded when Thunderbird restarts.

**Install:** Tools → Add-ons and Themes → gear menu → *Install Add-on From File…* → the `.xpi`.
Unsigned add-ons install permanently only in builds that allow it (Developer/Daily, or with
`xpinstall.signatures.required = false` where honoured). Otherwise sign it through
addons.thunderbird.net (listed or unlisted/self-distributed).

## Publishing on addons.thunderbird.net

The code is bundled, so reviewers need the source: upload a zip of this folder (without
`node_modules/`, `dist/`, `web-ext-artifacts/`) together with these build steps:
`npm ci && npm run package` (Node 20+).

## Homepage

`docs/` is the GitHub Pages site (Settings → Pages → Deploy from branch `main`, folder `/docs`);
`docs/privacy.html` mirrors `PRIVACY.md`.

## Project layout

```
src/
  background.ts       toolbar button, message context menu, opens/focuses the manager tab
  manager.ts          the manager UI (setup, sign-in, list, editor, import/export)
  lib/auth.ts         OAuth (PKCE, refresh, revoke), redirect URL helpers
  lib/gmail.ts        Gmail API client bound to one account (filters, labels)
  lib/importFilters.ts  create filters in an account (import, copy between accounts)
  lib/applyFilter.ts  find existing messages matching a filter (per label) to apply it to
  lib/filterModel.ts  filter ⇄ form mapping, validation, duplicate keys
  lib/filterXml.ts    mailFilters.xml export/import
  lib/describe.ts     human-readable criteria/actions
  lib/terms.ts        OR lists ⇄ chip terms
  types/browser.d.ts  minimal typings for the MailExtension APIs used
static/               manifest.json, manager.html, manager.css, icons
tests/                logic tests (run in Node)
```

## Known limits

- Gmail's API cannot update a filter: edits are "create new, then delete old" (shown in the editor).
- Forwarding only works to addresses already verified in Gmail settings.
- Gmail's XML format cannot express "remove a user label"; such actions are left out of exports.
- Each Google account must approve the app once. Google Workspace accounts may be blocked from
  unverified apps by their admin.
