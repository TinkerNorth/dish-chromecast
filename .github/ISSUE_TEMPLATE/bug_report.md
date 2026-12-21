---
name: Bug report
about: Report a receiver, probe or Cast device bug
title: '[Bug]: '
labels:
    - bug
---

## Describe the bug

A clear description of what happened and what you expected to happen.

## Environment

- **Cast device:** (for example Chromecast Ultra, Chromecast with Google TV)
- **Page:** (receiver or probe.html)
- **Receiver version:** (shown at the bottom of the screen)
- **Sender and version:** (for example Satellite Cast 1.2.0)

## Stream settings (for streaming bugs)

- **Mode:** (`webrtc-media` or `webcodecs-dc`)
- **Render / audio render:** (`auto`, `video`, `2d`, `webgl2`, `webgpu`, `mstg` / `auto`, `mstg`, `webaudio`)
- **Status line on the TV:** (for example "Connection lost, waiting for the stream")
- **`STATUS` or `ERROR` the sender received:** (`stream.stage`, `streamFailure.reason` or `code`)

## Reproduction steps

1. ...
2. ...

## Logs

Paste relevant `chrome://inspect` console output from the device, or the probe report (remove anything you consider private).
