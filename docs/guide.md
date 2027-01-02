# Using ClankerGUI

What there is and where to find it. To get started, see [how to install it](install.md).

## Chats

- **New chat** (Ctrl+N) opens a setup screen: the kind of job, the goal, skills and tools, what Claude may do, and how hard it may push the PC. Everything there is optional. **Skip** goes straight to an empty chat. Save choices you use often as a loadout.
- Chats from the Claude app and the terminal are there already. When you carry one on, it becomes a copy, and the original stays as it was.
- **The list is in the order you put it.** Drag a chat up or down, onto **Pinned**, or into a folder. On a phone, hold it for a moment first. New chats come on top. Until you move something, the list is newest first; from then on everything stays where it is.
- **Folders are your own**, and have nothing to do with where a chat works. The button beside **New chat** makes one. Drag its name to move it; its **⋯** menu, or a right click, renames it, gives it a colour or deletes it. Its chats then go back to the list. **+** starts a chat in it. Each device remembers which folders are folded.
- A chat's **⋯** menu moves it too, and pins, renames, archives, deletes, and opens its settings.
- A project can have a style of its own: **Settings → Styles**, then **⋯** on a style and **Use only for**.
- **Archive** puts a chat away without losing anything. If it is at work, or has something running or scheduled, it asks first, because that stops. Its lanes go along. Archived chats are at the end of the list under **Archived**, with a search, and can be read there. **Unarchive** brings one back with its lanes, and you go on where you were. Chats you had archived in the Claude app are there too.
- **Session settings**: the chat's name, colour and icon, everything chosen on the setup screen, and all the pictures, video and sound in it, with a search.

## Messages

- Paste or drop anything into the window: pictures, files, folders, long text.
- Type **/** for commands and skills.
- While Claude works, another message waits in the queue. **Send now** has Claude drop the step it is on and read it at once. **X** puts it back in the message box, so you can change it.
- **Go back and change a message**: the pencil beside anything you sent puts it in the message box again. Once you send it, the chat goes on from there, and what came after it goes. Nothing happens before that, and **Esc** leaves it as it was. If more than one answer goes, the chat as it was is kept under **Archived**, and can go on by itself.
- While you change a message, a switch can also **undo what Claude changed in files** since then. That covers what Claude edited itself, and not what its commands and helpers did. Your own edits to those files since then go too. It works from the first message sent with version 0.13 on.
- When Claude wants to do something that needs a yes, the question shows above the message box. **Permissions** under the box decides how much each chat asks. On **Bypass permissions** nothing does: it goes before every “Ask” in the chat's setup, and Claude makes its choices itself. “No” in the setup still holds, and Claude Code itself may stop at a few things it protects, such as its own settings.
- When Claude wants to know something from you, its questions show there too, one at a time, with answers to choose from. Pick one, write your own, or do both. **You decide** leaves it to Claude. What you answered stays in the chat. To be asked more often, say so: "ask me questions first".
- Click a picture to see all of them, with the arrow keys to go through them and a button that finds the file in its folder.
- The side panel (Ctrl+J) shows pages Claude made, what changed in your files, its helpers and lanes, and its jobs.

## Lanes

A lane is a chat of its own that works beside a main chat, at the same time. Use them to fix small things while the main chat does something long, or to have several jobs done at once.

- **Ask for them**: "spin up a lane that fixes the menu while you do the rest". Claude gives each lane its job and its name. It can also look at its lanes, tell them more and stop them.
- **Or start one yourself**: **New lane** in the chat's **⋯** menu. Your first message is its job.
- Lanes stand below their main chat in the list, each with what it is doing, and say **Needs you** when they wait for a yes. **2 lanes** above the message box opens all of them in the side panel, step by step. At the top of a lane is the way back to its main chat.
- A lane can report back: how it ended then arrives in the main chat as a message, and Claude goes on from there. One you started yourself does not.
- It starts with the folder, account, model and permissions of its main chat, and never with more permissions. It does not know what was said there.
- Lanes share the folder. If two could change the same files, ask for a git worktree for one of them.
- Up to eight lanes of a chat work at once. Each one uses your plan like any other chat. Chats in overnight mode start none, since those would not stop at its limits.
- Lanes of cloud sessions stand below their main session too.

## What goes on by itself

- Chats keep working when you close or update ClankerGUI. Open it again and you are back in the middle of them.
- **Jobs** in the side panel lists the commands Claude left running, each with a stop button, and the times it planned for itself.
- **Overnight mode** (the moon) lets chats work through the night, stops at a time or a usage limit, and has a report ready in the morning.

## Cloud sessions

Sessions that run in Claude's cloud, such as those from claude.ai/code, are in the sidebar under **Cloud**. Open one to read it, write to it and follow it as it works. Renaming, pinning and archiving happen in the cloud too, and the sessions you archived there are under **Archived**. Deleting one for good is only possible on claude.ai.

- With more than one account, each account's sessions are listed. You do not have to change accounts to use them, and they use the plan of the account they belong to.
- When Claude asks for permission over there, it can only be answered on claude.ai. The chat then says **Needs you**, with a button that opens the page.
- **Stop** only ends the following here. Claude goes on in the cloud.
- Files Claude sends you are listed in the chat. **Download** puts them in your Downloads folder, and pictures show by themselves. On the phone they are saved there. Files over 35 MB are only on claude.ai; **Ask for smaller parts** writes a message that has Claude split them.
- Files cannot be sent to them from here, and new ones start on claude.ai/code.

## Accounts

At the bottom left is the account in use, with its picture. Click it to change to another one, or to add one.

- Each account signs in once, through Claude Code itself. After that, changing takes one click.
- **Settings → Accounts** has the name and picture of each, and how much of its plan is used. Click the picture to choose one.
- Chats move to the account in use with their next message. Nothing stops when you change: a reply that is being written, and whatever runs in the background, finishes on the account it started with.
- To keep a chat on one account, choose **Always …** in its **⋯** menu, in the menu with the model, or as you set it up. Its picture then stands on the chat's icon. Cloud sessions always work on the account they were made with, whichever is in use.

### Who sees what

A chat on this PC is kept on this PC. It does not show up on claude.ai, whichever account it works as. Claude's answers do come from Anthropic, under the account in use, which keeps a copy for [30 days, or 5 years if that account allows training](https://code.claude.com/docs/en/data-usage).

These are in the account itself, for everyone who can sign in to it:

- Cloud sessions.
- Chats you put in the Claude app with **Control from phone**, or with **Settings → Phone → Control chats from the Claude app**.
- What Claude publishes to claude.ai for you, such as artifacts, and whatever it does through that account's connectors, such as its Google Drive.
- How much of the plan is used.

If an account is shared or belongs to work, switch on **Keep my other chats off it** in **Settings → Accounts**. It can then never be the one in use, and only its cloud sessions and the chats you assign to it use it.

## Usage

The ring beside the account shows how much of the plan is used: the five hours or the week, whichever is fuller. **Settings → General** changes it to a bar or a number, or hides it. Under a reply stands about how much of the plan it took, once ClankerGUI has measured what your plan holds.

## Looks

- **Settings → Styles** has nine ready-made ones. **Tweak this one** or **Start from scratch** lets you tell Claude what you want, and shows it as it happens. See [styles.md](styles.md).
- Ctrl and **+**, **−** or **0** makes everything larger, smaller or normal again.
- Ctrl+Alt+0 always brings the original style back, whatever a style did.
- Dark, light or as Windows has it: **Settings → General**.

## Power

**Settings → Power** sets how much of the processor and memory each pace may use. Windows holds Claude and everything it starts to that. **House rules** there are your own instructions for every chat.

## Your phone

The Android app shows the same chats and does nearly everything the PC does, and tells you when a chat needs you. [How to install it](install.md#3-your-phone) says how to pair it. At home it uses your Wi-Fi; away from home it needs [Tailscale](https://tailscale.com/download) on both, signed in to the same account.

Pictures, video and sound in a chat have a button that saves them on the phone, in its Downloads folder. So do files that Claude hands over. The app keeps itself up to date.

## Keys

| Keys | What they do |
| --- | --- |
| Ctrl+N | New chat |
| Ctrl+B | Show or hide the sidebar |
| Ctrl+J | Show or hide the side panel |
| Ctrl+, | Settings |
| Enter, Shift+Enter | Send, new line |
| Ctrl and +, − or 0 | Size of everything |
| Ctrl+Alt+0 | Back to the original style |
