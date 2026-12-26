# Kopia for Termix (`kopia-backups`)

Browse Kopia snapshots in a collapsible directory tree, mount and unmount safely, trigger manual backups, and view status across local, S3/B2, and custom repositories—on both Termix desktop and the Termix mobile app (web view).

## Features

- **Collapsible Directory Tree** default view grouped by actual Kopia `user@hostname` snapshot owners.
- **Ghost-mount resilience** — automatically clears stale mounts when Kopia reports `404`, `not found`, `already gone`, or `not mounted`.
- **Multi-repository support** — Local, read-only S3/B2, and optional 3rd repository settings.
- **Manual snapshots & status** — trigger backups and monitor snapshot status from one view.
- **Termix Mobile ready** — runs as a `webview` plugin on phone and tablet.

## Configuration

### Environment Variables

| Variable                | Description                                                 |
| ----------------------- | ----------------------------------------------------------- |
| `KOPIA_API_URL`         | Base HTTP URL for the primary (Local) Kopia server API      |
| `KOPIA_API_USER`        | Username for authenticating against the Kopia server API    |
| `KOPIA_API_PASS`        | Password for authenticating against the Kopia server API    |
| `KOPIA_B2_API_URL`      | Base HTTP URL for the read-only second (S3/B2) Kopia server |
| `KOPIA_SERVER_PASSWORD` | Fallback password if `KOPIA_API_PASS` is unset              |

### Admin Settings (Settings → Plugins → Kopia)

| Key             | Description                                                                      |
| --------------- | -------------------------------------------------------------------------------- |
| `kopiaBin`      | Path or binary name for the Kopia CLI (default: `kopia`)                         |
| `configFile`    | Optional explicit path to `repository.config`                                    |
| `repo3Name`     | Optional display name for a third Kopia server                                   |
| `repo3Url`      | Optional base HTTP URL for a third Kopia server (e.g. `http://kopia-host:51517`) |
| `repo3Password` | Optional server password for the third Kopia server                              |

## Development

```bash
npm install
npm run typecheck
npm run validate
npm run build
npm run pack
```

## License

Apache-2.0
