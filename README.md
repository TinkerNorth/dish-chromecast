# Satellite Cast Receiver

[![CI](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/ci.yml/badge.svg)](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/ci.yml)
[![Security](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/security.yml/badge.svg)](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/security.yml)
[![CodeQL](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/codeql.yml/badge.svg)](https://github.com/TinkerNorth/satellite-chromecast/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/TinkerNorth/satellite-chromecast)](https://github.com/TinkerNorth/satellite-chromecast/releases)
[![License: GPL-2.0-or-later](https://img.shields.io/github/license/TinkerNorth/satellite-chromecast)](LICENSE.md)
[![Sponsor](https://img.shields.io/badge/Sponsor-TinkerNorth-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/TinkerNorth)

A Google Cast Web Receiver (CAF v3) for streaming from [TinkerNorth](https://tinkernorth.com/) Satellite to Chromecast devices, with a capability probe that reports what a Cast device can decode and how fast it can show it. It has no runtime npm dependencies and is licensed GPL-2.0-or-later.

Version 0.1.0 is the groundwork: the receiver speaks the Satellite namespace and probes the device on request, and the standalone probe page measures a device without a registered Cast application. Streaming itself comes in later releases, built on what the probe finds.

## Hosted pages

| Page                | URL                                                             |
| ------------------- | --------------------------------------------------------------- |
| Receiver            | `https://tinkernorth.github.io/satellite-chromecast/`           |
| Capability probe    | `https://tinkernorth.github.io/satellite-chromecast/probe.html` |
| Custom namespace    | `urn:x-cast:com.tinkernorth.satellite`                          |
| Cast application ID | Not registered yet                                              |

Both pages are served over HTTPS by GitHub Pages. HTTPS matters on a Cast device: WebCodecs, the user-agent hints and other newer APIs exist only on secure pages, and a registered Cast receiver must be served over HTTPS.

## Capability probe

The probe page runs eleven sections on the device, one after another, and shows each result on the screen:

| Section        | What it measures                                                                          |
| -------------- | ----------------------------------------------------------------------------------------- |
| `identity`     | User agent, secure-context state, CPU count, memory and the user-agent hints              |
| `screen`       | Screen and page size, pixel ratio and colour depth                                        |
| `frameRate`    | Animation frames over three seconds: rate and the median, 95th percentile and largest gap |
| `webCodecs`    | H.264, HEVC, VP8, VP9 and AV1 decoding, with and without hardware; AAC and Opus decoding  |
| `mediaSource`  | Stream formats Media Source Extensions accept, Managed MSE and MSE in workers             |
| `decodingInfo` | Whether 60 fps streams decode smoothly and power-efficiently, through MSE and WebRTC      |
| `webRtc`       | WebRTC receive codecs, H.264 profiles and the receiver's playout-delay controls           |
| `webGl`        | WebGL version, GPU names, texture size limit and compressed texture formats               |
| `audio`        | Audio output latency, sample rate and channel count                                       |
| `video`        | What a video element plays and whether it reports each frame                              |
| `apis`         | WebTransport, WebGPU, VideoFrame, low-latency canvas and other building blocks            |

A section that fails or does not answer within ten seconds is recorded with its error, and the probe carries on.

To collect the report on a PC, open the page on the Cast device with two parameters:

```text
https://tinkernorth.github.io/satellite-chromecast/probe.html?device=office-tv&report=http://192.168.1.20:8765/result
```

- `device`: a label for the report, 1 to 32 letters, digits, `-` or `_`.
- `report`: where the report goes. It must be plain `http://` to a private IPv4 address (`10/8`, `172.16/12`, `192.168/16` or loopback) with the path `/result`; anything else is refused and the results stay on screen.

When the probe finishes, the page navigates to the report address with three query parameters: `device`, `f` (`zlib` when the device could compress, else `json`) and `d` (the report as base64url, zlib-compressed when `f` is `zlib`). A page served over HTTPS may not fetch from a plain HTTP address, but it may navigate to one, which is why the report travels this way.

The report is JSON with `schema: 1`, `receiverVersion`, `startedAt`, `finishedAt` and `sections`, where each section is `{ "ok": true, "value": ... }` or `{ "ok": false, "error": "..." }`.

## Custom Cast protocol

Senders talk to the receiver on `urn:x-cast:com.tinkernorth.satellite`. Every message is a JSON object with a `type` and an optional `requestId` (1 to 64 letters, digits or `_.:-`), which the reply carries back.

| Message | Reply                                                                  |
| ------- | ---------------------------------------------------------------------- |
| `PING`  | `STATUS` with `phase` (`starting`, `ready` or `probing`) and `version` |
| `PROBE` | `CAPABILITIES` with `report`, the same report the probe page produces  |
| `STOP`  | None; the receiver closes                                              |
| Other   | `ERROR` with `message`                                                 |

The receiver closes itself when its last sender disconnects on purpose, and 30 seconds after the last sender vanished without saying so, so it is never left running on a shared TV.

## Supported devices

The pages are built for Chrome 90, the browser of the Chromecast Ultra and the Chromecast (3rd generation), so they also run on newer Cast devices such as the Chromecast with Google TV. The TypeScript library is held at ES2021 so that no newer runtime API slips in.

## Development

Requires **Node.js 24+** (see `.nvmrc`) and **Python 3.12+** for the repository's verification scripts.

```sh
npm ci
npm run hooks:install
npm run check
npx playwright install chromium
npm run test:e2e
```

Run the full local CI suite mirroring GitHub Actions:

```sh
sh scripts/ci-local.sh --allow-missing
```

Start the local Vite development server on port `9000`:

```sh
npm start
```

## Releases

Releases are cut from semantic version tags (`X.Y.Z`) that match an entry in [`CHANGELOG.md`](CHANGELOG.md). Pushing a tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml), which runs the shared TinkerNorth security gates, checks the tag against the changelog, runs every check and the Playwright suite on the version-stamped build, packages `satellite-chromecast-<version>.zip` with a CycloneDX SBOM and `SHA256SUMS.txt`, deploys `dist/` to GitHub Pages and publishes the GitHub Release.

## Documentation

- [Architecture Overview](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Privacy Policy](PRIVACY.md)
- [Third-Party Attributions](THIRD_PARTY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [License (GPL-2.0-or-later)](LICENSE.md)

## Support TinkerNorth

This receiver is free and open source, with no ads, no paywalls and no tracking. To support its maintenance and other TinkerNorth open-source projects:

- **[GitHub Sponsors](https://github.com/sponsors/TinkerNorth)** (recommended)
- **[Ko-fi](https://ko-fi.com/tinkernorth)**
- **[Buy Me a Coffee](https://buymeacoffee.com/tinkernorth)**
- **[All TinkerNorth support options](https://tinkernorth.com/donate/)**
