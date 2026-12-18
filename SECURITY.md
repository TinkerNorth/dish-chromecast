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

1. **GitHub Private Vulnerability Reporting**: [Report a vulnerability](https://github.com/TinkerNorth/satellite-chromecast/security/advisories/new)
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

- **Report address allowlist**: The probe page delivers its report only to plain `http://` on a private or loopback IPv4 address (`10/8`, `127/8`, `172.16/12`, `192.168/16`) with the exact path `/result`, without credentials, query or fragment. Any other `report` value is refused and the results stay on screen, so the page cannot be used to redirect visitors elsewhere.
- **Strict message validation**: Messages on `urn:x-cast:com.tinkernorth.satellite` must be JSON objects with a known `type` and a well-formed optional `requestId`; anything else is answered with `ERROR` and changes nothing.
- **No `innerHTML`**: Every DOM update uses `textContent`, `createElement` and `replaceChildren`.
- **Bounded lifetime**: The receiver closes when its last sender leaves on purpose, and 30 seconds after the last sender vanished.

## Automated Security Controls

This repository enforces automated supply-chain, static and runtime security practices on every pull request, push to `main`, weekly schedule and release tag:

- **Zero runtime npm dependencies**: The pages ship with `dependencies: {}` and use only browser APIs.
- **No third-party requests**: The probe page loads nothing from other origins. The receiver page loads only the official Google Cast CAF v3 Web Receiver SDK over `https://`.
- **Action SHA pinning**: All GitHub Actions references are pinned to 40-character commit SHAs and validated by `scripts/check-action-pins.sh`.
- **Zero lint and type suppressions**: `scripts/check_no_suppressions.py` rejects `eslint-disable`, `stylelint-disable`, `shellcheck disable`, `@ts-expect-error`, `@ts-ignore`, `@ts-nocheck`, `as any`, `noqa` and `type: ignore` across source, tests, scripts and workflows.
- **Static analysis**: GitHub CodeQL (`javascript-typescript`, `security-extended` and `security-and-quality` query suites).
- **Dependency scanning**: OSV-Scanner against `package-lock.json`, GitHub Dependency Review blocking high-severity additions in pull requests, and weekly Dependabot updates.
- **Expiring allowlist policy**: Temporary vulnerability exceptions in `.security/allowlist.yaml` must name an owner, a justification and an expiry date at most 90 days out, enforced in CI.
- **Secret scanning**: Gitleaks scans the full git history on every CI run and release.
- **Release integrity**: Every tagged release publishes `SHA256SUMS.txt` and a CycloneDX SBOM (`satellite-chromecast-<version>.cdx.json`) alongside the built archive.
