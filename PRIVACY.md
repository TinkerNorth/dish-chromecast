# Privacy Policy

The Northern Light Cast receiver and capability probe maintained by TinkerNorth collect no telemetry and do no tracking.

## What Data Is Handled

- **Device capabilities**: The probe measures the Cast device it runs on: its user agent and user-agent hints, CPU count and memory class, screen and page size, HDR and colour gamut media queries, animation frame timing, which codecs and stream formats it decodes, WebRTC and WebGL capabilities (including GPU names), audio output latency and which browser APIs it offers. Nothing about people, accounts, networks or other devices is read.
- **Where the report goes**: On the probe page (`probe.html`), truncated one-line section summaries stay visible on the TV screen while the page remains open. Only when a valid `report` address is given — restricted to a canonical private LAN (`10/8`, `172.16/12`, `192.168/16`) or loopback (`127/8`) IPv4 address with path `/result` — the page navigates to that address with the encoded report in the query string over plaintext LAN HTTP. Plaintext LAN HTTP is unencrypted on the local network, and the destination URL may be recorded in browser history on non-ephemeral sessions. On the receiver (`index.html`), truncated summaries are shown on screen while open and the full report is sent over the Cast session to the sender that requested it.
- **Lifetime and referrer isolation**: Results are kept in memory for the life of the page and are never written to cookies, `localStorage` or any other web storage. Both pages set `Referrer-Policy: no-referrer` (`<meta name="referrer" content="no-referrer">`, plus `referrerpolicy="no-referrer"` on the CAF SDK script tag in `index.html`) so page URLs and query parameters are not sent in `Referer` headers.

## What Data Is NOT Collected

- TinkerNorth does **not** operate any backend service, relay or signalling server for these pages.
- TinkerNorth's page code does **not** collect analytics, crash telemetry, usage metrics or advertising identifiers.
- TinkerNorth's page code does **not** send device reports to TinkerNorth or any third party.

## Third-Party Runtime Services

- **Static hosting (GitHub Pages)**: The Cast device downloads the static HTML, JavaScript and CSS from GitHub Pages, subject to [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-privacy-statement). You can avoid this by serving `dist/` from your own HTTPS server.
- **Google Cast Receiver SDK**: The receiver page (not the probe page) loads Google's official Cast Application Framework Web Receiver runtime (`https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js`), which operates under Google's Cast platform terms and privacy policy.

## Contact

For privacy questions or concerns, contact `security@tinkernorth.com`.
