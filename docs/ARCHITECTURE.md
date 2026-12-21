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
src/
├── main.ts                  # Receiver composition root: CAF adapter, screen, probe runner, timers, pagehide
├── probe.ts                 # Probe page composition root
├── index.html               # Receiver page (CSP, no-referrer, loads CAF v3 SDK)
├── probe.html               # Probe page (CSP, no-referrer, loads nothing from other origins)
├── public/
│   └── CNAME                # Custom GitHub Pages host (dish-cast.tinkernorth.com)
├── app/
│   ├── receiver.ts          # Namespace commands, shared cancellable probe runs, waiter cap, presence & shutdown
│   └── probePage.ts         # Parameters, probe run, on-screen rows, report delivery
├── cast/
│   ├── cafRuntime.ts        # Adapter over cast.framework.CastReceiverContext (skipPlayersLoad, empty-sender guard)
│   └── types.ts             # CastRuntimePort and CAF structural interfaces
├── domain/
│   ├── dhwc.ts              # 24-byte DHWC video & DHWA audio framing, timed reassembly, 4K60 codec candidates, keyframe gate, 32-byte DHPP clock sync
│   ├── opusHead.ts          # RFC 7845 OpusHead identification header builder for multichannel Opus WebCodecs
│   ├── overlay.ts           # Pure on-screen stats HUD phase transitions, resolution labels and frozen view models
│   ├── protocol.ts          # Namespace, own-property command validation, streaming, keyframe and status message types
│   ├── report.ts            # Report schema, section names, deepFreeze, cycle-safe JSON conversion
│   ├── reportTarget.ts      # Device label, canonical private-IPv4 report policy, ordered report URL
│   ├── senderPresence.ts    # When the receiver closes
│   └── webrtcStats.ts       # WebRTC RTCStatsReport extraction (modern + Chrome 90 fallback, media-playout, zero-delta retention) and meta matching
├── probe/
│   ├── types.ts             # ProbeScope and ProbeCancelSignal: browser surface read by the probe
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
│   ├── audioRenderers.ts    # WebCodecs AudioDecoder DHWA pipeline with MSTG and Web Audio (f32-planar) output sinks
│   ├── peerControl.ts       # Local ICE forwarding, pre-answer ICE queueing and rAF FPS tracker
│   ├── webrtcMediaSession.ts # WebRTC Media session (recvonly transceivers, 'meta' DC, optional hybrid 'audio' DC, 0 ms audio hint, opt-in videoSyncDelayMs, rVFC and getStats)
│   ├── webcodecsDcSession.ts # WebCodecs-over-DataChannel session ('video'/'video-u'/'audio'/'clock', optional 32-frame sync delay FIFO, queue backpressure guard, self-healing decoder, DESC reconfig)
│   └── streamEngine.ts      # Single-session coordinator with clean restart and cancellation
├── ui/
│   ├── overlay.ts           # Text-only #streamOverlay HUD DOM projector (isolated from src/domain)
│   └── screen.ts            # Status, rows, visibility and version via textContent, createElement, replaceChildren & append
├── css/
│   └── screen.css           # TV-safe layout shared by both pages
└── test/                    # Fakes for the browser scope, Cast runtime, screen and timers
e2e/
├── support/server.ts        # Serves dist/, decodes reports, CAF stand-in script
├── receiver.spec.ts         # Receiver against the CAF stand-in
└── probe.spec.ts            # Probe page delivering its report by navigation
```

## Runtime Invariants

- **Chrome 90 floor**: `vite build` targets Chrome 90 for both JavaScript and CSS (`target: 'chrome90'`, `cssTarget: 'chrome90'`), and `tsconfig.app.json` pins TypeScript's ES library to ES2021 with no `@types/node`. Every post-Chrome-90 DOM API is optional in `ProbeScope` and feature-detected.
- **Bounded sections and probe cancellation**: Each probe section has ten seconds (`DEFAULT_PROBE_TIMING.sectionTimeoutMs`) and receives a per-section `ProbeCancelSignal` linked to the probe-wide `ProbeCancelController`. A section that throws or times out is recorded with its error and cancelled; cancelling the probe on receiver shutdown aborts remaining sections immediately.
- **Resource cleanup**: Every timer and animation frame is cleared in `finally` or on cancellation; `collectWebGl` releases its temporary context via `WEBGL_lose_context`; `collectAudio` bounds both `resume()` (1 second) and `close()` and skips the settle delay if resume failed; `encodeReport` acquires both stream locks up front, aborts/cancels both sides on error and releases locks in `finally`; receiver shutdown clears leave timers and unsubscribes all CAF listeners.
- **Deep-frozen outputs**: Reports, section outcomes, parsed commands, outgoing messages and adapter ports are deeply frozen (`deepFreeze` / `Object.freeze`).
- **Text-only DOM writes**: `textContent`, `createElement`, `replaceChildren` and `append` only (enforced by ESLint `no-restricted-properties`).
- **CSP, referrer isolation and minimal CAF boot**: Both HTML pages enforce strict `<meta http-equiv="Content-Security-Policy">` and `<meta name="referrer" content="no-referrer">` policies, and the receiver starts CAF with `skipPlayersLoad: true` and `disableIdleTimeout: true`.

## Verification

| Layer         | Tooling                                                                                                                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static checks | Prettier, ESLint (`strictTypeChecked`, `stylisticTypeChecked`, `noInlineConfig`, layer/global/sink/cast bans, `--max-warnings=0`), split `tsc --noEmit` (`app`, `test`, `node`), Stylelint (`--max-warnings=0 --report-needless-disables`, camelCase selectors) |
| Unit tests    | Vitest with injected fakes, 100% V8 statement, branch, function and line coverage on all modules below `src/main.ts` and `src/probe.ts`                                                                                                                         |
| End-to-end    | Playwright Chromium against the built `dist/`, with a CAF stand-in and a local report server covering both composition roots                                                                                                                                    |
| Supply chain  | Expanded zero-suppression check, SHA-pinned actions, `npm ci --ignore-scripts`, OSV-Scanner, Gitleaks, CodeQL (`javascript-typescript`, `python`, `actions`), Dependency Review                                                                                 |
