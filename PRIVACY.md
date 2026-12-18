# Privacy Policy

The Satellite Cast receiver and capability probe maintained by TinkerNorth collect no telemetry and do no tracking.

## What Data Is Handled

- **Device capabilities**: The probe measures the Cast device it runs on: its user agent and user-agent hints, CPU count and memory class, screen and page size, animation frame timing, which codecs and stream formats it decodes, WebRTC and WebGL capabilities (including GPU names), audio output latency and which browser APIs it offers. Nothing about people, accounts, networks or other devices is read.
- **Where the report goes**: On the probe page, the report is shown on screen and, only when a `report` address is given, delivered to that address, which must be a private LAN address such as a PC on the same network. On the receiver, the report is sent over the Cast session to the sender that asked for it.
- **Lifetime**: Results are kept in memory for the life of the page and are never written to cookies, `localStorage` or any other storage.

## What Data Is NOT Collected

- TinkerNorth does **not** operate any backend service, relay or signalling server for these pages.
- The pages do **not** collect analytics, crash telemetry, usage metrics or advertising identifiers.
- The pages do **not** send device reports to TinkerNorth or any third party.

## Third-Party Runtime Services

- **Static hosting (GitHub Pages)**: The Cast device downloads the static HTML, JavaScript and CSS from GitHub Pages, subject to [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-privacy-statement). You can avoid this by serving `dist/` from your own HTTPS server.
- **Google Cast Receiver SDK**: The receiver page (not the probe page) loads Google's official Cast Application Framework Web Receiver runtime (`https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js`), which operates under Google's Cast platform terms and privacy policy.

## Contact

For privacy questions or concerns, contact `security@tinkernorth.com`.
