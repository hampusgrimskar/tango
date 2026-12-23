# Agent instructions

## Start here: BACKLOG.md

`BACKLOG.md` holds the project state, the task in progress, what's next and past decisions.
Assume you have no memory of earlier sessions; the backlog is the memory.

1. **At the start of a session**, read `BACKLOG.md` before doing anything else.
   - If a task is under "In progress", continue from its "Next step" unless the user asks for
     something else.
   - Otherwise take the user's request; if there is none, propose the top item from "Next up".
   - Do not re-open anything listed under "Decisions" unless the user asks.
2. **When you start a task**, move it to "In progress" as its name with a "Done so far" and a
   "Next step" line.
3. **While working**, keep "Done so far" and "Next step" current after each meaningful step, so a
   new agent could take over if the session ends abruptly.
4. The backlog is meant to represent the current state of development. It is very important that it does not become a common storage to record information, workarounds, bugs, quirks etc. If you find something that warrants adding a task you must first ask the user about it.
5. If the backlog is in a stale state or contains information that shouldn't be there, your top priority is to clean it up first.
6. The "Done" section of the backlog must only record the latest 5 merged PRs that mapped to tasks. If a task was aborted/scraped it shall be removed from the backlog. If there are already five you shall remove the oldest one.

## Environment

- Node 24. If `node`/`npm` is not on PATH, prefix commands with `export PATH=$(ls -d ~/.nvm/versions/node/v24.*/bin | tail -1):$PATH;`.
- Run everything from the repo root.

## Terms

- A **connector** is a kind of coding agent Tango can run (Kiro CLI, Claude Code), defined in
  `server/src/connectors.ts`. An **agent** is a running instance of a connector. Do not use
  "agent" for "connector".

## Agent processes and sessions

How the server runs connectors (`server/src/acp-session.ts`):

- `AgentProcesses` is one pool for the whole server, created in `startServer` (`server/src/index.ts`)
  and passed to every WebSocket connection (`agent-socket.ts`).
- A connector whose agent advertises `session/close` gets **one process for all its sessions**
  (`AgentProcess`). A new session is one `session/new` on that process, about 130 ms. Kiro CLI and
  Claude Code both do this.
- A connector without `session/close` gets a process per session, started in the session's folder.
- The session's folder goes with `session/new` / `session/load`, not with the process: Kiro reads
  project agents and Claude Code reads `CLAUDE.md` from there.
- `AgentProcess` has one ACP client. It routes `session/update`, Kiro notifications and permission
  requests by session id to the session (or its subagent) that owns it. Updates for an id nobody has
  claimed yet are held while a session starts, and handed over when `session/new` returns the id.
  Quota updates go to every session of the process.
- `AgentSession.close()` sends `session/close` on a shared process and stops the process only when
  the session had one of its own. `deleteFromAgent()` deletes an unprompted session after its close,
  on the same process.
- A process that exits is dropped from the pool; the next session starts a new one. Every session
  of that process fails with it.
- `startServer({ warmAgents: true })` (set in `server/src/main.ts` and `desktop/src/main.ts`, off in
  tests) starts each connector's process once the server listens, and makes and deletes one session
  on it, because an agent's first session is its slowest.
- Settings the pickers show do not wait for a process: Tango stores each connector's last settings
  (`session-options-store.ts`) and each saved session's own, shows those at once and applies them to
  the agent's session when it is up.

## Seeing and driving the running app

Use the `playwright-cli` skill if you have it (a user skill, not in this repo). The CLI is installed locally, so
call it as `npx playwright cli <command>` instead of `playwright-cli <command>`.
Defaults live in `.playwright/cli.config.json` (headless Chromium, 1280x800).

### 1. Start the app in the background

```sh
node scripts/app.mjs start web       # Vite :5173 + backend :3001 (hot reload)
node scripts/app.mjs start desktop   # same, plus the Electron window with CDP on 127.0.0.1:9222
node scripts/app.mjs status
node scripts/app.mjs stop            # always stop when done
```

`start` returns once the app is ready and prints JSON. Logs: `.agent/logs/<mode>.log`.
Only one mode runs at a time.

The server requires an access token (stored in `~/.tango/token`). The `url` printed by `start`
already contains it as `#token=...`; open that exact url. Do not paste the token into files,
commits or PR text.

### 2a. Browser mode

```sh
npx playwright cli open "<url from start>"     # e.g. http://localhost:5173/#token=...
npx playwright cli snapshot                    # accessibility tree with element refs (e1, e2, ...)
npx playwright cli click e9
npx playwright cli screenshot --filename=.agent/screenshots/<name>.png
npx playwright cli console                     # check for errors after changes
npx playwright cli close
```

### 2b. Desktop mode (the real Electron window)

```sh
npx playwright cli -s=desktop attach --cdp=http://127.0.0.1:9222
npx playwright cli -s=desktop snapshot
npx playwright cli -s=desktop screenshot --filename=.agent/screenshots/<name>.png
npx playwright cli -s=desktop detach           # leaves the app running; then `app.mjs stop`
```

### Rules

- Prefer `snapshot` for finding and checking elements; use `screenshot` when the visual result
  matters (layout, styling, dark mode), then open the PNG to look at it.
- Save screenshots under `.agent/screenshots/` (git-ignored). Never write output outside the repo.
- After a UI change: screenshot it, check `console` for errors, and state what you verified.
- Press `d` in the page to toggle dark mode.
