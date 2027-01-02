# ClankerGUI

**Claude Code in a window of its own.** A free, open source desktop app for Windows that runs many Claude Code chats at once, shows you everything they do, and lets you answer them from your phone.

[![The ClankerGUI trailer. It opens with sound](docs/trailer.webp)](https://cdn.jsdelivr.net/gh/DingoDevYT/ClankerGUI@main/docs/trailer.mp4)

[Watch the trailer with sound](https://cdn.jsdelivr.net/gh/DingoDevYT/ClankerGUI@main/docs/trailer.mp4), 65 seconds.

**[Download for Windows](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe)** · [Download for Android](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI.apk) · [How to install](docs/install.md) · [How to use it](docs/guide.md) · [Make it yours](docs/styles.md)

## What it does

**See everything**
- Many chats at once, in the order and the folders you put them in. Every file Claude reads, every command it runs and every helper it sends out shows as it happens.
- **Lanes**: chats that work beside a main chat at the same time. Ask Claude to spin some up, or start one yourself. They can report back.
- **Cloud sessions** of every account beside your own chats: read them, write to them, and download the files they send you.
- Pictures, video and sound that Claude makes show right in the chat.

**Stay in charge**
- Say yes or no to what Claude wants to do, on the PC or on your phone. Each chat has its own level of permission.
- When Claude has a question, pick an answer, write your own, or let Claude decide.
- **Send now** has Claude drop the step it is on and read your message at once.
- **Go back**: change any message you sent and go on from there, with the files as they were if you like. The chat as it was is kept.
- Limits on the processor and memory Claude may use, which Windows enforces.
- How much of your plan is used is always in view, and about how much each reply took.

**Let it run**
- Chats keep working while ClankerGUI updates, closes or crashes. Open it again and you are back in the middle of them.
- **Overnight mode** works through the night, stops at a time or a usage limit, and has a report ready in the morning.
- What runs in the background and what is planned for later, in a list for each chat.

**Make it yours**
- Nine styles, or describe your own and watch the app change.
- More than one Claude account, one click apart. Keep a chat on one of them if you like.
- Your chats from the Claude app and the terminal are there already. Pin them, archive them, give them a name, an icon and a colour.

![A chat with three lanes beside it, and four helpers on the conveyor above the message box](docs/desktop.png)

<p>
  <img src="docs/phone.png" width="23%" alt="The phone: two chats at work, and one that asks whether it may run a command">
  <img src="docs/morning.png" width="74%" alt="The report after a night: what got done, and what still needs an answer">
</p>

## Install it

You need Windows 10 or 11, and [Claude Code](https://code.claude.com/docs/en/setup) with an account that may use it. If Claude Code is missing, paste this into PowerShell first, or let ClankerGUI show you how:

```powershell
irm https://claude.ai/install.ps1 | iex
```

Then:

1. **[Download ClankerGUI-Setup.exe](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe)** and open it.
2. If Windows says it **protected your PC**, choose **More info**, then **Run anyway**. It says that about every program that has no paid certificate. The code is all here, and each release is [installed on a clean Windows](https://github.com/DingoDevYT/ClankerGUI/actions/workflows/install.yml) to see that it works.
3. That was it. ClankerGUI is on your desktop and in the Start menu, and opens by itself.

Or all of it in one line, in PowerShell:

```powershell
irm https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe -OutFile "$env:TEMP\ClankerGUI-Setup.exe"; & "$env:TEMP\ClankerGUI-Setup.exe"
```

### On your phone

For Android 10 or newer. The PC does the work, so it has to be on.

1. On the PC: **Settings → Phone**, switch on **ClankerGUI app on your phone**. If Windows Firewall asks, allow it on private networks.
2. To use it away from home, install [Tailscale](https://tailscale.com/download) on both, signed in to the same account. For at home only, choose **Allow this network** instead.
3. On the phone: open [ClankerGUI.apk](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI.apk), and let your browser install it when Android asks.
4. On the PC: **Pair a phone**. On the phone: **Scan the code**.

[The long version](docs/install.md) has every step, and what to do when one does not work.

## Your first five minutes

1. **Sign in.** The dot at the bottom left is green when Claude Code is there. If you have never signed in, choose **Settings → Accounts → Sign in**: Claude's own sign-in opens in your browser.
2. **Start a chat.** **New chat** (Ctrl+N) asks what it is for, which folder to work in and what Claude may do. Everything there is optional, and **Skip** goes straight to an empty chat.
3. **Answer it.** When Claude wants to run a command or change a file, the question shows above the message box. **Ask permissions** under the box decides how much it asks.
4. **Do two things at once.** Say "spin up a lane that fixes the menu while you do the rest", or choose **New lane** in the chat's **⋯** menu.
5. **Go to bed.** The moon at the bottom starts overnight mode: pick the chats and when to stop.
6. **Change how it looks.** **Settings → Styles**. Ctrl+Alt+0 always brings the original back.

[The guide](docs/guide.md) has the rest, with all the keys.

## Update it, or remove it

- **Update**: **Update now** shows up by itself when there is a new version. Your chats stay, and keep working meanwhile. The phone app updates itself.
- **Remove**: Windows **Settings → Apps → ClankerGUI → Uninstall**. Your chats stay on the PC unless you tick **Delete the application data**. Claude Code is left alone.

## If something is in the way

| What you see | What to do |
| --- | --- |
| Windows protected your PC | **More info**, then **Run anyway** |
| The antivirus blocks it | Check that the file is [the one from here](docs/install.md#2-clankergui), then allow it |
| Claude Code needs setting up | Install it with the line above, then **Check again**. If it is somewhere unusual: **Settings → Claude → Claude location** |
| You are not signed in | **Settings → Accounts → Sign in** |
| The setup mentions WebView2 | Get it from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/), then open the setup again |
| The phone cannot find the PC | The PC has to be awake with ClankerGUI open, and both need Tailscale on, or the same Wi-Fi. [More](docs/install.md#when-something-is-in-the-way) |

Anything else: [open an issue](https://github.com/DingoDevYT/ClankerGUI/issues/new/choose).

## What it does with your data

Chats and settings are kept on your PC. ClankerGUI has no account, no server and no tracking; all it does online by itself is ask GitHub whether there is a new version. Claude Code sends your messages to Anthropic, as it does in the terminal. The phone talks to your PC, and asks GitHub for new versions as well. [Who sees what](docs/guide.md#who-sees-what), for when an account is shared.

## Change it

| Page | What it is for |
| --- | --- |
| [docs/styles.md](docs/styles.md) | Making a style: colours, layout, fonts and add-ons, without touching the app itself |
| [docs/customize.md](docs/customize.md) | Recipes for changing the app: a colour, a form for Clank, a setting, a tab, a command, another provider |
| [docs/architecture.md](docs/architecture.md) | How the parts work together, and what each file holds |
| [docs/remote.md](docs/remote.md) | The commands and events, and the link to the phone |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Building it yourself, sending a change, publishing your own version |
| [AGENTS.md](AGENTS.md) | The rules and checks. AI agents read it by themselves, so you can open this folder in ClankerGUI and ask for the change you want |

![Picking a style, and making your own](docs/styles.png)

## License

[MIT](LICENSE): use it, change it and share it, also for money. The fonts in it have [their own open license](public/font-licenses.txt).

ClankerGUI is not made by or connected with Anthropic. It runs the `claude` command on your PC with the sign-in that command already has.
