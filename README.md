# Jarvis

An always-on desktop assistant for Windows, powered by Claude. He sits in the corner of your screen as a small orb. Say "Jarvis" or press **Alt+J** and talk to him.

## What he can do

- **See your screen.** When you ask something, he looks at the screen you're on, so you don't have to explain what you're looking at.
- **Use your mouse and keyboard.** He asks first, and you can stop him any time with **Esc**. He uses your real pointer, so let him finish before you take it back.
- **Work on files and run commands.** He asks before changing files or running anything.
- **Talk and listen.** Your speech is turned into text, and his voice is made, right on your PC.
- **Watch recordings.** Give him a video or sound file and he can tell you what was said and shown, and when.
- **Learn tasks.** Say "watch me do this", do it once, and he writes up the steps so he can repeat it.
- **Remember things.** Tell him a preference and he keeps it in a plain text file you can edit.
- **Read web pages aloud**, highlighting as he goes, with the optional browser extension.

## What you need

- 64-bit Windows 10 or 11, with a microphone if you want to talk to him
- [Node.js](https://nodejs.org) 22.12 or newer
- Your own Claude account. His usage counts against your plan.

## Setup

Open a terminal in this folder and run these one at a time:

```
npm ci
npm run setup
npm run login
npm start
```

`setup` downloads the speech engines, about 270 MB. `login` opens Claude's sign-in page; skip it if you already use Claude Code on this PC.

### Install him like a normal app

```
npm run build
```

Then run the `Jarvis-Setup` file in the `release` folder. Windows may warn that the publisher is unknown, because the installer isn't signed. Once installed he starts with Windows, which you can turn off from his tray icon.

### Reading web pages aloud (optional)

Start Jarvis once. In Chrome, Edge or Brave, open the extensions page, turn on **Developer mode**, choose **Load unpacked** and pick `%APPDATA%\Jarvis\browser-extension`.

## Using him

| Do this | To |
| --- | --- |
| Say "Jarvis", or press Alt+J | Talk to him |
| Press Esc | Stop him while he's using the mouse and keyboard |
| Right-click the tray icon | Change settings, pause him or quit |

Settings you'll find in the tray menu:

- **Show Jarvis my screen when I ask** is on by default. Turn it off and he stops getting a picture with each message.
- **Watch mode** is off by default. When it's on, he checks your screen about once a minute and speaks up if he spots something useful. This uses more of your Claude plan.

## Privacy

What you type or say (as text), and screenshots when he needs them, go to Claude under your own account. So do the files he reads for you. Audio stays on your PC.

His memory, settings and learned tasks are stored in `%APPDATA%\Jarvis`, not in this folder.

## Making him yours

His personality and rules are in the `persona` function in `src/agent.js`. Change the text, restart him, and he'll act on it.

| File | What it does |
| --- | --- |
| `src/agent.js` | Personality, rules and the connection to Claude |
| `src/main.js` | Window, tray, voice, settings and the page reader |
| `src/tools.js`, `src/hands.*` | Screen, mouse and keyboard |
| `src/teach.js` | Learning a task by watching |
| `src/video.js`, `src/media/` | Watching recordings |
| `src/voice.ps1` | Listening for his name |
| `src/ui/` | How he looks |
| `extension/` | Browser page reader |

## Credits

Voice by [Piper](https://github.com/rhasspy/piper), speech recognition by [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Both are downloaded from their official releases during setup and have their own licenses.
