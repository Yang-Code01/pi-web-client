# pi-web-client

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[简体中文](README.md) · **English** · [日本語](README.ja.md)

> One window is your whole working surface with the agent.

The same pi session: at your desk you use the terminal, away from it you use a browser. Everything around that — approving a `git push`, a real terminal, a look at the artifacts, one config line, installing an extension, logging in, upgrading pi itself, sending a screenshot to a colleague on the LAN, jotting down a bug you just thought of, reviewing a PR — is in that same window too.

This is not ten features shoved into one page. It collects the working surfaces around **the thing you are doing** into one place. Fewer windows means less state carried in your head; context stops being ferried between apps and stays where it was.

## Why one window

- **The session is the subject.** The left rail lists **every** pi session on disk, the middle is the streaming conversation, the right rail is "what needs you". You switch the subject, not the window — and everything else stays put.
- **Anything you can do in the terminal has an entry here.** Approvals, a real shell, file browsing with in-place editing, plugins and MCP on/off, pi login, pi upgrades, changelogs — each has its place, none is a separate program.
- **Another device, another person, another situation: same window.** The phone gets the same components; a colleague's window on the LAN can join in; the UI ships in Chinese, English and Japanese with instant switching.
- **One window is not a sandbox.** A single writer per session, read-only from the internet, dangerous commands stopped one by one — the saved windows are not paid for by hiding the cost (see [Boundaries](#boundaries-and-security)).

## What it looks like

| | |
| --- | --- |
| ![Desktop](docs/shots/desktop.png) | ![Terminal](docs/shots/terminal.png) |
| **Desktop**: workspaces and sessions on the left, the streaming chat in the middle (one tick per turn on its right edge), "what needs you" on the right | **Terminal**: a real PowerShell / Git Bash / `$SHELL` from the bridge — several windows, draggable, resizable |
| ![Code review](docs/shots/review.png) | ![Learning](docs/shots/learning.png) |
| **Code review**: review a PR in the right rail, work each finding, or hand it to the agent until two models both sign off | **Learning**: one question opens a study desk; each line of follow-ups gets its own session and the whole thing can become a map |
| ![LAN chat](docs/shots/peer.png) | ![Weather](docs/shots/weather.png) |
| **LAN chat** (`内网通`): colleagues on the same subnet in the same window — groups, mentions, files, reactions and `🤖 sent by agent` | **Weather**: the temperature button at the bottom of the rail opens a panel drawn after macOS Weather |

The phone uses the same components, with three tabs at the bottom (sessions / chat / needs you); approvals and model questions are laid out above the composer — see [chat and approvals](docs/features/chat-and-approval.md).

The screenshots are not taken by hand: `node probes/readme-shots.mjs` spins up a throwaway bridge and a fixture session under `.scratch/`. Sessions, LAN chat and the study desk are fake data written into an isolated state directory (never `~/.pi/agent`, never `~/.pi-peer`); the review shot comes from `node probes/review-cards.mjs` and the weather shot from `node probes/weather.mjs`.

## Run it

```bash
npm install   # postinstall runs scripts/bootstrap.mjs: pi, the extensions, the three sub-packages
npm start     # tsc for the bridge + bundles for peer and web/dist, then starts the bridge (~2 s)
```

- **Node ≥ 22.19** (`.nvmrc` pins 24); **pi ≥ 1.11.0** is not an npm dependency of this repo — `npm install` installs it if missing and leaves a 1.11.0+ alone.
- **Ship `bridge/ext/` along with `dist/`**: the approval gate lives in `approval-gate.ts` (the three LAN agent tools are registered there too). Copying only `dist/` silently loses every approval interception.
- The first start prints a passphrase once (also stored in the state directory as `passphrase.txt`). On the same WiFi, open `http://<your LAN IP>:7864` and type it in; to listen on `0.0.0.0` use `PI_WEB_HOST=0.0.0.0 npm start`.
- If a bridge already owns the port, `npm start` identifies the owner first: for this project's bridge it asks whether to replace it, for anything else it only prints pid and command line and never touches it.

`npm run test:all`, `npm run typecheck`, `npm run lint` and every individual case live in [docs/TESTING.md](docs/TESTING.md).

### What this project needs

Several features are not in this repository but are pi extensions (`pi install` puts them in `~/.pi/agent`; cloning the code does not get them). Missing ones usually show up as **a tool that silently is not there**, so `npm install` fills them in:

| Package | Floor | What breaks without it |
| --- | --- | --- |
| `pi-subagents` | 0.90.0 | Settings → subagents, background cards, the subagent tools |
| `@juicesharp/rpiv-ask-user-question` | 2.16.0 | questionnaires in the web UI cannot be answered |
| `@juicesharp/rpiv-todo` | 2.16.0 | the execution panel has no plan |
| `pi-web-access` | latest | `web_search` / `fetch_content` / `source_check` are gone |

Upgrade-only: anything below the floor is raised, anything newer is left alone. `scripts/bootstrap.mjs` does three things (find pi → top up extensions from `pi list` → install the three sub-packages) and writes the result to `bootstrap.json` in the state directory, which "what this project needs" in Settings → Extensions reads back. `PI_WEB_NO_AUTOINSTALL=1 npm install` keeps your global directories untouched; `node scripts/bootstrap.mjs --check` only checks.

## Feature map

Each area has its own page: where the entry is, how it works, what it costs. The README keeps one line each. (The feature pages are in Chinese for now; the UI itself ships in three languages.)

### Working surface

- **[Sessions and workspaces](docs/features/sessions-and-workspaces.md)** — every pi session on disk as a tree per workspace, with drag ordering, stars, archiving, renaming, filtering; opening one means **taking over** it, and the writer is always exclusive.
- **[Chat and approvals](docs/features/chat-and-approval.md)** — streaming text, collapsible thinking, tool cards, `!cmd`, queuing and steering; dangerous commands become a drawer with four permission modes per session; the "needs you / execution" rail lives here too.
- **[Terminal](docs/features/terminal.md)** — real shells inside the bridge, several windows, draggable and resizable, minimising keeps them running; separate sections for humans and for the agent. **Disabled over the public tunnel.**
- **[Files and preview](docs/features/files-and-preview.md)** — browse from drive roots, edit text in place; md / html / images / highlighted code; `.xlsx` opens as an editable sheet. **A lot of this machine is readable and writable — do not hand out the passphrase.**
- **[Presentations](docs/features/slides.md)** —— `.pptx` opens in a drawn-canvas workbench: thumbnail / outline sidebar, 8 ribbon tabs, fullscreen show (transitions / animations / ink / context menu), page and section edits written back (undo/redo, `.bak`, reuse slides), plus a PDF paper-reference view; legacy `.ppt` is read-only.
- **[Artifacts](docs/features/artifacts.md)** — files this session wrote or changed, derived from tool calls; one click opens the preview.
- **[Code review](docs/features/code-review.md)** — review a PR / branch / commit / working tree from the right rail; two models review the same diff until both sign off. **No gate**: anyone with the tunnel URL can start a review, read your source and spend your quota.
- **[Workflow](docs/features/workflow.md)** — the fifth rail tab, answering only "which step are we on, what is next", with four built-in flows and branches. Progress lives in the browser.
- **[Skills and plugins](docs/features/skills-and-plugins.md)** — skill store, plugin market, MCP market and what you already have; install / disable / remove in one place. Read-only over the public tunnel.
- **[Settings and pi](docs/features/settings-and-pi.md)** — settings, project trust, login, extensions, upgrading pi, appearance and the three-language UI.
- **[Machine management](docs/features/sysmanage.md)** — overview, network and DNS, ports and services, timesheet, and launching RMS. LAN and loopback only.
- **[Hot deploy](docs/features/hotdeploy.md)** — swap this bridge for a build of some branch; progress and failure reasons are on the panel. Pressing it tells you how many live sessions it will cut.
- **[Mail](docs/features/mail.md)** — multiple accounts, paging by message time. The AI `mail_*` tools are not mounted by default; mention mail and they appear.
- **[Notes](docs/features/notes.md)** — the ladybird in the top bar: bugs / changes / ideas / chores, with archive and trash as two independent axes; export as Markdown or hand to the agent.

### Life surface

- **[Learning](docs/features/learning.md)** — a toggleable sub-app: one dedicated pi session per line of follow-ups, and the lines become a map. Reads and writes are loopback-only.
- **[Weather](docs/features/weather.md)** — the temperature button at the bottom of an empty rail; when browser geolocation fails, the bridge roughly locates you by egress IP.

### LAN

- **[LAN chat (`内网通`)](docs/features/peer.md)** — people on your subnet in the same window: discovery, contacts, 1:1 and groups, file transfer, mentions and reactions, talking to yourself, and a card table. **Plain HTTP, no signatures** — a channel for people you know.

## Boundaries and security

- **One writer per session.** pi itself has no session file lock, and two processes writing the same `.jsonl` split it into two invisible sibling branches; the bridge refuses instead of overwriting.
- **Connections from the public tunnel are read-only by default**: sending and approving need the passphrase again (step-up). It listens on `127.0.0.1` only, and login is a randomly generated passphrase (scrypt hash + HMAC cookie + per-IP rate limit).
- **LAN chat is plain HTTP**: anyone who can sniff the subnet sees nicknames, text and file contents; identity is a per-machine `nodeId` without signatures.
- **Most of the machine is readable and writable** except binaries and very large files, so do not give the passphrase to people you do not trust. This is not something to put on the public internet multi-tenant.

## Not built yet / out of reach

Not built: real-world testing over the public tunnel, on-device verification of WeChat / Web Push, autostart and tray, diff cards, mobile gestures.

Out of reach: custom TUI components from extensions; taking over a pi process **already running** in the terminal (the web takes over a session file on disk, one writer at a time).

Known LAN limits (no end-to-end encryption, no signatures, the phone cannot be the sender, recall and edit only take effect locally or between clients that speak the same protocol) are on the [LAN chat](docs/features/peer.md) page.

## Environment variables

| Variable | What it does | Default |
| --- | --- | --- |
| `PI_WEB_PORT` | listening port | `7864` |
| `PI_WEB_HOST` | listening address; `0.0.0.0` for the LAN | `127.0.0.1` |
| `PI_WEB_STATE` | state directory (passphrase, locks, notes, review history) | `%LOCALAPPDATA%\pi-web-client` |
| `PI_WEB_OPEN` | open the page in the default browser after start | on for manual starts |
| `PI_WEB_TUNNEL` | start a trycloudflare tunnel on boot | off |
| `PI_BIN` | path to pi's `cli.js` | discovered |
| `PI_PEER` | `0` turns LAN chat off | on |

All of them (including `PI_PEER_*` and the debugging seams) are in [docs/ENV.md](docs/ENV.md).

## How this relates to other people's work

- **Not an official client.** This is a third-party web front end for [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) (MIT); the repository has no affiliation with upstream.
- **Trademarks belong to their owners.** pi, Jira, GitHub, Microsoft, Copilot, WeChat and WPS appear only to describe what connects here; no logos or artwork are used and no endorsement is implied.
- **The sheet mirrors Excel's file format and common naming**, with no WPS or Microsoft assets (see [docs/SHEET-WPS.md](docs/SHEET-WPS.md)).
- **The Mac look is CSS we wrote**; the LAN chat is called `内网通` and has nothing to do with the commercial product of a similar name (D363).

## License

[Apache-2.0](LICENSE) © 2026 Yang-Code01

Third-party notices are generated from the lock files into [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md); Settings → About → "Open source licenses" shows the same list.
