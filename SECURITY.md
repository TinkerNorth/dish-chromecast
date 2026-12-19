# Security Policy

## Supported Versions

Security fixes are provided for the latest tagged release on `main`.

| Version              | Supported |
| -------------------- | --------- |
| Latest `0.x` release | Yes       |
| Older releases       | No        |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

Instead, report vulnerabilities privately through either:

1. **GitHub Private Vulnerability Reporting**: [Report a vulnerability](https://github.com/TinkerNorth/northernlight-chromecast/security/advisories/new)
2. **Email**: `security@tinkernorth.com`

Include as much detail as possible:

- Affected version or commit SHA
- Clear reproduction steps or proof of concept
- Potential impact (for example script injection on the receiver origin, the probe page sending a report or a visitor somewhere other than a private LAN address, or a Cast message that crashes or hijacks the receiver)
- Suggested remediation, if known

### Response Expectations

- **Acknowledgement**: within 72 hours
- **Triage and assessment**: within 7 days
- **Coordinated disclosure**: we work with reporters to ship a patched release and publish an advisory before public disclosure.

## Runtime Security Architecture

- **Canonical private-IPv4 report address allowlist**: The probe page delivers its report only to canonical plain `http://<private-ipv4>[:port]/result` URLs on a private or loopback IPv4 address (`10/8`, `127/8`, `172.16/12`, `192.168/16`), with an optional non-zero port (`1`–`65535`), exact path `/result`, and no credentials (including empty userinfo such as `http://@`), query, fragment, backslashes or non-canonical IP forms (such as octal, hexadecimal, integer or shorthand addresses). Any other `report` value is refused and the results stay on screen.
- **LAN-scoped threat model for `probe.html` navigation**: Because a page served over HTTPS cannot `fetch` plaintext LAN HTTP, `probe.html` delivers its report via a single top-level `location.replace` navigation to the validated private/loopback `/result` URL. An untrusted link carrying a `report` query parameter could trigger a `GET /result?device=...&f=...&d=...` navigation to a LAN or loopback host reachable from the device; `probe.html` holds no credentials, cookies or session state, enforces `Referrer-Policy: no-referrer`, and is intended for operator-initiated Cast capability measurement on a trusted local network.
- **Content Security Policy and referrer isolation**: Both `index.html` and `probe.html` ship `<meta http-equiv="Content-Security-Policy">` (`default-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `object-src 'none'`) and `<meta name="referrer" content="no-referrer">`. `probe.html` permits only `'self'` scripts, `'self'` styles, same-origin connections (`connect-src 'self'`), and a `data:` favicon (`img-src data:`). `index.html` permits `'self'` and `https://www.gstatic.com` scripts (loaded with `referrerpolicy="no-referrer"`), `'self' 'unsafe-inline'` styles (required by the CAF SDK), a `data:` favicon (`img-src data:`), and `'self'`, `https://www.gstatic.com`, and local Cast WebSocket endpoints (`ws:`/`wss:` on `localhost` and `127.0.0.1`) for `connect-src`.
- **Strict message validation and bounded probe waiters**: Messages on `urn:x-cast:com.tinkernorth.northernlight` must be plain JSON objects with own properties, a known `type` and a well-formed optional `requestId`; empty CAF sender IDs are ignored so replies never broadcast. Overlapping `PROBE` requests share one cancellable run, and pending waiters are capped (`MAX_PROBE_WAITERS = 16`, answering `ERROR` once the cap is reached).
- **No HTML sinks**: Every DOM update uses `textContent`, `createElement`, `replaceChildren` and `append`; ESLint's `no-restricted-properties` bans `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `srcdoc`, `document.write` and `document.writeln`.
- **Bounded lifetime and cleanup**: The receiver closes when its last sender leaves on purpose, 30 seconds after the last sender vanished, or on `SHUTDOWN`/`pagehide`, cancelling any in-flight probe and unsubscribing all CAF listeners.

## Automated Security Controls

This repository enforces automated supply-chain, static and runtime security practices on every pull request, push to `main`, weekly schedule and release tag:

- **Zero runtime npm dependencies**: The pages ship with `dependencies: {}` and use only browser APIs; ESLint's `import-x/no-extraneous-dependencies` prevents `devDependencies` from being imported by runtime `src/`.
- **Lifecycle-script-free installs**: All CI and release workflows install dependencies with `npm ci --ignore-scripts`.
- **No third-party requests**: The probe page loads nothing from other origins. The receiver page loads only the official Google Cast CAF v3 Web Receiver SDK over `https://`.
- **Action SHA pinning**: All GitHub Actions references are pinned to 40-character commit SHAs and validated by `scripts/check-action-pins.sh`.
- **Zero lint, type and coverage suppressions**: ESLint disables inline configuration (`linterOptions.noInlineConfig: true`) and bans type assertions (`@typescript-eslint/consistent-type-assertions`), Stylelint enforces `--report-needless-disables`, and `scripts/check_no_suppressions.py` rejects `eslint-disable`, inline `/* eslint ... */` rule disables, `stylelint-disable`, `prettier-ignore`, `shellcheck disable`, `gitleaks:allow`, `v8 ignore`, `c8 ignore`, `istanbul ignore`, `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `as any`, `<any>`, `noqa`, `type: ignore`, `pyright: ignore`, `mypy: ignore-errors` and `mypy: disable-error-code` across source, tests, scripts, hooks, configs and workflows.
- **Static analysis**: GitHub CodeQL across `javascript-typescript`, `python` and `actions` using the `security-and-quality` query suite (which includes `security-extended`).
- **Dependency scanning**: OSV-Scanner against `package-lock.json`, GitHub Dependency Review blocking high-severity additions in pull requests, and weekly Dependabot updates.
- **Expiring allowlist policy**: Temporary vulnerability exceptions in `.security/allowlist.yaml` must name an owner, a justification and an expiry date at most 90 days out, enforced in CI.
- **Secret scanning**: Gitleaks scans the full git history on every CI run and release.
- **Release integrity**: Tagged releases resolve the tag to an immutable commit SHA checked out by every downstream job, run isolated Playwright Chromium E2E verification against the packaged `dist/` artifact before deploying GitHub Pages or publishing, validate a non-empty version-matched CycloneDX SBOM (`northernlight-chromecast-<version>.cdx.json`) and `SHA256SUMS.txt`, and publish atomically with `gh release create --draft --verify-tag` (refusing to overwrite already-published releases).
