# Backlog

The single source of truth for where this project stands. Read it at the start of every
session and update it before you finish (see "Start here: BACKLOG.md" in AGENTS.md).

Last updated: 2026-12-29

## Project goal

Tango (formerly MyCode) is a UI for coding agents (for example `kiro-cli`). It runs in the browser and as a
desktop app (Electron), sharing one React + shadcn/ui frontend. A local Node backend does the
things a browser cannot: starting agent processes, file access, streaming output.

## In progress

Nothing.

## Next up

Ordered by priority. Pick from the top unless the user says otherwise.

1. **Speech to text** in the prompt box (user, 2026-12-20). Not decided: the browser's speech
   recognition, the system's (macOS dictation), or a local model.
2. **Debugging API and skill** (user, 2026-12-20): an API in Tango for debugging code (for example
   starting a program under a debugger, setting breakpoints, stepping, reading variables), and a skill
   that tells agents how to use it. Not decided: which debug protocol (DAP is the usual one), which
   languages first, and whether the API is an HTTP route of the server, an MCP server, or both.
3. **Fix the failing server tests** (user, 2026-12-22; low priority): the Kiro fork test failed in
   every run recorded for PRs #147 and #150; "a transcript with fewer user messages" failed in 2 of
   4 runs, and the terminal test once under load (it passes alone).

## Done

- 2026-12-29: Bookmarked images open as pictures in the viewer; an SVG has a Source toggle to its XML (user; PR #189). Checked in the browser with a PNG and an SVG. Not checked: JPG, GIF, WebP, the missing-file message, the full-size dialog, Electron.
- 2026-12-29: Profiles own all agent settings, with Import of tasks and a profile badge in the project list and the header (user; PR #185; Decisions: "Model profiles"). Checked in the browser with a test home in Dark and Light. Not checked: Electron, other themes, the amber note in Import, real agents.
- 2026-12-28: Model profiles: connectors and models per project (user; PR #184; Decisions: "Model profiles"). Checked in the browser with fake agents and by the user with real Kiro CLI. Not checked: OpenCode with a real agent, Windows, Linux; the second review of the blocking was stopped before it was done.
- 2026-12-27: The blue "done" dot and the "The reply is done" notification wait for subsessions (user; PR #183). Checked in the browser with the fake agent in Light. Not checked: Electron, real agents, real system notifications.
- 2026-12-27: Minimal settings pages and subsession rules as a table (user; PR #182; Decisions: "Look of the settings"). Checked in the browser with the fake agent, mostly in Dark. Not checked: Electron, other themes since the outlines went, real model names.

## Decisions

Record decisions here so they are not re-discussed. Include the reason.

- **Model profiles** (user, 2026-12-28, changed 2026-12-29): a profile belongs to a project, not to a session, so
  work projects never use a connector that is not allowed there. Only the connector switches block. A profile owns
  everything under Agents in the settings: connectors, default model, starred models and agents, permissions, and
  its own subsession tasks and switch. Tasks are copied between profiles with Import. A new profile starts empty.
  Skills stay shared: they are links in each connector's own folder, which one process serves for all sessions.
  With more than one profile, a profile badge (initial on a tint of its color) replaces the folder icon in the
  project list and sits before the project name in the header; both open the same menu. The prompt bar shows no
  profile. No shared levels (Fast, Balanced, Strong): profiles may use other
  model families, and one had to look up what a level meant.
- **Look of the settings** (user, 2026-12-27): no outlined boxes; thin lines between rows. A subsession rule is one row, without its own on/off switch and without an "Everything else" row, which would be untrue: without a rule the agent decides. The whole app has `antialiased` (thinner text on macOS); font weights stay.
- **Model and agent pickers** (user, 2026-12-27): no chevron or separator; the name is bright and the effort grey. They keep the hover backdrop: text lighting up would show nothing on a name that is already bright, and the row's other buttons have one.
- **Subsessions run over Tango's own HTTP route and `tango` command** (user, 2026-12-26): no MCP
  server and no installed skill. A prompt carries only a short note with the names of the user's
  rule tasks; the rest is in a file the agent reads when needed, to keep the prompt small. A
  subsession runs in the background and its reply reaches the main session as a new message. The
  agents' own subagents stay as they are.
- **One toggle for the side panel; state in the status items** (user, 2026-12-25; no status bar since 2026-12-27): the top right has the
  terminal and panel toggles, the view icons are in the panel's top row without counts
  (in the Rounded themes, a second row, and the panel has no box). The status tab
  has the changes, which open their view.
- **Skills are global, switched on per connector** (user, 2026-12-23): not per project, since repositories' own skills load by themselves. A switch is a link in the connector's own global skills folder, so it applies in the terminal too. Links, not extra folders or copies: Kiro reads a linked skill's files from its global folder, but blocks them through a link in a project (`workspace-escape`). Switches are independent: OpenCode also reads `~/.claude/skills`, so Tango denies it those by name (`permission.skill` in `OPENCODE_CONFIG_CONTENT`); `OPENCODE_DISABLE_CLAUDE_CODE_SKILLS` would also hide repositories' `.claude/skills`.
- **A viewer's buttons are on its second row** (user, 2026-12-23): in the top row, split view,
  close and the view's own buttons sat beside the app's side panel icons and read as app
  navigation. The top row has the title only; `ViewerBar` has the view's buttons, split view and
  close.
- **Bookmarks replace the Files tab** (user, 2026-12-23): a good file tree takes much work and gets
  little use in an agent-first app. Git covers code; bookmarks cover the few files that matter
  outside it. No more work goes into the Files tab. It is deleted, not hidden, once bookmarks and
  open by name are in; git history has it if it is missed. Create, rename, move and delete in the UI
  go with it: the agent or a terminal does them.
- **Grey is a worktree Tango made for the session, amber is everything else** (user, 2026-12-22), for terminals and in the Project tab: other sessions may work in an amber folder. A fork shares its worktrees and stays grey (user). The folder Tango made for a project is not offered for terminals (user).
- **No fetch, pull and push buttons in the Git view** (user, 2026-12-22): never used. The server still answers `fetch`, `pull` and `push` (tested, unused by the UI). The ↑ / ↓ counts went with them.
- **No tabs** (user, 2026-12-22): the tab bar took 40 px and the user only used tabs for a terminal or a diff. A diff opens in place of the chat, with a button for side by side (user); one viewer at a time, no split panes and no kept files (user agreed); the terminal is a drawer at the bottom; the title bar has no colour or line of its own (user). Supersedes "Tabs above the chat and the right pane" and "Tabs belong to their session" (views are still kept per session).

- **Light is white and black, Dark is near-black with white accents** (user, 2026-12-22): replaces the petrol teal accent in Light, Dark and their Rounded versions. Heaven, Abyss and Deep Space stay as they are for now (user). In Light, Dark and their Rounded versions every area has one colour (white, #060607), split by lines (user, 2026-12-23; the frame was a step greyer); the prompt box is lifted by a shadow in Light and a fill in Dark (`--tg-raised`). Hues are left for statuses (amber, red, green, blue) and logos. In the sessions list "Done" is blue (`--tg-done`; the other themes use their accent) and waiting stays amber (user, 2026-12-22).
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
  colour is a `--tg-*` token in `web/src/index.css`, components never hold hex values. The
  accent fills one button per view and shows only in the places the guide lists. Amber marks
  waiting (pulsing dot in the logo's place, hand, amber words, approval borders, title and dock
  badge), the Outline's turn markers, the second commit graph lane and the favourite stars
  (`--tg-star`). In the sidebar a session's state stands before its time (plain spinner, amber
  dot, "done" dot, red "failed" dot; user, 2026-12-27); idle shows nothing there. The agent's logo is not in
  the rows (user, 2026-12-20: "Picker only"); it sits before the model name in the composer's
  model picker, and the rows name the agent in their tooltip. The reply preview is gone from the
  rows. A token that fails 4.5:1 for body text or button labels is changed in the token file, not
  in a component. Brand colours of the logo (`--tg-brand-*`) are separate from the accent.

- **A Tango session keeps its id when its agent changes** (user, 2026-12-19): the UI knows a session
  by `StoredSession.tangoId` (the agent session id it was created with; older entries have none and
  use their own, `uiId()` in `session-store.ts`). The agent session behind it (`connectorId`,
  `sessionId`) changes on a switch of connector. The server translates at the boundary: every
  `sessionId` sent to or received from the UI is the Tango id (`uiIdOf`, `storedByUiId` in
  `agent-socket.ts`). The web keys tabs, the sidebar highlight and the title lookup by that id alone.
- **A project's own folder, and the linked folders' instructions per agent** (user, 2026-12-18, after tests with real Kiro V3 and Claude Code, scripts `.agent/linked-config*.mjs`, `kiro-linked-gaps.mjs`, `kiro-symlink-extra.mjs`): every project gets a folder of its own, Tango's, in `<projects folder>/_projects/<name>` (later, user; at first in the projects folder itself); a blank project gets a work folder made and linked, a project from existing links the folder; repos and folders are linked to it (extra folders), never used as its root, so Tango only writes in its own folders. Layout: `.tango/project.json`; `AGENTS.md` is the user's own notes and Tango never writes into it (many agents read that name); `.tango/linked-instructions.md` is generated, the linked folders' `AGENTS.md` and `CLAUDE.md` under headings `## AGENTS.md of <path>`; `CLAUDE.md` is generated with `@AGENTS.md` and `@.tango/linked-instructions.md`; `.claude/agents` and `.claude/commands` get symlinks to each linked folder's entries. Kiro needs nothing generated: from an extra folder it loads `AGENTS.md`, `.kiro/steering`, skills and `.kiro/agents` itself, at `session/new` and again at `session/load` (only its model's list of workspace folders is not updated: the folders note). Claude Code loads skills from extra folders but not `CLAUDE.md`/`AGENTS.md`, agents or commands. Both agents load config files symlinked into the project's `.kiro`/`.claude` (the config loader is not a file tool, so `workspace-escape` does not apply); Kiro's file tools refuse paths through a symlink in the workspace even when its target is an extra folder. Each agent reads only its own file names, so one layout works for all and switching a session's connector needs no change on disk; renaming files per connector was rejected (two sessions of different agents in one project at once, a crash midway, the folder opened outside Tango). Later agents get the merge their own way, untested: Codex by a generated `AGENTS.override.md` (your `AGENTS.md` plus the merge; Codex reads it instead of `AGENTS.md`), Gemini CLI by `context.fileName` in a generated `.gemini/settings.json`. Revisit if an agent leaves no route but `AGENTS.md`: then the merge goes into `AGENTS.md` and Kiro reads the repos' rules twice (tokens only).
- **Projects use extra folders, not symlinks** (user, 2026-12-18, after a test in `/tmp/tango-symlink-test`): Kiro's built-in `kiro-scope:workspace-escape` rule blocks any file tool on a path through a symlink that leaves the workspace, even with the tools and the workspace trusted, and no permission rule overrides it. Claude Code refuses it from the command line without `--add-dir` and asks once over ACP. Both take ACP `additionalDirectories` in `session/new` (Kiro V3 accepts it without announcing it in its capabilities): with the real folder passed, Kiro edited a file there after asking once, Claude Code without asking. So a project is a root folder plus extra folders by their real paths, kept in `~/.tango/projects.json`; nothing is added to the user's repos or folders (user's requirement). Git worktrees were tested too and work, but only for repos. A recursive `fs.watch` on a folder does not see writes behind its symlinks; one watcher per folder does.

- **Transcripts as gzip files, one per session** (user, 2026-12-18): Tango keeps its own copy of each session's history in `~/.tango/transcripts/` to show it at once when a session opens, while the agent loads in the background (not started only on send: the first message would wait instead). Plain gzip JSON per session, not SQLite: Tango reads and writes one whole transcript at a time, SQLite does not compress by default, and it would need a native module or `node:sqlite` in Electron. Tool output capped (about 20 KB per call). Measured: Kiro's `messages.jsonl` median 4 KB, largest 13 MB, 430 sessions.
- **Tango gets a file editor, built on CodeMirror 6** (user, 2026-12-20): Tango is an IDE with an agent-first approach, so files open editable in the viewer. CodeMirror 6 over Monaco: a few hundred KB against several MB, no worker setup in Vite, themed with CSS (light, dark, Rounded), and its transactions suit applying the agent's writes to an open file. Monaco's gain (TypeScript intelligence, VS Code feel) was not worth the size. Language servers come later through `@codemirror/lsp-client` with the Tango server starting them and bridging stdio to the WebSocket. A file opens editable (Markdown as source, with a Preview toggle). Autosave 500 ms after the last edit (user: like IntelliJ), also on tab change; Cmd+S saves at once; no dirty marker. An unchanged buffer takes the agent's write silently; with unsaved edits a banner offers Keep mine / Take disk (user chose "warn and let me choose").
- **The repo is called `tango`, not `tango-ide`** (user, 2026-12-17): it matches the app, package and data folder names. (Corrected 2026-12-20, user: Tango is an IDE with an agent-first approach, and it is to have an editor. The name has no bearing on that.)
- **Old data is copied, not moved, on the rename to Tango** (2026-12-17): an installed MyCode can
  run next to Tango and keeps using `~/.my-code` (moving it broke the running app once). Only
  Electron's `Local Storage` folder is copied, not the whole profile: its lock files would make
  Tango think it already runs.

- **No Review tab** (user, 2026-12-15, after trying it): reviewing in Commit is easier, one repo
  at a time with the file list visible beside the open diff. Review (all repos in one list, Viewed
  ticks, turn tags) was removed; nothing of it moved into Commit.
- **Git panel tabs are icons** (user, 2026-12-15, after seeing them in a narrow panel): commit, clock and box icons with the count beside them and the name in a tooltip.
- **The Git panel is for repos only** (user, 2026-12-15): Commit / History / Stash per repo. Files
  outside git had a Files panel until 2026-12-23 (see "Bookmarks replace the Files tab").
- **What shows around the prompt box** (user, 2026-12-27): at the left end, a tab for subsessions (the agents' logos and the count as on the session rows, such as "2 done", with a spinner while one works; no duration) and one for bookmarks (icon and count, amber while some are unseen), each rolling up into its list; the side panel has no Bookmarks view. At the right end, a tab with "+x −y" (only when there are changes, without the number of repos). The context ring is in the box, beside the settings. The plan limit with the connector's icon is beside the settings in the sessions panel, because it is the account's (while that panel is closed, on the tab only when the limit is nearly used up). No subagents or project item: the side panel has both views. No branch icon or name: the branch picker is in the Git view's header. Not shown: the mode, "No changes", "worktree" or "checkout" in words. The tabs fold down behind the box when the user scrolls more than 80 px up, and come back within 24 px of the end or while the prompt box is hovered or gets the focus (user's spec, 2026-12-27). A tab stays while it needs the user (unseen bookmarks, a waiting subsession), its list is open or it has the keyboard focus.

- **Prompt notes are Markdown files in `server/prompts/`** (user, 2026-12-16): `behaviour.md` (writing rules, shell descriptions, mermaid / html blocks) and `bookmarks-note.md` go with every prompt except slash commands, `interactive-replies.md` only while Interactive replies is on.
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
- **Token design**: one token in `~/.tango/token` (0600), stable across restarts so dev hot
  reload and the agent tooling keep working; delete the file to rotate. Passed to the UI as a URL
  fragment (`#token=`, never sent in HTTP requests), stored in localStorage. `/api/*` uses
  `Authorization: Bearer`; `/ws` uses `?token=` because browsers cannot set WebSocket headers.
  `/api/health` stays public for readiness checks.
- **Server tests use `node:test`** against the compiled `dist/` (no extra test dependency).
- **One WebSocket shows one session at a time**: a session left while it replies works on in the
  background (see "Background sessions stay alive only while busy"). An ACP session's `cwd` is
  fixed at `session/new`. Agents start in `$INIT_CWD` (where `npm` was run) until the user picks a
  folder.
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
- **A session stays in its project**: picking another project starts a new session there, with
  the same connector, agent and model, and leaves the open one in its folder.
- **Only tool calls of a prompt or a replay are shown**: Kiro V3 runs housekeeping tools on its
  own (`fetch_cloud_config` right after `session/new`, also saved in the history), which made a
  new conversation look started. Kiro's internal tool ids are listed in `KIRO_INTERNAL_TOOLS`
  (`acp-session.ts`) and hidden in replays too.
- **Moved sessions get a note, not a rewrite** (user's choice): Kiro keeps "The workspace root is:
  <old>" in the saved session context and offers no way to change it (`/workspace` is not an ACP
  command). So the first prompt after a move starts with a `<tango-context>` note naming the new
  folder; the UI hides it in replays. Rewriting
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

- **Own session store, not the agents' lists** (user's choice): `~/.tango/sessions.json` holds
  the sessions started in Tango (connectorId, sessionId, cwd, title, updatedAt) and is the
  sidebar's only source, so no agent process starts to draw it. Titles come from the agents'
  `session_info_update` (Claude Code generates them with a small model and updates them), stored
  when they arrive. Sessions started outside Tango are not listed.
  A local title model (node-llama-cpp + small Qwen) was discussed and left for later.
- **The agent is chosen per conversation** (user's choice): in the empty conversation, not in the
  prompt bar; fixed after the first message.
- **Changes panel = all uncommitted changes of the repo** (user's choice, including the user's own),
  from `git status` against HEAD, refreshed after each finished tool call and every 1.5 s during a
  reply; the diff shows the whole file as context. `get_diff` and
  `refresh_changes` bypass the message queue, and a failed diff is part of the answer, not an
  `error` message (that one stops a running reply in the UI).
- **The change of an edit is computed by the server, not taken from the agent's diff**: the agent's
  diff is empty (Kiro V3) or only a few lines (Claude Code) when it asks. The server applies the
  parameters of the edit to the file on disk (Kiro `path`/`oldStr`/`newStr`/`replace_all`/`text`,
  Claude `file_path`/`old_string`/`new_string`/`replace_all`/`content`) and diffs the result with
  `git diff --no-index`; it never writes. Claude's Auto and Accept edits modes do not ask, so the
  Changes panel is the review there.
- **Commit box lives in the Changes panel**, not a separate "Source control" tab (duplicate file list). Branch operations are in the branch picker.
- **"Generate message" is a chat request in the real session** (knows its context; hidden behind a one-line note). Rejected: throwaway session (no context, Claude leaves session files), `session/fork` (Kiro 3.10.1 never answers), `session/load` in a second process (read-only).
- **Panel commits are told to the agent** via a hidden `<tango-context>` note in its next prompt, once, only for the session open at the commit.
- **No background fetch** (user): it touches the network and can hang or fail on credentials. Remote branches shown are those from the last fetch.
- **Terminal = real PTY via `node-pty`** (user: yes to the native module): full terminal behaviour (vim, `git rebase -i`, password prompts). It is N-API with prebuilds, so it loads in Electron without a rebuild. The shell is the user's `$SHELL` as a login shell; `/term` has the same local-origin + token protection as `/ws`, no extra folder restrictions (the app runs locally only).
- **No message broker (Kafka etc.)** for concurrency: one local Node process, nothing has to survive a restart; plain promise queues per lane (agent, git, later per session) and AbortController do it.
- **Background sessions stay alive only while busy** (replying or waiting for a permission answer); an idle one is closed when left and reopened with `session/load` (fewer agent processes; proposed, not objected to). Git writes (commit, stash, branch switch, pull) stay locked while the reply on screen runs.
- **Subagents are shown inline** (a card where they start) with the side panel and the viewer as the detail view, not a separate list tab: it keeps cause and effect together (agreed with the user).
- **Kiro's built-in slash commands are not offered** beyond `/compact` (user: "we dont need any of them for now"). Over ACP they are separate methods (`_kiro/session/recap`, ...), not in `available_commands_update`; the rest is TUI-only or covered by Tango's own UI.
- **Plan limits only for Claude Code** (user): its adapter offers ACP `quota/status`; Kiro V3 has no such method, and asking Kiro's V2 engine was judged too unofficial for now.
- **The project's name stands before the session's title as a breadcrumb** (user, 2026-12-25): a session stays in its project, so there is no project picker in the status items; a click on the name opens the project in the sessions list. A new conversation has a picker of its own, whose "All projects" dialog has folders, rename and delete.
- **A run of tool calls folds when text follows it** (user, 2026-12-17), not when the whole reply ends: the calls show while they run, the reply then reads cleanly. A failed call no longer opens its group by itself; the folded line says "N failed" in red.
- **Workspace and account state are around the prompt box and in the sessions panel** (user, 2026-12-27): no status bar (there was a full-width one from 2026-12-17). The session's items are on a tab on the prompt box, so they are hidden while a viewer takes the chat's place; the plan limit is in the sessions panel.
- `/api/image` answers 204 (not 404) when a named image does not exist: replies often name images that are not there, and each 404 would be a console error that agents take for a bug.
- **Choices as buttons through a note in every prompt, not a skill or an MCP tool** (user agreed, 2026-12-13): a skill would also apply in the terminal; Kiro keeps MCP tools behind tool search and agent configs with a `tools` list filter them out. The note is sent with every prompt so it stays in view in long sessions and after compaction; it can be turned off in the app settings (General).
- **Conversation overview in an Outline tab, not a rail beside the chat** (user, 2026-12-13): the rail made the chat look busy; the panel has room for the prompt text and the reply's first sentence. Alt+↑/↓ and the pinned prompt stay.
- **Command cards show the agent's description, the command when opened** (user, 2026-12-13): an obscure command line says little at a glance; "description with the command dim below" was the other option, "description, then command on one line" was rejected.
- **Discard asks with a second press on the same spot** ("Discard?" / "Delete?"), like Drop in the Stash tab, not a dialog.
- **Fork keeps the chosen turn and its reply** (2026-12-15, user asked for fork from a turn like T3 Code): the button sits under the turn, the fork opens at once in place of the original. Claude Code forks at ACP session cursors, Kiro at its message ids, which Tango stores because Kiro sends them only live.
- **Kiro runs with `--agent-engine=v3`** (2026-12-15): plain `kiro-cli acp` started the V2 engine on this machine, which offers no `session/fork` (the earlier note that fork "never answers in 3.10.1" was V2); MyCode's stored Kiro sessions were already V3 (`sess_` ids). The V2 code paths in `acp-session.ts` stay.
- **The ACP client uses the SDK's `/unstable` entry point** (2026-12-15): the stable schema rejects `cursor_update`, which Claude Code's fork needs; the API is the same.
- **App settings in one dialog** (2026-12-15, user): theme, notifications and auto-approve moved from icon buttons into the dialog behind the cogwheel at the bottom left of the sessions pane, next to the new Models tab. Since 2026-12-23 (user) its pages are in a grouped sidebar with a search, and explanations are behind an i icon; a full page and one page per connector were the other drafts. "Interactive replies" stays in the prompt bar's settings dialog (not asked to move). The cogwheel sits at the bottom left of the sessions pane and is reachable only with the pane open: a Ctrl+, shortcut or a header cogwheel was offered and declined.
- **Model lists come from a cache with a Refresh button** (2026-12-15, user chose it over starting every agent when the tab opens): Kiro takes seconds to start, and agents are only started when asked. Favourite models are per agent, because Kiro and Claude Code use different ids for the same model.
- **App settings live in `~/.tango/settings.json`, layout in `localStorage`** (2026-12-15, user chose the app settings only): the file is shared by the browser, the dev app and the installed app; the UI owns the values, the server only stores them, and `localStorage` is a copy for a fast start. Last model and effort per agent are not stored (offered, not chosen).
