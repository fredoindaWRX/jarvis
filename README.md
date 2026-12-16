# Raiku 1.1.0

Raiku (RYE-koo) is the desktop assistant formerly named Jarvis. Click the lightning bolt or press **Alt+J** to open the panel. Type a message, press the mic, or turn on **Wake** and say “Hey Raiku.” The old “Hey Jarvis” phrase also works.

## Windows upgrade from Jarvis

1. Quit Jarvis from the tray. Leave the existing Jarvis folder in place.
2. Run the unsigned Raiku installer. The alternate per-user setup installs to `%LOCALAPPDATA%\Programs\Raiku\1.1.0`. It adds desktop and Start menu shortcuts. It needs about 1.6 GB free while installing and Windows' built-in tar.exe.
3. Choose **Open Raiku**. First launch copies settings, memory, and learned Markdown tasks into `%APPDATA%\Raiku`, without replacing files already there. The old profile stays in place. Check your Watch, Screen, Voice, and Wake toggles.
4. Use your existing Claude Code sign-in. To sign in again from a source checkout run `npm run login`. The assistant uses your Claude account and usage limits.

The alternate installer keeps the Jarvis executable so you can quit Raiku and reopen Jarvis. Run one at a time because they share a shortcut and reader port. Before retiring the alternate installation, turn off Start with Windows in the tray, quit, and remove its versioned app folder and Raiku shortcuts. Retain the separate profile if you want your settings and memory.

## Native builds

Use Node.js 22.12 or later with npm. Build on the operating system and CPU you want to run. The checked-in lockfile includes per-platform Claude binaries.

| Host | Build output | Local requirements |
| --- | --- | --- |
| Windows x64 | Per-user NSIS installer | Windows PowerShell and English speech recognition. Setup fetches Piper and Whisper. |
| macOS, Apple Silicon or Intel | DMG and ZIP | Allow Microphone for speech, Screen Recording for capture, Accessibility for control, and Input Monitoring for click markers. |
| Linux x64 | AppImage | X11 for desktop control and click markers. A Wayland session can use chat, but global pointer and keyboard commands are disabled. |

```sh
npm ci
npm run setup
node scripts/check-host.js
npm test
npm run login
npm start
```

For **macOS and Linux**, setup downloads the checked English voice and transcription model. Install native whisper.cpp and Piper separately. The executables must be called `whisper-cli` and `piper`. Use the Piper command line that supports `--model` and `--output_dir` and prints a WAV path per sentence. Put executables and their runtime dependencies in `vendor/whisper/` and `vendor/piper/` before packaging to ship them with the app. Otherwise install them on each destination computer on PATH or in /usr/local/bin, /opt/homebrew/bin or /usr/bin. Setup and the host check report missing dependencies. Wake is off by default on new macOS and Linux profiles. A local English system voice can read replies without Piper. Reading browser pages requires Piper. Audio recognition and video transcripts require Whisper.

Run `npm run pack` for an unpacked application or `npm run build` for native packages in `release/`. Use `npx --no-install electron scripts/ui-smoke.js` on a graphical desktop to check the real preload and controls in a hidden test window. This test sends no chat request. If the Windows NSIS compiler fails after producing its archive, `node scripts/windows/build-setup.js` can wrap that x64 archive in an alternative .NET Framework setup. Setup's `--verify` option expands to temporary storage and checks the file hashes without installing anything.

## Daily use and privacy

- **Screen** adds a screenshot to your message. **Watch** is separate and checks for changes about once a minute. Both use your Claude account. Right-click the tray icon and choose **Pause** to stop watching and listening, discard a teaching session, and stop an active task.
- **Voice** reads replies out loud. **Wake** listens locally for the name. Pressing the mic works with Wake off. Speech recognition and speech synthesis use local engines.
- **Teach** records demonstration screenshots and click positions. Click the bolt to finish. Frames go to Claude for analysis. Avoid showing passwords and other sensitive information. Learned steps are saved under the profile's skills folder.
- Desktop control needs approval for one step or the current task. **Esc** stops control. If Esc cannot be registered, control will stay off. Existing file editing preferences carry over. Commands do not get permanent approval.
- Drop a recording into the input to insert its path. Ask for timestamps or a summary. Frames and transcript excerpts can go to Claude. Cached transcripts are kept in the local profile.
- To use Raiku Reader, load the profile's `browser-extension` folder as an unpacked extension in Chrome, Edge, or Brave. Avoid loading both old and new readers at once. Use the toolbar icon to start or stop reading.
- Text, screenshot content, task examples, and requested file content may go to Claude. Review permissions before granting control. The installed app stores local state in the Raiku profile under Windows Roaming AppData, macOS Application Support, or the Linux configuration directory.

## Local updates

Windows builds generate `version.json` with the installer name, architecture and SHA-256. To offer a newer build, place both files together in the Raiku profile's `updates` folder. The legacy Desktop/INVENTIONS/Jarvis/release folder is also checked. Legacy Jarvis can auto-start installers placed there, so use the Raiku folder for ordinary updates. Raiku checks at startup and every 30 minutes, while idle. The tray also has **Check for local updates**. Verify the source before choosing Install and restart. The checksum detects corruption and cannot authenticate a publisher.

macOS and Linux use native package replacement. A build for one platform cannot be installed on another.

## Verification scope

Windows x64 was used for development. Tests exercise local migration, update integrity, voice processing, mocked input, startup and cancellation on all three platform paths. The Windows renderer was checked in headless Chromium. Native Electron window launch, an actual user-profile upgrade, live Claude requests, real mic and mouse operation, and macOS and Linux packages need host testing.

Voice and recognition engines are [Piper](https://github.com/rhasspy/piper) and [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Third-party packages and models retain their own licenses.
