# Third-Party Software and Attributions

This project is licensed under the GNU General Public License v2.0 or later ([`LICENSE.md`](LICENSE.md)).

## Runtime Dependencies

The pages ship with **zero runtime npm dependencies** (`dependencies: {}`).

| Component                                                | Source                                                                                                    | License                                               |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Google Cast Application Framework (CAF) Web Receiver SDK | Loaded at runtime from `https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js` | Google Cast SDK Additional Developer Terms of Service |

The SDK is loaded by the receiver page only; the probe page loads nothing from other origins.

## Development, Build, and Security Tooling

A verified CycloneDX Software Bill of Materials (`northernlight-chromecast-<version>.cdx.json`) is published with every tagged GitHub Release and documents the full build, test and verification toolchain alongside the zero runtime npm dependencies and external Google CAF v3 SDK. Development and verification tooling includes Vite, TypeScript, Vitest, `@vitest/coverage-v8`, Happy DOM, Playwright, ESLint, `typescript-eslint`, `eslint-plugin-import-x`, `eslint-plugin-jsdoc`, `eslint-plugin-promise`, Prettier and Stylelint, along with GitHub Actions security tooling (OSV-Scanner, Gitleaks and CodeQL).
