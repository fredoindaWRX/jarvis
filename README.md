<p align="center">
  <img src="docs/raiku.svg" width="100%" alt="Raiku desktop assistant. Voice, chat and desktop control.">
</p>
<p align="center">
  <img src="docs/platforms.svg" width="94%" alt="Raiku 1.1.2 · Windows x64 installer · macOS DMG target · Linux AppImage target">
</p>
<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> &nbsp; · &nbsp;
  <a href="#local-4b-fallback"><b>Local 4B fallback</b></a> &nbsp; · &nbsp;
  <a href="#build-from-source"><b>Build from source</b></a> &nbsp; · &nbsp;
  <a href="#privacy-and-controls"><b>Privacy</b></a>
</p>

**Raiku** (RYE-koo) is the desktop assistant formerly called Jarvis. Ask about an error on your screen, find a moment in a recording, or show Raiku a task you want to repeat. Claude handles the main conversation. A local Qwen3.5 4B model can answer individual text messages when Claude is unavailable.

## Quick start

<img align="right" width="252" src="docs/panel.png" alt="Raiku chat window with Watch, Screen, Voice, Wake and Teach controls">

**Upgrading from Jarvis on Windows**

1. Quit Jarvis from its tray menu. Keep the old profile in place.
2. Extract the Windows x64 ZIP and open `Raiku-Setup-1.1.2.exe`. If you have the source checkout, [build the installer](#build-from-source) first.
3. Choose **Install**, then **Open Raiku**. Press <kbd>Alt</kbd> + <kbd>J</kbd> to show or hide the panel.
4. Check **Watch**, **Screen**, **Voice**, and **Wake**. Raiku imports your existing settings, memory, and learned tasks on first launch.
5. Right-click the floating bolt or the tray icon and select **Set up local 4B** while online. Wait for the test reply before relying on the backup.

**Try it**

- With **Screen** on, ask “What does this error mean?”
- Drop a recording into chat and ask “When did the audio cut out?”
- Press **Teach**, demonstrate a task, then click the bolt to finish.

<br clear="right">

> [!TIP]
> With **Wake** on, say “Hey Raiku” and wait for “Yes?” before asking your question. “Hey Jarvis” still works. With Wake off, press the microphone button to dictate one message.

## Local 4B fallback

> [!NOTE]
> Upgrade to **1.1.2** if the local model failed to start under 1.1.1. This update fixes a llama.cpp prompt formatting crash. If you already downloaded the model, run **Set up local 4B** and choose **Test model** to reuse it.

If Claude cannot sign in, reaches a usage limit, or encounters a service or network failure **before it answers or uses a tool**, Raiku can try the current message once with **Qwen3.5 4B**. The panel identifies the switch. Your next message tries Claude again.

| What happens | What Raiku does |
| --- | --- |
| 🟢 Claude is available | Continues the Claude conversation with your normal controls. |
| 🟣 Claude is unavailable before work starts | Sends only your current text to the local model. |
| 🟠 Claude already replied or requested permission | Stops and reports the problem so an action cannot run twice. |
| 🔴 You cancel, deny permission, or encounter a policy restriction | Stops without rerouting the request. |

The local model cannot see your screen, open files, type, click, or recall earlier messages. It does not take over Watch or Teach. If you need it to explain an error, include the error text in your question.

### Choose a local runtime

The **Set up local 4B** menu item selects the first available route below. Downloads only start when you request setup. Model files stay out of Git.

| Runtime | Setup |
| --- | --- |
| **llama.cpp** | Put `llama-completion` on PATH or set `RAIKU_LLAMA_COMPLETION` to its absolute path. Windows also checks Nori’s llama.cpp runtime folders. Setup downloads the [2.74 GB Q4_K_M model](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/blob/main/Qwen3.5-4B-Q4_K_M.gguf), verifies SHA-256, then tests it offline. |
| **Ollama** | Start Ollama locally. Without a native completion executable, setup requests [qwen3.5:4b](https://ollama.com/library/qwen3.5:4b) from `127.0.0.1:11434`. Allow about 4 GB for the download. You can also run `ollama pull qwen3.5:4b` ahead of time. |

To turn this off, uncheck **Use local 4B if Claude is unavailable** in the tray menu. To stop setup, select **Cancel** in the same menu.

## Build from source

Use **Node.js 22.12 or newer** and npm on the operating system and CPU you plan to run. Sign in with your own Claude account for full assistant features. Skip the login command if Claude Code is already signed in.

```sh
npm ci
npm run setup
node scripts/check-host.js
npm test
npm run login
npm start
```

Run `npm run build` to create a package in `release/`. Use `npm run pack` if you want an unpacked application.

| Target | Output | Host requirements |
| --- | --- | --- |
| 🟦 Windows x64 | Per-user EXE | Windows PowerShell, English speech recognition, and a microphone for voice input. |
| 🟪 macOS, Apple Silicon or Intel | DMG and ZIP | Grant Microphone, Screen Recording, Accessibility, and Input Monitoring for the features that need them. |
| 🟩 Linux x64 | AppImage | Use X11 for global input and click markers. Chat remains available under Wayland. |

<details>
<summary><b>Speech engines and browser reader</b></summary>

Windows setup downloads the speech engines and their models. On macOS and Linux, setup fetches the models. Install native [whisper-cli](https://github.com/ggml-org/whisper.cpp) and [Piper](https://github.com/rhasspy/piper) separately. Piper must accept `--model` and `--output_dir` and print a WAV path per sentence.

To ship those engines, place each executable and its runtime dependencies in `vendor/whisper/` or `vendor/piper/` before building. Otherwise put them on the destination machine's PATH, in `/opt/homebrew/bin`, `/usr/local/bin`, or `/usr/bin`. Wake starts off on fresh macOS and Linux profiles.

A local English system voice can read replies without Piper. Page reading requires Piper. For Raiku Reader, load the profile's `browser-extension` folder as an unpacked extension in Chrome, Edge, or Brave. Keep just one version of the reader enabled.

</details>

<details>
<summary><b>Windows installation, rollback and updates</b></summary>

The standard Windows build uses NSIS. If the compiler fails after electron-builder has produced the x64 archive, run `node scripts/windows/build-setup.js` to create an alternate per-user .NET Framework installer. Its `--verify` option tests extraction and file hashes without installing.

The alternate setup is unsigned. It uses Windows tar.exe, needs about 1.6 GB free to install, and creates shortcuts to `%LOCALAPPDATA%\Programs\Raiku\1.1.2\Raiku.exe`. The optional local model needs additional disk space. Keep Jarvis closed while Raiku runs because they share a shortcut and a reader port.

To return to the old app after a side-by-side installation, turn off **Start with Windows**, quit Raiku and reopen Jarvis. The alternate setup keeps application files separate from your profile. You can remove its versioned folder and Raiku shortcuts after quitting.

To offer a newer Windows build, place the installer and generated `version.json` together in the Raiku profile's `updates` folder. Choose **Check for local updates** or wait for the next idle check. Raiku checks at startup and every 30 minutes. It verifies the target architecture and checksum before asking to install. Check the publisher independently.

The old `Desktop/INVENTIONS/Jarvis/release` folder is also checked. Legacy Jarvis can launch an installer from there automatically. Use the Raiku updates folder for ordinary releases. On macOS and Linux, replace the native package.

</details>

## Privacy and controls

> [!IMPORTANT]
> **Screen** includes a screenshot with your messages. **Watch** separately checks for screen changes about once a minute. Text, screenshots, task demonstrations, and requested file content can go to Claude under your account. Enabling the local fallback still tries Claude first.

- **Pause** stops watching and listening, cancels the active task, and discards any demonstration in progress.
- **Esc** stops desktop control. Approve a single step or the current task. If Raiku cannot register Esc, it declines control.
- **Teach** captures screenshots and click positions. Avoid displaying secrets. Learned instructions are stored in the profile's `skills` folder.
- Voice recognition and speech playback run locally. Recording analysis can send transcript excerpts and frames to Claude. Transcripts are cached locally.
- Settings, memory, and local models live in the Raiku profile under Windows Roaming AppData, macOS Application Support, or the Linux configuration directory.

## Verification

**54 automated tests** cover migration, release checks, simulated platform startup, speech processing, permission handling, cancellation, and 4B fallback behavior. Run `npm test` to repeat them. On a graphical desktop, run `npx --no-install electron scripts/ui-smoke.js` to exercise the renderer and preload without sending a chat request.

Windows x64 checks covered package extraction, file hashes, and the Raiku panel. With the verified Qwen3.5 4B model and llama.cpp b13084, the packaged app returned a real offline reply and answered a second question after a simulated Claude outage. Live Claude access, microphone and desktop control, and native macOS and Linux packages still need host verification.
