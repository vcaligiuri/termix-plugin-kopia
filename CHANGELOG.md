# Changelog

## 1.1.0

### Added

- Dynamic repository slots via `kopiaReposJson` (starting conceptually at 3 slots, add/remove supported).
- Optional `kopiaReposConfigFile` loader for file-based repository definitions without baking secrets into the plugin.
- `GET /repos` endpoint returning configured slot metadata (`id`, `label`, `source`, `enabled`).

### Changed

- Keep public manifest/locale defaults free of environment-specific hosts or credentials.

## 1.0.4

### Changed

- Add UI-configurable Repo 1, Repo 2, and Repo 3 settings (label, URL, username, password) in `manifest.json` and `locales/en.json`.
- Generalize `getKopiaConfig` in `src/backend/routes.ts` with legacy/env fallbacks while keeping `ctx.fetch` SSRF checks.

## 1.0.3

### Changed

- Remove unused capabilities (`db:own`, `process:spawn`, `network:sockets`, `operations:provide`) from `manifest.json`.

## 1.0.2

### Changed

- Require `ctx` in `kopiaApi` and pass it from all route handlers so outbound requests always use `ctx.fetch`.

## 1.0.1

### Changed

- Route outbound Kopia API and object download requests through `ctx.fetch`.
- Add `network:outbound` capability, align admin settings keys, and fix the `docs` URL in `manifest.json`.

## 1.0.0

### Added

- A tab with notes
- One admin setting
- One table with migrations for SQLite, PostgreSQL and MySQL
