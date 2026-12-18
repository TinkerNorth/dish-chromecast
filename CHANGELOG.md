# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-18

### Fixed

- **Opus 5.1 decoding question**: The probe now sends the Opus identification header (channel mapping family 1, four streams, two coupled) with its 5.1 Opus WebCodecs question. Without it WebCodecs refuses the configuration outright, so 0.1.0 reported an error instead of an answer.
- **VP9 smoothness questions**: The media capabilities questions for VP9 now name the full codec string (`vp09.00.41.08` at 1080p60, `vp09.00.51.08` at 2160p60) instead of the bare `vp9`, which a device may answer as unsupported.

## [0.1.0] - 2026-12-18

### Added

- **Cast Web Receiver (CAF v3)** on the `urn:x-cast:com.tinkernorth.satellite` namespace: `PING` answers `STATUS`, `PROBE` answers `CAPABILITIES` with the device report, `STOP` closes the receiver, and any other message answers `ERROR`. Requests that overlap share one probe run. The receiver closes itself when its last sender disconnects on purpose, and 30 seconds after the last sender vanished.
- **Capability probe page** (`probe.html`): eleven sections (identity, screen, frame rate, WebCodecs, Media Source Extensions, media capabilities, WebRTC, WebGL, audio, video element and newer APIs), each bounded to ten seconds, shown on screen and, given a private LAN `report` address, delivered there by navigation as zlib-compressed base64url JSON.
- **Report address policy**: only plain HTTP to a private or loopback IPv4 address with the path `/result` is accepted, so the page never sends its visitors anywhere else.
- **Verification and release pipeline**: ESLint 10 (`strictTypeChecked`, `--max-warnings=0`, `import-x/no-cycle`), Stylelint 18, Prettier 3.10, `tsc --noEmit`, 100% Vitest V8 coverage, Playwright Chromium end-to-end tests against the built pages with a stand-in for the Cast framework, zero suppressions, CodeQL, OSV-Scanner, Gitleaks, SHA-pinned GitHub Actions and tag-driven GitHub Pages releases with a CycloneDX SBOM.
