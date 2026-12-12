# Wukong macOS package

The project now has an Electron macOS target that packages the shared desktop
build as ZIP archives for Apple Silicon (`arm64`) and Intel (`x64`). The app
uses the bundled `wukong-app-icon.icns` and stores macOS saves under
`~/Library/Application Support/Lisar Studio/Wukong macOS`.

Build on a Mac (the macOS Electron packager refuses to run on Windows):

```sh
npm install
npm run package:mac
```

The generated archives are written to `release/mac`. They are not signed or
notarized by this repository configuration. A Mac will therefore require the
usual local confirmation for software from an unidentified developer. To
distribute without that warning, sign with the studio's Apple Developer ID and
notarize on a macOS machine with the required Apple account credentials.

Before sending either archive, open the `.app` on the target Mac and verify
startup, video playback, audio, mouse lock, and gameplay on the intended CPU
architecture. Windows CI cannot perform that runtime check.
