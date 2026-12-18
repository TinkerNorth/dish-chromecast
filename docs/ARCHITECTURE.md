# Architecture

This document describes the module boundaries, data flows, runtime invariants and verification layers of `satellite-chromecast` (`0.x`).

## High-Level Design

The two pages share one strict one-way dependency graph: **no circular imports**, **no reads of `window` inside modules**, **no singletons**, **no `innerHTML`** and **no runtime npm dependencies**.

```mermaid
flowchart TD
    Main["src/main.ts (receiver page)"] --> App["src/app/* (receiver.ts, probePage.ts)"]
    ProbeEntry["src/probe.ts (probe page)"] --> App
    App --> Domain["src/domain/* (protocol, report, reportTarget, senderPresence)"]
    App --> Probe["src/probe/* (runProbe, collectors, encodeReport, summary)"]
    App --> Cast["src/cast/* (cafRuntime, types)"]
    App --> UI["src/ui/screen.ts"]
    Probe --> Domain
    Cast --> Domain
```

The composition roots (`main.ts`, `probe.ts`) are the only modules that touch `window`, `document` and the CAF global through its adapter. Everything below them receives the browser through injected ports, which is what lets the unit tests run every branch with fakes.

## Receiver Message Flow

```mermaid
sequenceDiagram
    participant Sender as "Cast sender (Satellite)"
    participant CAF as "CAF v3 runtime"
    participant Receiver as "src/app/receiver.ts"
    participant Probe as "src/probe/runProbe.ts"

    Receiver->>CAF: start(urn:x-cast:com.tinkernorth.satellite, idle timeout off)
    CAF-->>Receiver: READY (senders connected)
    Sender->>CAF: PROBE {requestId}
    CAF->>Receiver: custom message
    Receiver->>Probe: run eleven sections (one run shared by overlapping requests)
    Probe-->>Receiver: frozen capability report
    Receiver->>CAF: CAPABILITIES {report, requestId} to that sender
    Sender->>CAF: disconnect (requested_by_sender)
    CAF->>Receiver: SENDER_DISCONNECTED, no senders left
    Receiver->>CAF: stop()
```

`src/domain/senderPresence.ts` decides when the receiver closes: at once when the last sender leaves on purpose, after 30 seconds when the last sender vanished or none connected after start, and never while a sender is connected.

## Probe Report Delivery

The probe page is served over HTTPS so that WebCodecs and the other secure-context APIs exist on the device. A secure page may not fetch from a plain HTTP address, so the report reaches the PC by top-level navigation instead:

```mermaid
sequenceDiagram
    participant TV as "Cast device (probe.html)"
    participant PC as "PC on the LAN (report server)"

    TV->>TV: run eleven sections, show each on screen
    TV->>TV: validate report= (http, private IPv4, path /result)
    TV->>TV: JSON, zlib (CompressionStream deflate), base64url
    TV->>PC: navigate to http://PC:port/result?device=..&f=zlib&d=..
    PC-->>TV: page saying the report arrived
```

`src/domain/reportTarget.ts` holds the address policy. A refused address keeps the results on screen, so the page cannot be used to send visitors anywhere else.

## Directory Layout

```text
src/
├── main.ts                  # Receiver composition root: CAF adapter, screen, probe runner, timers
├── probe.ts                 # Probe page composition root
├── index.html               # Receiver page (loads the CAF v3 SDK)
├── probe.html               # Probe page (loads nothing from other origins)
├── app/
│   ├── receiver.ts          # Namespace commands, shared probe runs, sender presence and shutdown
│   └── probePage.ts         # Parameters, probe run, on-screen rows, report delivery
├── cast/
│   ├── cafRuntime.ts        # Adapter over cast.framework.CastReceiverContext
│   └── types.ts             # CastRuntimePort the app depends on
├── domain/
│   ├── protocol.ts          # Namespace, command validation, outgoing message types
│   ├── report.ts            # Report schema, section names, JSON conversion
│   ├── reportTarget.ts      # Device label, report address policy, report URL
│   └── senderPresence.ts    # When the receiver closes
├── probe/
│   ├── types.ts             # ProbeScope: the part of the browser the probe reads
│   ├── guards.ts            # Run-time checks for elements and contexts
│   ├── platform.ts          # identity, screen, frameRate, webGl, audio, apis
│   ├── media.ts             # webCodecs, mediaSource, decodingInfo, video
│   ├── opusHead.ts          # Opus identification header for the 5.1 Opus question
│   ├── webrtc.ts            # webRtc
│   ├── runProbe.ts          # Runs the sections in order, each bounded in time
│   ├── encodeReport.ts      # zlib and base64url for the report URL
│   └── summary.ts           # One line per section for the screen
├── ui/
│   └── screen.ts            # Status, rows and version, written with textContent only
├── css/
│   └── screen.css           # TV-safe layout shared by both pages
└── test/                    # Fakes for the browser scope, Cast runtime, screen and timers
e2e/
├── support/server.ts        # Serves dist/, decodes reports, CAF stand-in script
├── receiver.spec.ts         # Receiver against the CAF stand-in
└── probe.spec.ts            # Probe page delivering its report by navigation
```

## Runtime Invariants

- **Chrome 90 floor**: `vite build` targets Chrome 90 and TypeScript's library is ES2021, so a Chromecast Ultra runs every page. Every API newer than that is optional in `ProbeScope` and feature-detected.
- **Bounded sections**: Each probe section has ten seconds; a section that throws or does not answer is recorded with its error and the run carries on. An audio context that waits for a user gesture is given one second to start.
- **Frozen outputs**: Reports and the adapters' ports are frozen.
- **Text-only DOM writes**: `textContent`, `createElement` and `replaceChildren` only.

## Verification

| Layer         | Tooling                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| Static checks | Prettier, ESLint (`strictTypeChecked`, `--max-warnings=0`), `tsc --noEmit`, Stylelint        |
| Unit tests    | Vitest with injected fakes, 100% V8 statement, branch, function and line coverage            |
| End-to-end    | Playwright Chromium against the built `dist/`, with a CAF stand-in and a local report server |
| Supply chain  | Zero-suppression check, SHA-pinned actions, OSV-Scanner, Gitleaks, CodeQL, Dependency Review |
