# 0003. Clinical navigation uses paths under `/pro/`

- Date: 2026-11-29
- Status: Accepted

## Context

The clinical app and the public patient site share one origin. The clinical PWA’s service worker
must not control `/`, booking, or legal pages. Patient doors need shareable real paths
(`/rdv/<siteId>`, `/annuaire?…`). The clinical shell used to navigate with hash fragments
(`/pro/#/compte`, `#/home`), which mixed two address styles and made the account door look like an
anchor rather than a page.

## Decision

Under `/pro/`, every door and shell screen is a **pathname** (`/pro/compte`, `/pro/platform`,
`/pro/home`, …), written with the History API. `/pro/` remains the product and deploy boundary
(clinical `index.html` + service-worker scope), not a role prefix in the RBAC sense. Patient
surfaces stay on `patient.html` with real paths outside `/pro/`. Legacy hashes redirect once to
the equivalent path. Chart and patient ids never appear in the clinical address.

## Alternatives not taken

- **Drop `/pro/` and put clinical routes at the origin root.** The service worker would again risk
  capturing public doors; the denylist and dual-bundle split exist to prevent that.
- **Move `/compte` onto the patient bundle.** Would pull ecosystem code into the lean patient build
  or duplicate it, and break the in-memory hand-off into the clinical shell.
- **Keep hash for shell tabs only.** Still two conventions for one document.

## Consequences

- Nginx and Vite serve `index.html` for every extension-less path under `/pro/`.
- `/compte` redirects to `/pro/compte`. Bookmarks with `#/compte` or `#/home` are migrated.
- One module (`proRoute`) owns parse and navigate; doors and the workspace share it.
