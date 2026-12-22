# Backlog

The single source of truth for where this project stands. Read it at the start of every
session and update it before you finish (see "Start here: BACKLOG.md" in AGENTS.md).

Last updated: 2026-12-22

## Project goal

Tango (formerly MyCode) is a UI for coding agents (for example `kiro-cli`). It runs in the browser and as a
desktop app (Electron), sharing one React + shadcn/ui frontend. A local Node backend does the
things a browser cannot: starting agent processes, file access, streaming output.

## In progress

None.

## Next up

Ordered by priority. Pick from the top unless the user says otherwise.

1. **Speech to text** in the prompt box (user, 2026-12-20). Not decided: the browser's speech
   recognition, the system's (macOS dictation), or a local model.
2. **Debugging API and skill** (user, 2026-12-20): an API in Tango for debugging code (for example
   starting a program under a debugger, setting breakpoints, stepping, reading variables), and a skill
   that tells agents how to use it. Not decided: which debug protocol (DAP is the usual one), which
   languages first, and whether the API is an HTTP route of the server, an MCP server, or both.

## Done

- 2026-12-22: Tabs replaced by a viewer and a terminal drawer (user; PR #150; Decisions: "No tabs"). `lib/tabs.ts`, `tab-bar.tsx` and `right-bar.tsx` are gone. What a session shows is in `lib/views.ts` (one viewer, its terminals, kept per session). The viewer (diff, file or subagent) takes the chat's place, or sits beside it ("Side by side", remembered in `tango.viewerBeside`; needs 560 px, else it covers the chat); its top row is `viewer-header.tsx`. Terminals: `terminal-drawer.tsx` under the chat. No title bar of its own: every column starts with a 40 px row (`HeaderRow` in `title-bar.tsx`), the logo and the toggles lie over it. Previous / next tab keys are gone; Cmd/Ctrl+W ("Close view") closes the terminal you are in, else the viewer; Esc closes the viewer. The counts sit beside the side panel icons. Fetch, pull and push are gone from the Git view. The resize lines show no bar on hover, only on keyboard focus (user). Checked in web mode with a scripted run against the fake agent (`HOME` set to a throwaway folder, so `~/.tango` stays untouched): diff in place and side by side, draft and scroll position kept, another file replaces the first, resizing, terminals (hide, show, two at once, shell kept), Esc and Cmd+W, a file, a subagent, rename, the amber dot when the agent waits, a 1000 px window; dark, light, both Rounded themes and Deep Space; no console errors. Electron on macOS: layout, resizing, Esc. Typecheck, lint and web build pass. Server tests (server unchanged): the Kiro fork test failed in all 4 runs, "a transcript with fewer user messages" in 2 of 4. Not checked: dragging the window by the top row, Electron on Windows and Linux (the window buttons' colours), a real agent. The user saw the amber dot work in the app. Starting the desktop app from an agent inside Tango needs `ELECTRON_RUN_AS_NODE` unset.
- 2026-12-22: New logo "Embrace", black and white themes (user; PR #149). Logo: two interlocked t's in vermilion and ink with a white app icon, in `web/src/components/logo.tsx`, the favicons, web and desktop icons and the README header; `scripts/brand-icons.mjs` builds all icons from `brand/kit-embrace/`; tokens `--tg-brand-vermilion`, `--tg-brand-ink`, `--tg-brand-tile`. `tango-spinner.tsx` is gone, "Thinking…" and "Opening…" use the plain `Spinner`. Light and Dark (and Rounded) have new colours in `web/src/index.css`; what the other themes must not inherit sits in the `:not(.themed, .darcula)` blocks there. New tokens `--tg-done` (blue in Light and Dark) and `--tg-focus` (the prompt box border, grey in Dark). System is Rounded Light and Rounded Dark. The desktop app passes its theme to `nativeTheme.themeSource` (`set-appearance`), because macOS in light mode drew a bright line along the top of a dark window. Checked: build, lint, typecheck, the other 18 themes' existing tokens unchanged (compared in Chromium), start screen and side panel in the browser, start screen in Electron, a first launch without a stored theme. Not checked: the window edge and the dock icon by eye, an open conversation with the final Dark colours, Windows and Linux. Starting Electron from a shell inside Tango needs `unset ELECTRON_RUN_AS_NODE`.

- 2026-12-22: The prompt box floats over the end of the conversation (user; PR #146). The text scrolls on under it. The box, the notification question, the plan button and queued messages are `bg-background/80` with `backdrop-blur-sm`. Its height goes to `--prompt-h` on the conversation (a ResizeObserver, no state), which reserves room at the end (the sticky "Go to bottom" keeps `bottom-3`: the scroll padding already lifts it above the box). The box's right padding grows by the conversation's scrollbar width (`--scrollbar-w`), so both columns line up when scrollbars take space. Over a conversation the box is 12 px wider than the chat column on each side (also when the window is narrower than the column). The new session screen keeps the old layout. Checked: typecheck, lint, screenshots of an opened session in light and dark mode, the column edges measured with an 11 px stand-in scrollbar at 1280 and 900 px. Not checked: a real scrollbar, the gradient themes, Electron.

- 2026-12-22: Kiro subagents show as subagents (user; PR #147). Kiro CLI 3.10.1 sends no ACP subagents (no `subagent_update`, no child session, recorded with `.agent/kiro-subagent-trace.mjs`, local and git-ignored): a subagent is a tool call "Sub-agent: <agent>" with `_meta.kiro.kind` "agent-subtask" and `agentSubtaskId`; its own tool calls, permission requests and text come on the parent session tagged with that id; its answer is the call's `rawOutput`. `acp-session.ts` (`kiroSubtaskOf`, `applyKiroSubtask`) turns that call into a SubagentInfo (title = the call's `explanation`, description = agent name, task = `prompt`, state from the call's status, result = `rawOutput`) and tags the tagged updates and permission requests with the subagent; the call itself is no longer a tool row. Before, its work and text mixed into the main reply. Fake agent `kiro-subagent` and a test. Checked in the browser with real Kiro (isolated server): two parallel subagents got two cards, one asked for approval in its card, both ended Done with Result, the side panel shows each one's task and work, and the cards come back when the session is opened again. Server tests: all pass except the known Kiro fork test (and the terminal test once under load, passes alone).

- 2026-12-21: Worktrees per session, opt-in (user; PR #145). A "New worktree" toggle next to the project pill on the new session screen (`new-session.tsx`, message `set_worktree`, answered `worktree_mode`; per connection, off after a reload; only a flag, user's choice later the same day). The first prompt of a new session with it on makes the worktrees, starts the agent session again in them with the same settings (`restoreSelection`; the empty one is deleted from the agent) and then sends the prompt; a project without a repo refuses the prompt with an error and turns the toggle off. The worktrees (`server/src/worktrees.ts`): one per repo among the project root and the linked folders that are a repo's top folder, in `<projects folder>/_worktrees/<project>/<id>/<repo>`, branch `tango/<id>` from each repo's HEAD; the agent's cwd and `additionalDirectories` are the worktree paths, the stored session's `cwd` stays the project folder and it keeps `worktree` (id, branch, dir, repo/path/base per repo). The first prompt carries `worktreeNote` (work there, dependencies and ignored files are missing). The Git panel and branch picker show the worktree repos (`scanWorkspace`, `repoDir`). Kept on connector switch, folder restart and fork (shared). A slot that closes removes worktrees no stored session or open slot uses (e.g. a new session whose agent failed to start); deleting a session does the same. Archiving one removes its worktrees at once when nothing would be lost (user, later the same day; there is no Remove button): no uncommitted or untracked changes, and every commit also on another local or remote branch (pushed or merged); its branch goes only if `git branch -d` takes it. A session still on screen loses them when it closes (`removeOnClose`, the UI opens another one); one that replies keeps them (its turn's end takes it out of Archived). The record stays in `sessions.json`: opening the session again makes the worktrees again (`restoreWorktrees`: from the kept branch, or a new branch of that name from the repo's HEAD if it was merged and deleted). What keeps them shows as a toast ("Kept the worktrees of tango/<id>: ...", message `worktree_check`). A blank project cannot be named `_worktrees`. Startup cleanup (user, same day): `removeOrphanWorktrees` runs once the server listens (`cleanWorktrees`, on in `server/src/main.ts` and the desktop app, off in tests) and removes the worktrees in `_worktrees` that no stored session uses, unless the server that made them still runs (its pid in `<id>/.tango-owner`); only folders git reports as a worktree's top, never by force, branch `-d` only; checked in `.agent/worktree-test.mjs` (orphan of 2 repos removed with its branch; used, dirty and live-owner ones kept). Also: the toggle does not sink 1px when pressed (the shared Button press effect). Checked: `.agent/worktree-test.mjs` (two repos with one name, plain folder skipped, ignored files do not block, dirty and unmerged reported, merged removable, dirty refused, no repo); in the browser: toggle on/off in tango (worktree made, status bar shows `tango/<id>`, removed with its branch), on in access (two linked repos got worktrees), project change and page close removed them; typecheck, lint, server tests 239/241 (the two known failures). Not checked: reopening a worktree session, a connector switch and a fork of one, the Electron app. Checked later with a real prompt (Claude Code, dev server): the toggle is instant, the first reply came 2.7 s after sending and named `~/TangoProjects/_worktrees/tango/<id>/tango` as its folder, the sidebar row and status bar showed `tango/<id>`; archiving showed "Remove the worktrees of tango/<id>?", Remove removed the worktree and branch (since replaced by the automatic removal: checked in the browser that archiving the open session removed its worktree and branch, and that opening it from Archived made them again; `.agent/worktree-test.mjs` 23/23 with pushed, merged and restore cases). A failed `git worktree add` now deletes the branch git made before failing (a `tango/<id>` branch with no worktree was found once, origin unknown: made at a time no server of mine ran).

## Decisions

- **No fetch, pull and push buttons in the Git view** (user, 2026-12-22): never used. The server still answers `fetch`, `pull` and `push` (tested, unused by the UI). The ↑ / ↓ counts went with them.
- **No tabs** (user, 2026-12-22): the tab bar took 40 px and the user only used tabs for a terminal or a diff. A diff opens in place of the chat, with a button for side by side (user); one viewer at a time, no split panes and no kept files (user agreed); the terminal is a drawer at the bottom; the title bar has no colour or line of its own (user). Supersedes "Tabs above the chat and the right pane" and "Tabs belong to their session" (views are still kept per session).

- **Light is white and black, Dark is near-black with white accents** (user, 2026-12-22): replaces the petrol teal accent in Light, Dark and their Rounded versions. Heaven, Abyss and Deep Space stay as they are for now (user). In Dark the chat is the darkest area (#060607) and the sidebar, title bar, status bar and side panel are #0E0E10 (user chose the subtler step over #141416). Hues are left for statuses (amber, red, green, blue) and logos. In the sessions list "Done" is blue (`--tg-done`; the other themes use their accent) and waiting stays amber (user, 2026-12-22). Where older entries say "teal" for these two themes, read "accent".
- **System, the default theme, is Rounded Light and Rounded Dark** (user, 2026-12-22): it was Tango Heaven and Tango Abyss, which stay in the list. A stored theme is not changed.
- **The logo is not a spinner** (user, 2026-12-22): every wait uses the plain `Spinner`. Replaces "Brand spinner only for agent work".
- **Logo is Embrace, vermilion, white app icon** (user, 2026-12-22): replaces the teal and amber arcs. The dock and favicon attention dot stays amber.
- **Worktrees per session** (user, 2026-12-21, after comparing with T3 Code): opt-in with a toggle at session start, made by Tango before the agent starts, not by the agent through an API and skill (the agent's folder cannot change mid-session in ACP, and an agent that forgets edits the main checkout), and not for every session (questions need none; each worktree needs its own install). In `<projects folder>/_worktrees`, so older projects whose root is a repo work too. Nothing runs after creation in v1. Removed on archive when clean and pushed or merged, made again when the session opens, never by force; no empty start commit (the base sha is stored instead).

- **Tango keeps each session's settings and the agent follows them** (user, 2026-12-21): model,
  effort and mode are saved per listed session (`sessions.json`) and per agent
  (`~/.tango/session-options.json`), shown at once, and what differs from them is sent to the agent
  after it loads the session. The agent is still asked for the lists of choices. The agent starts
  when the screen opens, not at the first prompt (a project change deletes the empty old session).
- **Colours are tokens; the accent has fixed places** (user, 2026-12-20, brand guide): every
  colour is a `--tg-*` token in `web/src/index.css`, components never hold hex values. The teal
  accent fills one button per view and shows only in the places the guide lists; working states
  (spinners) are teal. Amber is no longer reserved for "the agent waits for you" (user dropped
  that rule, 2026-12-20, with a reference): it marks waiting (pulsing dot in the logo's place, hand, amber words,
  approval borders, title and dock badge), the Outline's turn markers,
  the second commit graph lane and the favourite stars (`--tg-star`, their old amber-400). In the sidebar a session's state takes its logo's place (plain teal
  spinner; the logo spinner, in amber and teal, is only on the chat's "Thinking…" and "Opening…" lines; pulsing amber dot, teal "done" dot (no tint), waiting rows faintly amber, the open row faintly teal (hover grey), red "failed" dot); idle shows nothing there. The agent's logo is not in the rows or the chat tab (user, 2026-12-20: "Picker only"); it sits before the model name in the composer's model picker, and the rows name the agent in their tooltip. The reply preview is gone from the rows. The open
  session's metadata line is in accent text. A token that fails 4.5:1 for body text or button
  labels is changed in the token file, not in a component. Brand colours of the logo
  (`--tg-brand-*`) are separate from the accent. They are the kit's values (#F2A541, #1FA9B4), not
  the guide's #E8A852 / #4FA8B3 (user, 2026-12-20: "Kit values"), so the in-app logo matches the
  icons and kit files.

- **A Tango session keeps its id when its agent changes** (user, 2026-12-19): the UI knows a session
  by `StoredSession.tangoId` (the agent session id it was created with; older entries have none and
  use their own, `uiId()` in `session-store.ts`). The agent session behind it (`connectorId`,
  `sessionId`) changes on a switch of connector. The server translates at the boundary: every
  `sessionId` sent to or received from the UI is the Tango id (`uiIdOf`, `storedByUiId` in
  `agent-socket.ts`). The web keys tabs, the sidebar highlight and the title lookup by that id alone.
- **A project's own folder, and the linked folders' instructions per agent** (user, 2026-12-18, after tests with real Kiro V3 and Claude Code, scripts `.agent/linked-config*.mjs`, `kiro-linked-gaps.mjs`, `kiro-symlink-extra.mjs`): every project gets a folder of its own, Tango's, in `<projects folder>/_projects/<name>` (later, user; at first in the projects folder itself); a blank project gets a work folder made and linked, a project from existing links the folder; repos and folders are linked to it (extra folders), never used as its root, so Tango only writes in its own folders. Layout: `.tango/project.json`; `AGENTS.md` is the user's own notes and Tango never writes into it (many agents read that name); `.tango/linked-instructions.md` is generated, the linked folders' `AGENTS.md` and `CLAUDE.md` under headings `## AGENTS.md of <path>`; `CLAUDE.md` is generated with `@AGENTS.md` and `@.tango/linked-instructions.md`; `.claude/agents` and `.claude/commands` get symlinks to each linked folder's entries. Kiro needs nothing generated: from an extra folder it loads `AGENTS.md`, `.kiro/steering`, skills and `.kiro/agents` itself, at `session/new` and again at `session/load` (only its model's list of workspace folders is not updated: the folders note). Claude Code loads skills from extra folders but not `CLAUDE.md`/`AGENTS.md`, agents or commands. Both agents load config files symlinked into the project's `.kiro`/`.claude` (the config loader is not a file tool, so `workspace-escape` does not apply); Kiro's file tools refuse paths through a symlink in the workspace even when its target is an extra folder. Each agent reads only its own file names, so one layout works for all and switching a session's connector needs no change on disk; renaming files per connector was rejected (two sessions of different agents in one project at once, a crash midway, the folder opened outside Tango). Later agents get the merge their own way, untested: Codex by a generated `AGENTS.override.md` (your `AGENTS.md` plus the merge; Codex reads it instead of `AGENTS.md`), Gemini CLI by `context.fileName` in a generated `.gemini/settings.json`. Revisit if an agent leaves no route but `AGENTS.md`: then the merge goes into `AGENTS.md` and Kiro reads the repos' rules twice (tokens only).
- **Projects use extra folders, not symlinks** (user, 2026-12-18, after a test in `/tmp/tango-symlink-test`): Kiro's built-in `kiro-scope:workspace-escape` rule blocks any file tool on a path through a symlink that leaves the workspace, even with the tools and the workspace trusted, and no permission rule overrides it. Claude Code refuses it from the command line without `--add-dir` and asks once over ACP. Both take ACP `additionalDirectories` in `session/new` (Kiro V3 accepts it without announcing it in its capabilities): with the real folder passed, Kiro edited a file there after asking once, Claude Code without asking. So a project is a root folder plus extra folders by their real paths, kept in `~/.tango/projects.json`; nothing is added to the user's repos or folders (user's requirement). Git worktrees were tested too and work, but only for repos. A recursive `fs.watch` on a folder does not see writes behind its symlinks; one watcher per folder does.

- **Transcripts as gzip files, one per session** (user, 2026-12-18): Tango keeps its own copy of each session's history in `~/.tango/transcripts/` to show it at once when a session opens, while the agent loads in the background (not started only on send: the first message would wait instead). Plain gzip JSON per session, not SQLite: Tango reads and writes one whole transcript at a time, SQLite does not compress by default, and it would need a native module or `node:sqlite` in Electron. Tool output capped (about 20 KB per call). Measured: Kiro's `messages.jsonl` median 4 KB, largest 13 MB, 430 sessions.
- **Tabs belong to their session, terminals too** (user, 2026-12-18: "tabs dont seem to be unique to their session"): each session keeps its own tabs and layout in memory (`tabsBySession` in `App.tsx`, keyed by connector and session id; a new conversation keys on its number until it has a session). Terminals stay mounted while another session is on screen, so their shells keep running; a terminal starts in the folder of its session (`Tab.cwd`). This supersedes "terminals belong to the window" in the tabs step 1 decision. Not kept across a page reload.
- **Tango gets a file editor, built on CodeMirror 6** (user, 2026-12-20): Tango is an IDE with an agent-first approach, so files in the Files view become editable. CodeMirror 6 over Monaco: a few hundred KB against several MB, no worker setup in Vite, themed with CSS (light, dark, Rounded), and its transactions suit applying the agent's writes to an open file. Monaco's gain (TypeScript intelligence, VS Code feel) was not worth the size. Language servers come later through `@codemirror/lsp-client` with the Tango server starting them and bridging stdio to the WebSocket. A file opens editable (Markdown as source, with a Preview toggle). Autosave 500 ms after the last edit (user: like IntelliJ), also on tab change; Cmd+S saves at once; no dirty marker. An unchanged buffer takes the agent's write silently; with unsaved edits a banner offers Keep mine / Take disk (user chose "warn and let me choose").
- **The repo is called `tango`, not `tango-ide`** (user, 2026-12-17): it matches the app, package and data folder names. (Corrected 2026-12-20, user: Tango is an IDE with an agent-first approach, and it is to have an editor. The name has no bearing on that.)
- **Old data is copied, not moved, on the rename to Tango** (2026-12-17): an installed MyCode can
  run next to Tango and keeps using `~/.my-code` (moving it broke the running app once). Only
  Electron's `Local Storage` folder is copied, not the whole profile: its lock files would make
  Tango think it already runs.
- **Brand spinner only for agent work** (2026-12-17): `TangoSpinner` (16px, the kit's minimum)
  where the agent works; git, search and other waits keep the plain `Spinner`.
- **Light mode primary is violet `#7C3AED`, dark mode `#8B5CF6`** (2026-12-17): white text on
  `#8B5CF6` is about 4.2:1, under 4.5:1; the logo keeps the kit colors.

- **No Review tab** (user, 2026-12-15, after trying it): reviewing in Commit is easier, one repo
  at a time with the file list visible beside the open diff. Review (all repos in one list, Viewed
  ticks, turn tags) was removed; nothing of it moved into Commit.
- **Git panel tabs are icons** (user, 2026-12-15, after seeing them in a narrow panel): commit, clock and box icons with the count beside them and the name in a tooltip.
- **Git and files are two panels** (user, 2026-12-15): the Git panel is for repos only (Commit /
  History / Stash per repo); files outside git are in the
  Files panel, without diffs (user: for docs work, seeing the files matters, not diffs). Files in
  a repo are not listed in the Files panel (user changed their mind after trying a Diff in Git link).
- **Above the prompt** (user): the branch only for the folder's own repo; "+x −y" in green and
  red without an icon; a files icon with a count for files written outside git.
- **How files outside git are found** (user, 2026-12-16; replaces leaving out an agent's own list):
  tool calls and shell command paths; `fs.watch` on the session's folder and the folders under it
  while a reply runs (at most 500, no hidden ones or node_modules; a save by the user meanwhile is
  listed too); and, for everything else, a ```files block the agent is asked for in a note on every
  prompt (`reply-files.ts`). Listed paths are only where to look: modified during the reply =
  written, existing = read, missing = dropped. Checked with real Claude Code; not with Kiro.
  Still no folder snapshots (too slow for e.g. ~/Documents). strace was discussed and not chosen.
Record decisions here so they are not re-discussed. Include the reason.

- **Prompt notes are Markdown files in `server/prompts/`** (user, 2026-12-16): `behaviour.md` (writing rules, shell descriptions, mermaid / html blocks) and `files-note.md` go with every prompt except slash commands, `interactive-replies.md` only while Interactive replies is on.
- **Third-party credit lives in the source comment only** (2026-12-14, user): the pstack writing rules carry their credit and full MIT text in the leading comment of `server/prompts/behaviour.md`; no `THIRD_PARTY_NOTICES.md`. MIT only needs the notice with the copied text, and tsc keeps the comment in `server/dist`, so the packaged app has it too.
- **No application menu on Linux/Windows** (2026-12-12): the user found Electron's default bar ugly; macOS keeps the default menu because Cmd+C/V/Q depend on it.
- **Conversation timeline: own component, not ReUI's** (2026-12-12): the user tried ReUI's Timeline (hollow circles, roadmap dots) and preferred the hand-made thin line with small circles placed by position as more subtle. ReUI's fits a list with text (e.g. a later Outline tab).
- **Vite, not Next.js**: the desktop app loads static files; no server rendering needed.
- **Electron, not Tauri**: one language (TypeScript) for UI, backend and desktop shell.
- **shadcn/ui with Base UI**, nova preset; uses shadcn's `cn` package instead of clsx + tailwind-merge.
- **npm workspaces** (`web`, `server`, `desktop`); npm is the only package manager installed.
- **Server binds 127.0.0.1 only**; `/ws` rejects non-localhost origins.
- **Playwright CLI (not MCP)** for agents, called as `npx playwright cli`.
- **Dependencies are pinned** to exact versions for new packages.
- **ACP (Agent Client Protocol) for all agent connectors**: one client works with every ACP agent;
  agents without native ACP (Claude Code, Codex) use the official adapter packages, so connectors
  differ only in the command that is started.
- **ACP client runs in `server/`, not the browser**: local agents are child processes speaking
  JSON-RPC over stdio, which a browser cannot do. The UI talks to the server over `/ws`.
- **Use `@agentclientprotocol/sdk`**: the official TypeScript SDK. The `@zed-industries/*`
  packages are its old, deprecated names.
- **Target ACP protocol v1** (stable); v2 is a preview.
- **Server auth before any process spawning**: the token must exist before the server can run
  agents, so other local web pages or programs cannot use it to run commands.
- **Token design**: one token in `~/.my-code/token` (0600), stable across restarts so dev hot
  reload and the agent tooling keep working; delete the file to rotate. Passed to the UI as a URL
  fragment (`#token=`, never sent in HTTP requests), stored in localStorage. `/api/*` uses
  `Authorization: Bearer`; `/ws` uses `?token=` because browsers cannot set WebSocket headers.
  `/api/health` stays public for readiness checks.
- **Server tests use `node:test`** against the compiled `dist/` (no extra test dependency).
- **One WebSocket = one conversation**: the ACP session is reused across prompts and replaced
  when the connector or working directory changes (an ACP session's `cwd` is fixed at
  `session/new`). Agents start in `$INIT_CWD` (where `npm` was run) until the user picks a folder.
- **Decline all permission requests until the UI can ask**: safer than auto-allowing; the user
  sees a notice. No `fs/*` or `terminal/*` client capabilities are advertised yet.
- **Folder picker is served by the backend** (`GET /api/dirs`), not a browser/native dialog, so it
  works the same in the browser and in Electron and returns absolute paths.
- **Session starts when a connector is selected** (not on the first prompt), so agents, models and
  effort levels are known up front. `/ws` messages are handled one at a time, in order.
- **Settings come from the agent's config options** (user's choice): every `select` option, in
  the agent's order, labelled with the agent's own name, changed with `session/set_config_option`.
  **Model and effort (`thought_level`) in the prompt bar, all other options behind a cogwheel in a
  dialog** (user's choice; also Kiro's agent picker). Elsewhere (message header, cogwheel tooltip)
  non-model/effort values show as "Name: value" ("Mode: Auto"), because a bare "Auto" or "Off" was
  unclear. Non-select options (e.g. boolean, needs a client capability) are not shown. **Kiro CLI
  V2 fallback**: modes (`session/set_mode`), unstable `models` (`session/set_model`, by name) and
  Kiro's effort extension (`_kiro.dev/metadata` + `/effort`) become the options "mode" (named
  Agent), "model" and "effort". Values are checked server-side because Kiro accepts unknown ids.
- **Folder change / new session keeps the option values** where the new session offers the same
  option id and value; options without model/effort category first (an agent brings its own
  model), then model, then effort.
- **Agent switch that changes the model clears the effort levels** until Kiro reports them (it
  sends no metadata after `session/set_mode`), rather than showing the old model's levels.
- **Permission answers bypass the in-order `/ws` queue**: the prompt that asked is still running,
  so queueing the answer would deadlock. Only option ids the agent offered are passed on; anything
  else, or a closed tab, is `cancelled`. Kiro's `_meta.trustOptions` (command patterns) are not
  shown; "Always" uses Kiro's own `allow_always`.
- **Stop = ACP `session/cancel`**, handled outside the queue like permission answers; open
  permission requests are answered `cancelled`. The next prompt waits until 500 ms after a cancel
  because Kiro mis-answers a prompt sent right after a cancelled turn.
- **Prompt box stays enabled while a reply runs** (typing yes, sending no), so the Stop button is
  not dimmed by InputGroup's disabled style.
- **Thinking indicator uses shadcn's `Spinner` + `shimmer`** (no extra dependency); both stop with
  `prefers-reduced-motion`.
- **Tool calls: the server sends the whole state on every change** (`tool_call`), built by
  `summarizeToolCall` from standard ACP `content` plus Kiro's `rawOutput` (exit status, read/edit
  output); output capped at 20 000 chars. A Kiro command with a non-zero exit code is shown as
  "Exit N" (Kiro reports it as `completed`). Permission requests are shown inside their tool call.
- **Markdown with `react-markdown` + `remark-gfm`** (not Streamdown): no raw HTML is rendered and
  unsafe URLs are dropped, so agent text cannot inject markup; element styles via Tailwind classes
  in `components/markdown.tsx`, no typography plugin.
- **Scrollbars follow the theme** (`color-scheme` on `:root` / `.dark`, thin with a `--border` thumb,
  in `index.css`). Headless Playwright hides scrollbars (`--hide-scrollbars`); to check them, launch
  Chromium with `ignoreDefaultArgs: ["--hide-scrollbars"]`.
- **Session sidebar = the agent's own saved sessions** (ACP `session/list` / `session/load`, Kiro
  CLI V3 only, user's choice), from all folders grouped by folder (user's choice), one open at a
  time. Kiro's empty sessions (title "New Session") are hidden except the open one. **A folder
  change keeps the open session** (reopened there with `session/load`); since Kiro keeps the
  original folder, my-code remembers moved sessions in `~/.my-code/session-folders.json`.
- **Only tool calls of a prompt or a replay are shown**: Kiro V3 runs housekeeping tools on its
  own (`fetch_cloud_config` right after `session/new`, also saved in the history), which made a
  new conversation look started. Kiro's internal tool ids are listed in `KIRO_INTERNAL_TOOLS`
  (`acp-session.ts`) and hidden in replays too.
- **Moved sessions get a note, not a rewrite** (user's choice): Kiro keeps "The workspace root is:
  <old>" in the saved session context and offers no way to change it (`session/fork` never
  answers in 3.10.1; `/workspace` is not an ACP command). So the first prompt after a move starts
  with a `<my-code-context>` note naming the new folder; the UI hides it in replays. Rewriting
  Kiro's private files (`session.json` + `messages.jsonl`) was considered and left for later.
  The sidebar starts open from 1024 px and slides (200 ms, none with reduced motion).
- **Clickable elements get the pointer cursor** (user's preference; Tailwind 4 defaults buttons to
  the arrow): one base rule in `index.css` for `button`, `[role=button|combobox|option]` and
  `summary`, except disabled ones. Utility classes such as `cursor-default` override it.
- **Agent HTML only in a sandboxed iframe** (`sandbox="allow-scripts"`, no `allow-same-origin`)
  with a CSP in the document that allows inline scripts/styles and data: images/fonts only: it
  cannot reach the app, the token, storage or the backend, and cannot load or send anything
  (so no CDN libraries such as Chart.js; agents use inline CSS/JS/SVG). Markdown itself still
  renders no raw HTML. **Mermaid** with `securityLevel: "strict"`, loaded on first use.
- **Logo is one colour (`currentColor`) with the `</>` cut out of the bubble** (evenodd), not the
  two-colour SVGs: the header logo and the SVG favicon then work on any background, and follow the
  theme / `prefers-color-scheme`. Source files stay in `~/logos/mycode/final` (user's).
- **Name "MyCode" in the UI** (title, header, window, README heading); package names, folders,
  `~/.my-code` and storage keys stay `my-code`.
- **Claude Code through the official ACP adapter as a pinned npm dependency**, not `npx` (no
  download at run time, fixed version) and not the user's own `claude` (the adapter bundles a
  Claude CLI it is tested with, ~290 MB in `node_modules`; `CLAUDE_CODE_EXECUTABLE` could point it
  at another one). It runs with `process.execPath` + `ELECTRON_RUN_AS_NODE=1`, so it needs no
  `node` on the PATH, also in Electron. The adapter needs Node >= 22.
- **Option changes do not lock the UI**: the picker shows the new value at once; the server's
  "session" answer (sent also after an error) brings the real state. Only session starts (connector,
  folder, new/open session) lock the page, because they replace the session.
- **`ui/input-group.tsx` addon click handler changed** (shadcn code): it ignores clicks bubbling
  from portals (select popups, dialogs) and focuses the group's control, not the first `<input>`
  (a Select's hidden input). Keep this when updating the component from shadcn.

- **Own session store, not the agents' lists** (user's choice): `~/.my-code/sessions.json` holds
  the sessions started in MyCode (connectorId, sessionId, cwd, title, updatedAt) and is the
  sidebar's only source, so no agent process starts to draw it. Titles come from the agents'
  `session_info_update` (Claude Code generates them with a small model and updates them), stored
  when they arrive; messages and history stay with the agent. Sessions started outside MyCode are
  not listed; MyCode sessions from before the store are not listed either (sidebar started empty).
  A local title model (node-llama-cpp + small Qwen) was discussed and left for later.
- **The agent is chosen per conversation** (user's choice): in the empty conversation, not in the
  prompt bar; fixed after the first message.
- **Priorities (user, 2026-12-11)**: what makes the product usable, in this order: more integrated
  git features, syntax highlighting, showing the model's reasoning, background sessions, subagents;
  then Plans and the rest of "Next up" in their old order.
- **Changes panel = all uncommitted changes of the repo** (user's choice, including the user's own),
  from `git status` against HEAD, refreshed after each finished tool call and every 1.5 s during a
  reply; the diff shows the whole file as context. It opens by itself the first time the agent
  changes files in a conversation (windows from 1280 px) and then stays as the user left it. Its
  width is dragged and remembered (the first time about 45% of the window). `get_diff` and
  `refresh_changes` bypass the message queue, and a failed diff is part of the answer, not an
  `error` message (that one stops a running reply in the UI).
- **The change of an edit is computed by the server, not taken from the agent's diff**: the agent's
  diff is empty (Kiro V3) or only a few lines (Claude Code) when it asks. The server applies the
  parameters of the edit to the file on disk (Kiro `path`/`oldStr`/`newStr`/`replace_all`/`text`,
  Claude `file_path`/`old_string`/`new_string`/`replace_all`/`content`) and diffs the result with
  `git diff --no-index`; it never writes. Claude's Auto and Accept edits modes do not ask, so the
  Changes panel is the review there.
- **Commit box lives in the Changes panel**, not a separate "Source control" tab (duplicate file list). A History tab comes later; branch ops go in the branch picker, pull/push next to Commit.
- **"Generate message" is a chat request in the real session** (knows its context; hidden behind a one-line note). Rejected: throwaway session (no context, Claude leaves session files), `session/fork` (Kiro 3.10.1 never answers), `session/load` in a second process (read-only).
- **Panel commits are told to the agent** via a hidden `<my-code-context>` note in its next prompt, once, only for the session open at the commit.
- **Pull / push icons are plain arrows (↓ behind, ↑ ahead, with the counts)**: the same as VS Code and JetBrains show. Tried and rejected by the user: Lucide arrow-with-dot, Codicons `repo-pull`/`repo-push` (arrows of different length and height look misaligned) and Octicons `repo-pull`/`repo-push` (arrows point in different directions).
- **Fetch is manual** (user): only the fetch button and pull look at the remote; no background fetch, since it touches the network and can hang or fail on credentials. Remote branches shown are those from the last fetch.
- **Terminal = real PTY via `node-pty`** (user: yes to the native module): full terminal behaviour (vim, `git rebase -i`, password prompts). It is N-API with prebuilds, so it loads in Electron without a rebuild. The shell is the user's `$SHELL` as a login shell; `/term` has the same local-origin + token protection as `/ws`, no extra folder restrictions (the app runs locally only).
- **No message broker (Kafka etc.)** for concurrency: one local Node process, nothing has to survive a restart; plain promise queues per lane (agent, git, later per session) and AbortController do it.
- **Background sessions stay alive only while busy** (replying or waiting for a permission answer); an idle one is closed when left and reopened with `session/load` (fewer agent processes; proposed, not objected to). Git writes (commit, stash, branch switch, pull) stay locked while the reply on screen runs.
- **Subagents are shown inline** (a card where they start) with the right panel as the detail view, not a separate list tab: it keeps cause and effect together (agreed with the user).
- **Kiro's built-in slash commands are not offered** beyond `/compact` (user: "we dont need any of them for now"). Over ACP they are separate methods (`_kiro/session/recap`, ...), not in `available_commands_update`; the rest is TUI-only or covered by MyCode's own UI.
- **Plan limits only for Claude Code** (user): its adapter offers ACP `quota/status`; Kiro V3 has no such method, and asking Kiro's V2 engine was judged too unofficial for now.
- **Tabs above the chat and the right pane, step 1** (user, 2026-12-17; split view is step 2): "Chat" is pinned first; Git, Files, Outline, each subagent and each terminal open as tabs. Each tab takes the whole view right of the sessions panel, prompt included (user: "each tab to take up the full view"); the Chat tab brings the conversation back. So nothing opens by itself any more (the Git tab used to open beside the chat on the agent's first change), and the docked side-by-side pane with its resize handle is gone; split view is step 2. The tabs sit in the header row, always there (user: "visible from the start"): logo, then the sessions toggle (right of the logo; tried at the panel's right edge above New session, user preferred it by the logo), then the tabs (with the sessions panel open they start where the chat does, outside the panel; closed, right after the toggle). The folder picker moved to the left end of the status bar, before the branch, showing the folder's name (full path on hover); a new conversation still has the full picker under the agent cards. The chat tab carries the session's agent icon and name (double click renames); the breadcrumb is gone (`session-title.tsx` deleted) and not moved to the status bar, since the name is in the tab and the folder in the picker (user agreed). Terminals belong to the window and keep their shells when another conversation opens; closing a terminal tab ends its shell. This supersedes the 2026-12-14 decisions that one panel replaces the messages and that the right bar holds the panel buttons: the bar's buttons and shortcuts now open or show a tab. Diffs as tabs of their own are a follow-up (see Next up).
- **A run of tool calls folds when text follows it** (user, 2026-12-17), not when the whole reply ends: the calls show while they run, the reply then reads cleanly. A failed call no longer opens its group by itself; the folded line says "N failed" in red.
- **Workspace and account state live in a full-width status bar at the bottom** (user, 2026-12-17; replaces the two entries below on the row above the prompt box): branch, changes, files outside git, plan limit and context use. Only things about the current reply (plan, notification prompt) stay above the prompt. Full width (under the sessions pane too) was chosen over a bar under the chat column only.
- **Context use sits at the right end of the row above the prompt box, next to the plan-limit warning** (superseded 2026-12-17 by the status bar; 2026-12-15, user; it was in the prompt bar before, by an earlier decision that it belongs to the session and model): that row's right end holds how much room is left, and the prompt bar holds what is set for the next message. The row now also shows when there is context usage. A click on the ring opens the prompt bar's settings dialog, whose open state is in `App.tsx`.
- `/api/image` answers 204 (not 404) when a named image does not exist: replies often name images that are not there, and each 404 would be a console error that agents take for a bug.
- **Choices as buttons through a note in every prompt, not a skill or an MCP tool** (user agreed, 2026-12-13): a skill would also apply in the terminal; Kiro keeps MCP tools behind tool search and agent configs with a `tools` list filter them out. The note is sent with every prompt so it stays in view in long sessions and after compaction; it is listed (and can be turned off) in the settings dialog.
- **Conversation overview in an Outline tab, not a rail beside the chat** (user, 2026-12-13): the rail made the chat look busy; the panel has room for the prompt text and the reply's first sentence. Alt+↑/↓ and the pinned prompt stay.
- **Command cards show the agent's description, the command when opened** (user, 2026-12-13): an obscure command line says little at a glance; "description with the command dim below" was the other option, "description, then command on one line" was rejected.
- **Keep the name MyCode** (user, 2026-12-13): fine for a personal tool. Revisit before sharing it publicly (the name is generic and hard to search). Renaming touches the repo and package names, the Electron app name, `~/.my-code`, the `my-code.*` localStorage keys and the `<my-code-context>` tag.
- **Work directly on `master` in the main folder, no extra worktrees** (user, 2026-12-14), also while another session works there: keep changes uncommitted until the user asks to commit.
- **The right panel replaces the messages, not the prompt, instead of squeezing the chat; the sessions pane is never collapsed for it** (user, 2026-12-14; a partial overlay and a full replace were tried first). Docked beside the chat only while the chat keeps 560 px. **The panel buttons stay in the right bar** (user chose this over moving them above the prompt and dropping "N changed": a toggle far from its panel in wide windows, a busier prompt row); keyboard shortcuts cover quick opening.
- **Fetch / pull / push live in the git panel header** (user agreed, 2026-12-14), not above the prompt; the branch picker moved to the status bar on 2026-12-17.
- **Discard asks with a second press on the same spot** ("Discard?" / "Delete?"), like Drop in the Stash tab, not a dialog.
- **Fork keeps the chosen turn and its reply** (2026-12-15, user asked for fork from a turn like T3 Code): the button sits under the turn, the fork opens at once in place of the original. Claude Code forks at ACP session cursors, Kiro at its message ids, which MyCode stores because Kiro sends them only live.
- **Kiro runs with `--agent-engine=v3`** (2026-12-15): plain `kiro-cli acp` started the V2 engine on this machine, which offers no `session/fork` (the earlier note that fork "never answers in 3.10.1" was V2); MyCode's stored Kiro sessions were already V3 (`sess_` ids). The V2 code paths in `acp-session.ts` stay.
- **The ACP client uses the SDK's `/unstable` entry point** (2026-12-15): the stable schema rejects `cursor_update`, which Claude Code's fork needs; the API is the same.
- **App settings in one dialog** (2026-12-15, user): theme, notifications and auto-approve moved from icon buttons into the dialog behind the cogwheel at the bottom left of the sessions pane, next to the new Models tab. "Interactive replies" stays in the prompt bar's settings dialog (not asked to move). The cogwheel sits at the bottom left of the sessions pane and is reachable only with the pane open: a Ctrl+, shortcut or a header cogwheel was offered and declined.
- **Model lists come from a cache with a Refresh button** (2026-12-15, user chose it over starting every agent when the tab opens): Kiro takes seconds to start, and agents are only started when asked. Favourite models are per agent, because Kiro and Claude Code use different ids for the same model.
- **App settings live in `~/.my-code/settings.json`, layout in `localStorage`** (2026-12-15, user chose the app settings only): the file is shared by the browser, the dev app and the installed app; the UI owns the values, the server only stores them, and `localStorage` is a copy for a fast start. Last model and effort per agent are not stored (offered, not chosen).
