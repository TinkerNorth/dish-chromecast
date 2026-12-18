# Contributing to the Satellite Cast Receiver

Thank you for your interest in contributing. This repository follows TinkerNorth engineering standards: small pure modules, immutable data, dependency injection, zero suppressions, tests instead of comments, and transparent supply-chain practices.

## Prerequisites

- **Node.js 24+** (matching `.nvmrc`)
- **Python 3.12+** (for the repository's consistency, suppression and security helper scripts)
- **Playwright Chromium** (installed with `npx playwright install chromium` for the end-to-end tests)
- Optional local security scanners: `osv-scanner` and `gitleaks`

## Local Setup

```sh
git clone https://github.com/TinkerNorth/satellite-chromecast.git
cd satellite-chromecast
npm ci
npm run hooks:install
```

Installing the git hooks sets `core.hooksPath=.githooks`, which runs Prettier, ESLint, TypeScript, Stylelint, the action-pin lint, the allowlist expiry check, the zero-suppression check and `CHANGELOG.md` validation on every commit.

## Coding Standards

- **Immutability by default**: Keep messages, reports and state frozen (`Object.freeze`). Never mutate a message a sender delivered.
- **One-way layering, no circular imports**: Pure logic lives in `src/domain/`, device probes in `src/probe/`, the CAF adapter in `src/cast/`, DOM output in `src/ui/` and wiring in `src/app/`. `import-x/no-cycle` rejects circular imports. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **No globals, no `innerHTML`, no suppressions**: Pass the browser scope and ports in through factories instead of reading `window` inside modules, build DOM with `textContent`, `createElement` and `replaceChildren`, and never add `eslint-disable`, `stylelint-disable`, `shellcheck disable`, `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `as any`, `noqa` or `type: ignore`; `scripts/check_no_suppressions.py` enforces this.
- **Chrome 90 floor**: The build targets Chrome 90 and TypeScript's library is held at ES2021. Feature-detect every API a Cast device may lack; the probe's `ProbeScope` type marks those as optional.
- **Tests instead of comments**: Express invariants and edge cases as unit and end-to-end tests. Keep JSDoc accurate on declared functions, as ESLint enforces.
- **Coverage**: Vitest V8 coverage must stay at **100% statements, branches, functions and lines**. On Windows, open the repository through an upper-case drive letter (`D:\...`, not `d:\...`): Vitest miscounts branches when the working directory's drive letter is lower case.

## Verification Commands

| Command                                                     | Purpose                                                                           |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `npm run format`                                            | Format all supported files with Prettier                                          |
| `npm run lint`                                              | Run the Prettier check, ESLint (`--max-warnings=0`), `tsc --noEmit` and Stylelint |
| `npm run test`                                              | Run the Vitest unit tests                                                         |
| `npm run test:coverage`                                     | Run Vitest with the V8 coverage report and the 100% thresholds                    |
| `npm run build`                                             | Build the receiver and probe pages into `dist/`                                   |
| `npm run check`                                             | Run `lint`, `test:coverage` and `build`                                           |
| `npm run test:e2e`                                          | Run the Playwright Chromium end-to-end tests against `dist/`                      |
| `python3 -m unittest discover -s scripts -p '*_test.py' -v` | Run the helper script unit tests                                                  |
| `sh scripts/ci-local.sh --quick`                            | Fast local CI parity without the end-to-end tests or external scanners            |
| `sh scripts/ci-local.sh --allow-missing`                    | Full local CI parity (warns if `osv-scanner` or `gitleaks` are absent)            |

## Security and Supply-Chain Rules

- **Pinned GitHub Actions**: Every `uses:` entry in `.github/workflows/*.yml` must be pinned to a 40-character commit SHA followed by `# vX.Y.Z` (enforced by `scripts/check-action-pins.sh`).
- **Shared security workflow**: `.github/workflows/_security.yml` and the scripts it runs (`scripts/check-action-pins.sh`, `scripts/security-allowlist.py`, `scripts/osv-scan.sh`) are byte-identical copies of the ones in TinkerNorth/satellite. Sync them with `cp`; never edit them here.
- **Vulnerability allowlist**: Never add unreviewed vulnerability ignores. A temporary exception in `.security/allowlist.yaml` needs all four fields (`cve`, a specific `reason`, `owner` and `expires` at most 90 days out), maintainer review and a linked tracking issue.
- **Secret hygiene**: Never commit tokens, API keys, real LAN addresses of your network or personal hostnames. Use documentation addresses and synthetic fixtures. Gitleaks scans the full history on every pull request, push and release.

## Testing on Cast Hardware

1. The probe page needs no Cast registration: open `https://tinkernorth.github.io/satellite-chromecast/probe.html` on the device with any Cast sender that can load a web page, and pass a `report` address on your PC to collect the report (see the README).
2. The receiver needs a Custom Receiver application in the [Google Cast SDK Developer Console](https://cast.google.com/publish/) pointing at its HTTPS URL, and either the device's serial number registered as a test device or the application published.
3. Open `chrome://inspect/#devices` in Chrome on the same network while a page runs to read its console and DOM on the device.

## Pull Requests

1. Fork the repository and create a branch from `main`.
2. Add or update unit and end-to-end tests covering your change.
3. Add a brief note under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md) for user-facing changes.
4. Run `sh scripts/ci-local.sh --allow-missing` and check that every step passes before opening your pull request.

## Cutting a Release (Maintainers)

1. Move the entries from `## [Unreleased]` into `## [X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md` and merge to `main`.
2. Check that `python3 scripts/check_version_consistency.py --tag X.Y.Z` passes.
3. Create and push an annotated tag:
    ```sh
    git tag -a X.Y.Z -m "Release X.Y.Z"
    git push origin X.Y.Z
    ```
4. `.github/workflows/release.yml` runs the security gates and every check on the version-stamped build, deploys `dist/` to GitHub Pages and publishes the GitHub Release with the archive, the CycloneDX SBOM and `SHA256SUMS.txt`.

## Moving to a Custom Domain (Maintainers)

The pages are served at `https://tinkernorth.github.io/satellite-chromecast/` until a custom domain is set up, as the other TinkerNorth Cast receivers have. To move to one, for example `satellite-cast.tinkernorth.com`:

1. Add a DNS `CNAME` record for the host pointing to `tinkernorth.github.io`.
2. Add `src/public/CNAME` containing the host name, so every deployment keeps the domain.
3. Set the custom domain in the repository's Pages settings and turn on Enforce HTTPS once the certificate is issued.
4. Update the receiver URL of the Cast application in the Google Cast SDK Developer Console, and the `homepage` in `package.json`.
