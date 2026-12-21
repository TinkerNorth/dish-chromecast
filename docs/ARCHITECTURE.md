# Architecture

This document describes the module boundaries, data flows, runtime invariants and verification layers of `dish-chromecast` (`0.x`).

## High-Level Design

The two pages share one strict one-way dependency graph enforced by ESLint: **no circular imports**, **no reads of browser/Cast/Node globals outside composition roots**, **no singletons**, **no HTML sinks**, **no type assertions** and **no runtime npm dependencies**.

```mermaid
flowchart TD
    Main["src/main.ts (receiver root)"] --> App["src/app/* (receiver.ts, probePage.ts)"]
    Main --> Cast["src/cast/* (cafRuntime.ts, types.ts)"]
    Main --> Probe["src/probe/* (runProbe, collectors, guards, encodeReport, summary)"]
    Main --> Stream["src/stream/* (streamEngine, webrtcMediaSession, webcodecsDcSession, renderers, audioRenderers, stage, peerControl, guards)"]
    Main --> UI["src/ui/* (screen.ts, overlay.ts)"]
    Main --> Domain["src/domain/* (protocol, dhwc, opusHead, overlay, webrtcStats, report, reportTarget, senderPresence)"]
    ProbeEntry["src/probe.ts (probe root)"] --> App
    ProbeEntry --> Probe
    ProbeEntry --> UI
    ProbeEntry --> Domain
    App --> Domain
    App --> Probe
    App --> Stream
    App --> Cast
    App --> UI
    Probe --> Domain
    Stream --> Domain
    Cast --> Domain
```

The composition roots (`src/main.ts`, `src/probe.ts`) are the only modules that touch `window`, `document`, `TextEncoder` and the CAF global through its adapter. Everything below them receives the browser through injected ports, which lets the unit tests cover 100% of statements, branches, functions and lines with fakes while Playwright Chromium tests verify the entry points end to end against `dist/`.

## Receiver Message Flow

```mermaid
sequenceDiagram
    participant Sender as "Cast sender (Dish)"
    participant CAF as "CAF v3 runtime"
    participant Receiver as "src/app/receiver.ts"
    participant Probe as "src/probe/runProbe.ts"

    Receiver->>CAF: start(urn:x-cast:com.tinkernorth.dish, idle timeout off, skipPlayersLoad)
    CAF-->>Receiver: READY (senders connected)
    Sender->>CAF: PROBE {requestId}
    CAF->>Receiver: custom message
    Receiver->>Probe: run eleven sections (one cancellable run shared by overlapping requests)
    Probe-->>Receiver: deeply frozen capability report
    Receiver->>CAF: CAPABILITIES {report, requestId} to that sender
    Sender->>CAF: disconnect (requested_by_sender)
    CAF->>Receiver: SENDER_DISCONNECTED, no senders left
    Receiver->>CAF: stop()
```

`src/domain/senderPresence.ts` decides when the receiver closes: at once when the last sender leaves on purpose, after 30 seconds when the last sender vanished or none connected after start, and never while a sender is connected. `src/app/receiver.ts` caps overlapping pending probe waiters (`MAX_PROBE_WAITERS = 16`), binds active streaming sessions to the requesting sender so another sender cannot hijack a stream, hides the status card once frames render and cancels any in-flight probe, active stream engine, leave timer and CAF event subscription on `SHUTDOWN`, `STOP`, bound-sender disconnect or `pagehide`.

## Streaming Session Flow

Both `'webrtc-media'` and `'webcodecs-dc'` sessions signal over the same `urn:x-cast:com.tinkernorth.dish` custom namespace with zero CSP changes:

```mermaid
sequenceDiagram
    participant Sender as "Cast sender (Dish)"
    participant Receiver as "src/app/receiver.ts"
    participant Stream as "src/stream/streamEngine.ts"

    Sender->>Receiver: STREAM_START {mode, render, present, audio, audioRender, dcAudio, unorderedVideo, overlay, hintMs, videoSyncDelayMs, requestId}
    Receiver->>Stream: start(sessionId, callbacks)
    Stream-->>Receiver: SDP offer + local ICE candidates
    Receiver->>Sender: STREAM_OFFER {sdp, sessionId, requestId}
    Receiver->>Sender: STREAM_ICE {sessionId, candidate, sdpMid, sdpMLineIndex}
    Sender->>Receiver: STREAM_ANSWER {sessionId, sdp, requestId}
    Receiver->>Sender: STREAM_ACK {sessionId, requestId}
    Sender->>Receiver: STREAM_ICE {sessionId, candidate, ...}
    Stream-->>Receiver: onRendering (hides #screen, shows #streamStage, starts optional #streamOverlay HUD)
    Sender->>Receiver: STREAM_SYNC_DELAY {videoSyncDelayMs, requestId}
    Receiver->>Sender: STREAM_ACK {sessionId, requestId}
    Stream-->>Receiver: onKeyframeRequest (rate-limited on reassembly timeout / decoder backlog / decoder error)
    Receiver->>Sender: STREAM_KEYFRAME {sessionId, reason, frameId}
    Sender->>Receiver: STREAM_STATS {requestId}
    Receiver->>Sender: STREAM_METRICS {sessionId, mode, state, metrics, requestId}
    Sender->>Receiver: STREAM_STOP {requestId}
    Receiver->>Stream: stop() (closes PeerConnection, VideoDecoder, AudioDecoder, audio sink, WebGL2/WebGPU, frames, HUD)
    Receiver->>Sender: STATUS {phase: 'ready', version, requestId}
```

## Probe Report Delivery

The probe page is served over HTTPS so that WebCodecs and the other secure-context APIs exist on the device. A secure page may not fetch from a plain HTTP address, so the report reaches the PC by top-level navigation instead:

```mermaid
sequenceDiagram
    participant TV as "Cast device (probe.html)"
    participant PC as "PC on the LAN (report server)"

    TV->>TV: run eleven sections, show each on screen
    TV->>TV: validate report= (canonical http://private-ipv4[:port]/result)
    TV->>TV: JSON, zlib (CompressionStream deflate), base64url
    TV->>PC: navigate to http://PC:port/result?device=..&f=zlib&d=..
    PC-->>TV: page saying the report arrived
```

`src/domain/reportTarget.ts` holds the address policy: only canonical plain HTTP URLs targeting a private or loopback IPv4 address (`10/8`, `127/8`, `172.16/12`, `192.168/16`), optional non-zero port and exact path `/result` without credentials, query, fragment or non-canonical IP encodings are accepted. A refused address keeps the results on screen, so the page cannot be used to redirect visitors elsewhere.

## Directory Layout

```text
tsconfig.base.json           # Shared strict TypeScript compiler options
tsconfig.app.json            # Browser ES2021 check for runtime src/ (no @types/node)
tsconfig.test.json           # Unit test check for src/ (with Node types)
tsconfig.node.json           # Node ES2021 check for e2e/ and Vite/Vitest/Playwright configs
docs/
├── ARCHITECTURE.md          # Module boundaries, data flows and runtime invariants
├── dish-icon.svg            # Cast application icon source (vector)
└── dish-icon-512.png        # 512x512 Cast Developer Console icon
scripts/
├── check_no_suppressions.py # Zero-suppression gate (lint/type/coverage ignores, `as any`, `as unknown as`)
├── check_version_consistency.py # CHANGELOG.md, package.json and release tag checks
├── requirements-lint.txt    # Hash-pinned ruff and mypy for the helper-script lint
└── ci-local.sh              # Local mirror of the CI gates
src/
├── main.ts                  # Receiver composition root: CAF adapter, screen, lazy probe/stream imports, timers, pagehide
├── probe.ts                 # Probe page composition root
├── index.html               # Receiver page (CSP, no-referrer, loads CAF v3 SDK)
├── probe.html               # Probe page (CSP, no-referrer, loads nothing from other origins)
├── public/
│   └── CNAME                # Custom GitHub Pages host (dish-cast.tinkernorth.com)
├── __tests__/               # Architecture contract test (CSP, CastOS CSS, assets, type-only modules, CI, docs)
├── app/
│   ├── receiver.ts          # Coordinator: turns Cast messages, system events, timers and engine callbacks into events; the only writer of the state
│   ├── receiverRuntime.ts   # Receiver dependencies, the coordinator's working record, the run-to-completion event queue and send
│   ├── receiverProjection.ts # One notify per transition: memoized screen writes, STATUS broadcast and Cast application state
│   ├── receiverEffects.ts   # Runs the machine's effects: timers, replies, probe run, listeners; passes stream effects on
│   ├── receiverStreamEffects.ts # Stream engine effects and the snapshot-reading ICE/keyframe relays that never dispatch
│   ├── streamHud.ts         # Stats HUD refresh loop over the engine's metrics, behind StreamHudPort
│   ├── lazyStreamHud.ts     # HUD loaded on its first start, with start supersession
│   ├── streamParts.ts       # The one module the stream bundle is loaded through: engine, HUD and HUD renderer
│   ├── lazyProbeRunner.ts   # Probe runner loaded on first demand, shared, retried and cancellable
│   ├── lazyStreamEngine.ts  # Stream engine loaded on first STREAM_START with start supersession
│   └── probePage.ts         # Parameters, probe run, on-screen rows, report delivery
├── cast/
│   ├── cafRuntime.ts        # Adapter over cast.framework.CastReceiverContext (skipPlayersLoad, empty-sender guard)
│   └── types.ts             # CastRuntimePort and CAF structural interfaces
├── domain/
│   ├── dhwc.ts              # 24-byte DHWC video framing, chunking and 4K60 codec candidates
│   ├── dhwcReassembly.ts    # Timed bounded frame reassembler and the keyframe request gate
│   ├── dhwa.ts              # 24-byte DHWA audio packets, AAC AudioSpecificConfig and Opus TOC durations
│   ├── dhpp.ts              # 32-byte DHPP clock packets, best-of-N clock sync and the lifetime pong count
│   ├── rollingStats.ts      # Percentiles, rolling sample and FPS windows, roundOrNull
│   ├── monotonicTimestamp.ts # Strictly increasing microsecond timestamps from host milliseconds
│   ├── bytes.ts             # Byte equality, zero-copy views and copies
│   ├── opusHead.ts          # RFC 7845 OpusHead identification header builder for multichannel Opus WebCodecs
│   ├── overlay.ts           # Pure on-screen stats HUD phase transitions, resolution labels and frozen view models
│   ├── protocol.ts          # Namespace, table-driven own-property command validation, streaming, keyframe and status message types
│   ├── receiverState.ts     # Receiver life cycle state, events and effects as data, plus the schedule constants
│   ├── receiverReducer.ts   # reduceReceiver: the pure, total life cycle machine (system, sender and command events)
│   ├── receiverStreamReducer.ts # Stream transitions: ownership, generations, start and stall bounds, failure reasons
│   ├── receiverProbeReducer.ts # Probe transitions: shared run, waiter cap, healthy-report cache, rows
│   ├── receiverView.ts      # Pure projections: status line, idle screen view, STATUS snapshot and message
│   ├── report.ts            # Report schema, section names, deepFreeze, cycle-safe JSON conversion
│   ├── reportTarget.ts      # Device label, canonical private-IPv4 report policy, ordered report URL
│   ├── senderPresence.ts    # When the receiver closes
│   ├── streamLiveness.ts    # Transport liveness monitor: stalled only after 5 s with no clock pong and no frame
│   └── webrtcStats.ts       # WebRTC RTCStatsReport extraction (modern + Chrome 90 fallback, media-playout, zero-delta retention) and meta matching
├── probe/
│   ├── types.ts             # ProbeScope and ProbeCancelSignal: browser surface read by the probe
│   ├── cancel.ts            # ProbeCancelController
│   ├── guards.ts            # Run-time type guards for elements, canvas/WebGL contexts and media elements
│   ├── platform.ts          # identity, screen (with HDR/gamut queries), frameRate, webGl, audio, apis
│   ├── media.ts             # webCodecs, mediaSource, decodingInfo, video
│   ├── webrtc.ts            # webRtc (codecs, H.264 profiles, setCodecPreferences, latency controls)
│   ├── runProbe.ts          # Cancellable section runner, createProbeCancelController, createBrowserProbeRunner
│   ├── encodeReport.ts      # Stream-safe zlib deflate and pure-ES2021 base64url for the report URL
│   └── summary.ts           # Code-point-safe one-line section summaries for the screen
├── stream/
│   ├── types.ts             # StreamEnginePort, StreamScope and structural WebRTC/WebCodecs/Audio/GPU interfaces
│   ├── guards.ts            # Chrome 90 feature-detection type guards, WebGPU adapter probe and latency hints
│   ├── stage.ts             # Fullscreen #streamStage DOM adapter creating fresh video/canvas and hidden audio per session
│   ├── renderers.ts         # Auto (MSTG->WebGL2->2D), 2D, WebGL2 (zero-leak resize), WebGPU and MSTG video renderers
│   ├── audioRenderers.ts    # createWebCodecsAudioPipeline and audio metrics over the pipeline modules below
│   ├── audioDecodePipeline.ts # DHWA packet submission, decoder output, pending-config queue and teardown
│   ├── audioDecoderConfig.ts # DESC caching, synthesized OpusHead/AudioSpecificConfig and frame steps
│   ├── audioSinks.ts        # Audio sink selection (auto, mstg, webaudio)
│   ├── audioMstgSink.ts     # MediaStreamTrackGenerator audio sink with backpressure and drift shedding
│   ├── webAudioSink.ts      # Web Audio (f32-planar) audio sink with bounded jitter scheduling
│   ├── peerControl.ts       # Local ICE forwarding, pre-answer ICE queueing, rAF FPS tracker and shared teardown helpers
│   ├── sessionHealth.ts     # Session health from the ping-tick liveness check, peer state events and decoder failure; reports changes only
│   ├── webrtcMediaSession.ts # WebRTC Media session (recvonly transceivers, latency hints, track handling, offer/answer)
│   ├── webrtcSessionCore.ts # WebRTC session state record, optional DC audio pipeline and idempotent teardown
│   ├── webrtcDataChannels.ts # 'meta' ping/pong and frame matching plus the hybrid 'audio' DataChannel
│   ├── webrtcVideoFrames.ts # requestVideoFrameCallback loop feeding E2E and FPS windows
│   ├── webrtcMediaMetrics.ts # getStats() polling into STREAM_METRICS
│   ├── webcodecsDcSession.ts # WebCodecs-over-DataChannel session setup, release-on-failure and handle
│   ├── webcodecsDcContext.ts # DC session state record, keyframe requests and safe decoder close
│   ├── webcodecsDcChannels.ts # 'video'/'video-u'/'clock'/'audio' DataChannels, reassembly sweep and clock pings
│   ├── webcodecsDcConfig.ts # DESC handling, codec candidates, isConfigSupported and decoder (re)configuration
│   ├── webcodecsDcDecoder.ts # VideoDecoder lifecycle, self-healing recovery and backlog-gated chunk submission
│   ├── webcodecsDcPresent.ts # Immediate/raf presentation, the 32-frame sync delay FIFO and render-failure drops
│   ├── webcodecsDcMetrics.ts # STREAM_METRICS snapshot for webcodecs-dc
│   └── streamEngine.ts      # Single-session coordinator with clean restart and cancellation
├── ui/
│   ├── overlay.ts           # Text-only #streamOverlay HUD DOM projector (isolated from src/domain)
│   └── screen.ts            # Status, rows, visibility and version via textContent, createElement, replaceChildren & append
├── css/
│   └── screen.css           # TV-safe layout shared by both pages
└── test/                    # Fakes for the browser scope, Cast runtime, screen and timers, plus the seeded Mulberry32 fuzz PRNG
e2e/
├── support/server.ts        # Serves dist/, decodes reports, CAF stand-in script
├── receiver.helpers.ts      # Shared receiver page helpers and the per-spec dist/ server
├── receiver.lifecycle.spec.ts # CAF start, PING/PROBE, STOP, presence, SHUTDOWN, pagehide, missing CAF
├── receiver.webrtc-media.spec.ts # Live WebRTC Media and hybrid DC audio loopback sessions
├── receiver.webcodecs-dc.spec.ts # Live WebCodecs-over-DataChannel sessions
├── receiver.audio.spec.ts   # Live WebCodecs Opus audio over DataChannel (mstg and webaudio)
├── receiver.hud.spec.ts     # Intro overlay HUD lifecycle
├── receiver.cast-os.spec.ts # Chrome 90 Cast OS profile without WebCodecs or MSTG
├── probe.spec.ts            # Probe page delivering its report by navigation
└── bundle.spec.ts           # Gzip budgets (34 KB total, 12 KB cold boot) and lazy chunk contracts
```

## Runtime Invariants

- **Chrome 90 floor**: `vite build` targets Chrome 90 for both JavaScript and CSS (`target: 'chrome90'`, `cssTarget: 'chrome90'`), and `tsconfig.app.json` pins TypeScript's ES library to ES2021 with no `@types/node`. Every post-Chrome-90 DOM API is optional in `ProbeScope` and feature-detected.
- **Bounded sections and probe cancellation**: Each probe section has ten seconds (`DEFAULT_PROBE_TIMING.sectionTimeoutMs`) and receives a per-section `ProbeCancelSignal` linked to the probe-wide `ProbeCancelController`. A section that throws or times out is recorded with its error and cancelled; cancelling the probe on receiver shutdown aborts remaining sections immediately.
- **Resource cleanup**: Every timer and animation frame is cleared in `finally` or on cancellation; `collectWebGl` releases its temporary context via `WEBGL_lose_context`; `collectAudio` bounds both `resume()` (1 second) and `close()` and skips the settle delay if resume failed; `encodeReport` acquires both stream locks up front, aborts/cancels both sides on error and releases locks in `finally`; receiver shutdown clears leave timers and unsubscribes all CAF listeners.
- **Deep-frozen outputs**: Reports, section outcomes, parsed commands, outgoing messages and adapter ports are deeply frozen (`deepFreeze` / `Object.freeze`).
- **Text-only DOM writes**: `textContent`, `createElement`, `replaceChildren` and `append` only (enforced by ESLint `no-restricted-properties`).
- **CSP, referrer isolation and minimal CAF boot**: Both HTML pages enforce strict `<meta http-equiv="Content-Security-Policy">` and `<meta name="referrer" content="no-referrer">` policies, and the receiver starts CAF with `skipPlayersLoad: true` and `disableIdleTimeout: true`.

## Verification

| Layer          | Tooling                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static checks  | Prettier, ESLint (`strictTypeChecked`, `stylisticTypeChecked`, `noInlineConfig`, strict boolean expressions, size and complexity caps, layer/global/sink/cast bans, `--max-warnings=0`), split `tsc --noEmit` (`app`, `test`, `node`), Stylelint (`--max-warnings=0 --report-needless-disables`, camelCase selectors)                             |
| Unit tests     | Vitest with injected fakes, 100% V8 statement, branch, function and line coverage on all modules below `src/main.ts` and `src/probe.ts`, plus seeded Mulberry32 fuzz suites for every parser of sender JSON and DataChannel bytes                                                                                                                 |
| Contracts      | `src/__tests__/architecture.test.ts`: CSP lockstep and origin limits across both pages, CastOS-safe CSS, accounted-for public and docs assets, type-only modules excluded from coverage, no `waitForTimeout`, workflow permissions and `npm ci --ignore-scripts`, CI/local gate parity, `THIRD_PARTY.md` versus `package.json`, and this document |
| End-to-end     | Playwright Chromium against the built `dist/`, with a CAF stand-in, a local report server, a Chrome 90 Cast OS device profile and gzip bundle budgets                                                                                                                                                                                             |
| Helper scripts | shellcheck for `scripts/*.sh` and the pre-commit hook, ruff (lint and format) and `mypy --strict` for `scripts/check_*.py`, unittest suites for the Python checkers                                                                                                                                                                               |
| Supply chain   | Expanded zero-suppression check, SHA-pinned actions, `npm ci --ignore-scripts`, hash-pinned Python lint tools, grouped Dependabot updates with a 7-day cooldown, OSV-Scanner, Gitleaks, CodeQL (`javascript-typescript`, `python`, `actions`), Dependency Review                                                                                  |

### Enforced Gates

The architecture test checks that every rule or option named at the start of an entry below exists in `eslint.config.mjs`, `tsconfig.base.json`, `vitest.config.ts`, `.github/workflows/ci.yml` or `scripts/check_no_suppressions.py`.

- `strict-boolean-expressions` with every `allow*` option off: conditions must be real booleans, so `0`, `''` and nullable values are checked explicitly.
- `prefer-readonly`, `explicit-member-accessibility` and `method-signature-style` keep class and interface members explicit and immutable by default.
- `promise-function-async` and `require-array-sort-compare` make promise-returning functions `async` and forbid default (string) sorts of numbers.
- `no-unnecessary-qualifier`, `no-useless-empty-export`, `no-else-return`, `no-implicit-coercion`, `no-nested-ternary`, `no-unneeded-ternary` and `object-shorthand`, mostly auto-fixed by `eslint --fix`.
- `no-restricted-syntax` forbids class expressions, classes declared inside functions and anonymous `function` expressions, and in `e2e/` any `waitForTimeout` sleep.
- `complexity` 15, `max-depth` 4, `max-lines` 700, `max-lines-per-function` 100, `max-nested-callbacks` 3 and `max-params` 6 for runtime modules (tests: `max-lines` 2500, `max-depth` 4, `max-params` 6). The line caps count code only, not blank lines or comments.
- `noInlineConfig` turns every inline ESLint directive into an error.
- `allowUnreachableCode` and `allowUnusedLabels` are off on top of `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `noPropertyAccessFromIndexSignature`.
- `branches: 100` (with statements, functions and lines) is the Vitest coverage threshold.
- `as unknown as` double casts are rejected by the zero-suppression check, next to `as any` and every lint, type and coverage ignore comment.
- `shellcheck`, `ruff check`, `ruff format --check` and `mypy --strict` lint the helper scripts in CI and `scripts/ci-local.sh`.
