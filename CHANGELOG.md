# Changelog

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
