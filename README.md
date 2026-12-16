<p align="center">
  <img src="docs/raiku.svg" width="100%" alt="Raiku desktop assistant. Voice, chat and desktop control.">
</p>
<p align="center">
  <img src="docs/platforms.svg" width="94%" alt="Raiku 1.2.1 · Windows x64 installer · macOS DMG target · Linux AppImage target">
</p>
<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> &nbsp; · &nbsp;
  <a href="#local-4b-fallback"><b>Local 4B fallback</b></a> &nbsp; · &nbsp;
  <a href="#build-from-source"><b>Build from source</b></a> &nbsp; · &nbsp;
  <a href="#privacy-and-controls"><b>Privacy</b></a>
</p>

**Raiku** (RYE-koo) is the desktop assistant formerly called Jarvis. Ask about an error on your screen, find a moment in a recording, or show Raiku a task you want to repeat. Claude handles the main conversation. When Claude is unavailable, **Qwen3.5 4B** can use your screen and request tools. Turn on **Local** to go straight to Qwen.

## Faster local tools in 1.2.1

- **Screenshots** go straight to the approval card when the request clearly uses the current display. Qwen reads the approved image once. You can still ask for another monitor.
- **Quick checks** such as `Run node --version`, `Check git --version`, and `Run python --version` show the exact operation for approval and return the program's output. These checks and **Start teaching** can begin without loading Qwen.
- **Automatic fallback** can skip a Claude retry of five seconds or longer for a rate limit or server outage. Raiku first checks that both native model files have already passed verification and that Claude hasn't started work.
- **Desktop** keeps the bolt still while idle and saves the final window position after a drag. Watch yields during dictation, teaching, and local model setup. The status line shows when Raiku is checking model files or reading images.

## Quick start

<img align="right" width="252" src="docs/panel.png" alt="Raiku chat window with Watch, Screen, Voice, Wake, Local and Teach controls">

**Upgrading from Jarvis on Windows**

1. Quit Jarvis or the previous Raiku from its tray menu. Keep the old profile in place.
2. Extract the Windows x64 ZIP and open `Raiku-Setup-1.2.1.exe`. If you have the source checkout, [build the installer](#build-from-source) first.
3. Choose **Install**, then **Open Raiku**. Press <kbd>Alt</kbd> + <kbd>J</kbd> to show or hide the panel.
4. Check **Watch**, **Screen**, **Voice**, **Wake**, and **Local**. Raiku imports your existing settings, memory, and learned tasks on first launch.
5. Right-click the floating bolt or the tray icon and select **Set up local 4B** while online. Wait for the setup test to finish. If the model and adapter are already installed, select **Test model**.

**Try it**

- With **Screen** on, ask “What does this error mean?”
- Drop a recording into chat and ask “When did the audio cut out?”
- Press **Teach**, demonstrate a task, then click the bolt to finish.

<br clear="right">

> [!TIP]
> With **Wake** on, say “Hey Raiku” and wait for “Yes?” before asking your question. “Hey Jarvis” still works. With Wake off, press the microphone button to dictate one message.

## Local 4B fallback

| Mode | What happens |
| --- | --- |
| 🟢 Claude first | With **Local** off, Raiku tries Claude for each new request. |
| 🟣 Automatic fallback | If sign-in, quota or connection fails before any reply, permission request or action, Qwen takes this turn. |
| 🔵 Local | Turn **Local** on to skip Claude for chat, Watch and Teach. **Screen** includes a screenshot with the message. |
| 🟠 Review | Check each proposed operation. Click the preview to adjust a target, use arrows for fine movement or Home to reset. Select **Allow once** or **Deny**. |
| 🔴 Stop | Denial ends the turn. Use **Esc** during desktop control or press **Stop**. Raiku never replays a partially completed Claude task locally. |

**Try it** with **Local** on. Ask "Take a screenshot and read the heading" or "Read my memory file and summarize it." Review the proposed action before allowing it. A small model can miss a target or make a wrong assumption. Check the crosshair, file name and text closely.

### What Qwen can do

| Tools | Scope |
| --- | --- |
| Screenshot, click, type, press keys and scroll | Each input follows an approved desktop view. A fresh picture follows the action. Review text and Enter separately. |
| Watch video, start teaching | Use local transcripts and sampled frames. Qwen sees up to four images per batch. Ask about a shorter interval for detail. Watch and Teach analysis cannot issue commands. |
| Read, Glob, Grep, Write, Edit | Work with small UTF-8 text files, including memory and learned tasks. Write creates a new file. Edit replaces a unique match. Protected paths and likely credentials are excluded. |
| WebSearch, WebFetch | Send an approved query to DuckDuckGo or retrieve one public HTTPS page. These requests use the network and may fail on sites that require JavaScript, authentication or redirects. |
| run_command | Check a directory, a runtime version, or Git status, diff summary and recent history. Local mode has no general-purpose shell. |
| ToolSearch, TodoWrite | Find a local tool or display a checklist in chat. Claude-hosted services and external connectors require their own integrations. |

Qwen keeps a short, in-memory history of the last three local exchanges until you start a new conversation or quit. It never receives Claude credentials or a Claude session. The local loop stops after ten actions. A Claude approval cannot authorize a local action.

### Choose a local runtime

Right-click the floating bolt or tray icon and choose **Set up local 4B**. Setup selects the first available runtime. No model downloads run at startup. To disable automatic fallback, uncheck **Use local 4B if Claude is unavailable** and leave **Local** off.

| Runtime | Setup |
| --- | --- |
| **llama.cpp** | Install `llama-completion` and `llama-mtmd-cli` together on PATH, or point `RAIKU_LLAMA_COMPLETION` to the first executable. Windows also checks Nori's runtime folders. Setup verifies the [2.74 GB Q4_K_M model](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/blob/main/Qwen3.5-4B-Q4_K_M.gguf) and [672 MB F16 vision adapter](https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/blob/main/mmproj-F16.gguf) by SHA-256. It reuses installed files. |
| **Ollama** | Without a native completion executable, start Ollama locally. Setup requests [qwen3.5:4b](https://ollama.com/library/qwen3.5:4b) from `127.0.0.1:11434`. Allow about 4 GB and use a runtime supporting images and structured output. |

For an offline upgrade, the alternate Windows installer also accepts a verified `mmproj-F16.gguf` next to the EXE. Download it separately or use the built-in setup. Model weights stay out of Git. Keep the earlier Q4_K_M file when upgrading from 1.1.2.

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

The alternate setup is unsigned. It uses Windows tar.exe, needs about 1.6 GB free to install, and creates shortcuts to `%LOCALAPPDATA%\Programs\Raiku\1.2.1\Raiku.exe`. The optional local model needs additional disk space. Keep Jarvis closed while Raiku runs because they share a shortcut and a reader port.

To return to the old app after a side-by-side installation, turn off **Start with Windows**, quit Raiku and reopen Jarvis. The alternate setup keeps application files separate from your profile. You can remove its versioned folder and Raiku shortcuts after quitting.

To offer a newer Windows build, place the installer and generated `version.json` together in the Raiku profile's `updates` folder. Choose **Check for local updates** or wait for the next idle check. Raiku checks at startup and every 30 minutes. It verifies the target architecture and checksum before asking to install. Check the publisher independently.

The old `Desktop/INVENTIONS/Jarvis/release` folder is also checked. Legacy Jarvis can launch an installer from there automatically. Use the Raiku updates folder for ordinary releases. On macOS and Linux, replace the native package.

</details>

## Privacy and controls

> [!IMPORTANT]
> **Screen** includes a screenshot with your messages. **Watch** separately checks for screen changes about once a minute. Text, screenshots, task demonstrations, and requested file content can go to Claude under your account. Automatic fallback still tries Claude first. **Local** skips Claude. Approved web requests still leave this device.

- **Pause** stops watching and listening, cancels the active task, and discards any demonstration in progress.
- **Esc** stops desktop control. Approve a single step or the current task. If Raiku cannot register Esc, it declines control.
- **Teach** captures screenshots and click positions. Avoid displaying secrets. Learned instructions are stored in the profile's `skills` folder.
- Voice recognition and speech playback run locally. Recording analysis can send transcript excerpts and frames to Claude. Transcripts are cached locally.
- Settings, memory, and local models live in the Raiku profile under Windows Roaming AppData, macOS Application Support, or the Linux configuration directory.

## Verification

Run `npm test` for the automated suite. On a graphical desktop, run `npx --no-install electron scripts/ui-smoke.js` to check the renderer and preload without sending a chat request.

With the native model and vision adapter installed, run `node scripts/bench-local.js` to measure local fallback. To use a different profile, pass its folder as the first argument. The test simulates a Claude quota limit and supplies the sample panel image from this repository. It checks the answer and reports the median time to request approval and to answer across three runs. It never captures your desktop or contacts Claude.

Windows checks covered the packaged app, local Qwen3.5 4B on llama.cpp b13084, a test image, a temporary memory file and a simulated Claude quota failure. The preview and approval flow were tested in an isolated renderer. Input actions, live web responses, microphone capture and video decoding still require end-to-end checks. Native macOS and Linux packages and Ollama remain unverified.
