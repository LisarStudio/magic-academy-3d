# Windows desktop — test report

**Build:** 0.0.150 · Windows x64 · 12 Dec 2026

**Package status:** generated and statically validated; native gameplay test remains open.

## Passed

- `npm test` passes the progression, Silvito challenge, 16 compact animation assets, 15 orientation checks, boss HUD, startup handoff, crypt/save, chest, and input-release checks.
- `npx tsc --noEmit` passes.
- `verify-desktop-package.mjs release/windows` passes: 334 packaged files, 51 critical assets, package version 0.0.150.
- The staff socket restore, Continue loading path, startup media version, local Wukong assets, and offline game files are present in the package.

## Not verified here

- The packaged Electron app did not open in the managed QA session. A prior isolated launch ended before a window appeared with `Crashpad ... CreateFile: Access denied (0x5)`.
- Gameplay is not manually approved: Continue/restore, staff pickup, chest, crypt, portal, story narration, desktop input, and offline behavior still need an ordinary Windows session.
- FPS, frametime, GPU/VRAM, and first-load latency were not measured on player hardware. No 60 FPS claim is made.
- The Windows package is unsigned; SmartScreen behavior was not tested or bypassed.

The managed test did not weaken Electron sandboxing or Windows protections. Static package validation is not a substitute for the pending runtime walkthrough.
