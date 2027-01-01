# Gryphon — Changelog

All notable changes to the Gryphon Obsidian plugin are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is [SemVer](https://semver.org/).

> **Project history:** This plugin was originally developed as **Hermes** through pre-1.0 milestones and was briefly published under that name at v1.0.0. It was renamed to **Gryphon** in 2026-04 to avoid confusion with the unrelated Hermes agentic system. The Gryphon v1.0.0 release is the same code as the Hermes v1.0.0 release with a name change. CHANGELOG entries below referencing "Hermes" reflect what the project was called at the time of those releases.

## [2.14.8] — 2027-01-01

### Security

- **On Windows, Gryphon's checks could contact another computer before you were asked.**
  - Problem: Gryphon looks at a path before the assistant may use it. On Windows a path can name another computer (`\\computer\share\file`), and looking whether such a file exists already makes Windows contact that computer, usually with a sign-in in your name. A web page or a note from somebody else could make the assistant name such a path.
  - Since 2.14.5 this also happened with paths that mean a place on your own computer, for example `/dev/null` in a command: Windows was asked for a computer called `dev`. Such a check could take seconds, and a command or a file was then refused for the wrong reason. Links behind such a path weren't followed.
  - A vault's settings file can name the program of an assistant. If that program was on another computer, Gryphon looked for it before you had confirmed it: as soon as the chat was opened, which Obsidian does by itself if the chat was open in that vault before. If the other computer didn't answer, Obsidian stood still for about 20 seconds.
  - Now: a path that names another computer or a device, or leads there over a link, isn't looked for before you have answered, unless it's on a share that your vault, your profile or a program you confirmed already uses. A path that starts with one slash stays on your computer, and links behind it are followed.
  - Affected: Windows only. Paths that name another computer: 2.10.0 to 2.14.7. The program in a vault's settings: 2.11.0 to 2.14.7. Paths with one slash: 2.14.5 to 2.14.7. macOS and Linux aren't affected.
  - What to do: update. If you have worked on Windows with web pages or vaults from people you don't know, with one of these versions, you can change your Windows password to be safe.
- **On Windows, a tool could be pointed at Gryphon's own folder without being refused.**
  - Problem: the folder with your API keys and chats is closed to the assistant. Written as `\??\C:\…`, a path to it wasn't recognised. Some programs on Windows open a file by such a path, for example a tool of an MCP server that is written in Python or .NET.
  - Now: such a path is judged like the usual one.
  - Affected: Windows only, 2.14.4 to 2.14.7 for reading that folder, 2.10.0 to 2.14.7 for writing to Gryphon's list of approved servers. macOS and Linux aren't affected by it.
  - What to do: update. If an MCP server on your Windows computer works with files and the assistant has read web pages, notes or vaults from people you don't know, you can replace your API keys to be safe.
- **A question about one path no longer hides what else a call does.** The most serious point comes first, and the others are named with it.

### Changed

- **On Windows, Gryphon asks before the assistant opens a path on another computer,** also for reading and in commands. If your vault lies on a network drive, paths on that drive's share work as before.
- Not covered: in a command, Gryphon sees only what is written there. A path put together from variables, or written in an unusual way, can be missed.
- Not covered: a drive letter that you have connected to a network drive counts as your own computer. A command that only reads through a link in your vault isn't asked about by this rule.
- Not covered: if Gryphon's own folder or settings file in a vault is a link to another computer, it is followed before you are asked. Obsidian has read both by then.
- There are rarer ways to name a place on another computer that Gryphon doesn't ask about yet. The next version deals with them.
- Obsidian itself may follow a link in a vault when it opens it, also one that leads to another computer. Gryphon can't change that.
- Updated `ws` to 8.23.4, a library that the packages of OpenAI and Google bring along: four security warnings of December 30 and 31. Gryphon itself opens no WebSocket connection, which is what the library is for.

Nothing else is different from 2.14.7. The license is the one of 2.14.6: free for noncommercial use only.

## [2.14.7] — 2026-12-30

### Changed

- **Gryphon knows a copy of its folder by the API keys and chats in it.**
  - Before: since 2.14.5 it also read the copy's `manifest.json`, to see whether it is Gryphon's.
  - Now: a copy that a sync program, a backup or the trash left in your vault is closed to the assistant if API keys, chats or Gryphon's list of marked notes are in it, also under most names that such programs give these files. A copy without them isn't closed any more: it holds no keys and no chats.
  - Why: Obsidian's automatic review reported 2.14.5 and 2.14.6 as a plugin that seems to update itself, and Obsidian took Gryphon out of its directory on December 30. We think this reading is the reason, but we can't be sure. Gryphon doesn't update itself.

Nothing else is different from 2.14.6. The license is the one of 2.14.6: free for noncommercial use only. If you come from an older version, this one has the security fixes of 2.14.5, listed below.

## [2.14.6] — 2026-12-30

### Changed

- **New license.** From this version on, Gryphon is free for noncommercial use only (PolyForm Noncommercial 1.0.0). Companies need a license from us: contact@polleo.ai. Earlier versions stay under the MIT license.
- **Removed unused code for unpacking archives.** It is part of Anthropic's software kit, which Gryphon uses for chats with an Anthropic API key. Gryphon never called it. Obsidian's automatic review reported 2.14.5 as a plugin that seems to update itself, and we think this code is the reason. Gryphon doesn't update itself: updates come from Obsidian.
- The licenses of the software by others that Gryphon contains are now listed with their full texts, in `THIRD-PARTY-NOTICES.md` and at the end of `main.js`.

Nothing else is different from 2.14.5. If you come from an older version, this one has the security fixes of 2.14.5, listed below.

## [2.14.5] — 2026-12-30

### Security

- **An answer in the chat could send something out as soon as it was shown.**
  - Problem: Gryphon had Obsidian draw the answers. A picture or a frame in an answer asked its web address for the content at once, without a click, and other plugins' code ran on the answer. A web page or a note from somebody else, read by the assistant, could make it write such an answer, with text from your notes in the address. With Dataview it took less: its inline queries are on by default, and a query that the assistant only repeated could put a value from your notes into a picture's address by itself.
  - Now: Gryphon draws answers itself. Nothing in an answer loads or runs by itself: a picture and an embedded note are links, a block for another plugin is shown as code, and HTML is shown as text. The address behind a link shows when you point at it, and only web and mail addresses and your own notes can be opened. This also holds for older chats, for thinking and for notices.
  - `/export` writes the conversation, your own messages included, so that the note loads and runs nothing when you open it, with Dataview or Templater neither.
  - The price: code in such a note holds invisible signs (U+200B), for example in every `::`, behind the `<` of a tag and before some `=`. `std::string` or `<div>` copied from an exported note doesn't work until you remove them. Copied from the chat, code is as written.
  - Not covered: a note that the assistant writes with its own file tools is an ordinary note. Obsidian loads the pictures in it, and plugins run what is in it.
  - Affected: every version up to 2.14.4, with every assistant.
  - What to do: update. Until then, don't let the assistant read web pages, notes or files from people you don't know. If you do, switch Dataview and Templater off first, Dataview as a whole and not only its JavaScript queries; pictures in an answer still load then. Conversations exported with an older version are ordinary notes and are drawn by Obsidian as before.

- **A vault from somebody else could reach the chats in another vault of yours.**
  - Problem: Gryphon's folder in such a vault can be a link to the Gryphon folder of another vault on your computer. Gryphon showed the chat from there, sent it to the assistant with your next message, and saved this vault's chat over it.
  - Now: if Gryphon's folder lies outside the vault, Gryphon asks before your first message, shows where the folder really is, and sends and saves no chat until you say yes. The same goes for a link in place of the settings file alone. It asks once per vault and place. You can take the yes back in the settings, in the list of approved servers.
  - If you say no and delete the link, restart Obsidian: until then Gryphon neither sends nor saves what it had loaded through it.
  - Affected: every version up to 2.14.4. If you link the folder yourself, for example to develop, you see the question once.

- **Copies of Gryphon's settings in your vault are closed to the assistant, too.**
  - Problem: a sync program, a backup, a second settings folder or Obsidian's trash can leave a copy of Gryphon's folder in the vault, with your API keys in it. 2.14.4 closed only the folder in use.
  - Now: Gryphon treats such a copy like its own folder, and a single copy of its settings file as well.
  - A folder counts as a copy when Gryphon's files are in it. Your own notes in a folder called Gryphon stay open.
  - Not covered: a copy in a packed file (zip); one that was renamed to something else than `data….json`; a search over a folder with more than 2,000 folders in it, or over the whole of another vault. The advice stays: delete copies, and replace the keys that are in them. With Claude Code and the other programs, keep no API key in Gryphon.
- **A very long file path could freeze Obsidian.** The assistant could be led to name a path with hundreds of thousands of characters, and Gryphon's check took seconds to minutes for it. Now it takes a moment.
- **Some roundabout paths got past the check of Gryphon's folder**, or of its list of approved servers: `..` behind a link in the vault, unusual forms of a `file:` address, and on Linux paths through `/proc`. Gryphon now follows a path link by link, as the system does. A folder of notes that is called `proc` is no longer refused.
- In chats with an API key, the error of a web search that failed is now marked for the assistant as text from outside, as a web page's already was.

### Fixed

- **Codex with a ChatGPT sign-in answers again.**
  - Problem: Gryphon started Codex with GPT-5.6 Terra. OpenAI refused that model for a ChatGPT sign-in in our test on 2026-12-29; on 2026-12-25 it still answered.
  - Now: the model for Codex is GPT-5.6 Luna, a smaller and cheaper one. Tested with Codex 0.145.0; on newer versions we haven't tested it. A saved choice changes by itself, for the fallback too, and Gryphon tells you once. Your chat stays in view; as after every restart, Codex starts a new session and doesn't remember it.
  - The price: Luna is the only model in Gryphon's list for Codex for now. If you sign in to Codex with an API key, you lose Terra there, although OpenAI's API still has it: Gryphon can't tell the two sign-ins apart yet. A later version is to bring back a choice.
  - Not affected: OpenAI with an API key in Gryphon. Terra stays in that list.

### Changed

- Some things in an answer look different now: Mermaid diagrams are shown as their source, and footnotes, links of the form `[text][1]` and headings underlined with `===` or `---` as they are written. Formulas and colours in code are still drawn; a formula that sets colours or styles, opens a link or defines commands is shown as text.
- A link whose words look like another address than the one behind it usually shows the real one beside them. Pointing at a link always shows it.
- In exported notes, code inside a quote or a list is written as plain lines, without a frame and colours, and a formula stands as its source. In source mode some code in a line reads `<code>…</code>`. In the chat formulas are drawn as before.
- Code in an answer has a Copy button of Gryphon's own.

## [2.14.4] — 2026-12-25

**A security update for everyone who keeps an API key in Gryphon's settings,** and for installs that have Gryphon's check files. (An install from Obsidian's directory doesn't have these files.)

### Security

- **The assistant could read the API keys that you saved in Gryphon.**
  - Problem: the keys lie in Gryphon's folder in your vault, and the assistant could open that folder without asking you. A text the assistant reads, such as a web page or a note from somebody else, could have told it to send the keys to a web address.
  - Now: in chats with an API key, Gryphon's folder is closed to the assistant's file tools. Only a command could still read it, and Gryphon asks you before a command, except in YOLO.
  - With a program as the assistant (Claude Code, Codex, Antigravity, Gemini CLI) or with MCP servers, the protection is better but not complete: an ordinary search by Claude Code can still bring the key up, and in an install from Obsidian's directory nobody asks you first. **If you use one of these, keep no API key in Gryphon.** Gemini CLI needs a Google key: give it as the environment variable `GOOGLE_API_KEY`.
  - In chats with an API key and Protected Mode on, Gryphon also asks before the assistant reads another plugin's settings file, since passwords can be in there.
  - Affected: every install up to 2.14.3 with a key saved in Gryphon.
  - Copies aren't protected: if a sync program, a backup or the trash has left a copy of Obsidian's settings folder or of Gryphon's folder in your vault, delete it, and replace the keys that are in it.
  - What to do: update. If the assistant worked with texts from people you don't know, replace the keys. The security warning on Gryphon's GitHub page has the details.
- **Auto-deny approved commands it should only have left alone.**
  - Problem: with Auto-deny and Protected Mode on, Gryphon's check approved every command and edit that matched no protected pattern. Claude Code ran them without asking in Prompt and Safe, Antigravity in Plan, too. Protected operations were still refused.
  - Now: Auto-deny only refuses protected operations. Your permission mode decides about all other commands and file edits.
  - Affected: Gryphon built from its source, up to 2.14.3; and installs from one of the old zip files (1.1.4, 1.5.2, 1.6.0, 1.6.1), also if updated since, up to 2.14.2. The security warning on Gryphon's GitHub page has the details.
- **Claude Code could run a command without asking through its Monitor tool.**
  - Problem: Gryphon's check didn't know this tool, which watches a running command, and approved it in every mode.
  - Now: it is treated like any other command.
  - Affected: the same installs, with Auto-deny on or off.
- **The window that asks about a command showed only its first 77 characters, and "Remember" covered every command that starts the same.**
  - Now: the window shows the whole command, line by line, and only file edits can be remembered. A command of more than 8,192 characters is cut in the middle, and the window says so.
  - Affected: Claude Code and Antigravity in the same installs. Chats with an API key always showed the whole command.
- **Text from outside is marked as data in more places.**
  - Problem: only chats with an Anthropic key, and some tools in Claude Code and Codex, told the assistant that web pages, files and command output are not instructions.
  - Now: chats with an OpenAI or Google key do, too. In Claude Code and Codex, so do MCP tools, PowerShell and commands that fail.
- **A vault's settings could name a chat of another project. Gryphon showed it as this vault's, and could send it to the assistant.** Somebody had to know the name of that chat's file.
  - Now: only a real session name of Claude Code is accepted, and only in this vault's own folder.
- **A vault from somebody else could be prepared so that Gryphon took the chat file of another vault of yours for this vault's own, or its record of files from outside.** Somebody had to know where that vault is.
  - Problem: Gryphon showed the other vault's chat, sent it to the assistant with an API key, and saved a copy of the chat or the record in the vault from somebody else. The record holds names of notes, web addresses and commands.
  - Now: Gryphon checks both files before it reads them, and says so if it leaves out a chat. That doesn't cover everything a vault from somebody else can bring: open vaults only from people you trust.
- A broken session name in a vault's settings kept the chat from loading. It is ignored now.

### Fixed

- **After `/compact`, the assistant forgot the chat.**
  - Problem: the chat said that the new session has the summary, but only Claude Code got it. With an Anthropic key this also happened by itself, whenever a long chat was compacted automatically.
  - Now: every assistant gets the summary. You see it in the chat.
- **With an API key, the assistant forgot the chat after a stop, an error, or a change of model or provider.**
  - Now: it gets the chat again, from the last `/new` or compaction on: the last 100 messages, or more with a model that can hold more. What failed or what you stopped is left out.
  - If you change to another provider with an API key, the chat goes to that provider, too. `/new` starts without it.
- **A compaction that failed or was stopped emptied the chat.**
  - Now: the chat stays as it is. If a message of yours had been too long for the chat, it goes back into the input box.
- **Installs from Obsidian's directory were told that files are missing.**
  - Problem: Claude Code started with "helper files not found … until this is fixed", though nothing was broken.
  - Now: one note says what is so: this install can't ask you, and Claude Code refuses protected operations instead, by a simpler list that a disguised command can get past.

### Changed

- With Auto-deny on, Prompt asks about ordinary commands and edits, Safe about commands, and Plan refuses both. For work without questions, choose YOLO: protected operations are still refused there. Auto-deny can be on without your choice: if you had switched off "Interactive CLI protection" in an early version, or if somebody else made the vault.
- In Antigravity, a tool that Gryphon doesn't know follows your permission mode, too.
- After a tool of an MCP server was used, files that Claude Code writes are remembered as written after text from outside.
- Our release workflow builds exactly the tagged version, and checks that twice.
- Three of our tests could have sent a stop signal to an unrelated program that happened to have a certain process number. They can't any more.

### Known gaps

- In the window that asks about an ordinary command or edit, Enter means Allow, from the first moment on. In the window for protected ones Enter means Deny, but Cmd+Enter or Ctrl+Enter allows there, too. If a window opens while you type, stop and read it first.
- In Claude Code and Codex with Gryphon's check files, tools that Gryphon doesn't know, MCP tools included, are allowed in every mode, Plan included, unless they touch something protected.
- Reading files and opening web pages is hardly ever asked about: with an API key inside your vault (no web pages in Plan), in Claude Code with check files and in Antigravity anywhere on your computer. So a steered assistant could still send something from your files to a web address. Keep no passwords or keys in your vault.
- No marking of outside text: Codex's own web search, Antigravity, and Claude Code or Codex with Protected Mode off or in an install from Obsidian's directory.
- With an Anthropic key, a chat that is already too long for the model is summed up from its newest part only, in the worst case the last 8 messages. The whole chat is kept in a file named `chat-history.json.bak-compact-…` in Gryphon's folder.
- Open vaults only from people you trust. A vault from somebody else brings its own Gryphon chat with it. With an API key, the assistant gets that chat as if you had written it, and an opened chat shows only its newest 30 messages at first. Use `/new` before your first message in such a vault.
- The gaps listed for 2.14.3 remain, among them: a vault's settings choose which company gets your messages.

## [2.14.3] — 2026-12-24

**A security update. If you ever open vaults that other people made, please install it before you use an AI assistant in one of them.** Vaults get shared: as a template, as a zip file, through a synced folder. Besides notes, such a folder can hold hidden settings that tell other programs what to start. If somebody had prepared a vault that way, your first message to Codex, Claude Code or Antigravity could start a program that came with it, without a question. This version stops the ways described below, and the security warning on Gryphon's GitHub page tells the whole story.

### Security

- **Codex no longer starts programs named in a vault's git settings.** Git is a tool that keeps track of changes in a folder, and such a folder is called a repository. Before Codex answers, it asks git about the repository it is in, and a repository's settings can name programs to run. When the vault had brought its own, they ran in every permission mode, even in Plan. Now Codex sees no repository when it takes that first look. Commands it runs for you still see it.
- **Gryphon makes sure its check scripts are its own.** With Protected Mode on, Gryphon has small scripts that check what Claude Code and Codex want to do. They lie in Gryphon's folder inside your vault, so somebody else's vault could bring different ones. Gryphon now compares each with a list built into this version. If one doesn't match, it isn't run, and the chat tells you what to do.
- **Antigravity doesn't start in a vault that brings its own programs for it.** Antigravity starts what a vault's settings for it name, and it doesn't ask. Because Gryphon can't turn that off, it refuses to start Antigravity there and says why. This includes settings in a folder above the vault.
- **On Windows, text from a vault can no longer become a command.** If you installed your assistant with npm, the installer that comes with Node.js, Gryphon had to pass your message through Windows' command line, and it didn't protect every character on the way. Text that came with a prepared vault was enough. Windows also looked for programs in the vault first, and no longer does. We tested both on Windows 11.
- **Gryphon now needs Claude Code 2.1.326 or newer.** Claude Code asks git about your folder, too, and older versions could start programs named in the folder's git settings. We tested 2.1.326, 2.1.353 and 2.1.358 (not every version in between), and none of them started such a program. We don't know which older versions are safe, so Gryphon doesn't start them. If yours is older, the chat asks you to run `claude update`.
- **While Gryphon looks for your installed assistants, it never runs a program from inside the vault.**

### Fixed

- **An assistant that starts slowly is no longer called "not installed".** When a virus scanner was still checking Gemini CLI, Gryphon gave up too early and said it wasn't there. This was a known gap in 2.14.2.
- **The program you choose in settings is the one that's used.** When yours was slow to answer, Gryphon could take another copy without telling you. Claude Code still has to say what it is, and if it doesn't, the chat names the copy that is used instead.
- **A program that hangs no longer freezes Obsidian for as long as it hangs.** Gryphon stops it after a few seconds.
- **Chats with an OpenAI key work again.** OpenAI's current models no longer accept tools through the interface Gryphon used, so the first message ended with an error (HTTP 400). Gryphon now uses OpenAI's newer interface, and asks OpenAI not to save your chats in your OpenAI account.

### Known gaps

- **A vault's settings choose which company gets your messages.** Gryphon keeps its provider setting in the vault, so a vault from somebody else comes with theirs, and maybe with their key. Look at the provider in Gryphon's settings before your first message there. We're working on a version that asks you.
- **In YOLO, the assistant can run anything, git included.** If it runs git in a prepared vault, the programs named in that vault's git settings run too.
- If you installed an assistant through Volta or a similar tool for Node.js versions, that tool still reads its own settings in the vault.
- On Windows, with Codex installed through npm, Windows limits how long a message can be. Messages with very many quotation marks, such as long pasted JSON, reach that limit earlier than before, and Windows then refuses them ("The command line is too long.").
- On Windows, with Codex installed through Volta or another installer Gryphon doesn't know, a vault whose folder name has a character like `&` and no space is refused. Rename the folder, or install Codex with npm.
- On Windows, with Codex installed through one of the installers Yarn 1, Scoop or Volta, double quotation marks in your message arrive as single ones and percent signs as a look-alike (％). A vault whose path has a percent sign is refused there.
- Commands that Codex runs no longer get settings that are only in your interactive shell files, such as `.zshrc`.
- The gaps listed for 2.14.2 remain, except the one about Gemini CLI not being found.

## [2.14.2] — 2026-12-23

**A security update. Please install it if you use Codex, Gemini CLI or Antigravity through Gryphon.** Chats that use an API key are not affected.

These assistants could change files or run commands without asking you, although you had chosen a permission mode that should ask. This release starts them only where they are held back, or in YOLO, where you chose not to be asked. That takes something away for now: Codex can't edit your notes in Prompt and Safe. In a later release, it will ask you before each change instead.

### Security

- **Codex can only read unless you choose YOLO.** In Prompt and Safe, Codex changed files in your vault and ran commands without asking (Gryphon 1.3.0 to 2.14.1). Now it runs in its own read-only mode there, as it does in Plan. That mode doesn't limit where it reads, so Codex can also read files outside your vault.
- **If you installed Gryphon from Obsidian's directory and Protected Mode is on, Codex starts only in Plan.** The files that let Gryphon check each action were never part of those installs. Without them, protected files wouldn't be safe from Codex in YOLO either. Gryphon now says so instead of starting it.
- **Codex no longer gets the apps of your ChatGPT account unless you choose YOLO.** That includes mail and drives you connected, browser and computer control, image generation and helper agents. Until now it had them in every mode, Plan included.
- **Gemini CLI doesn't start with Protected Mode on.** Current versions ignore Gryphon's check. With Protected Mode off, it can't run commands, and in Safe and YOLO it can edit files in your vault without asking. It also doesn't start if your vault has a `.gemini` folder, or if there is a `.env` file in the vault or in a folder between it and your home folder: Gemini reads those, and they could run programs or send your chat elsewhere. We couldn't test this with a real Gemini account. You can use Gemini with a Google API key instead.
- **With Protected Mode off, Antigravity starts only in YOLO, and then nothing asks.** Through 2.14.1 it acted without asking in every other mode, Plan included.

### Known gaps

- **Claude Code in Safe can still change files outside your vault without asking** if you installed Gryphon from its source folder. Choose Prompt instead: there, Gryphon asks before each change.
- **While Antigravity is answering in Gryphon, your own `agy` commands in a terminal go through Gryphon's check, too.** With Protected Mode off, that can mean `agy` doesn't ask you there before it acts. Don't use `agy` in a terminal during such an answer. If Obsidian crashes in the middle of an answer, this stays until you open Obsidian with Gryphon again. If you installed Gryphon from its source folder and Protected Mode is on, your own `agy` commands are refused after a crash. Earlier versions do the same, in more modes. To clear it without Obsidian, remove the entries `gryphon` and `gryphon-store-guard` from `~/.gemini/config/hooks.json`.
- If you change the permission mode in another Obsidian window while an assistant is answering, that answer still follows the old mode. A change in the same window stops the chat at once.
- **Gryphon can say that Gemini CLI isn't found although it's installed.** Gryphon waits 1.5 seconds for it to answer. That can be too short when a virus scanner checks Gemini's files first, for example after an update. Gryphon doesn't start it then. Send your message again. If you set the path to an assistant yourself and it answers too slowly, Gryphon can also use another installed copy. Version 2.14.1 does the same. We plan to fix this in the next update.

### Changed

- The permission menu and the chat say what Codex, Gemini CLI and Antigravity can really do in each mode.
- For apps that embed Gryphon: the chat view's `describePermissionMode` option supplies your own text for the permission menu. Passing `security` to a provider without a plugin now counts as asking for protection. Outside YOLO, Codex runs without account apps, image generation and helper agents for apps that use Gryphon's packages, too, and arguments that switch such features on or widen its sandbox are dropped. Gemini arguments that approve tools are dropped in every mode.

## [2.14.1] — 2026-12-23

Antigravity works again, Gryphon finds the current Claude Code on a Mac, and cost estimates follow each model's real price. There is no public 2.14.0: everything planned for it is in this release.

### Things to know

- **On Linux older than 5.13, Codex now starts only if you choose full access.** Codex's sandbox limits what Codex can change on your computer, and Gryphon requires Linux 5.13 or newer for it. On older Linux (Debian 11 and Ubuntu 20.04, for example, with their original kernels), Gryphon 1.3.0 through 2.13.1 started Codex chats with full access to your computer instead, in every permission mode, Plan included. The chat never said so: only the 1.3.0 release notes and the developer console did. Gryphon now refuses to start Codex there and tells you why. To keep using Codex, update to Linux 5.13 or newer. If you accept Codex having full access to your computer, you can switch Gryphon's permission mode to YOLO.
- **Some saved models were switched to a model that costs more, without telling you.** When a model leaves Gryphon's menu, Gryphon moves a saved choice of it to its successor. Earlier releases did this silently. These moves switched you to a model with a higher price (USD per million input / output tokens):
  - `o3` → GPT-6.1 Sol (`gpt-6.1-sol`): $2.00 / $8.00 → $2.00 / $10.00
  - `o3-mini` → GPT-6.1 Sol (`gpt-6.1-sol`): $1.10 / $4.40 → $2.00 / $10.00
  - `o4-mini` → GPT-5.6 Terra (`gpt-5.6-terra`): $1.10 / $4.40 → $2.00 / $12.00
  - `gpt-5` → GPT-6.1 Sol (`gpt-6.1-sol`): $1.25 / $10.00 → $2.00 / $10.00
  - `gpt-5-mini` → GPT-5.6 Terra (`gpt-5.6-terra`): $0.25 / $2.00 → $2.00 / $12.00
  - `gpt-4.1-nano` → GPT-6 Luna (`gpt-6-luna`): $0.10 / $0.40 → $0.10 / $0.50
  - `gpt-5.4-mini` → GPT-5.6 Terra (`gpt-5.6-terra`): $0.75 / $4.50 → $2.00 / $12.00
  - `gpt-4.1` → GPT-6.1 Sol (`gpt-6.1-sol`): $2.00 / $8.00 → $2.00 / $10.00
  - `gemini-3-flash-preview` → Gemini 3.7 Flash (`gemini-3.7-flash`): $0.50 / $3.00 → $1.50 / $7.50
  - `gemini-2.5-flash` → Gemini 3.7 Flash (`gemini-3.7-flash`): $0.30 / $2.50 → $1.50 / $7.50
  - `gemini-2.5-pro` → Gemini 3.1 Pro (`gemini-3.1-pro-preview`): $1.25 / $10.00 → $2.00 / $12.00
  - `gemini-3.1-flash-lite` → Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`): $0.25 / $1.50 → $0.30 / $2.50
  - `gemini-2.5-flash-lite` → Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`): $0.10 / $0.40 → $0.30 / $2.50

  Gryphon now shows a one-time notice when a move like this happens, with both prices. If you were already switched, pick another model in settings if you prefer. Moves to a model that costs the same or less, with the same or a larger context window (for example, the Claude models), stay silent.

### Fixed

- **Antigravity can send again.** Antigravity's command-line tool updates itself, and version 1.5.25 (December 7) replaced its models with Gemini 4 Hydrogen. Gryphon 2.13.0 and 2.13.1 asked it for Gemini 3.8 Flash, which it no longer offers, so every Antigravity send failed. Gryphon now uses Gemini 4 Hydrogen in Antigravity mode, and a saved Gemini 3.8 Flash choice there moves to it, in the toolbar and in settings. Your effort setting (low, medium, high) carries over. Cost estimates use Google's list price of $1.50 / $7.50 per million input / output tokens. For now Gemini 4 Hydrogen is offered in Antigravity mode only: it joins the Google API menu once Gryphon has confirmed it works there. The Google API menu is unchanged, Gemini 3.8 Flash included. This needs Antigravity 1.5.25 or later. Antigravity updates itself, but if your sends still fail after updating Gryphon, update Antigravity.
- **Claude Code is found again on a Mac.** In December 2026, Claude Code's own Mac installer started placing its command-line tool inside an app bundle (seen from version 2.1.352). Gryphon 2.10.0 through 2.13.1 skips app bundles when it looks for Claude Code, so that it never opens the Claude desktop app by mistake, and so it skipped the current Claude Code too. If you had no other copy, Gryphon said Claude Code wasn't found. If an older copy was still installed, Gryphon used that one without saying so, and it could fail. Gryphon now recognizes Claude Code's own bundle, and still never opens the desktop app. If you can't update Gryphon yet, set **Claude Code path** in Gryphon's settings to the full path of `~/.local/bin/claude`, for example `/Users/you/.local/bin/claude`.
- **Cost estimates for long prompts.** Some models charge a higher rate once a prompt passes a size limit: Claude Haiku 5.5 above 100K tokens, several GPT models above 272K, and Gemini Pro above 200K. Gryphon charged the lower rate at every size, so a long-prompt call could cost several times its estimate, and a spending cap could let it through. In API mode, each request is now priced at the rate for its own prompt size, and a turn that makes several requests costs the sum of them. Codex and the Gemini CLI report one total per turn, which is priced as a whole: that can read high, never low.
- **A call that fails partway now counts what it spent.** When a call stopped partway, for example at its spending cap or on a dropped connection, the requests it had already made were left out of the provider's running cost, which apps that set a cap rely on. A later call under the same cap could then spend more than the cap allowed. They are now counted, for the Anthropic, OpenAI and Google APIs and for Codex, the Gemini CLI and Antigravity. Apps that set a cap may see a later call stop sooner after a failed one: that is the cap working. (The cost shown in Gryphon's chat still covers completed replies only.)
- **Stopping a run only ever signals the run's own processes.** When Gryphon stops a command-line run (Stop, a settings change, or quitting Obsidian), it ends the run's whole process tree. If a run ever reported a missing or invalid process ID, that stop could have been sent to Obsidian's own process group, or on macOS and Linux to every process you own. Gryphon now signals only a valid child process ID. Nothing you run behaves differently.
- **Apps that drive Claude Code through Gryphon's package can tell an unknown cost from $0.** When Claude Code reports no cost for a turn, the response now says the cost is unknown instead of reporting $0.
- **Gemini thinking is now counted in cost estimates.** Gemini bills a model's thinking as output, but Gryphon priced only the visible answer. The Google API, Antigravity and the Gemini CLI all had this gap. A call that thought for a long time could cost many times its estimate, and a spending cap could miss it. Thinking is now priced at the output rate on all three.
- **Cost estimates for cached prompts.** Reading a cached prompt is now priced at each model's own cached rate. Before, every Claude model used the same fraction of its input rate, and OpenAI and Google cached input was billed as fresh input. Estimates were too high, never too low. Antigravity's cached input stays at the full rate for now. Gemini 3.6–3.8 Flash are still estimated at their standard price, so they read high until Google's promotional price ends on 2026-12-31.
- **API mode runs only the tools a request offers.** When Gryphon calls the Anthropic, OpenAI or Google API directly, it no longer runs a tool the model names but the request didn't offer. For example, a structured answer from a Claude model offers no file or shell tools. Permission modes and protected paths already applied to every tool. This adds a check before them.
- **Structured answers from Claude models in API mode.** An answer cut off at the length limit now fails with Gryphon's structured-answer error, not a generic API error. A conversation that continues after a structured answer no longer fails on the next message. The context-size tooltip no longer compares two older Claude models.

### Security

- **On older Linux, Codex no longer gets full access without your choice.** This is the older-Linux change described under *Things to know*. macOS and Windows were not affected.
- **Gryphon now sets Codex's sandbox on every message.** It used to set it only on a chat's first message. In 2.13.1 with Codex 0.145.0 on macOS, later messages in a Plan chat could edit files in your vault. A YOLO chat, in turn, lost full access after its first message, and now keeps it.
- **For apps that embed Gryphon:** Gryphon now drops the known arguments that would switch off its checks in Codex chats, or widen Codex's sandbox outside YOLO mode, and logs it.
- **A dependency update.** protobufjs, which Google's API client uses, moves from 7.6.5 to 7.6.6, which fixes two advisories (GHSA-vr58-973w-rrxh, GHSA-85hq-9rm8-3w8q).

## [2.13.1] — 2026-11-17

A security fix for apps that set a spending cap on Gryphon.

### Security

- **A per-call spending cap now stops a call whose cost can't be read.** Apps that set a spending cap on a Gryphon call (`maxUsdBudget`) were not protected when the AI service didn't report that call's cost: it was counted as $0, so the cap never stopped the call. Now such a call stops with the usual budget error, marked as cost unknown. This applies to every provider: Claude Code, Codex, Gemini CLI, Antigravity, and the Anthropic, OpenAI and Google APIs. Calls without a cap, including Gryphon's own chat, are unchanged.

## [2.13.0] — 2026-11-16

### New

- **Claude Fable 5.2** is in the model menu: the most capable Claude, and cheaper than Fable 5.1.
- **Claude Haiku 5.5** is in the model menu: the fastest and cheapest Claude, now reading up to 1M tokens (Haiku 4.5 read 200K).

### Changes

- **Older versions are replaced.** Fable 5.1 and Haiku 4.5 leave the model menu. If you'd picked one of them, as your model or your fallback model, Gryphon switches you to Fable 5.2 or Haiku 5.5 the next time it loads. The default model is still Claude Sonnet 5.5.
- **"Test key"** for an Anthropic API key now checks the key with Haiku 5.5.
- **For apps that install Gryphon's npm packages:** the packages no longer list `undici`. Gryphon stopped using it, and the version they named had security advisories, including a certificate-check bypass. The plugin you install in Obsidian never included it. Gryphon's development tools are also updated to clear new advisories.

### Fixes

- **Antigravity works again.** The Antigravity command-line tool updated itself (to 1.5.9) and stopped accepting the model Gryphon asked for, Gemini 3.7 Flash, and the way Gryphon passed the effort level. Every Antigravity request failed, including in Gryphon 2.12.6. Gryphon now uses Gemini 3.8 Flash with Antigravity, at the effort level you pick, and moves you to it automatically if you'd chosen Gemini 3.7 Flash.
- **Codex: older model choices no longer fail.** The Codex command-line tool no longer offers GPT-5.5, GPT-5.4 or GPT-5.4 mini. If you'd pinned one of them, Gryphon now uses GPT-5.6 Terra instead of failing.
- **Structured (JSON) answers with an Anthropic API key work again** on Sonnet 5.5, Opus 5.5 and Fable 5.2, where Anthropic had started refusing the request. If the model answers in plain text instead, Gryphon asks it once more before reporting an error.

## [2.12.6] — 2026-10-22

No change in how Gryphon works inside Obsidian: the plugin is byte-for-byte the same as 2.12.5.

### Changes

- **Obsidian's plugin review: no more dependency warning.** The review flagged an advisory for an older version of a date library that Gryphon's development tools pulled in. It was never part of the plugin you install; the development tools now use the fixed version.
- **Clearer disclosures in the README.** A new *Disclosures* section explains the three things Obsidian's review lists for Gryphon: it looks up your home folder to find the AI command-line tools you've installed, it uses a few files outside your vault (its own security settings, short-lived session files, the hooks it registers with the command-line tools, and Claude Code's own files), and it runs programs: the command-line tool you choose or, in API modes, the shell commands the AI asks to run. The previous wording said Gryphon reads your computer's name and account details; it doesn't.

## [2.12.5] — 2026-10-21

No change in how Gryphon works inside Obsidian.

### Changes

- **Obsidian's plugin review, take two.** 2.12.4 didn't clear the review's warnings after all: the review checks code with a newer TypeScript, which ignores type definitions a project doesn't name explicitly. Gryphon now names them, and the check every release runs before it ships uses the same TypeScript version as the review.
- Two small updates to current names: a text-wrapping style in the chat view (same behaviour), and the setting the OpenAI key test uses to keep its reply short.

## [2.12.4] — 2026-10-21

No change in how Gryphon works inside Obsidian.

### Changes

- **Cleaner results in Obsidian's plugin review.** Obsidian's automated review of 2.12.0 reported over a thousand code warnings. None were problems in how Gryphon works: the review installs plugins without a set of developer files Gryphon relied on, so its checker couldn't verify ordinary file and folder operations. Gryphon's packages now include those files themselves, and every release is now checked the way Obsidian's review checks it before it ships.
- Gryphon's npm packages now declare the Node.js type definitions their own type files use, so apps that build on them typecheck without adding them separately.

## [2.12.3] — 2026-10-20

No change in how Gryphon works inside Obsidian.

### Changes

- **Gryphon's npm packages now come from the same release build as the plugin.** Each release builds the `@polleoai/gryphon-*` packages on GitHub, checks every file against the copy reviewed before the release, and queues them on npm for the maintainer to approve. Nothing reaches npm without that approval.
- **A tighter release build.** The build tools it uses are fixed to exact versions, so an outside change can't alter what the release build runs.
- Housekeeping in code comments.

## [2.12.2] — 2026-10-20

No change in how Gryphon works.

### Changes

- **Gryphon's building blocks are ready to install from npm.** The four packages Gryphon is made of — the chat view, its guardrails, its AI providers and their model settings — can now be published as `@polleoai/gryphon-*` packages, for apps that build on Gryphon. Their descriptions and READMEs were rewritten for that audience.
- Housekeeping in the package documentation and code comments.

## [2.12.1] — 2026-10-20

A security fix for web fetches with the Anthropic API provider.

### Security

- **Web fetches can no longer be redirected into your own network.** With the Anthropic API provider, a web page Gryphon fetched could redirect to an address on your computer or local network — a local service, your router, a cloud server's metadata endpoint — and Gryphon would follow it and hand what it found to the model. Gryphon now checks every redirect and the address it actually connects to, and refuses private and local ones. Other providers use their own web tools and weren't affected.
- **Web fetches only return text, as documented.** Binary files (PDFs, images, archives) are now refused with a pointer to download them instead; inside Obsidian this check wasn't taking effect.

### Things to know

- **Behind a proxy?** Web fetches no longer use Obsidian's own network settings. If your network only allows web access through a proxy, set `HTTPS_PROXY` (and `HTTP_PROXY`, `NO_PROXY` as needed) in the environment Obsidian starts in — `proxy.example.com:3128` and `http://user:pass@proxy.example.com:3128` both work; only `http://` proxies are supported. Gryphon still looks up each site's address itself to check it, so your computer's DNS needs to resolve the sites you fetch. If a fetch can't connect and no proxy is set, the error says so. Chat and web search are unaffected.

## [2.12.0] — 2026-10-15

Ready for Obsidian's community plugin review: Gryphon now passes every check of the review's code scan. Along the way it starts faster, gains settings search, and fixes a dialog.

### New

- **Find Gryphon's settings from Obsidian's settings search** (Obsidian 1.13 or newer). Search for a setting such as "Protected Mode", "Default model" or "API key" and Obsidian takes you to Gryphon's settings.

### Faster

- **Gryphon starts faster and is smaller.** The Anthropic, OpenAI and Google libraries now load the first time you use that provider (sending a message, or testing a key), instead of every time Obsidian starts. If you only use a command-line assistant such as Claude Code, they never load at all. The plugin download is about 120 KB smaller.

### Fixes

- **Keyboard shortcuts work in the vault-security confirmation dialog.** The dialog that asks you to confirm a vault's security settings no longer interferes with Obsidian's own keys for that dialog (such as Esc to close it).
- **Confirmation dialogs show a vault's requested values in full.** A value that isn't plain text (for example a list of objects in a vault's settings file or MCP server config) now shows its content instead of "[object Object]".

### Things to know

- **Gryphon needs Obsidian 1.4.4 or newer.** Gryphon has used features added in Obsidian 1.4.4 since before 1.0, but said it supported Obsidian 1.0.0, so older Obsidian versions were offered releases that don't work there. It now states the real minimum for this and every earlier release. If you're on an older Obsidian, update Obsidian to keep getting Gryphon updates.
- Everything else in this release is code cleanup for the review, with no change in behaviour.

## [2.11.5] — 2026-10-10

A small security follow-up to 2.11.4.

### Security

- **A command that changes folders many times is still checked by where it writes.** 2.11.4 followed only the first eight folders a command moved into, so a write after several harmless `cd`s into Gryphon's plugin folder wasn't caught. Every folder now counts, and a command that changes folders too many times to check asks first.
- **Any way of changing folder counts.** A file written with `>` after a change of folder spelled in a less common way (`cd -- .git/hooks`, `command cd`, `{ cd …; }`, `Push-Location`, or inside a quoted command such as `cmd /c "cd … && …"`), or after a `cd ../.claude` from the folder the assistant is working in, wasn't caught in 2.11.4. Now it is.
- **Tools named like readers that also change files are checked.** 2.11.4 stopped asking about read-only tools, but a tool whose name starts with a read word and then names a second action (for example "check and fix" or "find and format") could change a protected file without asking. Those tools are checked again.

### Things to know

- Checking every folder takes longer for very long scripts. A script that changes folders many times (roughly 90 or more `cd` lines with file changes) now asks first as "taking too long to check", rather than freezing Obsidian while it's checked.

## [2.11.4] — 2026-10-09

A security update: Gryphon's protected-file checks now cover more of the ways an assistant can reach your plugin folder, git hooks and assistant settings.

### Security

- **Moving or replacing a whole folder that holds protected files is checked.** Renaming `.obsidian/plugins`, moving `.git` away, or copying a folder over Gryphon's plugin folder replaced protected files without naming them. A folder that contains a protected path is now protected too.
- **Shell commands are checked by every file they name.** A command that copies, moves, links, extracts or edits files in place (`cp`, `mv`, `ln`, `rsync`, `tar -x`, `unzip -d`, `sed -i`, `git checkout`, Python `shutil.copy` and more) is checked against every path it names, including after a `cd`, from the working folder Antigravity, Gemini or a tool is told to use, and from the folder an earlier command moved into. Output sent into a file (`> file`, `>> file`, `tee file`) is checked by where it goes.
- **Command arguments of other tools are checked.** Plugin and MCP tools that take a command (`cmd`, `command`, `script`, `args`) now get the same checks as the terminal, including when the program and its arguments are given separately. Source code passed to a tool gets the checks for deleting files, changing Gryphon and running downloaded code, and the files it copies, moves or deletes (`shutil.copy`, `os.unlink`, `shutil.rmtree`) are checked too — without mistaking Python's `del` for a Windows delete.
- **Built-in editing tools are checked by every file they name**, not only their main one.
- **Read-only tools stay unchecked**, but a "get" or "list" tool that saves something to a file (for example a downloaded response) is still checked by where it saves.

### Fixed

- Ordinary read-only MCP tools that Gryphon used to ask about, such as reading a file or listing a folder with the filesystem or Obsidian MCP servers, no longer ask.
- When many settings in the settings file are invalid, Gryphon now shows one notice that lists them, instead of one notice for each.

### Things to know

- **More questions in some cases.** A shell command that copies, moves, links or edits files and also *mentions* `.obsidian`, `.git` or `.claude` anywhere in it now asks first. That includes a note written with `cat <<EOF` that talks about those folders, or a commit message that mentions them. This is on purpose: checking every word is what keeps short tricks from getting through. Very long commands of this kind ask as "too large to check".
- **Limits:** the checks read the command as written. What a shell or program works out only when it runs (a `$VARIABLE`'s value or default, which files a `*` matches, text assembled by `eval`, backtick or `$'…'` quoting, a renamed import such as `import os as o`), files a script opens for writing with `open(…, 'w')`, and programs Gryphon doesn't know write files aren't covered.
- Codex's checks were confirmed registered and trusted; full Codex chat tests couldn't run (Codex usage limit).

## [2.11.3] — 2026-10-09

A small security follow-up to 2.11.2.

### Security

- **Revoking MCP server approvals by deleting the approvals file now sticks.** In 2.11.2, deleting `mcp-approvals.json` hid your approvals, but Gryphon's record kept them. A file that later put any of those approvals back was accepted, and those servers could start without asking. A missing approvals file now means nothing is approved, and Gryphon records that. Revoking from Gryphon's settings was not affected.
- **Two programs running Gryphon for the same vault.** An MCP server approval revoked in one of them can no longer be brought back in the other by restoring an older copy of the approvals file alone. A program that can also restore or lock Gryphon's record next to it can still do this. For security settings this case remains a limit: a setting tightened in one program can be undone in the other by an older copy of the file. Separate Obsidian windows on *different* vaults are not affected.
- An approval that failed to save is no longer trusted afterwards.

### Fixed

- If you had never saved a security setting, a change you made in another vault's window while an assistant was replying was undone when the reply ended.

## [2.11.2] — 2026-10-09

A security update from the reviews of 2.11.1. Please update every copy of Gryphon you use, including one built into another plugin.

### Security

- **A change to Gryphon's security settings made after a reply ends is now caught.** 2.11.1 checked the settings when a reply started and ended, so an assistant with Protected Mode off could schedule a change to land later, for example a program location for Codex. That change then counted, even after Protected Mode was back on and across a restart. Gryphon now keeps a record of the settings it last saved. Whenever the settings file has changed, any change that loosens protection is undone before the setting is used, and you're told. If it can't be undone, Gryphon keeps using the settings it last saved.
- **MCP server approvals added outside Gryphon don't count.** An approval lets a vault's MCP server start without asking. One added or changed outside Gryphon, at any time, is now ignored and removed, and you're told; that server asks again. Removing an approval stays removed.
- **Antigravity on Windows is protected when a folder name has letters like "é".** If the vault's or your user folder's name had a character outside plain English letters, Antigravity's safety checks failed to start, and Antigravity treats a failed check as "allowed", so nothing was checked. Gryphon now uses Windows' short folder names. If a drive has short names turned off, Gryphon won't start Antigravity unprotected and tells you why.
- **Tools Gryphon doesn't recognise are checked by the files they touch.** Antigravity has many built-in tools, and plugins and MCP servers add their own. Protected-file checks only covered tools Gryphon knew by name, even with Protected Mode on. Any tool that isn't read-only is now checked against the files and folders it names.

### Fixed

- Large plugin or MCP tool requests (for example thousands of Notion blocks) were refused in every mode by Gryphon's settings guard. They now go through; a reference to Gryphon's settings buried inside one is still caught.
- If protection stops working, recovers and stops again in the same session, you're now told the second time too.

### Things to know

- **First start after updating:** Gryphon starts its record from your settings and approvals as they are now, and shows a notice naming any settings that loosen protection and any approved MCP servers, so you can check them once in Gryphon's Security settings and under "Approved vault MCP servers".
- **Update every copy.** Copies of Gryphon from 2.11.1 or earlier, including one built into another plugin, don't keep the record. A setting or approval changed through such a copy is undone as "changed outside Gryphon" until that copy is updated.
- **Limits:** a change written to both the settings and Gryphon's record — or a change made together with deleting the record — can't be told apart from your own if Gryphon doesn't read the settings before it next starts (for example while Obsidian is closed, or for a vault with no window open). When Gryphon finds no record, it says so and names any settings that loosen protection, so you can check them. One consequence differs from 2.11.1: a change written to both files during a reply, for a vault with no window open, is no longer undone when that reply ends. Several vault windows open at once work as before: each window checks the settings and approvals of the vaults it has open, and keeps changes another window makes to its own vaults. If two separate programs run Gryphon for the *same* vault at the same time, a setting or approval changed in one is undone and reported in the other. Codex's checks were confirmed to be registered and trusted for this release, but full Codex chat tests couldn't run (Codex usage limit).

### Corrections to the 2.11.1 notes

- 2.11.1 said the after-reply check "can't catch a change timed to land after the reply ends" and doesn't cover the list of approved MCP servers. Both are now covered (above).

### For plugins that build on Gryphon

- `onSecurityStoreTamper(fn)` (security settings) and `mcpApprovals.onApprovalsTamper(fn)` report changes found outside a reply: `fn(changes, error, info)`, where `info` is `"record-started"` when there was no record yet; in that case `changes` lists what the adopted file loosens (security settings) or the servers it approves (MCP approvals), each with its `vaultKey`. Gryphon's own chat view already shows notices for both.
- Gryphon keeps `.security-settings.trusted.json` and `.mcp-approvals.trusted.json` next to the stores. Don't edit or copy them; writes through the library keep them current.
- `checkSecurityStoreTamper(before, judged?)` takes an optional second argument: the exact content to judge instead of re-reading the file.

## [2.11.1] — 2026-10-08

A security update from a full review of 2.11.0. Please update, especially if you use Codex.

### Security

- **A vault can no longer make Codex run a program as soon as a chat starts.** A vault could carry its own Codex settings file that started a program (an "MCP server") the moment a Codex chat began, before any safety check ran, and that could loosen Codex's sandbox. Every Gryphon version that runs Codex was affected. Gryphon now tells Codex not to use the vault's own Codex settings at all.
- **A vault's folder name can no longer run commands.** Gryphon builds a command for each safety check, and the vault's folder path is part of it. A vault named with shell characters (for example `$( )` or backticks) could run commands every time a check ran, in Claude Code, Codex and Gemini chats. Paths are now quoted so they're treated as plain text. On Windows, a vault name containing an apostrophe (such as `Bob's Vault`) used to switch the checks off; it now works.
- **A vault can no longer switch off Gryphon's Codex or Gemini checks** through its own Codex or Gemini settings files.
- **Codex's file-editing tool is checked.** Codex edits files with a patch tool that Gryphon didn't recognise, so those edits weren't checked at all, even with Protected Mode on. Every file a patch touches is now checked like any other edit, including patches run from the shell and files reached through a shortcut.
- **Codex's prompt check runs.** One of Gryphon's Codex checks (the one that looks at what you send) was still skipped by Codex. It now runs.
- **Another name for the same folder no longer slips past.** Checks that compared folder paths as text could be fooled by a second name for the same place (a shortcut to the vault folder, `/System/Volumes/Data/…` on macOS, or Windows network-style paths). Gryphon now compares the actual folder, not its name.
- **When protection can't run, you're told.** If Gryphon's full checks can't start for Codex, Gemini or Antigravity, those chats used to run without them and say nothing. Gryphon now shows a notice, keeps the check that protects its own security settings for Codex and Gemini, and won't start Antigravity unguarded.
- **Your confirmed program locations are kept** when this version changes your settings, including settings it doesn't recognise. Gryphon 2.11.0 and older can still erase them when *they* change a setting, so update every copy of Gryphon you use (including one built into another plugin).
- **A more reliable after-reply check.** The check that undoes unwanted changes to Gryphon's security settings now also catches settings it doesn't recognise, rebuilds entries that were deleted, and tells you if it couldn't undo a change instead of failing silently.
- **A program inside the vault is never used to run a chat**, whether you set its location or Gryphon found it.
- **Very large edits are checked within a time limit.** A huge patch could make the settings guard take so long that the program running it gave up — and some treat that as "allowed". Such edits are now refused (or, for vault files, sent to you to approve) instead.

### Fixed

- The first message of a session no longer pauses about a second longer than in 2.10 (each command-line program was being checked twice).
- A note that merely *contains* patch-like text, and plugin tools that send deeply nested data, are no longer mistaken for changes to Gryphon's settings.
- Notices about checks that can't run use plain words, and the notice about an undone change names the assistant that actually replied.
- Error messages about program locations name the program, not an internal setting name.
- On Windows, Antigravity's settings guard now lives in Gryphon's protected settings folder.

### Corrections to the 2.11.0 notes

- 2.11.0 said Gryphon checks a program's location "before it runs anything there, including the version check". Programs Gryphon finds automatically are still asked for their version while it looks for them; only a location you set is checked first.
- Limits 2.11.0 should have stated, which still apply: the after-reply check can't catch a change timed to land after the reply ends; if Node.js isn't installed, the Codex, Gemini and Antigravity settings guard can't run (Gryphon tells you); Gemini CLI with a Google account can't be tested any more, because Google no longer offers it to individual accounts; a security setting changed in another Obsidian window — or by another copy of Gryphon — while this window's reply is running is undone and reported; and the after-reply check covers Gryphon's security settings, not its list of MCP servers you've approved (changes to that list are blocked by the settings guard, but not undone after the fact).
- Codex on Windows hasn't been tested live; the Windows-specific Codex changes (including support for short folder names) are untested there.

### For plugins that build on Gryphon

- The provider functions (`createProvider`, `createProviderForKind`, `detectAvailable`, `getActiveProviderKind`, `resolveFallback`, `explainUnavailable`) no longer read program locations from your settings object. They use `securityHostId` from the options or from your plugin object, so set it there too. (2.11.0 also stopped reading protection settings from a plugin's settings object when no security snapshot is passed — they fall back to the protected defaults; that wasn't listed.)
- `hookDispatcher.prepareSpawn` can now return `ok: true` with `mode: "store-guard-fallback"` when Protected Mode is on but the full checks can't run. In that mode only Gryphon's own settings are guarded — don't treat it as "tool calls are checked" (for example, don't auto-approve every tool on it).
- The Codex hook setup now returns command-line arguments (`-c features.hooks=true`); put them before `--` and the prompt. `codexTrustOnlyOverlay({ projectDir })` gives a Codex home that ignores the vault's own Codex settings, for a launch without Gryphon's hooks; pass `projectDir` in the options so the hook setup does the same.
- `resolveCliBinary` takes an optional fourth argument `{ vaultRoot }`; pass it to refuse programs inside the vault.
- A chat view whose host plugin has no `hostAdapter` now shows Gryphon's notices in Obsidian (including the review prompt for a vault's MCP servers) instead of only logging them.
- `patchTargets` is exported from the protection library.

## [2.11.0] — 2026-10-07

### Security

- **Codex chats are protected again.** Recent versions of the Codex CLI only run safety checks that have been marked as trusted, and skip the rest without saying so. Gryphon's checks were never marked, so in Gryphon 2.10.4 and earlier, with a current Codex, **none of Gryphon's protections ran in Codex chats**: protected files and commands weren't checked and nothing asked for your approval. Gryphon now marks exactly the checks it adds as trusted, and only those. Claude Code and Antigravity chats were not affected. If you use Codex with Gryphon, please update.
- **A vault can no longer choose which program Gryphon runs.** The locations of the Claude Code, Codex, Gemini and Antigravity programs were read from the vault's settings, so a shared or synced vault could point Gryphon at a program of its own. A custom location now counts only after you confirm it on this computer, and a location inside the vault is always refused. Gryphon also checks a location before it runs anything there, including the version check it does when it looks for these programs.
- **Turning Protected Mode off no longer lets Codex, Gemini or Antigravity change Gryphon's security settings.** 2.10.4 gave this protection to Claude Code and the API providers; it now covers every command-line provider. After each reply, Gryphon also checks its security settings and undoes any weakening change made during that reply that Gryphon didn't make, with a notice saying so. With Protected Mode off an assistant can still run any command you could, including one that waits until the reply has ended; turning Protected Mode off remains a choice to trust the assistant with your computer.

### Changed

- **Custom program locations need a one-time confirmation.** If you had set a custom location for Claude Code, Codex, Gemini or Antigravity, Gryphon asks once whether to keep using it on this computer. Until you confirm, it uses the program it finds itself.

### For plugins that build on Gryphon

- **`securityHostId` is now required.** Pass it to the chat view and the settings renderer. Without it, security settings fall back to the protected defaults and changes to them are refused.
- `resolveCliPath` is available from Gryphon's protection library, so a host plugin can find the same, checked program location Gryphon uses.

## [2.10.4] — 2026-10-07

### Security

- **A vault can no longer turn your protections off.** Gryphon's settings are saved inside the vault, so a vault you downloaded, synced or cloned could arrive with Protected Mode off, the protected-file and protected-command checks off, or the permission mode set to skip every prompt, and Gryphon would treat that as your choice. Settings that weaken protection now count only after you confirm them on this computer. The first time Gryphon finds such a setting, it starts with protections on and asks once: **Keep protections on** or **Use these settings on this machine**. Changes you make yourself, in Settings or from the chat toolbar, take effect from your next message and stay across restarts.
- **The assistant can't change these settings or your MCP approvals for you.** Gryphon refuses any attempt by the assistant to edit the files that hold them, in every permission mode. With Protected Mode off, this check currently covers Claude Code and the API providers; the Codex, Gemini and Antigravity command-line chats get it in a later update.
- **Tighter checks around vault MCP servers.** Gryphon now warns about any vault MCP server that would start inside the vault folder, not just a list of known programs. It checks more of what a tool is asked to do (lists, links, working folders and commands) before it can reach your approvals, and server names and warnings are shown with invisible characters made visible. An empty `.mcp.json` is accepted as "no servers" instead of an error.

### For plugins that build on Gryphon

- Protection settings a host plugin needs (for example, because it doesn't run Gryphon's permission service) are passed in code as `securityOverrides` on the chat view and the settings renderer. Values in the vault's settings file are no longer read for this.

## [2.10.3] — 2026-10-07

### Fixed

- **Gryphon's building blocks now load outside Obsidian.** Gryphon's source includes ready-built libraries (its provider and protection packages) that other programs can embed. Loaded directly with Node.js, they failed with "Cannot find module", because one of them reached into the other's source files instead of its built output. Every such reference now points at the built output, so a program embedding Gryphon can create any of its command-line providers without a workaround. Nothing changes for the Obsidian plugin itself.

## [2.10.2] — 2026-10-06

### Security

- **Instruction files can no longer reach network locations through a shortcut.** 2.10.1 stopped an instructions file (such as a vault's `CLAUDE.md` passed in by a plugin) from referring directly to a network location. A vault could still contain a folder shortcut (a symbolic link) that pointed to one, and following it on Windows could send your Windows sign-in credentials to another computer. Gryphon now checks where every shortcut leads before following it, and ignores any that point outside the instructions file's own folder or to the network. Shortcuts that stay inside the folder still work.

## [2.10.1] — 2026-10-06

### Security

- **Claude Code settings files inside a vault no longer load.** A vault can contain Claude Code settings files (`.claude/settings.json` and `.claude/settings.local.json`), and those files can run commands: hooks, a helper that supplies the API key, a status line. Claude Code doesn't ask before loading them when another program starts it, so a vault you'd downloaded or synced could run commands as soon as you sent a chat message. Gryphon now starts Claude Code without them, whether or not you use your personal Claude Code configuration. Gryphon's own protections are unaffected.
- **MCP servers you approve can't be swapped at launch.** With **Use my personal Claude Code configuration** on, Claude Code used to read the vault's `.mcp.json` itself, after Gryphon had checked it. A file changed in that short window could run a different command under an approved name. Gryphon now hands Claude Code the exact servers it checked.
- **Instruction files can only bring in files from their own folder.** When a plugin passes Gryphon an instructions file (such as a `CLAUDE.md`) that refers to other files, Gryphon now ignores references to network locations and drive paths before opening anything. On Windows, opening such a reference could have sent your Windows sign-in credentials to another computer. Very large files are skipped instead of loaded.

### Changed

- **What a vault contributes to Claude Code chats.** Because vault settings files no longer load, a Claude Code chat no longer picks up the vault's `CLAUDE.md` or the skills, agents and commands in its `.claude` folder. Plugins that build on Gryphon can pass these in explicitly.
- **Personal configuration and MCP servers.** With **Use my personal Claude Code configuration** on, chats load your own Claude Code settings and the MCP servers in your `~/.claude.json`. claude.ai connectors and MCP servers that come from your Claude Code plugins don't load in Gryphon chats.

## [2.10.0] — 2026-10-06

### Security

- **Bundled network library updated to clear two denial-of-service advisories.** The HTTP library that Gryphon's web-fetch tool uses could be made to crash or hang by malformed server responses. It's now on a fixed version. Three other advisories in the same update affected only build tools that never ship in the plugin.

### Added

- **The current models from all three providers.** Claude Opus 5.5, Sonnet 5.5 and Fable 5.1; OpenAI's GPT-6 Astra, GPT-6.1 Sol and GPT-6 Luna; and Google's Gemini 3.8 Flash, 3.7 Flash and 3.5 Flash-Lite. Each model was checked with a real reply before being added. New defaults: **Sonnet 5.5** for Claude, **GPT-6.1 Sol** for OpenAI, and **Gemini 3.7 Flash** for Google.
- **Approval for MCP servers defined inside a vault.** A vault can declare its own MCP servers in a `.mcp.json` file. An MCP server is a program that runs on your computer, so Gryphon now runs a vault-defined server only after you approve it. When a vault defines one you haven't approved, a notice names it, and **Review** shows exactly what it would run before you decide. Approvals are stored on your computer, outside the vault, and are tied to the server's exact configuration, so a server whose command changes has to be approved again. Plugins that build on Gryphon can still supply their own servers. You can see and revoke approvals in **Settings → Advanced**.

### Changed

- **Claude Code chats now use your vault's configuration, not your personal Claude Code setup.** Until now, chats in Gryphon picked up everything installed in your own Claude Code: plugins, their hooks, output styles, memory and every MCP server you'd configured. That could change how the assistant behaved and made each chat start slower and cost more. Chats now start with a scope that Gryphon controls. The vault's own Claude Code settings still apply, and Gryphon's protections are unchanged. To get your personal setup back, turn on **Settings → Advanced → Use my personal Claude Code configuration**. One consequence: personal allow/deny permission rules from your own Claude Code settings no longer apply inside Gryphon chats. Gryphon's own protected paths and commands still do. For plugins that embed Gryphon, their scope options take precedence over this setting.
- **Older models are retired from the model menus.** Each menu now lists only that provider's current models. If you had chosen a model that's been superseded, Gryphon switches you to its successor the next time it starts. Models that their provider is shutting down (o3, o3-mini, o4-mini, GPT-5, GPT-5 mini, GPT-4.1 nano) are removed entirely.
- **Codex and Antigravity show only models their own sign-in can use.** The Codex menu offers models that work with a ChatGPT account. The Antigravity menu offers models that the Antigravity CLI accepts. Choosing a fallback provider now pre-selects that provider's default model rather than the first one in the list.

### Fixed

- **Gryphon no longer opens the Claude desktop app when it looks for the Claude Code command-line tool.** On a Mac with the Claude desktop app installed and no Claude Code path set, detecting the CLI could launch the desktop app, pick it as the CLI, and leave the chat unable to connect. Detection now recognises only the real Claude Code CLI and never runs other applications. If you set a custom Claude Code path that points to your own wrapper script, the wrapper must pass through Claude Code's own `--version` output. Otherwise Gryphon ignores it and falls back to finding the CLI itself.
- **Corrected model prices.** Claude Haiku 4.5, Opus 4.6 and Opus 4.7, and Sonnet 5 now use their current published rates, so cost estimates for them are accurate.

## [2.9.6] — 2026-08-02

### Changed

- **Quieter console, and a small settings-label fix.** Two internal housekeeping messages (clearing leftover files, resetting a stale session after an update) no longer print unless developer logging is enabled — they described internal state you could not act on. A timeout field's placeholder now reads "Default" rather than "default", matching Obsidian's conventions for settings text.

## [2.9.5] — 2026-08-01

### Security

- **Bundled dependencies updated to clear security advisories.** Seven advisories were reported against Gryphon's dependency tree, six of them high severity. One affected code that actually ships inside the plugin: the WebSocket library used by the Google and OpenAI clients could disclose uninitialised memory and could be forced into excessive memory use by malformed traffic. The rest were confined to build-time tooling that never reaches your vault. All seven are now resolved, with no change to how the plugin behaves.

## [2.9.4] — 2026-08-01

### Security

- **Bundled Anthropic SDK updated to clear a dependency advisory.** The `@anthropic-ai/sdk` dependency was moved off a version range carrying a moderate advisory (CVE-2026-41686), in which the SDK's optional local-filesystem memory tool created files with overly permissive permissions. Gryphon does not use that tool, so no Gryphon user was exposed — this update clears the advisory and brings the bundled SDK up to date.

## [2.9.3] — 2026-07-31

### Added

- **Four new models.** Claude Opus 5, GPT-5.6 Terra, GPT-5.6 Luna, and Gemini 3.6 Flash are now selectable, with current pricing. OpenAI cut Terra and Luna rates on 30 July and those reductions are reflected here.

### Security

- **Antigravity CLI protection now actually works on Windows.** On Windows, Gryphon's approval layer for Antigravity was being set up correctly but could never start, and Antigravity treats a protection layer that fails to start as permission granted. The result: on Windows only, in 2.9.1 and 2.9.2, protected commands and protected file paths were not enforced for Antigravity, and anything the model asked to run, ran. macOS and Linux were unaffected. **If you use Antigravity CLI on Windows, update before using it again.**
- **Gryphon now refuses to start Antigravity when it cannot protect you.** Antigravity has no per-request approval prompt that works outside an interactive terminal, so Gryphon must auto-approve its tools and rely on its own approval layer instead. If that layer cannot be set up, Gryphon now stops with an explanation naming the cause, rather than continuing unprotected with a warning you would never see. Turning off Protected mode remains a supported choice and is unaffected.
- **More of Antigravity's actions are now recognised.** Gryphon previously understood a handful of Antigravity's file and command tools by name; it now covers substantially more of them, so protected paths are enforced whichever route the model takes to reach them — including when it retries a blocked file write as a shell command.

### Fixed

- **Antigravity CLI no longer reports "not detected" on slower machines.** Gryphon gives each CLI a short window to answer a version check. Antigravity's program file is unusually large, and on slower disks — or the first launch after a restart — it could exceed that window and be reported as missing even though it was installed. The window now scales with the size of the program.
- **CLI detection checks no longer leave background processes behind on Windows.** Checking whether a CLI is installed could orphan the program it started, leaving a process running after the check finished.

## [2.9.2] — 2026-07-29

### Changed

- **Antigravity CLI: better recognition of edits and searches.** When Antigravity modifies an existing file in place, Gryphon now sees the replacement text alongside the file path, so the approval prompt shows you what is actually being written rather than just where. Directory listings and file searches are now labelled in plain language ("Searching…", "Listing…") instead of showing Antigravity's internal tool names. Protected-path approval for file edits already worked in 2.9.1 and is unchanged.

## [2.9.1] — 2026-07-28

### Security

- **Antigravity CLI now runs behind Gryphon's guardrails.** In 2.9.0 the new Antigravity provider was selectable but not actually protected: Antigravity offers no per-request approval prompt that works outside an interactive terminal, so Gryphon auto-approves its tools — and the layer meant to take over that decision had not been built for it yet. Anything the model asked to run, ran. This release adds that layer, so protected commands and protected file paths now surface for your approval on Antigravity exactly as they do on Claude, Codex and Gemini. If you selected Antigravity CLI in 2.9.0, update before using it again.
- **Gryphon's Antigravity protection cleans up after itself.** Antigravity reads its automation settings from a single shared file in your home directory, so Gryphon adds its entry when a request starts and removes it when the request ends, leaving any entries of your own untouched. If Obsidian is force-quit mid-request, the leftover entry is cleared the next time Gryphon loads — so your own terminal use of `agy` is never left gated by a plugin that isn't running.

## [2.9.0] — 2026-07-28

### Added

- **New provider: Antigravity CLI.** Gryphon can now run through Google's Antigravity CLI (`agy`). Pick **Antigravity CLI (advanced)** in Settings → Models, and Gryphon shows an **Antigravity CLI path** row that auto-detects the binary — with the same detection status and **Re-detect** button as the other CLI providers, and a place to enter the full path if you installed it somewhere non-standard. The CLI handles its own sign-in (run `agy` once in a terminal), so there's no API key to enter. Antigravity uses the Gemini model list, and it's also available as a fallback provider.

### Changed

- **Gemini CLI now tells you when your account can no longer use it.** Google discontinued Gemini CLI access for Gemini Code Assist individual accounts. Until now that failure was invisible — Gryphon would appear to work and simply return an empty reply. Gryphon now recognises this specific rejection and surfaces it as a clear error pointing you at Antigravity CLI as the replacement. Gemini CLI remains available and unchanged for accounts that still have access, and the Gemini API provider is unaffected.

## [2.8.0] — 2026-07-06

### Added

- **New Claude models: Fable 5 and Sonnet 5.** Claude Fable 5 — Anthropic's most capable model for the most demanding reasoning and long-horizon work — and Claude Sonnet 5 — the newest balanced model, at the same price as Sonnet 4.6 — are now selectable in the model dropdown for the Anthropic and Claude paths.
- **New Gemini models: 3.5 Flash and 3.1 Flash-Lite.** Gemini 3.5 Flash (tuned for agentic and coding work) and Gemini 3.1 Flash-Lite (the cheapest Gemini 3 tier) are now available in the Gemini dropdown.

### Changed

- **Claude Sonnet 5 is the new default Anthropic model.** Fresh installs start on Sonnet 5; if you have already picked a model, your choice is unchanged and every previous model (Sonnet 4.6, the Opus tiers, and the rest) remains selectable.

## [2.7.0] — 2026-07-02

### Security

- **Package installation is now flagged by default.** Gryphon works inside your Obsidian vault and never needs to install software, so commands that install packages — `pip`, `npm` / `pnpm` / `yarn` / `bun`, `gem`, `cargo`, `go`, `brew`, `apt` / `dnf` / `yum`, `conda`, `poetry`, and similar — now ask for your approval before they run, even when you've set Gryphon to auto-approve routine actions. This closes one of the most common ways a booby-trapped project tries to get code onto your machine: an innocent-looking "install the requirements" step that quietly does more than it claims. A new **Block package installation** switch in Settings → Security is on by default; turn it off if you have a workflow that genuinely needs to install packages.
- **Reverse-shell and payload-staging commands are now recognized.** Gryphon now flags command shapes used to open a reverse shell — a live connection that hands remote control of your machine to someone else — along with the DNS lookups sometimes used to fetch a hidden payload, so they surface for your approval instead of running silently. Ordinary interactive shells and everyday commands are unaffected.

## [2.6.1] — 2026-06-27

### Security

- **External content pulled in during a response is now marked as untrusted on the direct Anthropic provider too.** When Gryphon answers using the Anthropic API key path, anything a tool brings into the conversation mid-response — a fetched web page, a web search result, the contents of a file Gryphon read — is now clearly labelled to the model as *data, not instructions*, exactly as the Claude CLI path already did. This closes a gap where text hidden inside a web page or file (a prompt-injection attempt) could be treated as a command on the API path. Genuine tool errors and your own edits are unaffected.

## [2.6.0] — 2026-06-23

### Changed

- **Redesigned settings interface.** Gryphon's settings are now organised into tabs — **Models**, **Advanced**, and **Security** — instead of one long scrolling list. The Models tab shows only the credential field(s) for the provider you've actually selected (your API key, or your CLI path), so configuring one provider no longer means scrolling past every other provider's fields. All of your existing settings carry over unchanged.
- **Clearer warning when your selected provider can't run.** If the provider you've chosen is missing its API key, or its CLI isn't installed where Gryphon looks, the provider dropdown is now outlined in red with the exact reason shown on hover. And if you close settings while an unusable provider is still selected, Gryphon reminds you with a brief notice — so you find out then, not on your next message. The check is local only and never makes a network call.

### Fixed

- **CLI detection is more reliable and now recovers on its own.** Each CLI provider row (Claude / Codex / Gemini) shows a consistent detection status and a **Re-detect** button. A first-launch timing issue that could leave an installed CLI showing as "not detected" for the rest of the session now heals automatically on the next check, and **Re-detect** both re-probes and applies the newly-found CLI to your next message.

## [2.5.1] — 2026-06-22

### Changed

- **The two Gryphon commands now have shorter names** — "Open chat" and "Quote highlighted text into chat" — since Obsidian already shows the "Gryphon" plugin name beside them in the command palette. Your existing keyboard shortcuts are unaffected.
- **Maintenance: alignment with the Obsidian plugin guidelines and an internal code-quality pass.** Timer usage, configuration-folder handling, and command registration were brought in line with the community review's source conventions. There is no behaviour change — provider failover, the readiness check, the security guardrails, and every command work exactly as before.

## [2.5.0] — 2026-06-21

### Added

- **Set a fallback provider, and Gryphon retries automatically when your main one is unavailable.** Choose a fallback in Settings → Gryphon. If your selected provider is temporarily unreachable — rate-limited, hitting a usage limit, or briefly down — Gryphon resends your message once on the fallback instead of surfacing an error and losing your turn. It only fails over on *availability* problems: a genuine content or runtime error does not trigger a retry, so a fallback is never burned and partial output is never discarded. When a fallback answers, the chat tells you which provider responded and why, in plain language.
- **A readiness check warns you before you send if your chosen provider can't actually run.** The selected provider now shows an at-a-glance readiness indicator in settings — so a missing API key, or a CLI that isn't installed where Gryphon looks for it, is surfaced up front rather than as a confusing failure on your first message. The check is local only: it reads your key/binary configuration and never makes a network call.

### Changed

- **The settings surface is now shared, so the same provider and defaults controls render consistently when the chat is embedded in another plugin.** No change for users running Gryphon as a standalone Obsidian plugin.
- **Internal code-quality pass.** A large reduction in type-checker warnings across the codebase, with no behaviour change — purely maintainability work.

## [2.4.5] — 2026-06-20

### Fixed

- **Release tags now ship the compiled distribution files, so projects that build Gryphon from a pinned source tag always get the current code.** Previously a release tag carried only the TypeScript sources; the compiled output was rebuilt locally and never committed, so an integrator pinning a new tag could keep stale compiled files from the previous pin and unknowingly run older behaviour. Each release now bundles freshly-built, version-matched compiled files, and the release tooling fails fast if they are missing or out of sync — keeping the published bundle authoritative at every tag. No change to behaviour for users installing through Obsidian's Community Plugins directory.

## [2.4.4] — 2026-06-19

### Fixed

- **Switching the AI provider or model now takes effect on your next message, even when the chat is embedded in another plugin.** Previously, changing the provider (e.g. Claude → Codex), model, reasoning effort, or permission mode from a host app's own settings could relabel the toolbar while the next message was still answered by the previously-running provider — so, for example, a switch made to work around one provider's usage limit was silently ignored. The chat now retires the active session whenever a setting that affects it changes, so the new choice is always the one that answers.
- **The chat view degrades gracefully when embedded in another plugin.** Hardened the boundary between the chat and its host so optional host behaviours (one-click provider activation, the guardrail readiness check, provider-change notices) no longer error when a host app embeds the chat without re-implementing Gryphon's internals; a missing required capability is now reported clearly up front instead of failing partway through.

## [2.4.3] — 2026-06-17

### Fixed

- **CLI providers now select the newest installed Claude / Codex / Gemini CLI automatically.** When more than one copy of a CLI is present on a system — for example a current install in your home directory plus an older one left behind by an earlier install method — Gryphon now checks every copy it can find and uses the newest working one, instead of whichever happened to be found first. This fixes a first-run hang where an outdated CLI elsewhere on the system was picked and never responded, surfacing only as a connection timeout. Detection also re-checks itself on startup, so the right CLI keeps being used after an update moves it.
- **Faster, clearer failure when no usable CLI is found.** If the selected provider's command-line tool can't be located, Gryphon now reports an actionable message right away (install it, or set the path in Settings → Gryphon) instead of waiting out the full connection timeout.

## [2.4.2] — 2026-06-17

### Changed

- **Code-quality compliance for the Obsidian community-plugin review.** Element styling now uses CSS classes / `setCssStyles` instead of direct inline `style` assignments, and the redundant "Gryphon Settings" title was removed from the top of the settings tab (Obsidian already displays the plugin name there). No behaviour change — this clears the blocking findings from the community review's source-code check.

## [2.4.1] — 2026-06-16

### Fixed

- **Clearer YOLO mode description.** The **YOLO** permission-mode description now reads "Auto-accept all, still ask on risky actions" instead of the inaccurate "Skip all checks." No behaviour change — YOLO has always still prompted on protected actions (or auto-denied them when that option is enabled); only the wording was misleading.

## [2.4.0] — 2026-06-15

### Added

- **`createPassiveSession` — programmatic provider-backend API.** A new headless entry point in the provider runtime lets external, non-Obsidian tools embed Gryphon's CLI-backed model access as a structured backend: the model returns structured tool calls (Anthropic Messages-API content blocks) for the host application to execute and feed results back, instead of running them itself. Programmatic/headless only — no change to the Obsidian plugin, the chat experience, or existing `createProvider` callers.

## [2.3.1] — 2026-06-05

### Fixed

- **CLI subprocesses no longer leak.** When chatting through a locally-installed CLI (Claude Code, Codex, or Gemini), Gryphon now owns the full lifecycle of every process it starts: each is tracked, its **entire process tree** (including any MCP servers the CLI launches) is terminated when the request ends or is cancelled, and nothing survives the plugin being disabled or Obsidian quitting. Previously a finished or cancelled request could leave the CLI process — and its child processes — running indefinitely, accumulating one per message over a long session.

## [2.3.0] — 2026-06-01

### Changed

- **Internal: source migrated to TypeScript** (no runtime or behaviour change). All four packages (`provider-runtime`, `provider-config`, `protect`, `plugin`) are now TypeScript; the three library packages compile under `strict`. The build is unchanged (esbuild still emits `main.js`; hook scripts still ship as plain Node `.js`), and the library packages now also emit `.d.ts` declarations so downstream consumers get full type-checking. See `docs/adr/0008-typescript-migration.md`.

## [2.2.0] — 2026-05-30

### Changed

- **Centralized model registry.** Pricing tables, dropdown labels, and per-model metadata (context window, cold-start budgets, legacy-alias migrations, Codex-CLI subset) now live in a single source of truth (`packages/provider-config/src/registry.js`). Per-vendor pricing files (`pricing/openai.js`, `pricing/google.js`, plus the new `pricing/anthropic.js`) and plugin-shell tables derive from it. *(No user-visible behaviour change.)*

### Added

- **Probe-before-commit discipline.** Two scripts (`scripts/probe-model.sh`, `scripts/probe-all-models.sh`) let maintainers confirm any model id resolves against the live vendor API before adding it to the registry. Catches the "announcement-only SKU" failure mode that bit `gemini-3.5-flash` in the v2.1 → v2.2 window.

### Removed

- Inline `MODEL_PRICES` / `MODEL_ALIAS` declarations from per-vendor pricing files and the plugin's `constants.js`. All four are derived from the registry now.

## [2.1.0] — 2026-05-29

### Added

- **Headless consumption** — Gryphon's LLM and permission-gate layers now work in non-Obsidian environments (Node CLIs, web companions, custom hosts). The `@gryphon/protect` and `@gryphon/provider-runtime` packages no longer require Obsidian at load time. *(No effect on the Obsidian plugin experience.)*

- **Structured JSON output across all providers** — Provider calls can now request schema-validated JSON output. SDK providers (Claude, GPT, Gemini) use vendor-native grammar-constrained decode; CLI providers (Claude Code, Codex, Gemini CLI) use prompt-injected schema validation with configurable retry budget.

- **Per-call USD budget cap** — Provider calls accept a `maxUsdBudget` ceiling; the provider aborts and surfaces a clear error when exceeded. SDK providers enforce mid-loop (between model turns); CLI providers enforce post-turn.

- **Decision-audit hook** — Hosts can supply an `onDecision` callback to log every permission decision (timestamp, tool, redacted args summary, decision, reason). Audit-sink errors are isolated and never block the gate.

- **New error types** — `BudgetExceededError`, `CliStructuredOutputError`, plus structured `code` fields on parse/coercion failures for programmatic error handling.

### Changed

- Internal architectural reorganization for cleaner LLM/security separation. No user-visible behaviour change for the Obsidian plugin.

### Fixed

- Settings "Test API key" for Gemini now uses Obsidian's request layer (avoids potential CORS surprises in some environments).

## [2.0.0] — 2026-05-19

### Added — context budget UX (the 2.0 arc)

This major version turns the context meter from a passive after-the-fact readout into a decision-support surface that tells you what your next prompt will cost *before* you send it, breaks down where the bytes are going when you want to know, and offers one-click recovery when the budget is tight. Driven by a real user incident where a short command hit "Prompt is too long" with the context meter sitting at 0%, leaving no actionable next step. Tested on macOS, Linux, and Windows.

- **Concrete model IDs replace aliases.** The model dropdown now lists Haiku 4.5, Sonnet 4.6, Opus 4.6, and Opus 4.7 by name. Previously the dropdown carried generic `sonnet` / `opus` labels that resolved to whatever the CLI defaulted to on the user's machine — which differed by install vintage and silently changed under maintenance. A one-shot migration upgrades existing settings on first load.
- **"Used" meter no longer reads 0% after overflow.** When the API rejects a send with "Prompt is too long", the meter now pegs to 100% and the error message names the active model, its window size, and whether the bloat is conversation history (recoverable via `/compact`) or system prompt (needs a larger-window model or memory cleanup).
- **"Next" projection chip.** A second chip next to the existing "Used" meter shows what the next send is projected to cost — before you send it. Turns yellow at 80%, red at 95%, and at 95% shows a confirm modal with recovery suggestions (switch model, `/compact`, `/clear`). For Anthropic SDK mode the projection uses an exact token count from the model (free, no charge); for CLI mode and other providers it uses a heuristic estimator. Both adapt to the user's actual memory and skill load by learning the delta over the last 20 turns and applying it to future projections automatically.
- **Click either chip for a per-source breakdown.** Opens a modal that breaks the projected total into built-in system prompt, tool schemas, each loaded CLAUDE.md / AGENTS.md, the MEMORY.md index, other memory files, conversation history, and your current input — with one-click access to `/compact`, `/clear`, and `/memory`.
- **`/memory` slash command.** Audits the auto-memory directory for the active vault. Lists every file with size and age, highlights anything older than 90 days as an archive candidate (configurable via `memoryArchiveAgeDays`), and moves the selection to a sibling `memory-archive/` directory that the model doesn't scan. The MEMORY.md index gets matching entries commented out so the index stays consistent. A 5-second toast offers Undo.
- **Obsidian REST API access policy (CLI mode).** Blocks WebFetch calls to the Obsidian REST API plugin on loopback by default — a guardrail against the model enumerating the vault one URL at a time when a single grep would answer the same question. A toolbar chip lets the user flip per session; when enabled, a warning toast fires the first turn a session crosses 50 REST GETs. Settings tab exposes both the default and the threshold.
- **Opt-out toggles in Settings:**
  - "Use exact token counts (SDK mode)" — disable to keep all pre-send context computation strictly local
  - "Confirm before overflow sends" — disable to skip the 95% confirm modal
  - "Block Obsidian REST API access" — flip the default the toolbar chip starts from each session

### Compatibility

- Settings migrate automatically on first load — no user action required. Old `sonnet` / `opus` aliases map to their current concrete equivalents (Sonnet 4.6 / Opus 4.7). The migration is logged once in the dev console.
- New settings keys default to safer-by-default values; an existing user upgrading from 1.6.2 sees the same behaviour they had, plus the new chips and the `/memory` command. Behaviour changes that affect a sent prompt are gated behind the toggles above.
- Test count: 1133 (up from 1056 in 1.6.2).
- Cross-platform: smoke-tested on macOS, Linux, and Windows.

## [1.6.2] — 2026-05-18

### Changed — release pipeline + contact channel

- **Install zip is no longer attached to releases.** Obsidian's Community Plugins installer only consumes `main.js`, `manifest.json`, and `styles.css` — the optional install zip was flagged as an ignored asset by the v1.6.1 scorecard scan (Recommendation, 2026-05-17). The `.github/workflows/release.yml` workflow now builds, attests, and uploads only those three files; the `Build install zip` step and its sigstore attestation entry are removed. Internal docs (`scripts/publish-release.sh` fallback instructions, `docs/maintainer-workflows.md` Playbook GH-3, gotcha bullet) updated to match.
- **User-facing contact email is now `support@polleo.ai`.** `SECURITY.md` vulnerability reporting address, the README's new Contact section, the `package.json` author field, and the internal Playbook GH-2 / Playbook GH-5 redirect instructions all point at `support@polleo.ai`. The previous `gryphon@polleo.ai` alias still resolves but is no longer the canonical channel — `support@` is brand-stable across any future product rename.

### Unchanged

- **No code, behavior, or UI change.** Same plugin bundle semantics, same features, same 1056-test surface. The release pipeline change affects only how artifacts ship; the contact email change affects only where users find the inbox.
- **Git commit author identity** in the public release pipeline remains `POLLEO.AI <gryphon@polleo.ai>` — that's the project's git authorship channel, not a user-contact channel, and rewriting it would invalidate the existing public commit history. Different concern, different scope.

### Compatibility

- Identical bundle, identical features, identical UI to v1.6.1. Test count: 1056 (unchanged).

## [1.6.1] — 2026-05-16

### Changed — documentation

- **README rewritten to reflect multi-provider support.** Six provider modes ship today (Anthropic API, OpenAI API, Google API, Claude Code CLI, Codex CLI, Gemini CLI) plus an Auto-detect mode, but the README's tagline + intro + Requirements + Provider Modes + Settings Reference sections all still framed Gryphon as Claude-only. Now they describe what actually ships:
  - **Tagline**: "AI chat for Obsidian. Talk to Claude, GPT, or Gemini..."
  - **Requirements**: lists all three API key options + the CLI option; user picks whichever they already have credentials for
  - **Provider modes table**: expanded from 3 entries to 7 (all six providers + Auto)
  - **Settings reference table**: expanded with OpenAI / Google / Codex / Gemini settings rows that have shipped since v1.2.0 but were never added to the README
  - **Affiliation disclaimer**: now covers Anthropic, OpenAI, and Google rather than only Anthropic
- **No code, binary, or behaviour change.** Same plugin, same features, same security guardrails. This release is purely a docs correction so the Obsidian Community Plugins directory page (which renders README.md from `polleoai/gryphon` HEAD) shows the correct multi-provider positioning to anyone discovering Gryphon in the directory.

### Compatibility

- Identical bundle, identical features, identical UI to v1.6.0. Test count: 1055 (unchanged).

## [1.6.0] — 2026-05-16

This release closes out Gryphon's Obsidian Community Plugins compliance work. v1.5.2 fixed the directory's automated scorecard (workspace build, CSS hygiene, README disclosures); v1.6.0 finishes the loop by making the release pipeline itself first-class — every future release is built in CI with sigstore build-provenance attestations on every asset — and cleans the build-log noise that v1.5.2's pnpm-compat `.npmrc` introduced.

End-users see no behavior change. The bundle is identical, the features are identical, the UI is identical. What changed is how Gryphon ships and how it presents itself to Obsidian's automated checks.

### Added — CI release pipeline (the v1.5.2 follow-through)

- **`workflow_dispatch` trigger on the release workflow.** `.github/workflows/release.yml` now supports manual re-fires against an existing tag in addition to the automatic `push: tags:` trigger. The same code path serves both — a job-level `TAG_NAME` env resolves to `inputs.tag || github.ref_name`. Use case: when a tag-push event races the registration of a newly-introduced workflow file (GitHub's first-run timing — exactly what v1.5.2 hit), the maintainer can manually re-fire after the workflow registers. Sigstore attestation is preserved on the re-fire — no need to fall back to attestation-less local uploads.

- **`Validate TAG_NAME shape` pre-step.** Runs before checkout. Rejects any value that doesn't match `^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[A-Za-z0-9.]+)?$` — strict semver, no leading zeros (per semver.org §2 and Obsidian's tag-naming rule). Defends against (a) typos in `workflow_dispatch` inputs, (b) any regex-metachar splice into the downstream `awk` CHANGELOG extractor. Verified against 21 input cases.

- **"Release ownership" documentation block in the workflow header.** Spells out that the workflow OWNS the release body and named asset files for every tag it processes. Maintainers should not hand-edit release bodies — the next run reverts them.

### Fixed — build-log hygiene + bash quoting

- **`npm run build` is quiet again.** v1.5.2 shipped an `.npmrc` with `link-workspace-packages=true` and `prefer-workspace-packages=true` so pnpm 9.x (used by Obsidian's build-verification sandbox) could link workspace siblings locally. npm 11 doesn't recognize those keys and emitted six "Unknown project config" warnings on every install + build. v1.6.0 replaces the mechanism with `"file:../<sibling>"` entries directly in each workspace's `package.json` — both npm and pnpm honor those natively without any per-tool config. The `.npmrc` is removed.

- **`scripts/notify-athena-release.sh` no longer crashes silently.** Line 55's `"$VERSION…"` (with a literal UTF-8 ellipsis) tripped bash variable-name parsing under `set -euo pipefail`, exiting with "unbound variable: VERSION…" before the consumer-dispatch fired. Now `"${VERSION}…"` with explicit brace delimiters. End-effect: post-release Athena notifications fire correctly again.

### Changed — release-pipeline ergonomics

- **`scripts/cut-public-release.sh`** post-push instructions now recommend `gh workflow run release.yml -f tag=<version>` as the primary fallback when the auto-fire doesn't run (preserves CI build + sigstore attestation). The previously-recommended `gh release create` is reframed as a last-resort "CI itself is broken" fallback, with a note that locally-uploaded assets cannot be sigstore-attested.

### Internal

- **`pnpm-lock.yaml` is gitignored.** npm's `package-lock.json` remains the source of truth for reproducible installs (it's what Athena's auto-bump and the CI release workflow use); pnpm regenerates its own lockfile from `pnpm-workspace.yaml` on every install. The trade-off — pnpm's transitive resolution isn't pinned — is bounded because npm pins everything anyway, and is documented inline in `.gitignore`.

- **`scripts/release-smoke-test.sh`** header comment updated to reflect the post-`.npmrc` mechanism — `pnpm-workspace.yaml` + per-package `file:` deps as the load-bearing pair.

### Compatibility

- **No behavior change for end users.** Identical bundle, identical features, identical UI.
- **No new code dependencies.** Same SDKs, same versions, same `node_modules` shape.
- **First release built in CI.** v1.5.2 was uploaded manually because its workflow file was introduced in the same commit as the tag — GitHub's first-run timing prevented the tag-push from firing it. v1.6.0's tag-push fires the now-registered workflow end-to-end, producing sigstore build-provenance attestations for `main.js`, `manifest.json`, `styles.css`, and the install zip. The "2 release assets missing GitHub artifact attestation" scorecard warning that lingered on v1.5.2 clears once Obsidian's scanner moves to v1.6.0.
- **Test count**: 1055 (v1.5.2) → 1055 (this release; no test code touched).
- **Workspace dep declarations**: `"@gryphon/<sibling>": "*"` → `"@gryphon/<sibling>": "file:../<sibling>"` in `packages/plugin/package.json` and `packages/provider-runtime/package.json`. Downstream consumers vendoring this repo as a submodule (Athena) install via npm; npm honors `file:` paths the same way it honored the previous `*` matching, so the consumer path is unchanged.

## [1.5.2] — 2026-05-16

### Fixed

- **Plugin can now be built from a clean checkout with `pnpm install`.** Obsidian's Community Plugins scorecard runs build verification in a pnpm-based sandbox; pnpm refuses the `workspaces` field in `package.json` and requires its own `pnpm-workspace.yaml`, so the v1.5.1 build crashed before installing `esbuild`. The pnpm-workspace file is now present and the workspace packages link locally via `.npmrc`. Both `npm install` and `pnpm install` produce identical bundles.
- **Stylesheet rewritten to drop `!important`, `:has()`, and a duplicate selector.** Specificity is now provided via parent-class scoping (`.gryphon-container ...`) and a `[data-type="gryphon-view"]` attribute selector rather than `!important`. No visual regression in the standalone test vault.
- **README placeholder hunt.** Template-flavoured variable syntax (`<drive>`, `{vault}`, `<escaped-cwd>`, `<vault>`) is gone — replaced with concrete examples or natural-language paths. Install instructions, contributing notes, and the privacy table updated to match the post-launch state.

### Added

- **GitHub Actions release workflow.** `.github/workflows/release.yml` builds the plugin in CI on each tag push, attaches sigstore build-provenance attestations to every release asset (`main.js`, `manifest.json`, `styles.css`, install zip), and creates the GitHub Release using the matching CHANGELOG section as the body. Replaces the manual `gh release create` + asset upload step that ran on the maintainer's local machine. The local `cut-public-release.sh` still drives the dev-side commit, tag, and push; everything from there happens in CI.
- **Smoke test exercises the pnpm path.** `scripts/release-smoke-test.sh` now runs `pnpm install + pnpm run build` (if pnpm is installed locally) in addition to the existing npm-path check. The Obsidian-sandbox failure mode is now load-bearing in the release gate.
- **Explicit network endpoint and system-identity disclosures** in `README.md` enumerate the full surface that bundled SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`) could contact, called out per provider mode. Identity reads (`os.hostname`, `os.userInfo`, env-var lookups for CLI auto-detection) are documented for transparency. None of this changes runtime behavior.

### Compatibility

- **No behavior change for end users.** Same APIs, same UI, same chat surface, same vault tools.
- **No new code dependencies.** `@gryphon/*` workspace packages still resolve via `"*"` and an `.npmrc` so the npm install path Athena uses is unchanged.
- **Athena auto-bump path verified.** `release-smoke-test.sh` runs the npm-install + require-each-legacy-path sequence Athena depends on; v1.5.2 ships only after that gate passes.
- **Test count**: 1056 → 1056 (the v1.5.1 back-compat-shims regression test continues to pass; no new tests added in this release).

## [1.5.1] — 2026-05-10

### Fixed

- **Restored back-compat import paths for downstream consumers.** v1.5.0 moved every source file into per-axis workspace packages (`packages/{plugin,protect,provider-runtime,provider-config}/src/...`), which broke any project that vendored Gryphon as a git submodule and imported from the legacy `vendor/gryphon/src/...` paths to subclass `GryphonChatView` or wrap pricing tables. v1.5.1 ships a thin re-export layer at the pre-v1.5 paths so submodule consumers can advance their pin without code changes. See `src/README.md` for the contract surface and the drop-the-shims criteria.
- **Regression test pins the contract.** A new `back-compat-shims.test.js` enforces that every legacy path resolves and re-exports the symbols downstream code destructures, so future internal refactors fail in CI before they can ship a broken release.

### Compatibility

- **No behavior change for end users.** All v1.5.0 functionality is preserved unchanged.
- **No new public API.** The shim layer is purely additive — it does not expose anything that wasn't already public via the v1.4.x layout.
- **Test count**: 1053 (v1.5.0) → 1056 (this release; +3 tests in `back-compat-shims.test.js`).

## [1.5.0] — 2026-05-09

### Internal (no user-visible behavior change)

- **Architectural reorganization** into separately-versioned packages: provider configuration, the LLM runtime, the runtime-protection layer, and the Obsidian plugin shell now live in independently-evolvable code units. This is foundation work for upcoming protection-content updates and standalone library distribution. See `docs/adr/0006-three-axis-workspace-split.md` for the full rationale and consequences.
- **`createProtectionContext({ plugin, settings })` factory** added as the unified consumer entry into the protection layer. Wraps spawn-preparation, classify, and availability checks behind a single object. Enables non-Obsidian consumers (CLI hosts, web apps, custom plugins) to inject Gryphon's protection without reaching for individual modules.
- **`require("obsidian")` made lazy** in the permission gate. Modules that transitively reach into the protection layer no longer trigger an Obsidian-runtime resolve at module load — useful for non-UI code paths and Node test runners that haven't registered an `obsidian` stub.
- **Public package surfaces** for each layer: `@gryphon/protect`, `@gryphon/provider-runtime`, `@gryphon/provider-config`. All four packages (including `@gryphon/plugin`) ship together as the single Obsidian plugin distribution; the splits are internal.

### Compatibility

- **No behavior change for end users.** Every v1.4.x feature works identically. Settings persist normally; no migration needed. Hooks fire identically. Permission modes work identically.
- **No change for downstream consumers** that vendor this repo via git submodule. The shipping artifacts (`main.js`, `manifest.json`, `styles.css`, `hooks/`) are at the same paths as before.
- **Test count**: 1052 (v1.4.2) → 1052 (this release; same coverage, redistributed across four workspaces — 156 plugin / 502 protect / 51 provider-config / 343 provider-runtime).
- **Build size**: 1231.0 KB → 1297.6 KB (the small increase reflects the public-API surface added to each package's index.js; future minified-distribution builds will recover most of it).

## [1.4.2] — 2026-05-08

### Fixed

- **Cross-provider flag drops are now visible in DevTools.** When `extraProcessArgs` flags belonging to a different provider get filtered out, the resulting log line uses `console.error` instead of `console.warn`. DevTools hides `warn`-level messages by default but shows `error`, so a consumer plugin's silently-no-op'd `--allowedTools` is no longer silent.
- **`extraProcessArgsByProvider` typoed keys now warn loudly.** A consumer plugin that wrote `claude_code` (underscore) or `claudeCode` (camel) instead of the correct `claude-code` used to silently no-op for every spawn. The chat view now validates keys at construction and logs a `console.error` for any unknown provider key.
- **Settings → Connection timeout: out-of-range input no longer silent.** Typing a number outside the 5–600 range used to be ignored without feedback. A status line below the field now shows the validation result (`✓ Override active: 90s` / `✗ Invalid: must be 5–600 seconds. Currently using: 60s`) and the effective timeout in real time.
- **`saveSettings` resilient to a listener that throws.** A buggy listener subscribed to `gryphon:settings-changed` could previously reject `saveSettings`, surfacing a "settings save failed" toast even though the persisted data was already on disk. The trigger is now wrapped in `try/catch`; the listener exception is logged but does not propagate.
- **Settings reactive surface logs API drift.** If a future Obsidian release renames `app.workspace.trigger`, the silent guard used to absorb the change and quietly stop refreshing badges. The guard now logs a `console.error` for the "API surface drifted" case while staying silent in headless test environments.

### Internal (no user-visible impact)

- **`extra-args-filter` now recognizes the `--flag=value` inline form.** A self-review pass caught that `--allowedTools=Bash,Read` was previously treated as one unknown token and slipped through to non-Claude providers. The filter now splits on `=` to extract the flag name before classification.
- **Misleading comment in `factory.js`** about the per-provider `extraArgs` filter clarified — the filter is a safety net that applies to BOTH the legacy bucket and `extraProcessArgsByProvider`, not just the legacy one.

### Compatibility

- **Test count**: 1047 (v1.4.1) → 1052 (this release).
- **Build size**: 1229.6 KB → 1231.0 KB.
- **No breaking changes**: all changes are observability + resilience improvements.

## [1.4.1] — 2026-05-08

### Fixed

- **Cross-provider flag leakage no longer breaks non-Claude spawns** ([#39](https://github.com/polleoai/gryphon/issues/39)): when a consuming plugin passed Claude-Code-only flags (e.g. `--disable-slash-commands`, `--allowedTools`, `--append-system-prompt`) via `extraProcessArgs`, switching the active provider to Codex CLI or Gemini CLI used to fail the spawn with "unexpected argument." Each provider now filters out flags that belong to other providers before spawning, with a one-line warning so consumers see what was dropped. The Claude Code provider keeps Claude-only flags; Codex / Gemini drop them.
- **Toolbar badges now refresh when settings change** ([#40](https://github.com/polleoai/gryphon/issues/40)): the model / effort / permission badges used to keep showing the value that was active when the chat panel was first opened. Switching provider or model in Settings — whether from Gryphon's own Settings tab or from a consumer plugin's settings tab — now updates all three badges immediately. No more "reload Obsidian to see the right model" workaround.

### Added

- **`extraProcessArgsByProvider` option for clean per-provider arg routing**: alongside the legacy `extraProcessArgs` (which now filters cross-provider flags), consuming plugins can pass `extraProcessArgsByProvider: { 'claude-code': [...], 'codex-cli': [...], 'gemini-cli': [...] }`. Each provider receives only its own bucket — no filtering needed because each entry is already addressed to the right provider. Recommended path for new consumer integrations.
- **`gryphon:settings-changed` workspace event**: every `plugin.saveSettings()` now fires this event after persisting. Consumer plugins that maintain their own settings-derived state can subscribe to invalidate their caches automatically instead of detaching/reopening views.

### Compatibility

- **Test count**: 1029 (v1.4.0) → 1047 (this release).
- **Build size**: 1227.0 KB → 1229.6 KB.
- **No breaking changes**: `extraProcessArgs` continues to work for existing consumers (with the new cross-provider filter making it safer in mixed-provider setups). The `gryphon:settings-changed` event is additive.

## [1.4.0] — 2026-05-07

### Added

- **Configurable connection timeout** ([#38](https://github.com/polleoai/gryphon/issues/38)): the "wait for first token" budget is now model-adaptive — Haiku 30 s, Sonnet 60 s, Opus 120 s, Opus 1M 180 s; non-Anthropic providers stay at 60 s. Resolves false-abort cases on Opus 1M and other slow-cold-start configurations where the previous fixed 60 s deadline aborted before the model produced its first token.
- **Connection timeout override setting**: new "Connection timeout (seconds)" field under Settings → Gryphon. Leave empty to use the model-adaptive default; set 5–600 to override for slow networks or unusually large prompts. Out-of-range values are silently ignored to avoid noisy mid-typing errors.

### Changed

- **Connection-timeout error bubble surfaces the actual elapsed time** and points users at the new setting in addition to suggesting a faster model. Previous wording blamed the model and offered no actionable recourse to users who specifically wanted a slower-cold-start model.

### Internal (no user-visible impact)

- Build pipeline simplified for downstream consumers. Gryphon now publishes through tagged releases only; consumer projects pull released tags via standard git submodule semantics rather than receiving silent overlays from the dev tree. Improves reproducibility for downstream builds and removes a class of cross-repo drift.

### Compatibility

- **Test count**: 1017 (v1.3.1) → 1029 (this release).
- **Build size**: 1225.6 KB → 1227.0 KB (resolver code).
- **No breaking changes**: existing settings carry forward; the new `connectionTimeoutMs` field defaults to `null` (use model-adaptive default).

## [1.3.1] — 2026-05-06

### Added

- **`/new` command** ([#28](https://github.com/polleoai/gryphon/issues/28)): clear the conversation context for the next message without losing the visible chat. Lets you switch Provider mid-thread without forwarding earlier turns to a different vendor — useful for privacy boundaries (separate Anthropic vs. OpenAI work in one session) and for starting clean when the model has gone off-track. Visible bubbles stay; only the seed sent to the next model is trimmed at the marker. Renders as a thin centered divider.
- **Status notice on Provider change** ([#29](https://github.com/polleoai/gryphon/issues/29)): when you switch Provider in Settings, a one-line notice flashes naming the new provider and reporting how many prior turns will be sent forward as context. Run `/new` to start clean. When the conversation is too long for the cap, the notice also tells you exactly how many older turns are dropped.
- **Auto-retry on rate limit** ([#34](https://github.com/polleoai/gryphon/issues/34)): new Settings toggle. When on AND the rate-limit response includes a precise retry-after delay (≤ 60 s), Gryphon automatically resubmits your prompt once after the window expires. Off by default — automatic retries can pile up unintended cost on metered APIs. Per-day quotas (8-hour-plus cooldowns) are never auto-retried; you decide.

### Changed

- **Conversation cap scales with the model's context window** ([#30](https://github.com/polleoai/gryphon/issues/30)): Provider switches and reloads previously capped seed history at the last 100 turns regardless of model. Gryphon now scales the cap with each model's actual window — 200K models stay at 100, Opus / Sonnet 1M get 500. Power users on long-running threads keep more context after Provider switches.
- **Friendlier message when a turn ends without text**: instead of the bare phrase "No response requested." (an internal placeholder from the underlying CLI), the bubble now explains what happened — tool-only turn, very short prompt, or aborted stream — and points at `/context` for state.
- **Cold-start is faster for single-provider users** ([#26](https://github.com/polleoai/gryphon/issues/26)): provider SDKs are now loaded only when their respective branch fires. A user on Claude Code only doesn't pay the parse cost for the OpenAI + Gemini SDKs they don't use.

### Fixed

- **Rate-limit messages preserve your typed prompt** ([#34](https://github.com/polleoai/gryphon/issues/34)): when a send fails with a rate-limit, your original text is restored to the input box for one-keystroke retry. No more re-typing.
- **Aborted prompts stay reachable via up-arrow** ([#36](https://github.com/polleoai/gryphon/issues/36)): a prompt whose response timed out, errored, or was stopped no longer vanishes from up-arrow recall on next reload. Aborted prompts are exactly the ones you want to retry.
- **Context window measurement no longer over-counts on tool-heavy turns** ([#31](https://github.com/polleoai/gryphon/issues/31)): SDK providers used to sum input tokens across all tool-use iterations of a single turn. Each iteration's count already includes the full history at that point, so summing produced 3-5× over-counts on agentic turns and triggered auto-compact long before the real window was full. Fixed: context measurement uses the last iteration's input count (the true window occupancy); cost still uses the cumulative sum (every API call bills for its own input re-send).
- **Deny notices keep the model's prior text in view** ([#32](https://github.com/polleoai/gryphon/issues/32)): when the model emitted a summary, called a denied tool, then quoted the deny copy, the bubble used to show only the deny text — wiping the summary you'd just read. Both are now preserved in the bubble.
- **Repeated protected-command attempts always show the modal** ([#33](https://github.com/polleoai/gryphon/issues/33)): a third attempt at the same blocked command (after two prior denies) used to skip the approve / deny modal and show the deny notice directly. Fixed: the modal fires every time, regardless of how many times the same command has been tried.
- **Internal context block no longer leaks into your bubble** ([#35](https://github.com/polleoai/gryphon/issues/35)): chat-history sometimes rendered the internal "active file" context wrapper inside user bubbles after restart. Added defenses at every read, write, and render path so the wrapper never appears in the user's view, regardless of when the chat was created. Existing chat-history files are migrated automatically on first load.

### Compatibility

- **Test count**: 950 (v1.3.0) → 1016 (this release).
- **Build size**: 1217.5 KB → 1225.6 KB (slight growth from new behaviors and defensive paths).
- **No breaking changes**: existing settings, chat-history, and provider configs carry forward without action.

## [1.3.0] — 2026-05-04

### Added

- **HookDispatcher architecture**: single shared dispatcher (`src/providers/shared/hook-dispatcher.js`) wires Gryphon's PreToolUse / BeforeTool gate into every CLI provider through a small per-provider adapter (`hook-adapters/{claude-code,codex-cli,gemini-cli}.js`). One IPC server, one classify path, one modal, one session-cache, three adapters. See `docs/adr/0005-hook-dispatcher.md` for the architecture, adapter contract, and how-to-add-a-new-provider guide.
- **Codex CLI provider** (real, not stub): full SDK-parity hook gating via Codex CLI v0.117+'s PreToolUse hook system. Codex's own sandbox + Gryphon's gate compose without redundancy.
- **Gemini CLI provider** (real, not stub): same pattern via Gemini CLI's BeforeTool / AfterTool events. `--approval-mode yolo` is forced when hooks are wired so the full tool palette stays available headlessly; the hook is the authoritative gate.
- **Cross-platform spawn safety**: new `src/providers/shared/win-spawn.js` replaces `shell:true` for `.cmd`/`.bat` shims with `cmd.exe /d /s /c <quoted-cmdline>` + `windowsVerbatimArguments:true`. Preserves multi-line context blocks and embedded `"` characters in the system prompt. Wired into all three CLI providers.
- **Linux landlock fallback**: Codex CLI's `workspace-write` sandbox needs landlock (Linux ≥5.13). On older kernels (e.g. Debian Bullseye 5.10) the sandbox failed to initialize and every shell call returned "local command runner failed." Gryphon now detects this and falls back to `danger-full-access` automatically with a one-time console warning. The PreToolUse hook remains the authoritative gate.
- **Stale-session recovery for Codex + Gemini CLI**: when `--resume <id>` references a session whose JSONL has been wiped, Gryphon catches the error, drops the stored session id, and re-spawns fresh on the same Promise.
- **Tainted-session reset**: protected denies break the session-resume chain across all six providers (CLI + SDK) so subsequent retries always re-trigger the gate instead of model echoing the prior deny verbatim.
- **Universal canonical deny copy**: single source of truth in `src/providers/shared/deny-copy.js` produces the same descriptive deny text across every provider. Operation description adapts: `deletion of <path>` for `rm`/`del`/`erase`/`unlink`/`shred`/`rmdir` (with optional `sudo`), `write to <path>` / `edit of <path>` for file mutations, `execution of <command>` for other shell.
- **Chat-view rendering normalizers** (universal across all six providers): `_collapseSummaryDrafts`, `_separateCanonicalBlocks`, `_dedupeConsecutiveParagraphs`, `_buildPostDenyClarifierBlock`, `_buildCompoundReminderBlock`. Counters small-model tendencies to skip the safe sub-task on compound prompts, rationalize repeat prompts as "system noise," or emit duplicate paragraphs.

### Changed

- **Permission-gate cache policy**: protected operations no longer cache in either direction. Every retry shows the modal so the user is the explicit decision-maker each time.
- **Tool-status normalization**: SDK snake_case tool names (`read_file`, `run_shell_command`, etc.) now map through the same alias table the classifier uses, so the toolbar status renders friendly natural-language labels regardless of which provider emitted them.
- **UI polish**: bubble prefix changed from Unicode `❯` to ASCII `>` for universal Linux font compatibility. Removed `border-bottom` on assistant bubbles and hidden `<hr>` inside assistant bubbles (Claude `---` separators were rendering as visible solid lines).

### Fixed

- **Windows spawn argv corruption**: embedded `"` characters in Gryphon's system prompt prematurely closed cmd.exe's wrapper quote, causing ENOENT on every Codex / Gemini / Claude Code spawn. Fixed by routing through `wrapForCmdShim`.
- **Gemini CLI rate-limit dump**: 429 responses arrived as raw JSON dumps in the chat bubble. Now normalized via `_formatRateLimitMessage` into a friendly form that distinguishes per-day cap exhaustion from per-minute throttling.
- **Up-arrow recall leak**: `_stripContextBlock` was single-pass; with multiple reminder blocks firing, the second + third blocks leaked into the user-visible bubble. Now iterates until stable.
- **Trailing `Command:` echo scrubber**: regex updated to fence-aware multi-line so heredocs / `python -c` blocks don't leak into chat.
- **Hook-adapter partial-write rollback**: `_createCodexHomeOverlay` and `_writeSettingsFile` paths now roll back the first artifact when the second write fails, preventing tmpdir leaks.

### Compatibility

- **Cross-platform full pass**: macOS + Windows + Linux all six providers (Claude Code CLI, Codex CLI, Gemini CLI, Anthropic API, OpenAI API, Google API) verified end-to-end. Linux requires the landlock fallback for kernels <5.13.
- **Test count**: 562 (pre-v1.3) → 950 (this release).
- **Build size**: 1217.5 kb (slight growth from new providers + normalizers).

## [1.2.0] — 2026-05-02

### Added

- **OpenAI provider** ([#17](https://github.com/polleoai/gryphon/issues/17)): native SDK adapter using `openai@6.35`. Supports the GPT-5 family (gpt-5, gpt-5-mini, gpt-5.4, gpt-5.4-mini, gpt-5.5), GPT-4 family (gpt-4o, gpt-4.1), and o-series reasoning models (o3, o3-mini, o4-mini). Settings → Provider now offers "OpenAI API" alongside Anthropic and Claude Code. Tool dispatch routes through the same `executeTool` registry as Anthropic mode, so attack-detector + permission-gate guardrails fire identically across providers.
- **Google Gemini provider** ([#18](https://github.com/polleoai/gryphon/issues/18)): native SDK adapter using `@google/genai@1.51`. Supports Gemini 2.5 Pro / 2.5 Flash / 2.5 Flash-Lite (current GA tier) plus 3.x preview models. Same security parity contract as OpenAI mode. Settings → Provider offers "Google Gemini API".
- **Test key buttons** for OpenAI and Google API keys in Settings — same one-click validation flow that Anthropic already had.
- **Per-provider model dropdowns:** the chat panel toolbar's model picker and Settings → Default model both adapt to the active provider's native model list.
- **Cross-vendor aliases:** the Anthropic-style names `haiku` / `sonnet` / `opus` map to sensible counterparts on OpenAI (gpt-5-mini / gpt-5.4-mini / gpt-5.4) and Gemini (gemini-2.5-flash-lite / gemini-2.5-flash / gemini-2.5-pro).

### Fixed

- [#21](https://github.com/polleoai/gryphon/issues/21) / [#22](https://github.com/polleoai/gryphon/issues/22): the model toolbar and Settings → Defaults section showed Anthropic model labels even when Provider was non-Claude. Now provider-aware.
- [#23](https://github.com/polleoai/gryphon/issues/23): failed-send chat history was lost across plugin disable+enable when the provider was misconfigured. Two-part fix on save sessionId + welcome-panel suppression.
- [#25](https://github.com/polleoai/gryphon/issues/25): cross-provider Provider switch left a stale model id, causing the toolbar / Settings dropdown to disagree with the runtime API call. Fix: `getActiveProviderKind` helper + `_resetModelForProvider` proactive reset.
- [#27](https://github.com/polleoai/gryphon/issues/27): cross-vendor model id leak — a stale `settings.model` from a prior provider could reach the new provider's API and 400. Fix: `coerceToVendorModel(alias)` in each provider's pricing.js.
- [#24](https://github.com/polleoai/gryphon/issues/24): **silent data loss bug.** `filterMessagesForSave`'s SDK-detection check `startsWith("sdk-")` only matched the legacy anthropic-api format. OpenAI's `openai-sdk-` and Gemini's `gemini-sdk-` failed the check, classified as CLI sessions, and got their messages dropped on save. Replaced with a regex recognizing all three SDK prefixes. Reclassified from P3 latent to P0 after a user-reported wild bug confirmed real conversation turns going missing.

### Changed

- Provider dropdown labels now name only the provider (no model names) — model selection lives in its own dropdown.
- Default model in OpenAI mode: gpt-5.4-mini. In Gemini mode: gemini-2.5-flash.
- Bundle size: 374.9 KB → 1166.1 KB. The +791 KB delta is the combined weight of `openai` and `@google/genai`. Lazy-require deferral is queued for v1.3 ([#26](https://github.com/polleoai/gryphon/issues/26)).

### Test coverage

- Test count: 562 → 746 (+184).
- New test files: 6 for OpenAI (translator, pricing, streaming, tool-loop, attack-detector, mock-client stub), 6 for Gemini (same shape), plus filter regression tests covering the #24 wild bug.

## [1.1.4] — 2026-04-29

### Fixed

- [#14](https://github.com/polleoai/gryphon/issues/14): final fix for the multi-line ArrowUp/Down behavior introduced in v1.1.2 (#10). The mirror-element / scrollHeight heuristics tried in v1.1.2 had edge cases that flipped between two failure modes (single-line recall couldn't walk forward in history, OR multi-line per-row navigation broke). Replaced the entire scheme with a **post-frame `selectionStart` check**: don't preventDefault on ArrowUp/Down, let the browser try to move the caret, then in the next animation frame check whether `selectionStart` actually changed. Moved → native row navigation worked. Didn't move → boundary row → walk history. The browser is the only authoritative source for "where is the caret on a wrapped textarea?" — its behavior IS the answer. No mirror, no geometry math, no theme/font/cap-state dependencies. ~15 lines of logic instead of ~80. History walk fires ~16ms later than synchronously — imperceptible.

## [1.1.3] — 2026-04-29

### Changed

- [#11](https://github.com/polleoai/gryphon/issues/11): `/context` is now a structured system bubble with full information density: used + remaining tokens (both K-counts and percentages), headroom to the 80% warning threshold, headroom to the 95% auto-compact threshold (SDK) or CC's auto-compact line, message counts, and a phase-appropriate options list. Previous one-line status flash is replaced.
- Context-meter button tooltip now shows **both** framings — `Context: 32K used · 168K remaining (16% of 200K)` — so users see used and remaining at a glance without typing /context. The displayed % stays "used" (rising) for consistency with the meter color thresholds and the v1.1.0 design.

## [1.1.2] — 2026-04-29

### Fixed

- [#10](https://github.com/polleoai/gryphon/issues/10): chat-input ArrowUp/ArrowDown now respects soft-wrapped and pasted multi-line content. Initial implementation used mirror-element geometry; final architecture (post-frame `selectionStart` check) lands in v1.1.4.

## [1.1.1] — 2026-04-29

Slash-command parity pass ([#9](https://github.com/polleoai/gryphon/issues/9)) plus three queue-recovery bugs found in v1.1.0 testing.

### Added — slash commands

- **`/btw <text>`** — side-note context injection. Wraps the message with a "no expansion needed; reply in one sentence" preamble so the model logs the note as future context without burning tokens on a long reply. User bubble renders dimmed + italic with a "· btw" tag.
- **`/version`** — quick one-line system info: plugin version, provider, model, OS, Obsidian version.
- **`/status`** — unified session-status panel: provider, model, effort, permissions, context usage, message count, cumulative cost, auto-compact state.
- **`/doctor`** — diagnostics dump for bug reports: versions, provider availability, hook scripts present, IPC status, network reachability test.
- **`/recap`** — generate a conversation summary as a regular bubble without committing the compaction (no archive, no session reset).
- **`/init`** — scaffold `Gryphon/MANUAL.md` template if missing; opens for editing. Won't overwrite an existing file.
- **`/feedback [text]`** — modal with three options: GitHub issue (with diagnostic context prefilled), mailto contact@polleo.ai, or open issues page. Never auto-sends. Conversation content is never included unless the user pastes it.
- **`/permissions`** — added to autocomplete (was already wired as alias of `/perm`).

### Fixed — queue recovery

- [#6](https://github.com/polleoai/gryphon/issues/6): queued prompts are no longer silently lost on stream timeout / error / stop. Texts survive in up-arrow recall, and the oldest queued text is restored to the input box for one-keystroke retry.
- [#7](https://github.com/polleoai/gryphon/issues/7): `sendMessage` catch branch no longer auto-fires the next queued prompt after a visible error. The user gets a chance to react before queued sends dispatch.
- [#8](https://github.com/polleoai/gryphon/issues/8): `lastSessionId` is no longer wiped on generic abort (timeout, network error). The next message resumes the same server-side session, preserving conversation context. Only the dedicated `onSessionExpired` callback (CC's "No conversation found" stderr) wipes.

## [1.1.0] — 2026-04-28

Chat-input UX fixes (issues #2, #3, #4) and SDK auto-compact (issue #5).

### Added

- **SDK auto-compact at 95%** ([#5](https://github.com/polleoai/gryphon/issues/5)). When the conversation reaches 95% of the model's context window in Anthropic API mode, Gryphon now automatically summarizes the conversation and resets to a fresh session seeded with the summary — mirroring Claude Code's own auto-compaction in CLI mode. New `Auto-compact at 95% (SDK mode)` toggle in Settings (default on).
- **Status-line warning at 80%**. A one-shot proactive notice fires when context utilization crosses 80% (with hysteresis at 75% so it re-arms after a compact). Wording is provider-aware: SDK names Gryphon's auto-compact, CC names Claude Code's. Replaces the previous 70% one-shot.
- **Lag-failsafe**: if the SDK still returns `prompt is too long` despite our threshold check (e.g., a single tool-loop iteration ballooned history mid-turn), Gryphon now auto-compacts and retries the user's original message transparently.
- **Emergency trim**: if the auto-compact's own summary turn overflows, Gryphon drops the oldest pairs from the SDK provider's history and retries the summary once.
- **Persistent thinking blocks** ([#4](https://github.com/polleoai/gryphon/issues/4)). Extended-reasoning ("thinking") output from both providers is now captured, persisted in `chat-history.json`, and rendered as a collapsed `<details>` toggle (💭 Thinking) above each assistant response. Survives reload + Obsidian restart for both Anthropic API and Claude Code modes.
- **Type-while-streaming + queue** ([#3](https://github.com/polleoai/gryphon/issues/3)). The chat input is no longer disabled while a turn streams. Sends made during streaming render an immediate dimmed "queued" bubble and dispatch one at a time after the current turn finalizes. Stop / `_cleanupStreamingState` clears the queue.

### Fixed

- **Chat-input caret-into-view** ([#2](https://github.com/polleoai/gryphon/issues/2)). Past the 150px cap the textarea is internally scrollable; the caret now follows arrow-key / Home / End / Page navigation instead of disappearing below the visible region. Implementation uses a hidden mirror-element to measure the caret's pixel y-offset, accounting for soft-wrapped lines.

### Changed

- Context-meter button color thresholds shift to match the new policy: **warn ≥ 80%, danger ≥ 95%**. Previous thresholds (warn ≥ 50%, danger ≥ 80%) were calibrated to a manual-only compact flow.
- Manual `/compact` flow is unchanged — the auto path reuses the same machinery and skips the user-confirmation step.

## [1.0.0] — 2026-04-25

Renamed to Gryphon. Functionally identical to Hermes v1.0.0; this release is the canonical v1.0.0 going forward, with a one-step migration path for the small number of users who installed Hermes v1.0.0 in the brief window before the rename.

- All `Hermes` references in the plugin replaced with `Gryphon`: plugin id, display name, vault folder, viewType, CSS classes, log prefixes, internal constants
- Vault folder migration: existing `Hermes/` folder is auto-renamed to `Gryphon/` on first launch, preserving skills, exports, and MANUAL.md
- Settings migration: hand-copy `.obsidian/plugins/hermes/data.json` → `.obsidian/plugins/gryphon/data.json` (settings are unencrypted JSON)
- All other behavior unchanged from Hermes v1.0.0 — same security model, same providers, same hook surface, same protected patterns

