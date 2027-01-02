# Installing ClankerGUI

The long version, with what you see on the way and what to do when something does not work. The short one is in the [README](../README.md), and what to do once it runs is in [the guide](guide.md).

- [What you need](#what-you-need)
- [1. Claude Code](#1-claude-code)
- [2. ClankerGUI](#2-clankergui)
- [3. Your phone](#3-your-phone)
- [Updating](#updating)
- [Removing it](#removing-it)
- [When something is in the way](#when-something-is-in-the-way)

## What you need

- Windows 10 or 11, 64-bit.
- [Claude Code](https://code.claude.com/docs/en/setup), signed in with an account that may use it. ClankerGUI runs the `claude` command on your PC; it has no AI of its own, and uses your plan just as the terminal does.
- For the phone app: Android 10 or newer.

ClankerGUI itself is free and asks for no account.

## 1. Claude Code

Skip this if typing `claude` in a terminal already works.

1. Open the Start menu, type **PowerShell** and press Enter.
2. Paste this and press Enter. It shows nothing while it downloads, which can take a few minutes:

   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```

3. Sign in. Either type `claude` in a new PowerShell window and follow what it says, or wait until ClankerGUI runs and choose **Settings → Accounts → Sign in**. Both open Claude's own sign-in in your browser. ClankerGUI never sees your password or key.

[Git for Windows](https://git-scm.com/downloads/win) is worth having as well, because Claude works better with it. You can do without.

## 2. ClankerGUI

1. **[Download ClankerGUI-Setup.exe](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe)** (about 6 MB).
2. Open it. That is the only click: it installs, puts ClankerGUI on your desktop and in the Start menu, and opens it.

**Windows may stop you once.** The setup is not signed, because a certificate costs money every year, so Windows does not know who made it:

- Your browser may say the file is not commonly downloaded. Choose to keep it.
- A blue window may say **Windows protected your PC**. Choose **More info**, then **Run anyway**.

If you would rather check first: every line of it is in this repository, and the [release page](https://github.com/DingoDevYT/ClankerGUI/releases/latest) lists the SHA-256 of the file. Compare it with what this says:

```powershell
Get-FileHash "$env:USERPROFILE\Downloads\ClankerGUI-Setup.exe"
```

It needs no administrator. It installs for you only, in `%LOCALAPPDATA%\ClankerGUI`. If your PC has no WebView2, the part of Windows that draws the window, the setup gets that from Microsoft first, and then it takes a minute or two longer. Windows 11 has it already.

### From a terminal

The same thing in one line, for PowerShell:

```powershell
irm https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI-Setup.exe -OutFile "$env:TEMP\ClankerGUI-Setup.exe"; & "$env:TEMP\ClankerGUI-Setup.exe"
```

### From the folder

If you downloaded this whole repository, double-click **Install or open ClankerGUI** in it. It downloads and installs the newest version the first time, and opens ClankerGUI after that.

### Is it ready?

The dot at the bottom left is green once Claude Code is there. If it is missing, ClankerGUI says so, shows the command that installs it, and looks again when you choose **Check again**.

## 3. Your phone

The Android app shows the same chats, tells you when one needs you, and lets you answer from anywhere. Everything runs on your PC, so that has to be on.

1. On the PC, open **Settings → Phone** and switch on **ClankerGUI app on your phone**. If Windows Firewall asks, allow ClankerGUI on **private** networks.
2. Choose how the phone gets there, in the same place. You can use both:
   - **From anywhere**: install [Tailscale](https://tailscale.com/download) on the PC and the phone, signed in to the same account on both. It is free for personal use, and encrypts everything.
   - **At home, without Tailscale**: choose **Allow this network**. That only works on your own Wi-Fi, and is not encrypted, so only do this on a network you trust.
3. On the phone, open [ClankerGUI.apk](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI.apk). It is not in the Play Store, so Android asks whether your browser may install apps. Allow it, then choose **Install**.
4. On the PC, choose **Pair a phone**. In the phone app, choose **Scan the code**. The code works once and for five minutes.
5. Allow notifications on the phone, so it can tell you when a chat is done or needs a yes.

From then on the phone finds your PC by itself, also when addresses change. Anyone holding it can chat with Claude and approve commands on your PC, so if you lose it, choose **Remove** beside its name in **Settings → Phone**. A phone can never choose to skip permissions.

There is a second way, without our app: **Control from phone** in a chat's **⋯** menu puts that one chat in Claude's own app, through Claude Code's Remote Control.

## Updating

ClankerGUI looks for a new version by itself and shows **Update now** when there is one. One click downloads it, installs it and opens it again, which takes a few seconds. Chats that are working carry on meanwhile. Every update is signed, and ClankerGUI refuses one that is not from the same source as itself.

To look right now: **Settings → General → Check for updates**.

**Update now** shows on a paired phone as well, and updates the PC from there. That takes about a minute, and the phone then has the new version too, because it shows what the PC has.

The phone app keeps itself up to date as well, from version 1.3 on. It looks twice a day, and a minute after you put it away, and installs a new version while you are not using it; the pairing stays. Android may want a yes for that, mostly the first time, and then a notification asks for it. If you have an older one, open the [newest APK](https://github.com/DingoDevYT/ClankerGUI/releases/latest/download/ClankerGUI.apk) over it once.

Which version it is stands under **Settings → Alerts, pairing and updates on this phone**, with **Update this app** when there is a newer one. Holding the app's icon leads there too.

## Removing it

Windows **Settings → Apps → ClankerGUI → Uninstall**. Chats that are working stop.

- Your chats and settings stay on the PC, in case you come back, unless you tick **Delete the application data**. They are in `%APPDATA%\com.clankergui.desktop`.
- Claude Code, its sign-in and its own copies of your chats are not touched either way, so you can go on in the terminal.
- On the phone, remove the app like any other.

## When something is in the way

**Windows protected your PC.** Choose **More info**, then **Run anyway**. [Why it says that](#2-clankergui).

**The antivirus removes or blocks it.** New programs that few people have yet are often suspected. Check the SHA-256 as [above](#2-clankergui), then restore the file or allow it in your antivirus. If it names a threat, please [open an issue](https://github.com/DingoDevYT/ClankerGUI/issues/new/choose) with what it says.

**It says Claude Code needs setting up.** It looks for `claude` in your PATH, in `%USERPROFILE%\.local\bin` and in `%APPDATA%\npm`. If yours is somewhere else, choose the file in **Settings → Claude → Claude location**. To find out where it is, type `where.exe claude` in a terminal. Claude Code inside WSL is not found: install it in Windows too.

**Chats answer that you are not signed in.** **Settings → Accounts** shows who is signed in, with a **Sign in** button if nobody is.

**The setup stops and mentions WebView2.** It could not download it. Install the Evergreen version from [Microsoft](https://developer.microsoft.com/microsoft-edge/webview2/), then open the setup again.

**It installed but no window opens.** Start it from the desktop once more. If it still does not open, restart the PC, since WebView2 sometimes needs that, and tell us if that did not help.

**The phone cannot find the PC.** The app says what it thinks is wrong. Otherwise, check in this order:

1. The PC is on and awake, and ClankerGUI is open.
2. **Settings → Phone** on the PC has a green dot beside the way you use.
3. Away from home: Tailscale is switched on, on both, with the same account.
4. At home without Tailscale: the phone is on that Wi-Fi, not a guest network, and the firewall allows ClankerGUI on private networks: **Windows Security → Firewall & network protection → Allow an app through firewall**. ClankerGUI uses port 7717.

**A style made something unreadable.** Ctrl+Alt+0 always brings the original look back.

Something else? [Open an issue](https://github.com/DingoDevYT/ClankerGUI/issues/new/choose).
