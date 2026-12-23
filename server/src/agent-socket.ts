import { readFileSync } from "node:fs"
import { mkdir, open, readdir, realpath, rmdir, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { WebSocket } from "ws"
import {
  AgentProcesses,
  AgentSession,
  QuotaExceeded,
  StartCancelled,
  UserError,
  type ConfigOption,
  type Image,
  type MessageId,
  type PermissionRequest,
} from "./acp-session.js"
import { autoApproveOption, NO_AUTO_APPROVE, parseAutoApprove } from "./auto-approve.js"
import { publicConnector, type Connector } from "./connectors.js"
import { DirectoryError, resolveDirectory } from "./dirs.js"
import { createEntry, FileOpError, moveEntry, removeEntry, renameEntry, trashEntry } from "./file-ops.js"
import { listFiles } from "./file-list.js"
import { layoutGraph } from "./graph.js"
import { watchProject, type ProjectEvent, type ProjectWatch } from "./project-watch.js"
import { watchAll, type WriteWatch } from "./write-watch.js"
import { titleFromReply } from "./reply-title.js"
import { bookmarksFromReply } from "./reply-bookmarks.js"
import { previewFromReply } from "./reply-preview.js"
import {
  GitError,
  findRepos,
  gitBranch,
  gitPlace,
  gitBranches,
  gitCommit,
  gitCommitDiff,
  gitCommitFiles,
  gitCreateBranch,
  gitDiff,
  gitDiscard,
  gitFetch,
  gitLog,
  gitPull,
  gitPush,
  gitRemoteBranches,
  gitRepoOf,
  gitRepoRoot,
  gitRepoSummary,
  gitSync,
  gitStashAction,
  gitStashList,
  gitStashPush,
  gitStatus,
  gitTrackedAndClean,
  gitSwitch,
  type CommitPart,
  type RepoSummary,
} from "./git.js"
import type { ToolCallInfo } from "./tool-calls.js"
import { handoverNote } from "./handover.js"
import { uiId, type SessionStore, type WorkFile } from "./session-store.js"
import type { ChoiceCache } from "./model-cache.js"
import type { SessionOptionsStore } from "./session-options-store.js"
import type { AppSettings, SettingsStore } from "./settings-store.js"
import { compactTranscript, userTurns, type TranscriptStore } from "./transcript-store.js"
import { removeProjectFiles, writeProjectFiles } from "./project-files.js"
import { PROJECT_FILES_DIR, ProjectError, folderNameOf, type Project, type ProjectStore } from "./project-store.js"
import {
  checkWorktrees,
  createWorktrees,
  readWorktree,
  removeWorktrees,
  restoreWorktrees,
  WORKTREES_DIR,
  WorktreeError,
  worktreeOf,
  type Worktree,
} from "./worktrees.js"

/**
 * Messages on /ws (JSON).
 *
 * UI → server:
 *   { type: "start", connectorId }             start (or keep) a session, to learn its options
 *   { type: "prompt", connectorId, text, images? }   starts a session first if needed; images:
 *                                              [{ mimeType, data (base64) }] when "session" says
 *                                              the agent takes them
 *   { type: "set_option", optionId, value }    pick a value of one of the session's options;
 *                                              answered with "session" (also after an error)
 *   { type: "set_cwd", path }                  change the working directory (another project): a
 *                                              new session of the same agent starts there
 *                                              ("conversation"); the open one stays in its folder
 *   { type: "new_session", connectorId }       start a new conversation (keeps the option values)
 *   { type: "switch_connector", connectorId, modelId? }   the conversation goes on with another
 *                                              agent: a new agent session of that connector (with
 *                                              the model, if it offers it), the same conversation on
 *                                              screen and stored. The new agent does not know what
 *                                              came before. Answered with "agent_switched" (if the
 *                                              conversation has messages), "connector_changed" and
 *                                              "session"; refused while a reply runs
 *   { type: "switch_branch", branch }          git switch to a local branch of the directory, or
 *                                              to a remote one ("origin/feat"): a local branch
 *                                              that tracks it is created
 *   { type: "create_branch", name }            create a branch at the current commit and switch to
 *                                              it; the answer is "branch_result", then "git"
 *                                              and "changes"
 *   { type: "fetch" } / { type: "pull" } / { type: "push" }   git fetch --all --prune / git pull
 *                                              --ff-only / git push (the first push sets the
 *                                              upstream; never forces); the answer is
 *                                              "sync_result", then "git" and "changes"
 *   { type: "get_diff", path, repo? }          the diff of a changed file of the panel's repository,
 *                                              or of `repo` (a root of "repos"; the answer names it
 *                                              too) (handled at once, also while a reply runs)
 *   { type: "get_file", path }                 the text of a file of the project's folders or of
 *                                              "files" (at most 512 KB); the answer is
 *                                              "file_content" (at once)
 *   { type: "write_file", path, text, baseMtime, force? }   replaces the text of an existing file of the
 *                                              project's folders (the editor's autosave). Refused as a
 *                                              "conflict" when the file's modified time is not `baseMtime`
 *                                              (the one of the "file_content" the editor started from, or of
 *                                              the last "file_saved"), unless `force`; the answer is
 *                                              "file_saved" (at once)
 *   { type: "create_path", path, name, dir? }   a new empty file (a folder with `dir`) called `name` in the
 *                                              folder `path` of the project's folders; never replaces anything
 *   { type: "move_path", path, to }            moves a file or folder of the project into its folder `to`
 *                                              (same name); never replaces anything
 *   { type: "rename_path", path, name }        gives a file or folder of the project a new name in its folder;
 *                                              never replaces anything
 *   { type: "trash_path", path }               deletes a file or folder of the project: for good when git has
 *                                              all of it as it is (git brings it back), else to the Trash
 *                                              (a project folder itself is not moved or trashed); the answer
 *                                              to these three is "path_op" (at once), and the folders
 *                                              concerned follow as "dir_listing"
 *   { type: "list_dir", path }                 a folder of the project's folders (the working one
 *                                              and the linked ones, also by real path): the answer
 *                                              is "dir_listing" (at once)
 *   { type: "list_files" }                     the files of the folders of the session on screen
 *                                              (its worktrees, if any; not the project's own folder,
 *                                              Tango's), for the search palette; the
 *                                              answer is "file_list" (at once)
 *   { type: "add_bookmark", path } / { type: "remove_bookmark", path }   the user bookmarks a file
 *                                              or folder of the project for the conversation on
 *                                              screen, or removes one (its agent's replies do not
 *                                              add a removed one again); "bookmarks" follows (at once)
 *   { type: "open_path", path }                a path the user clicked in a reply, as the agent
 *                                              wrote it (relative ones in its folder, "~", ":line"):
 *                                              bookmarked if it is not yet; the answer is
 *                                              "path_opened" (at once)
 *   { type: "seen_bookmarks" }                 the user saw the Bookmarks tab: none is new any more
 *                                              ("bookmarks" follows; at once)
 *   { type: "refresh_changes", quiet? }        send "changes" again (at once); with `quiet` only when they differ
 *   { type: "select_repo", root }              point the Git panel (changes, diffs, history,
 *                                              stash, branch, commit, ...) at this repository of
 *                                              "repos"; the answer is "git", "changes", "repos".
 *                                              A new folder or conversation goes back to the default
 *   { type: "get_project_folders" }            the folder and its project's folders, with the
 *                                              repositories under them (answer "project_folders")
 *   { type: "refresh_repos" }                  look for repositories under the folder again and
 *                                              send "repos" (at once)
 *   { type: "refresh_lists", connectorId }     ask that agent for its models and its global agent
 *                                              configs with a process of its own, in the home folder
 *                                              (at once, also while a reply runs); answered with
 *                                              "models", "agents" and "lists_refreshed"
 *   { type: "set_settings", settings }         store these app settings in settings.json (the
 *                                              others stay); answered with "settings" (at once).
 *                                              Stored only: interactive replies and auto-approve
 *                                              apply through set_choices and set_auto_approve
 *   { type: "get_log", all? }                  the latest commits, of the current branch or (all)
 *                                              of every branch and tag (answer "log"; at once,
 *                                              also while a reply runs)
 *   { type: "get_stashes" }                    the stashes ("stashes"; at once, also while a reply runs)
 *   { type: "stash", files, message }          stash exactly these changed files (paths as in
 *                                              "changes"; new files too) under this message
 *                                              (may be empty); the answer is "stash_result"
 *   { type: "stash_action", action, index, hash }   apply | pop | drop the stash at index; hash
 *                                              must be the one the UI saw there ("stash_result")
 *   { type: "get_commit", hash }               the files a commit changed ("commit_files")
 *   { type: "get_commit_diff", hash, path }    the diff of one of them ("commit_diff")
 *   { type: "commit", files, message, parts? }   commit exactly these changed files (paths as in
 *                                              "changes") with this message; parts: [{ path,
 *                                              blocks, total }] commits only these blocks of
 *                                              changes (0 = first of `total`) of a modified file
 *                                              in files; the answer is
 *                                              "commit_result", then "git" and "changes"
 *   { type: "discard", files }                 throw away the changes of these changed files
 *                                              (back to the last commit; new files are deleted);
 *                                              the answer is "discard_result", then "changes"
 *   { type: "create_project", name, folder?, location? }   a project with a folder of its own
 *                                              in the projects folder (app setting projectsFolder,
 *                                              else ~/TangoProjects), `folder` linked to it if
 *                                              given; with `location` (a blank project) the folder
 *                                              <location>/<name> is made and linked (refused if it
 *                                              exists);
 *                                              answered with "projects" (project-store.ts); with
 *                                              open: true, then work in it, in a new session of
 *                                              the agent on screen ("conversation", "cwd")
 *   { type: "rename_project", id, name }       its name; "projects"
 *   { type: "delete_project", id }             forget it and delete Tango's folder of it (the
 *                                              linked folders stay, a blank project's work folder
 *                                              too); not while sessions start in its folder;
 *                                              "projects". Worked in it: on
 *                                              to the project of the newest session (as set_cwd)
 *   { type: "add_project_folder", id, path }   a folder the user trusts: its agents may work there
 *                                              too (ACP additionalDirectories); "projects", then
 *                                              the session on screen in it starts again with them
 *                                              (not while it replies: from its next start)
 *   { type: "remove_project_folder", id, path }   take it out again (nothing is deleted); the same
 *   { type: "open_session", connectorId, sessionId }   open a saved session from "sessions", in
 *                                              its folder ("cwd" first if that differs)
 *   { type: "fork", point }                    copy the conversation on screen up to and including
 *                                              the turn of a "fork_point" into a new session of its
 *                                              agent (ACP session/fork), which is stored and opened
 *                                              like open_session; not while it replies
 *   { type: "rename_session", connectorId, sessionId, title }   the user's own name for it
 *   { type: "archive_session", connectorId, sessionId, archived }   move it to the Archived group
 *                                              of the sidebar (true) or back out of it (false); a
 *                                              turn that ends takes it out of Archived too; one with
 *                                              worktrees loses them when nothing would be lost
 *                                              (made again when it opens), else "worktree_check"
 *   { type: "set_worktree", enabled }          new sessions start in new worktrees of the
 *                                              project's repositories (worktrees.ts), made with
 *                                              their first prompt (the session starts again in
 *                                              them first); answered with "worktree_mode"
 *   { type: "delete_session", connectorId, sessionId }   remove it from the list and, if the agent
 *                                              can, from the agent's history; a reply it runs is
 *                                              stopped; the one on screen is replaced by a new one
 *   { type: "permission_response", id, optionId }   answer a permission_request (null = cancel);
 *                                              handled at once, not after the running prompt
 *   (a "prompt" sent while the session replies is queued; it goes out when the reply ends)
 *   { type: "remove_queued", id }              take a queued message back out (handled at once)
 *   { type: "set_choices", enabled }           whether prompts of this connection tell the agent
 *                                              about the blocks the app turns into buttons and
 *                                              fields: ```choices, ```input, ```replies
 *                                              (choicesNote; off until the UI turns it on).
 *                                              Every prompt also asks for a ```title block (titleNote,
 *                                              whatever this is set to). A reply's ```title block
 *                                              names the session when its
 *                                              turn ends (unless the user renamed it): "sessions"
 *   { type: "set_auto_approve", kinds, mcp }   permission requests Tango answers itself with the
 *                                              agent's "allow once": kinds = tool kinds ("read",
 *                                              "edit", "execute", "fetch", "other"), mcp = MCP
 *                                              servers by connector id ({ claude: ["jira"] }); an
 *                                              MCP tool follows its server only. Applies to later
 *                                              requests; none until the UI sends it (auto-approve.ts)
 *   { type: "cancel" }                         stop the running prompt (handled at once); it
 *                                              ends with turn_end { stopReason: "cancelled" }
 *   { type: "cancel_subagent", id }            stop one subagent of the session on screen (handled
 *                                              at once; only when its "subagent" has canCancel);
 *                                              the reply goes on
 * Server → UI:
 *   { type: "hello", connectors: [{ id, name, agentOption? }], cwd, settings }   agentOption: the id
 *                                              of the setting that picks one of the agent's agent
 *                                              configs; settings: the app settings of
 *                                              settings.json (settings-store.ts; a missing key is
 *                                              not stored yet)
 *   { type: "settings", settings }             all app settings, after any connection changed them
 *   { type: "session", connectorId, sessionId,
 *     options: [{ id, name, description?, category, choices: [{ id, name, description? }],
 *                 currentId }] }
 *                                              after start and whenever a value changes: the
 *                                              agent's settings in its order, labelled by it
 *                                              (category: ACP "mode", "model", "thought_level",
 *                                              ... or null); none = the agent offers none
 *   { type: "sessions", sessions: [{ connectorId, id, cwd, title, updatedAt, preview, branch,
 *     contextPercent, unread, archived, turnStarted, state }] }
 *                                              the sessions started in Tango, of all connectors,
 *                                              newest first (cwd = where it opens; title = from
 *                                              a ```title block or the user, null until then; preview =
 *                                              the opening of its last reply, branch = the git
 *                                              branch when its last turn ended, contextPercent =
 *                                              how full its context window was last, each null if
 *                                              unknown; unread = a turn ended while another session
 *                                              was on screen, and it has not been opened since; archived = the user archived it; turnStarted = when its running reply started (ms), else null;
 *                                              state =
 *                                              "running" while it replies, "waiting" while it
 *                                              waits for a permission answer, "error" when its
 *                                              last turn failed, else null); after
 *                                              hello, the first prompt, each turn, permission
 *                                              request and answer, title change and move
 *   { type: "projects", projects: [{ id, name, root, folders, own? }] }   all projects, after hello
 *                                              and after each change; every folder with sessions
 *                                              has one (made on the fly, named after the folder)
 *   { type: "commands", commands: [{ name, description, hint }] }   the agent's slash commands
 *                                              (sent in a prompt as "/name input")
 *   { type: "models", agents: { [connectorId]: { choices: [{ id, name, description? }], updatedAt } } }
 *                                              every agent's model list as it last reported it
 *                                              (models.json); after hello and when a list changes
 *   { type: "agents", agents: { ... } }        the same for each agent's global agent configs (the
 *                                              values of its agentOption; agents.json), from
 *                                              refresh_lists only (a session may list project agents)
 *   { type: "lists_refreshed", connectorId, error? }   a refresh_lists ended (error: why it failed)
 *   { type: "plan", entries: [{ content, status }] }   the agent's task list (the whole list)
 *   { type: "usage", percent, used, size, cost, model?, parts? }   how full the context window
 *                                              is (0–100), in tokens too if known (else null), the
 *                                              session's cost { amount, currency } or null, the
 *                                              model, and what fills it ([{ name, tokens, percent }]);
 *                                              also the last one known when a session is opened
 *   { type: "quota", connectorId, pools: [{ label, state, meters: [{ label, usedPercent,
 *     resetsAt, status }] }] }                 the account's plan limits (Claude Code: 5-hour and
 *                                              weekly), sent again with each "session" of that agent
 *   { type: "history", messages }              an opened session's stored transcript (messages
 *                                              of the types below), then "history_shown"; the
 *                                              agent starts out of sight. "history_reset" then
 *                                              "history" again: its own history replaces the copy
 *   { type: "conversation", sessionId }        a new (null) or opened session replaces the
 *                                              conversation; an opened one replays its history
 *                                              (user_text, agent_text, agent_thought, tool_call), then "session".
 *                                              A session left while it replies (or waits for an
 *                                              answer) works on in the background and ends with
 *                                              its reply; opened again meanwhile, what happened so
 *                                              far is sent again (also permission_request and
 *                                              permission_answered), then "session", then
 *                                              "turn_start", and the reply goes on live
 *   { type: "changes", repo, files, truncated }   the changed files of the repository the Git panel
 *                                              shows (repo: the folder git ran in; git status;
 *                                              files: [{ path, status M|A|D|?|U, added, removed,
 *                                              mtime }], null outside a repo); sent when they
 *                                              change: after each finished tool call, about
 *                                              every 1.5 s while a reply runs, and after it
 *   { type: "commit_result", hash, subject }   the commit was made; or { error } (a hook failed,
 *                                              no identity set, ...): an answer, not an "error"
 *                                              message, which would stop a running reply in the UI
 *   { type: "discard_result", files }          those files' changes were thrown away; or { error }
 *   { type: "diff", path, text, binary, partial }   answer to get_diff: unified diff with the whole
 *                                              file as context (partial = only a few lines
 *                                              around each change); { path, error } if it failed
 *   { type: "log", commits, width, truncated }   answer to get_log: commits [{ hash, short,
 *                                              author, time (s), subject, parents, refs: [{ name,
 *                                              kind head|branch|remote|tag }], graph: { column,
 *                                              top, through, bottom } }], newest first, at most
 *                                              100; width = columns of the graph; or { error }
 *   { type: "stashes", stashes }               answer to get_stashes, and after each stash change:
 *                                              [{ index, hash, message, branch, time (s) }] newest
 *                                              first; or { error }. Their files and diffs: get_commit
 *                                              / get_commit_diff with the stash's hash
 *   { type: "stash_result", action: "stash"|"apply"|"pop"|"drop", message }   it worked; or { action,
 *                                              error } (conflict, changed list, ...): an answer, not
 *                                              an "error" message; "stashes", "git" and "changes"
 *                                              follow
 *   { type: "commit_files", hash, files, truncated, message }   answer to get_commit (files as in
 *                                              "changes", mtime null; message: the full commit
 *                                              message); or { hash, error }
 *   { type: "commit_diff", hash, path, text, binary, partial }   answer to get_commit_diff, like
 *                                              "diff"; or { hash, path, error }
 *   { type: "cwd", path }                      the directory changed; the session restarts there
 *   { type: "project_folders", folder, entries: [{ folder, path, nested, repo, branch, worktree, main }] }
 *                                              folder = the listed folder, path = where it is for this
 *                                              session (its worktree), nested = a repository under it,
 *                                              main = { branch } of the folder itself when path is
 *                                              the session's worktree of it, else null
 *   { type: "repos", repos, selected, folderRepo }   the repositories of the conversation: the folder's
 *                                              own, those in the folders one or two levels under
 *                                              it, and those its agent changed files in
 *                                              (StoredSession.repos); repos: [{ root, name, branch,
 *                                              files, added, removed, truncated, changes }]
 *                                              (changes: the files as in "changes"); selected = the
 *                                              root the Git panel shows (null: none); folderRepo =
 *                                              the root of the folder's own repository (null: the
 *                                              folder is in none). Sent when it
 *                                              differs, after each lookup of "changes"
 *   { type: "files", files }                   the files of the project's folders outside git that
 *                                              its agent wrote or read (the Files panel's marks;
 *                                              files in a repository have git's, in "repos"):
 *                                              [{ path, name, dir, exists, size, mtime, written?,
 *                                              created?, read? }]: edit and read tool calls, files
 *                                              seen written in the folders during a reply
 *                                              (StoredSession.files). Sent when it differs: after
 *                                              each lookup of "changes", and when one is added
 *   { type: "bookmarks", bookmarks: [{ path, dir, new? }] }   the Bookmarks tab of the conversation on
 *                                              screen: what a ```bookmarks block of its agent's
 *                                              replies (reply-bookmarks.ts) or the user bookmarked,
 *                                              oldest first, those that exist now (new: its agent
 *                                              added it and the user has not seen it, until
 *                                              seen_bookmarks); when it opens
 *                                              and when they change (StoredSession.bookmarks).
 *                                              get_file, write_file and list_dir take them and
 *                                              what is in a bookmarked folder
 *   { type: "path_opened", path, resolved, dir }   answer to open_path: path as sent, resolved = the
 *                                              absolute path (now a bookmark); or { path, error }
 *   { type: "file_list", folders: [{ root, files }], truncated, error? }   answer to list_files:
 *                                              files relative to their folder's root ("/"), what git
 *                                              lists in a repository, at most 50 000 in all
 *                                              (file-list.ts)
 *   { type: "file_content", path, text, binary, truncated, mtime }   answer to get_file (mtime: modified
 *                                              time in ms); or { path, error }
 *   { type: "file_saved", path, mtime }        answer to write_file; or { path, error, conflict? }
 *   { type: "path_op", op: "create" | "move" | "rename" | "trash", path, dir, to?, error? }   answer to
 *                                              create_path (path: the new one), move_path and rename_path
 *                                              (path: the old one, to: the new one) and trash_path; or
 *                                              { path, error }
 *   { type: "dir_listing", path, entries: [{ name, dir, link? }], truncated }   answer to list_dir,
 *                                              folders first; .git and .DS_Store left out; or
 *                                              { path, error }
 *   { type: "git", branch, branches, remoteBranches, sync }   git branch of the directory
 *                                              (short hash when detached, null outside a repo),
 *                                              its local branches, the remote branches without a
 *                                              local one ("origin/feat") and the upstream state
 *                                              { upstream, ahead, behind, hasRemote }; after
 *                                              hello, each directory change, each turn and
 *                                              switch_branch
 *   { type: "branch_result", branch }          the branch was created; or { error } (invalid or
 *                                              taken name, ...): an answer, not an "error" message
 *   { type: "worktree_mode", enabled }         whether new sessions start in new worktrees (off
 *                                              again when a prompt could not make them)
 *   { type: "worktree_check", branch, problems }   an archived session kept its worktrees: why
 *   { type: "sync_result", action: "fetch"|"pull"|"push", message }   it worked (git's last line); or
 *                                              { action, error }: an answer, not an "error" message
 *   { type: "user_text", text, images? }       user message chunk (only in a replay)
 *   { type: "user_image", image }              an image of one (only in a replay)
 *   { type: "agent_text", text }               streamed reply chunk
 *   { type: "agent_thought", text }            streamed chunk of the model's reasoning (only
 *                                              some models send it; also in a replay)
 *   { type: "tool_call", id, title, kind, status, command, output, exitCode, diffs, truncated }
 *                                              a tool call started or changed (whole state)
 *   { type: "subagent", id, parent, title, description, state, stopReason, error, canCancel,
 *     task, result }                           a subagent (helper agent the agent started) was
 *                                              announced or changed (whole state): parent = the
 *                                              subagent that started it, or null; description =
 *                                              its agent type (Claude Code); state = "running" |
 *                                              "idle" (+ stopReason, error) | "requires_action" |
 *                                              "unknown" | null; task / result = the latest message
 *                                              to / from it. Its own work comes as agent_text,
 *                                              agent_thought, user_text, tool_call and
 *                                              permission_request messages with `subagent: id`;
 *                                              without it they are the session's own agent's
 *   { type: "permission_request", id, toolCallId, title, kind, command, proposal,
 *     options: [{ id, name, kind }], mcpServer, subagent }
 *                                              mcpServer: the MCP server of the tool, when the
 *                                              agent names it (Claude Code), else null
 *                                              proposal (file edits): the change as a diff against
 *                                              the file now { path, displayPath, isNew, text,
 *                                              partial, added, removed, note, error }, or null
 *                                              the agent waits until the UI answers
 *   { type: "permission_closed", id }          the request was withdrawn (e.g. session ended)
 *   { type: "turn_end", stopReason }           the reply is complete
 *   { type: "fork_point", point }              the conversation can be forked here (see "fork"):
 *                                              after a turn, live and in a replay; only when the
 *                                              agent can fork (Kiro: once it named the turn's message)
 *   { type: "agent_switched", connectorId, name }   the conversation moved to that agent here (a
 *                                              divider); stored with the conversation
 *   { type: "connector_changed", connectorId, sessionId }   the session on screen is now this
 *                                              session of another connector (after switch_connector);
 *                                              "session" follows
 *   { type: "queue", items: [{ id, text, images }] }   the messages waiting to be sent
 *   { type: "queued_sent", text, images? }     a queued message is sent now; its reply follows
 *   { type: "queue_returned", items }          stopped or failed: the queued messages were not
 *                                              sent and are given back
 *   { type: "turn_start" }                     the session shown again is still replying
 *   { type: "permission_answered", id, optionId, auto? }   how a permission_request was
 *                                              answered: sent when a session is shown again, and
 *                                              right after the request when set_auto_approve
 *                                              answered it (auto: true)
 *   { type: "error", message, connectorId? }   connectorId: that connector could not start
 *     resetsAt?                                a usage limit of the plan is reached until then
 */
export type ClientMessage =
  | { type: "start"; connectorId: string }
  | { type: "prompt"; connectorId: string; text: string; images?: Image[] }
  | { type: "set_option"; optionId: string; value: string }
  | { type: "set_cwd"; path: string }
  | { type: "new_session"; connectorId: string }
  | { type: "switch_connector"; connectorId: string; modelId?: string }
  | { type: "open_session"; connectorId: string; sessionId: string }
  | { type: "fork"; point: number }
  | { type: "rename_session"; connectorId: string; sessionId: string; title: string }
  | { type: "archive_session"; connectorId: string; sessionId: string; archived: boolean }
  | { type: "set_worktree"; enabled: boolean }
  | { type: "delete_session"; connectorId: string; sessionId: string }
  | { type: "switch_branch"; branch: string }
  | { type: "create_branch"; name: string }
  | { type: "fetch" }
  | { type: "pull" }
  | { type: "push" }
  | { type: "get_diff"; path: string; repo?: string }
  | { type: "get_file"; path: string }
  | { type: "write_file"; path: string; text: string; baseMtime: number | null; force?: boolean }
  | { type: "create_path"; path: string; name: string; dir?: boolean }
  | { type: "move_path"; path: string; to: string }
  | { type: "rename_path"; path: string; name: string }
  | { type: "trash_path"; path: string }
  | { type: "list_dir"; path: string }
  | { type: "refresh_changes"; quiet?: boolean }
  | { type: "select_repo"; root: string }
  | { type: "refresh_repos" }
  | { type: "get_project_folders" }
  | { type: "refresh_lists"; connectorId: string }
  | { type: "set_settings"; settings: AppSettings }
  | { type: "get_log"; all?: boolean }
  | { type: "get_stashes" }
  | { type: "stash"; files: string[]; message: string }
  | { type: "stash_action"; action: "apply" | "pop" | "drop"; index: number; hash: string }
  | { type: "get_commit"; hash: string }
  | { type: "get_commit_diff"; hash: string; path: string }
  | { type: "commit"; files: string[]; message: string; parts?: CommitPart[] }
  | { type: "discard"; files: string[] }
  | { type: "permission_response"; id: string; optionId: string | null }
  | { type: "cancel" }
  | { type: "remove_queued"; id: string }
  | { type: "set_choices"; enabled: boolean }
  | { type: "set_auto_approve"; kinds: unknown; mcp: unknown }
  | { type: "cancel_subagent"; id: string }

export interface AgentSocketOptions {
  connectors: Connector[]
  /** Initial working directory the agents are started in. */
  cwd: string
  /** The sessions started in Tango (the sidebar). */
  sessionStore: SessionStore
  /** Each agent's model list and its global agent configs, for the settings. */
  modelCache: ChoiceCache
  agentCache: ChoiceCache
  /** Each agent's last reported settings, shown by the pickers while a new session starts. */
  optionsStore: SessionOptionsStore
  /** The agent processes, shared by the server's connections (one per connector where it can be). */
  processes?: AgentProcesses
  /** Where agents are asked for their global agent configs (refresh_lists). Defaults to ~. */
  homeDir?: string
  /** The app settings (settings.json). */
  settingsStore: SettingsStore
  /** Copies of the sessions' conversations, shown at once when a session is opened. */
  transcriptStore: TranscriptStore
  /** The projects: a session's extra folders are its project's. */
  projectStore: ProjectStore
}

/** An agent that could not start; the UI shows it with that agent. */
class StartError extends Error {
  constructor(
    readonly connectorId: string,
    message: string
  ) {
    super(message)
  }
}

/**
 * Put before the first prompt after a session was moved to another folder: agents keep the
 * folder a session was created in in its context (Kiro: "The workspace root is: …"), and there
 * is no request to change it. The UI hides it in replayed history (web/src/lib/agent.ts).
 */
/** A commit made from the Changes panel, which the agent did not see (the app ran git). */
export interface MadeCommit {
  hash: string
  subject: string
  files: string[]
}

/**
 * Put before the next message to the agent after the user committed from the Changes panel: the
 * app runs `git commit` itself, outside the session, so the agent would not know. Hidden in
 * replayed history like folderNote (web/src/lib/agent.ts). Text from the user is kept from closing
 * the note.
 */
export function commitNote(commits: MadeCommit[]) {
  const plain = (text: string) => text.replaceAll("<", "‹")
  const lines = commits.map((commit) => {
    const shown = commit.files.slice(0, 6).map(plain).join(", ")
    const more = commit.files.length > 6 ? `, and ${commit.files.length - 6} more` : ""
    return `- ${commit.hash} "${plain(commit.subject)}" (${shown}${more})`
  })
  return (
    "<tango-context>Since your last message the user committed with git; the app did it, " +
    `not you:\n${lines.join("\n")}\nThose files are no longer uncommitted.</tango-context>\n\n`
  )
}

/**
 * Put before every prompt while the UI shows the agent's blocks (web/src/lib/reply-blocks.ts):
 * ```choices (pick between options), ```input (a value) and ```replies (quick answers). Sent each
 * time, not once, so it stays in view in long sessions and after the agent compacts its history.
 * Hidden in replayed history like folderNote. The text is in server/prompts/interactive-replies.md.
 * The conversation's name has a note of its own, `titleNote`.
 */
export function choicesNote() {
  return INTERACTIVE_NOTE + "\n\n"
}

/**
 * Put after the user's text of every prompt (not before a slash command), whether or not
 * interactive replies are on: the last thing the agent reads. Without a title it requires a
 * ```title block in the reply (server/prompts/title-new.md); with one it names it and allows a new
 * one when the topic changed (title-current.md). `titleFromReply` stores the block. Hidden in
 * replayed history (the trailing notes of handover.ts, search.ts and web/src/lib/agent.ts).
 */
export function titleNote(currentTitle?: string | null) {
  // One line; not the hidden notes some old titles start with.
  const current = /<(tango|my-code)-context>/.test(currentTitle ?? "")
    ? null
    : currentTitle?.replace(/\s+/g, " ").replace(/"/g, "'").trim()
  // A function, so "$" in a title is not read as a replacement pattern.
  const note = current ? TITLE_CURRENT_NOTE.replace("{{title}}", () => current) : TITLE_NEW_NOTE
  return "\n\n" + note
}

/**
 * The text of a note in server/prompts/. The leading comment (what the file is, a license) is not
 * sent. The folder is outside src/, so tsc does not copy it; it sits one level above both src/
 * (tsx in development) and dist/ (the build), and scripts/package.mjs copies it.
 */
const readNote = (name: string) =>
  readFileSync(path.resolve(import.meta.dirname, "../prompts", name), "utf8")
    .replace(/^<!--[\s\S]*?-->\s*/, "")
    .trimEnd()

const INTERACTIVE_NOTE = readNote("interactive-replies.md")
const TITLE_NEW_NOTE = readNote("title-new.md")
const TITLE_CURRENT_NOTE = readNote("title-current.md")

/** How the agent should behave (the writing rules), with every prompt; server/prompts/behaviour.md. */
export const behaviourNote = readNote("behaviour.md") + "\n\n"

/** The ```bookmarks block, with every prompt; server/prompts/bookmarks-note.md. */
export const bookmarksNote = readNote("bookmarks-note.md") + "\n\n"

/** A session in a project with a folder of its own: that folder is Tango's (server/prompts/project-note.md). */
export const projectNote = readNote("project-note.md") + "\n\n"

export function folderNote(folder: string) {
  return (
    `<tango-context>The working directory is now ${folder}. Use it as the workspace root; ` +
    `the workspace root in your session context is out of date.</tango-context>\n\n`
  )
}

/** Put before the first prompt of a session that works in new worktrees (worktrees.ts). */
export function worktreeNote(tree: Worktree) {
  const lines = tree.repos.map((r) => `- ${r.path} (a worktree of ${r.repo})`).join("\n")
  return (
    `<tango-context>This session works in new git worktrees, all on the branch ${tree.branch}:\n${lines}\n` +
    "Make your changes there. The original folders are other work; leave them alone. A new worktree " +
    "has only the files git tracks: no installed dependencies, build output or ignored files such as " +
    ".env. Install or copy what you need before you build or test.</tango-context>\n\n"
  )
}

/**
 * The project's extra folders changed since the session was created, and its agent does not tell
 * its model (Connector.foldersOnlyAtStart): they are in its tools, by these paths.
 */
export function foldersNote(folders: string[]) {
  return folders.length > 0
    ? `<tango-context>Besides the working directory, this project has these folders, which are part ` +
        `of your workspace (your search tools cover them): ${folders.join(", ")}. The workspace ` +
        `folders in your session context are out of date.</tango-context>\n\n`
    : `<tango-context>This project has no folders besides the working directory any more; the ` +
        `workspace folders in your session context are out of date.</tango-context>\n\n`
}

/** The same folders, in any order. */
function sameFolders(a: unknown, b: string[]) {
  const known = Array.isArray(a) ? a.filter((f): f is string => typeof f === "string") : []
  return known.length === b.length && b.every((f) => known.includes(f))
}

/** A conversation's Files panel lists at most this many files. */
const MAX_WORK_FILES = 500
/** The Files panel's tree lists at most this many entries of a folder. */
const MAX_DIR_ENTRIES = 2000
/** Left out of the tree, as in VS Code (everything else shows, git-ignored files too). */
const HIDDEN_ENTRIES = new Set([".git", ".DS_Store"])
/** The Files panel shows at most this much of a file. */
const MAX_FILE_BYTES = 512 * 1024

/** How often the changed files are looked up while a reply runs. */
const CHANGES_POLL_MS = 1500
/** How long an agent may take to start and report its lists (refresh_lists). */
const LISTS_TIMEOUT_MS = 60_000
/** A finished tool call is followed by a lookup after this pause (several often come at once). */
const CHANGES_DEBOUNCE_MS = 300
/** Git is looked at again at most this often after events in the project's folders. */
const STATUS_THROTTLE_MS = 500

/** A live agent session of a connection (see `view` and `background` in handleAgentSocket). */
interface Slot {
  /** Its worktrees are still being looked up or made again. */
  placing: boolean
  /** Set once the agent has started. */
  session: AgentSession | undefined
  /** The messages sent for it (or that would have been, in the background), to show it again. */
  log: Array<Record<string, unknown>>
  /** Its unanswered permission requests by id. */
  asks: Map<string, (optionId: string | null) => void>
  /** The folder its context does not know yet (see folderNote), told with the next prompt. */
  folderNote: string | null
  /** The agent that held the conversation before this one: it is told the conversation (handover.ts) with its first prompt. */
  handoverFrom: string | null
  /** That record, made when the prompt came in (without it), told with the prompt that is sent. */
  handoverNote: string | null
  /** The extra folders it started with (ACP additionalDirectories). */
  folders: string[]
  /** The project folder it belongs to (the connection's cwd when it started; its agent's cwd may be a worktree). */
  root: string
  /** The worktrees it works in instead of the project's repositories (worktrees.ts). */
  worktree?: Worktree
  /** Its worktrees are new: the agent is told so with the next prompt (worktreeNote). */
  worktreeNote?: boolean
  /** It was archived while open: its worktrees go when it closes, if nothing would be lost. */
  removeOnClose?: boolean
  /** Its model does not know its extra folders (see foldersNote): told with the next prompt. */
  foldersNote: string[] | null
  /** It starts in a project's own folder, Tango's: every prompt says so (projectNote). */
  ownFolder?: boolean
  /** A reply is running. */
  busy: boolean
  /** Messages sent meanwhile, to send when it ends. */
  queue: Array<{ id: string; text: string; images: Image[] }>
  /** Latest state the agent reported, by message type (sent again when shown again). */
  state: Map<string, Record<string, unknown>>
  /** Roots of the repositories its agent changed files in (StoredSession.repos). */
  repos: string[]
  /** Its working set, by absolute path (StoredSession.files; the Files panel). */
  files: Map<string, WorkFile>
  /** Files a running tool call may write that did not exist when it started (they are created). */
  missing: Set<string>
  /** When the running (or last) reply started (ms), to tell which files a shell command changed. */
  turnStarted: number
  /** Sees the files written in its folder while a reply runs (scripts name none). */
  watch?: WriteWatch
  /** Its Bookmarks tab, in the order they were added (StoredSession.bookmarks). */
  bookmarks: string[]
  /** Those the user removed (StoredSession.unbookmarked). */
  unbookmarked: string[]
  /** Those its agent added that the user has not seen yet (StoredSession.newBookmarks). */
  newBookmarks: string[]
  /** Changed before its agent had started: stored once it has. */
  bookmarksUnsaved?: boolean
}

/** A conversation has at most this many bookmarks. */
const MAX_BOOKMARKS = 100
/** It remembers at most this many removed ones (the oldest are forgotten). */
const MAX_UNBOOKMARKED = 200

/** Paths stored with a session (absolute ones only). */
function readPathList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((p): p is string => typeof p === "string" && path.isAbsolute(p)))].slice(-max)
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
const MAX_IMAGES = 8
/** Base64 length of an image of about 5 MB, the most agents take. */
const MAX_IMAGE_CHARS = 7_000_000

function readImages(value: unknown): Image[] {
  if (value === undefined) return []
  const ok =
    Array.isArray(value) &&
    value.length <= MAX_IMAGES &&
    value.every(
      (i) => IMAGE_TYPES.has(i?.mimeType) && typeof i.data === "string" && i.data.length <= MAX_IMAGE_CHARS
    )
  if (!ok) throw new UserError(`Attach at most ${MAX_IMAGES} PNG, JPEG, GIF or WebP images of 5 MB each`)
  return (value as Image[]).map(({ mimeType, data }) => ({ mimeType, data }))
}

/** Kiro's message ids stored with a session (sessions.json may have been edited by hand). */
function readMessageIds(value: unknown): MessageId[] {
  if (!Array.isArray(value)) return []
  return value.filter((m): m is MessageId => typeof m?.id === "string" && typeof m?.hash === "string")
}

/** The repository roots stored with a session (absolute paths only). */
function readRepos(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((r): r is string => typeof r === "string" && path.isAbsolute(r))
}

/** The working set stored with a session; a plain path (an older entry) was written. */
function readWorkFiles(value: unknown): Map<string, WorkFile> {
  const files = new Map<string, WorkFile>()
  if (!Array.isArray(value)) return files
  for (const entry of value) {
    const file: WorkFile | null =
      typeof entry === "string"
        ? { path: entry, written: true }
        : typeof entry?.path === "string"
          ? {
              path: entry.path,
              ...(entry.written === true ? { written: true } : {}),
              ...(entry.created === true ? { created: true } : {}),
              ...(entry.read === true ? { read: true } : {}),
            }
          : null
    if (file && path.isAbsolute(file.path) && files.size < MAX_WORK_FILES) files.set(file.path, file)
  }
  return files
}

/** The files a finished tool call read (read tools name them), as absolute paths. */
function readPaths(call: ToolCallInfo, base: string): string[] {
  if (call.kind !== "read" || !call.path) return []
  const file = call.path.startsWith("file://") ? call.path.slice(7) : call.path
  return [path.resolve(base, file)]
}

/** Files a finished tool call changed, with whether it created them (no old text in its diff). */
function writtenPaths(call: ToolCallInfo, base: string): Array<{ file: string; created: boolean }> {
  const resolve = (file: string) => path.resolve(base, file.startsWith("file://") ? file.slice(7) : file)
  const created = new Set(call.diffs.filter((d) => d.oldText === null).map((d) => resolve(d.path)))
  return changedPaths(call, base).map((file) => ({ file, created: created.has(file) }))
}

/** Files a finished tool call changed (or names, for tools that change files), as absolute paths. */
function changedPaths(call: ToolCallInfo, base: string): string[] {
  const editing = call.kind === "edit" || call.kind === "delete" || call.kind === "move"
  const files = [...call.diffs.map((d) => d.path), ...(editing && call.path ? [call.path] : [])]
  return [...new Set(files.map((file) => path.resolve(base, file.startsWith("file://") ? file.slice(7) : file)))]
}

/** The messages of a session that make up its conversation (kept to show it again). */
const LOGGED = new Set([
  "user_text",
  "user_image",
  "agent_text",
  "agent_thought",
  "queued_sent",
  "tool_call",
  "subagent",
  "permission_request",
  "permission_closed",
  "turn_end",
  "fork_point",
  "agent_switched",
  "error",
])

const MAX_QUEUED = 10

/**
 * One WebSocket = one conversation: the agent session is reused until the connector, the
 * working directory or the session (new / opened) changes. Agent messages are handled one at a
 * time, in order, so a prompt sent right after `start` waits for the session instead of starting
 * a second one. Git actions have a queue of their own, so they never wait for an agent (a reply
 * can take minutes), and a start that is still under way is called off when the user picks
 * another agent, session or folder.
 */
export function handleAgentSocket(socket: WebSocket, options: AgentSocketOptions) {
  const { connectors, sessionStore, modelCache, agentCache, optionsStore, settingsStore, transcriptStore, projectStore } = options
  const homeDir = options.homeDir ?? os.homedir()
  const processes = options.processes ?? new AgentProcesses()
  let cwd = options.cwd
  /**
   * The live agent sessions. The one on screen is `view` (its AgentSession also in `session`);
   * a session the user leaves while it replies or waits for an answer works on in `background`
   * and is closed when its reply ends. Each keeps what was sent for it, to show it again.
   */
  let view: Slot | undefined
  let session: AgentSession | undefined
  const background = new Set<Slot>()
  /**
   * The id the UI knows an agent session by, where it differs from the agent's own: a session that
   * moved to another agent keeps the one it had (StoredSession.tangoId).
   */
  const uiIds = new WeakMap<AgentSession, string>()
  const uiIdOf = (active: AgentSession) => uiIds.get(active) ?? active.id
  /**
   * The stored session the UI means by this id. An id is the agent's own session id of that
   * connector, or, for a session that moved to another agent, the id it was created with (with
   * any connector: the UI may not know the move yet).
   */
  const storedByUiId = async (connectorId: string, id: string) => {
    const own = await sessionStore.get(connectorId, id)
    if (own) return own
    const moved = await sessionStore.findByUiId(id)
    return moved?.tangoId ? moved : undefined
  }
  let queue = Promise.resolve()
  /** Git actions, in order among themselves, next to the agent's queue. */
  let gitQueue = Promise.resolve()
  /** The agent start under way, to call it off when the user chooses something else. */
  let starting: { controller: AbortController; connectorId: string } | null = null
  /** The socket closed: no agent may start for it any more. */
  let closed = false
  /** The connector whose start a folder change called off: it starts again in the new folder. */
  let interruptedStart: string | null = null
  /** New sessions start in new worktrees of the project's repositories (set_worktree). */
  let worktreeWanted = false
  /** Unanswered permission requests by id; calling one answers it (null = cancel). */
  const pendingPermissions = new Map<string, (optionId: string | null) => void>()
  let nextPermissionId = 1
  let nextQueuedId = 1
  /** Commits the user made from the Changes panel that the agent has not been told about. */
  let pendingCommits: { session: AgentSession; commits: MadeCommit[] } | null = null
  // Whether prompts carry choicesNote ("set_choices").
  let choices = false
  // Which permission requests Tango answers itself ("set_auto_approve").
  let autoApprove = NO_AUTO_APPROVE

  const send = (message: object) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }

  /**
   * The repository the Git panel shows, picked with select_repo; null = the default one (see
   * repoDir). Set back to null when the folder or the conversation changes.
   */
  let selectedRepo: string | null = null
  /** The worktrees whose repositories the Git panel shows (the session on screen's), if any. */
  let gitTree: string | undefined
  /** The repositories of the folder, looked up once per folder (refresh_repos looks again). */
  let workspaceRepos: { folder: string; repos: Promise<string[]> } | null = null
  /** The repository of each folder of a changed file, so a tool call costs no git call twice. */
  const repoOfDir = new Map<string, Promise<string | null>>()
  /** The repository a file is in (by its folder, looked up once), or null. */
  function repoOfFile(file: string) {
    const dir = path.dirname(file)
    let root = repoOfDir.get(dir)
    if (!root) {
      root = gitRepoOf(file)
      repoOfDir.set(dir, root)
    }
    return root
  }

  /**
   * The folder's own repository, then the ones in the folders under it, then the same for each
   * folder linked to its project, as git names their roots.
   */
  function scanWorkspace(force = false) {
    // The session on screen may work in worktrees of the repositories: those are its.
    const tree = view?.worktree
    const key = `${cwd}\n${tree?.id ?? ""}`
    if (force || !workspaceRepos || workspaceRepos.folder !== key) {
      const folder = cwd
      const repos = (async () => {
        const found: Array<string | null> = []
        for (const dir of [folder, ...(await projectFolders(folder))].map((d) => worktreeOf(tree, d))) {
          found.push(await gitRepoRoot(dir), ...(await Promise.all((await findRepos(dir)).map(gitRepoRoot))))
        }
        return [...new Set(found.filter((root): root is string => root !== null))]
      })()
      workspaceRepos = { folder: key, repos }
    }
    return workspaceRepos.repos
  }

  /** The repositories of the conversation on screen: its folder's, then the ones its agent changed files in. */
  async function knownRepos() {
    return [...new Set([...(await scanWorkspace()), ...(view?.repos ?? [])])]
  }

  /** Where the Git panel's git commands run: the picked repository, else the folder's, else the first one known. */
  async function repoDir() {
    if (selectedRepo) return selectedRepo
    return (await gitRepoRoot(worktreeOf(view?.worktree, cwd))) ?? (await knownRepos())[0] ?? cwd
  }

  /**
   * Adds what a finished tool call worked on: the files it wrote or read to the slot's working
   * set (the Files panel), and the repositories of the files it changed.
   */
  async function noteRepos(slot: Slot, call: ToolCallInfo) {
    const base = slot.session?.cwd ?? cwd
    let reposAdded = false
    let filesChanged = false
    const rootOf = (target: string, lookup: (target: string) => Promise<string | null>) => {
      let root = repoOfDir.get(target)
      if (!root) {
        root = lookup(target)
        repoOfDir.set(target, root)
      }
      return root
    }
    const add = (root: string | null) => {
      if (!root || slot.repos.includes(root)) return
      slot.repos.push(root)
      reposAdded = true
    }
    const mark = (file: string, flags: Omit<WorkFile, "path">) => {
      const known = slot.files.get(file)
      if (!known && slot.files.size >= MAX_WORK_FILES) return
      const next: WorkFile = { ...(known ?? { path: file }) }
      if (flags.written) next.written = true
      // Created by its first write only (a later "new file" diff of a file it made is the same).
      if (flags.created && !known?.written) next.created = true
      if (flags.read) next.read = true
      if (JSON.stringify(next) === JSON.stringify(known)) return
      slot.files.set(file, next)
      filesChanged = true
    }
    // Only the project's folders count: what the agent does elsewhere is not followed.
    for (const { file, created } of writtenPaths(call, base)) {
      if (!(await inProject(file, slot))) continue
      const root = await rootOf(path.dirname(file), () => gitRepoOf(file))
      add(root)
      // Files in a repository have git's marks (the Git panel); the Files panel marks the others.
      if (!root) mark(file, { written: true, created: created || slot.missing.delete(file) })
    }
    for (const file of readPaths(call, base)) {
      if (!(await inProject(file, slot))) continue
      if (!(await rootOf(path.dirname(file), () => gitRepoOf(file)))) mark(file, { read: true })
    }
    if (!reposAdded && !filesChanged) return
    await storeWork(slot)
    if (slot !== view) return
    if (reposAdded) void sendRepos()
    if (filesChanged) void sendFiles()
  }

  /**
   * Adds the files seen written in the project's folders (scripts name none) to the slot's working
   * set. The file system decides: written means modified during this reply.
   */
  async function noteFiles(slot: Slot, paths: string[]) {
    let filesChanged = false
    for (const file of paths) {
      if (!(await inProject(file, slot))) continue
      const info = await stat(file).catch(() => null)
      if (!info?.isFile()) continue
      const written = info.mtimeMs >= slot.turnStarted - 1000
      if (!written) continue
      // A file in a repository has git's marks.
      if (await gitRepoOf(file)) continue
      const known = slot.files.get(file)
      if (!known && slot.files.size >= MAX_WORK_FILES) continue
      const next: WorkFile = { ...(known ?? { path: file }), written: true }
      if (!known?.written && info.birthtimeMs > 0 && info.birthtimeMs >= slot.turnStarted - 1000) next.created = true
      if (JSON.stringify(next) === JSON.stringify(known)) continue
      slot.files.set(file, next)
      filesChanged = true
    }
    if (!filesChanged) return
    await storeWork(slot)
    if (slot === view) void sendFiles()
  }

  /**
   * A tool call that has not run yet (pending or in progress): the files it names that do not
   * exist now. When it has run and wrote one of them, it created it (see noteRepos).
   */
  async function noteMissing(slot: Slot, call: ToolCallInfo) {
    const base = slot.session?.cwd ?? cwd
    const targets = call.kind === "edit" && call.path ? [path.resolve(base, call.path)] : []
    for (const target of targets) {
      if (slot.missing.has(target) || slot.files.get(target)?.written) continue
      if (!(await stat(target).catch(() => null))) slot.missing.add(target)
    }
  }

  /** Saves a slot's repositories and working set with its session. */
  async function storeWork(slot: Slot) {
    if (!slot.session) return
    await sessionStore.update(slot.session.connector.id, slot.session.id, {
      repos: slot.repos,
      files: [...slot.files.values()],
    })
  }

  /** What the Files panel shows of a file: the working set's flags and the file now. */
  async function workFile(file: WorkFile) {
    const info = await stat(file.path).catch(() => null)
    return {
      ...file,
      name: path.basename(file.path),
      dir: path.dirname(file.path),
      exists: info?.isFile() ?? false,
      size: info?.isFile() ? info.size : null,
      mtime: info?.isFile() ? Math.round(info.mtimeMs) : null,
    }
  }

  /** The last "files" message, so only differences are sent. */
  let lastFiles = ""
  let filesBusy = false
  let filesAgain = false

  /** Sends the working set of the conversation on screen (the Files panel) when it differs (`force`: also when not). */
  async function sendFiles(force = false) {
    if (force) lastFiles = ""
    if (filesBusy) {
      filesAgain = true
      return
    }
    filesBusy = true
    try {
      do {
        filesAgain = false
        const slot = view
        // Older working sets may hold files in a repository, or outside the project: those stay out.
        const kept = await Promise.all(
          [...(slot?.files.values() ?? [])].map(async (f) =>
            slot && !(await repoOfFile(f.path)) && (await inProject(f.path, slot)) ? f : null
          )
        )
        const files = await Promise.all(kept.filter((f): f is WorkFile => f !== null).map(workFile))
        if (slot !== view || socket.readyState !== socket.OPEN) continue
        const message = { type: "files", files }
        const json = JSON.stringify(message)
        if (json !== lastFiles) {
          lastFiles = json
          send(message)
        }
      } while (filesAgain)
    } finally {
      filesBusy = false
    }
  }

  /** `file` is `root` or in it. */
  const within = (file: string, root: string) => file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

  /**
   * The file is in a folder of the slot's project: its working folder or a linked one. By its
   * path as given or its real path (a lenient test, for the files the agent names).
   */
  async function inProject(file: string, slot: Slot) {
    const roots = [slot.session?.cwd ?? cwd, ...slot.folders]
    const real = await realpath(file).catch(() => file)
    const realRoots = await Promise.all(roots.map((r) => realpath(r).catch(() => r)))
    return [...roots, ...realRoots].some((root) => within(file, root) || within(real, root))
  }

  /** The UI may see this path: it is in a folder of the project on screen, also by its real path (a link out is not). */
  async function shownInProject(file: string) {
    if (!path.isAbsolute(file)) return false
    // Also before an agent started: the project of the working folder. And the session's own
    // folders: its worktrees, when it works in some.
    const own = view?.session ? [view.session.cwd, ...view.folders] : []
    const roots = await Promise.all([cwd, ...(await projectFolders(cwd)), ...own].map((r) => realpath(r).catch(() => r)))
    const real = await realpath(file).catch(() => null)
    return real !== null && roots.some((root) => within(real, root))
  }

  /** The path is a bookmark of the conversation on screen or in a bookmarked folder, also by its real path. */
  async function inBookmarks(file: string) {
    if (!view || !path.isAbsolute(file)) return false
    const real = await realpath(file).catch(() => null)
    if (real === null) return false
    for (const bookmark of view.bookmarks) {
      if (within(real, await realpath(bookmark).catch(() => bookmark))) return true
    }
    return false
  }

  /** Saves a slot's bookmarks with its session (once its agent has started, if it has not). */
  async function storeBookmarks(slot: Slot) {
    if (!slot.session) {
      slot.bookmarksUnsaved = true
      return
    }
    slot.bookmarksUnsaved = false
    await sessionStore.update(slot.session.connector.id, slot.session.id, {
      bookmarks: slot.bookmarks,
      unbookmarked: slot.unbookmarked,
      newBookmarks: slot.newBookmarks,
    })
  }

  /**
   * The paths of a reply's ```bookmarks block join the slot's bookmarks: those that exist in the
   * project, are not bookmarked yet and were not removed by the user.
   */
  async function noteBookmarks(slot: Slot, paths: string[]) {
    let changed = false
    for (const file of paths) {
      if (slot.bookmarks.length >= MAX_BOOKMARKS) break
      if (slot.bookmarks.includes(file) || slot.unbookmarked.includes(file)) continue
      if (!(await inProject(file, slot)) || !(await stat(file).catch(() => null))) continue
      slot.bookmarks.push(file)
      slot.newBookmarks.push(file)
      changed = true
    }
    if (!changed) return
    await storeBookmarks(slot)
    if (slot === view) void sendBookmarks()
  }

  /** add_bookmark / remove_bookmark: the user's own change to the bookmarks of the conversation on screen. */
  async function changeBookmark(file: unknown, add: boolean) {
    const slot = view
    if (!slot || typeof file !== "string" || !path.isAbsolute(file)) return
    const target = path.normalize(file)
    if (add) {
      if (slot.bookmarks.includes(target) || slot.bookmarks.length >= MAX_BOOKMARKS) return
      const allowed = (await inProject(target, slot)) || (await shownInProject(target))
      if (!allowed || !(await stat(target).catch(() => null))) {
        send({ type: "error", message: "Only files and folders of this project can be bookmarked" })
        return
      }
      slot.bookmarks.push(target)
      slot.unbookmarked = slot.unbookmarked.filter((p) => p !== target)
    } else {
      if (!slot.bookmarks.includes(target)) return
      slot.bookmarks = slot.bookmarks.filter((p) => p !== target)
      slot.newBookmarks = slot.newBookmarks.filter((p) => p !== target)
      slot.unbookmarked = [...slot.unbookmarked.filter((p) => p !== target), target].slice(-MAX_UNBOOKMARKED)
    }
    await storeBookmarks(slot)
    if (slot === view) void sendBookmarks()
  }

  /**
   * open_path: a path named in a reply that the user clicked (as the agent wrote it: relative ones
   * in its folder, "~", a ":line" at the end). It is bookmarked if it is not yet, and answered with
   * "path_opened" { path (as sent), resolved, dir } or { path, error }.
   */
  async function openPath(raw: unknown) {
    const slot = view
    const base = { type: "path_opened", path: raw }
    if (!slot || typeof raw !== "string" || !raw.trim()) return
    let file = raw.trim()
    if (file.startsWith("file://")) file = file.slice("file://".length)
    if (file === "~" || file.startsWith("~/")) file = path.join(homeDir, file.slice(1))
    const target = path.resolve(slot.session?.cwd ?? cwd, file)
    // "a.ts:12" or "a.ts:12:3": the file, if that is what exists.
    const candidates = [target, target.replace(/(?::\d+){1,2}$/, "")]
    for (const candidate of candidates) {
      const info = await stat(candidate).catch(() => null)
      if (!info) continue
      if (!(await inProject(candidate, slot)) && !(await shownInProject(candidate))) {
        send({ ...base, error: `${raw} is not in this project.` })
        return
      }
      if (slot !== view) return
      if (!slot.bookmarks.includes(candidate) && slot.bookmarks.length < MAX_BOOKMARKS) {
        slot.bookmarks.push(candidate)
        slot.unbookmarked = slot.unbookmarked.filter((p) => p !== candidate)
        await storeBookmarks(slot)
        void sendBookmarks()
      }
      send({ ...base, resolved: candidate, dir: info.isDirectory() })
      return
    }
    send({ ...base, error: `${raw} does not exist.` })
  }

  /** The last "bookmarks" message, so only differences are sent. */
  let lastBookmarks = ""
  /** Counts the lookups, so an older one that ends late sends nothing. */
  let bookmarksLookup = 0

  /** Sends the bookmarks of the conversation on screen that exist now, when they differ (`force`: also when not). */
  async function sendBookmarks(force = false) {
    if (force) lastBookmarks = ""
    const lookup = ++bookmarksLookup
    const slot = view
    const found = await Promise.all(
      (slot?.bookmarks ?? []).map(async (file) => {
        const info = await stat(file).catch(() => null)
        return info ? { path: file, dir: info.isDirectory(), ...(slot?.newBookmarks.includes(file) ? { new: true } : {}) } : null
      })
    )
    if (slot !== view || lookup !== bookmarksLookup) return
    const message = { type: "bookmarks", bookmarks: found.filter((b) => b !== null) }
    const json = JSON.stringify(message)
    if (json === lastBookmarks) return
    lastBookmarks = json
    send(message)
  }

  /** list_files: the files of the folders of the session on screen (its worktrees, if any), for the search palette. */
  async function sendFileList() {
    const slot = view
    // Not the project's own folder, Tango's: agents do not work there.
    const own = slot?.session ? slot.ownFolder === true : (await projectStore.forRoot(cwd))?.own === true
    const working = slot?.session ? [slot.session.cwd, ...slot.folders] : [cwd, ...(await projectFolders(cwd))]
    const roots = own ? working.slice(1) : working
    try {
      const { folders, truncated } = await listFiles(roots)
      if (slot !== view) return
      send({ type: "file_list", folders, truncated })
    } catch (error) {
      send({ type: "file_list", folders: [], truncated: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** list_dir: one folder of the project for the Files panel's tree, folders first. */
  async function sendDirListing(dir: unknown) {
    const base = { type: "dir_listing", path: dir }
    try {
      if (typeof dir !== "string" || !((await shownInProject(dir)) || (await inBookmarks(dir)))) throw new Error("Not a folder of this project")
      const all = await readdir(dir, { withFileTypes: true })
      const shown = all.filter((e) => !HIDDEN_ENTRIES.has(e.name))
      const entries = await Promise.all(
        shown.slice(0, MAX_DIR_ENTRIES).map(async (entry) => {
          // A link: what it points at (a folder opens like one).
          const info = entry.isSymbolicLink() ? await stat(path.join(dir, entry.name)).catch(() => null) : null
          const isDir = info ? info.isDirectory() : entry.isDirectory()
          return { name: entry.name, dir: isDir, ...(entry.isSymbolicLink() ? { link: true } : {}) }
        })
      )
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      send({ ...base, entries, truncated: shown.length > MAX_DIR_ENTRIES })
      // The UI holds this folder's entries now: the watcher sends them again when they change.
      listedDirs.set(await realpath(dir).catch(() => dir), dir)
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT"
      send({ ...base, error: missing ? "The folder no longer exists." : error instanceof Error ? error.message : String(error) })
    }
  }

  /** A file of the project, or of the working set, as text for a file tab (the path comes from the UI). */
  async function sendFileContent(file: unknown) {
    const base = { type: "file_content", path: file }
    try {
      if (typeof file !== "string" || !(view?.files.has(file) || (await shownInProject(file)) || (await inBookmarks(file)))) {
        throw new Error("Not a file of this project")
      }
      const handle = await open(file, "r")
      try {
        const { mtimeMs: mtime } = await handle.stat()
        // The UI holds this file's text now: the watcher sends it again when the file changes.
        openFiles.set(await realpath(file).catch(() => file), file)
        const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        const bytes = buffer.subarray(0, Math.min(bytesRead, MAX_FILE_BYTES))
        if (bytes.includes(0)) send({ ...base, text: "", binary: true, truncated: false, mtime })
        else send({ ...base, text: bytes.toString("utf8"), binary: false, truncated: bytesRead > MAX_FILE_BYTES, mtime })
      } finally {
        await handle.close()
      }
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT"
      send({ ...base, error: missing ? "The file no longer exists." : error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * write_file: the editor's autosave. Only an existing regular file of the project (the path comes
   * from the UI). A file that changed since the editor read it (`baseMtime`) is not overwritten
   * unless `force`: the editor then asks again for the text on disk.
   */
  async function sendFileSaved(file: unknown, text: unknown, baseMtime: unknown, force: unknown) {
    const base = { type: "file_saved", path: file }
    try {
      if (typeof file !== "string" || !((await shownInProject(file)) || (await inBookmarks(file)))) throw new Error("Not a file of this project")
      if (typeof text !== "string") throw new Error("No text to save")
      const before = await stat(file)
      if (!before.isFile()) throw new Error("Not a file")
      if (force !== true && before.mtimeMs !== baseMtime) {
        send({ ...base, error: "The file changed on disk.", conflict: true })
        return
      }
      await writeFile(file, text, "utf8")
      send({ ...base, mtime: (await stat(file)).mtimeMs })
      // The marks of the Files tree and the Git panel: git is looked at again (no reply is running, so nothing else would).
      scheduleChanges()
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT"
      send({ ...base, error: missing ? "The file no longer exists." : error instanceof Error ? error.message : String(error) })
    }
  }

  /** A project's own folder or a linked one: they are not moved or trashed themselves. */
  async function isProjectFolder(file: string) {
    const roots = await Promise.all([cwd, ...(await projectFolders(cwd))].map((r) => realpath(r).catch(() => r)))
    return roots.includes(await realpath(file).catch(() => file))
  }

  /**
   * create_path, move_path, trash_path from the Files panel (the paths come from the UI): only
   * inside the project's folders. Answers "path_op", then sends the folders concerned again and
   * looks at git again (no reply is running, so nothing else would).
   */
  async function sendPathOp(op: "create" | "move" | "rename" | "trash", request: { path: unknown; to?: unknown; name?: unknown; dir?: unknown }) {
    const base = { type: "path_op", op, path: request.path, dir: request.dir === true }
    try {
      if (typeof request.path !== "string" || !(await shownInProject(request.path))) throw new FileOpError("Not a file or folder of this project.")
      const refresh: string[] = []
      if (op === "create") {
        if (!(await stat(request.path)).isDirectory()) throw new FileOpError("Not a folder.")
        const created = await createEntry(request.path, typeof request.name === "string" ? request.name : "", request.dir === true)
        send({ ...base, path: created })
        refresh.push(request.path)
      } else if (op === "move") {
        if (typeof request.to !== "string" || !(await shownInProject(request.to)) || !(await stat(request.to)).isDirectory()) {
          throw new FileOpError("Not a folder of this project.")
        }
        if (await isProjectFolder(request.path)) throw new FileOpError("A project folder cannot be moved.")
        const moved = await moveEntry(request.path, request.to)
        send({ ...base, to: moved })
        refresh.push(path.dirname(request.path), request.to)
      } else if (op === "rename") {
        if (await isProjectFolder(request.path)) throw new FileOpError("A project folder cannot be renamed here.")
        const renamed = await renameEntry(request.path, typeof request.name === "string" ? request.name : "")
        send({ ...base, to: renamed })
        refresh.push(path.dirname(request.path))
      } else {
        if (await isProjectFolder(request.path)) throw new FileOpError("A project folder cannot be moved to the Trash.")
        // What git has as it is can be brought back by git; the rest goes to the Trash.
        if (await gitTrackedAndClean(request.path)) await removeEntry(request.path)
        else await trashEntry(request.path)
        send(base)
        refresh.push(path.dirname(request.path))
      }
      for (const dir of new Set(refresh)) void sendDirListing(dir)
      scheduleChanges()
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT"
      send({ ...base, error: error instanceof FileOpError ? error.message : missing ? "It no longer exists." : error instanceof Error ? error.message : String(error) })
    }
  }

  /** The last "repos" message, so only differences are sent. */
  let lastRepos = ""
  let reposBusy = false
  let reposAgain = false

  /** Sends the repositories of the conversation with their changes, and the one the Git panel shows. */
  async function sendRepos(force = false) {
    if (force) lastRepos = ""
    if (reposBusy) {
      reposAgain = true
      return
    }
    reposBusy = true
    try {
      do {
        reposAgain = false
        const folder = cwd
        const picked = selectedRepo
        const roots = await knownRepos()
        const repos = (await Promise.all(roots.map(gitRepoSummary))).filter((r): r is RepoSummary => r !== null)
        const selected = await gitRepoRoot(await repoDir())
        const folderRepo = await gitRepoRoot(worktreeOf(view?.worktree, folder))
        if (folder !== cwd || picked !== selectedRepo || socket.readyState !== socket.OPEN) continue
        const message = { type: "repos", repos, selected, folderRepo }
        const json = JSON.stringify(message)
        if (json !== lastRepos) {
          lastRepos = json
          send(message)
        }
      } while (reposAgain)
    } finally {
      reposBusy = false
    }
  }

  /**
   * The Project view's list: the folder and the folders linked to its project, each followed by
   * the repositories under it. A session with worktrees gets its worktrees' paths. Sent ahead too,
   * when the session or its project changes: a new terminal's menu shows it at once.
   */
  async function sendProjectFolders(): Promise<void> {
    // Its worktrees are not known yet: ensureSession sends the list once they are.
    if (view?.placing) return
    const folder = cwd
    const tree = view?.worktree
    const describe = async (listed: string, dir: string, nested: boolean) => {
      const [place, original] = await Promise.all([gitPlace(dir), dir !== listed && !nested ? gitPlace(listed) : null])
      return { folder: listed, path: dir, nested, repo: place !== null, branch: place?.branch ?? null, worktree: place?.worktree ?? false, main: original && { branch: original.branch } }
    }
    const folders = [folder, ...(await projectFolders(folder))]
    const groups = await Promise.all(
      folders.map(async (listed) => {
        const dir = worktreeOf(tree, listed)
        // One that is linked too has its own row.
        const inside = (await findRepos(dir)).filter((child) => !folders.includes(child))
        return Promise.all([describe(listed, dir, false), ...inside.map((child) => describe(listed, child, true))])
      })
    )
    if (socket.readyState !== socket.OPEN) return
    // Another folder or session meanwhile: its list instead, the UI waits for an answer.
    if (folder !== cwd || tree?.id !== view?.worktree?.id || view?.placing) return sendProjectFolders()
    send({ type: "project_folders", folder, entries: groups.flat() })
  }

  /** Sends the git branch of the repository the panel shows (the agent may switch it during a turn). */
  async function sendGit() {
    const folder = cwd
    const picked = selectedRepo
    const dir = await repoDir()
    const [branch, branches, remoteBranches, sync] = await Promise.all([
      gitBranch(dir),
      gitBranches(dir),
      gitRemoteBranches(dir),
      gitSync(dir),
    ])
    if (folder === cwd && picked === selectedRepo) send({ type: "git", branch, branches, remoteBranches, sync })
    void sendRepos()
  }

  /** The last "changes" message, so only differences are sent. */
  let lastChanges = ""
  let changesBusy = false
  let changesAgain = false
  let changesDebounce: NodeJS.Timeout | undefined
  let changesPoll: NodeJS.Timeout | undefined

  /**
   * Sends the changed files of the repository when they differ from the last time (`force`:
   * also when they do not, e.g. for a new folder). Lookups never overlap: one that is asked for
   * while another runs follows it.
   */
  async function sendChanges(force = false) {
    if (force) lastChanges = ""
    if (changesBusy) {
      changesAgain = true
      return
    }
    changesBusy = true
    try {
      do {
        changesAgain = false
        // The repositories (the Files tree's marks) are looked up side by side with the panel's one.
        void sendRepos()
        const folder = cwd
        const picked = selectedRepo
        const dir = await repoDir()
        const changes = await gitStatus(dir)
        if (folder !== cwd || picked !== selectedRepo || socket.readyState !== socket.OPEN) continue
        const message = {
          type: "changes",
          repo: changes ? dir : null,
          files: changes?.files ?? null,
          truncated: changes?.truncated ?? false,
        }
        const json = JSON.stringify(message)
        if (json !== lastChanges) {
          lastChanges = json
          send(message)
        }
      } while (changesAgain)
    } finally {
      changesBusy = false
    }
    // The Files panel's sizes follow the same lookups.
    void sendFiles()
  }

  function scheduleChanges() {
    clearTimeout(changesDebounce)
    changesDebounce = setTimeout(() => void sendChanges(), CHANGES_DEBOUNCE_MS)
  }

  /**
   * The diff of a changed file, of the panel's repository or (`repo`, the Review tab) of another
   * repository of the conversation; the answer then names it too. A failure is part of the
   * answer, not an "error" message: that one would stop a running reply in the UI.
   */
  async function sendDiff(file: unknown, repo: unknown) {
    const named = typeof repo === "string" ? { repo } : {}
    if (typeof file !== "string" || !file || (repo !== undefined && typeof repo !== "string")) {
      send({ type: "diff", path: file, ...named, error: "Expected { type: 'get_diff', path, repo? }" })
      return
    }
    try {
      if (typeof repo === "string" && !(await knownRepos()).includes(repo)) {
        throw new GitError(`Not a repository of this conversation: ${repo}`)
      }
      const dir = typeof repo === "string" ? repo : await repoDir()
      send({ type: "diff", path: file, ...named, ...(await gitDiff(dir, file)) })
    } catch (error) {
      send({ type: "diff", path: file, ...named, error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** Answers of the History tab. A failure is part of the answer, never an "error" message. */
  async function answer(base: Record<string, unknown>, work: () => Promise<Record<string, unknown>>) {
    try {
      send({ ...base, ...(await work()) })
    } catch (error) {
      send({ ...base, error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** pull or push; a refusal is an answer. */
  async function syncAction(action: "pull" | "push" | "fetch", run: (folder: string) => Promise<string>) {
    try {
      send({ type: "sync_result", action, message: await run(await repoDir()) })
    } catch (error) {
      if (!(error instanceof GitError)) throw error
      send({ type: "sync_result", action, error: error.message })
    } finally {
      await sendGit()
      await sendChanges()
    }
  }

  /** A stash change: the answer is a stash_result (refusals too), then the new state. */
  async function stashAnswer(action: string, run: () => Promise<string>) {
    try {
      send({ type: "stash_result", action, message: await run() })
    } catch (error) {
      if (!(error instanceof GitError)) throw error
      send({ type: "stash_result", action, error: error.message })
    } finally {
      send({ type: "stashes", stashes: (await gitStashList(await repoDir())) ?? [] })
      await sendGit()
      await sendChanges()
    }
  }

  /** The latest plan limits of each agent (they belong to the account, not a session). */
  const quotas = new Map<string, Record<string, unknown>>()

  /** Sends every agent's saved model list and agent list (the settings' Models and Agents tabs). */
  async function sendModels() {
    send({ type: "models", agents: await modelCache.all() })
  }
  async function sendAgents() {
    send({ type: "agents", agents: await agentCache.all() })
  }
  /** Sends each agent's last reported settings: the pickers show them while a new session starts. */
  async function sendRemembered() {
    send({ type: "remembered", connectors: await optionsStore.all() })
  }
  async function rememberOptions(active: AgentSession) {
    const { options } = active.config
    if (options.length > 0 && (await optionsStore.set(active.connector.id, { options, images: active.canImage }))) {
      await sendRemembered()
    }
  }

  /** Saves the session's model list when it differs from the saved one, and reports it. */
  async function cacheModels(active: AgentSession) {
    const models = active.config.options.find((o) => o.category === "model")?.choices ?? []
    if (models.length > 0 && (await modelCache.set(active.connector.id, models))) await sendModels()
  }

  const sendSession = (active: AgentSession) => {
    send({
      type: "session",
      connectorId: active.connector.id,
      sessionId: uiIdOf(active),
      images: active.canImage,
      ...active.config,
    })
    const quota = quotas.get(active.connector.id)
    if (quota) send(quota)
    void cacheModels(active).catch((error) => console.error("Could not save the model list:", error))
    void rememberOptions(active).catch((error) => console.error("Could not save the session settings:", error))
    // A listed session keeps its own settings too (not one that has had no prompt: it is not stored).
    const { options } = active.config
    if (options.length > 0) {
      void sessionStore
        .update(active.connector.id, active.id, { settings: { options, images: active.canImage } })
        .catch((error) => console.error("Could not save the session's settings:", error))
    }
  }

  /** The connectors whose lists are being asked for (refresh_lists). */
  const refreshing = new Set<string>()

  /**
   * Asks an agent for its models and its global agent configs with a short-lived process of its
   * own, in the home folder: a project folder would add the project's own agents (refresh_lists).
   */
  async function refreshLists(connectorId: unknown) {
    const connector = connectors.find((c) => c.id === connectorId)
    if (!connector) {
      send({ type: "lists_refreshed", connectorId, error: `Unknown connector "${String(connectorId)}"` })
      return
    }
    if (refreshing.has(connector.id)) return
    refreshing.add(connector.id)
    let timer: NodeJS.Timeout | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${connector.name} did not answer in time`)), LISTS_TIMEOUT_MS)
      })
      const { models, agents } = await Promise.race([AgentSession.listChoices(connector, homeDir), timeout])
      if (models.length === 0) throw new Error(`${connector.name} reported no models`)
      await modelCache.set(connector.id, models, true)
      // None: the agent has no agent configs (Claude Code without custom agents).
      await agentCache.set(connector.id, agents, true)
      await sendModels()
      await sendAgents()
      send({ type: "lists_refreshed", connectorId: connector.id })
    } catch (error) {
      send({
        type: "lists_refreshed",
        connectorId: connector.id,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      clearTimeout(timer)
      refreshing.delete(connector.id)
    }
  }

  /** Sends the sessions started in Tango, of all connectors (the sidebar). */
  async function sendSessions() {
    const live = [...(view ? [view] : []), ...background]
    const stored = await sessionStore.list()
    // Every folder with sessions has a project (made named after the folder, e.g. for the sessions
    // from before there were projects, or one moved to another folder).
    if ((await projectStore.ensure(stored.map((s) => s.cwd))) > 0) await sendProjects()
    const sessions = stored.map((s) => {
      const slot = live.find((l) => l.session?.connector.id === s.connectorId && l.session.id === s.sessionId)
      return {
        connectorId: s.connectorId,
        id: uiId(s),
        cwd: s.cwd,
        title: s.title,
        updatedAt: s.updatedAt,
        preview: s.preview ?? null,
        branch: s.branch ?? null,
        contextPercent: s.usage?.percent ?? null,
        unread: s.unread === true,
        archived: s.archived === true,
        turnStarted: slot?.busy ? slot.turnStarted : null,
        // Live sessions: replying, or waiting for the user's answer to a permission request; else
        // "error" when its last turn failed.
        state: slot?.asks.size ? "waiting" : slot?.busy ? "running" : s.failed ? "error" : null,
      }
    })
    send({ type: "sessions", sessions })
  }
  /** Sends the projects. */
  async function sendProjects() {
    send({ type: "projects", projects: await projectStore.list() })
    void syncProjectWatch()
  }

  /** The folders whose entries the UI holds (by real path, as the watcher reports them), as it named them. */
  const listedDirs = new Map<string, string>()
  /** The files whose text the UI holds (get_file), by real path, as it named them. */
  const openFiles = new Map<string, string>()
  let projectWatch: ProjectWatch | null = null
  let watchedKey = ""
  let statusTimer: NodeJS.Timeout | undefined
  let lastStatus = 0

  /**
   * Something was created, changed or deleted in the project's folders (also by git or a program
   * of the user's). The watcher delivers what happened together, a moment after it did, so there
   * is no wait of our own: the folders the UI shows are sent again where entries came or went, the
   * files it holds where they changed, and git is looked at again, at once if it was not just
   * now, else when STATUS_THROTTLE_MS have passed.
   */
  function onProjectEvents(events: ProjectEvent[]) {
    const dirs = new Set<string>()
    const files = new Set<string>()
    for (const event of events) {
      const opened = openFiles.get(event.path)
      if (opened) files.add(opened)
      if (event.type === "update") continue
      const listed = listedDirs.get(path.dirname(event.path))
      if (listed) dirs.add(listed)
    }
    for (const dir of dirs) void sendDirListing(dir)
    for (const file of files) void sendFileContent(file)
    if (!statusTimer) {
      statusTimer = setTimeout(() => {
        statusTimer = undefined
        lastStatus = Date.now()
        void sendChanges()
      }, Math.max(0, lastStatus + STATUS_THROTTLE_MS - Date.now()))
    }
  }

  /** Watches the working folder and the project's linked ones; looks again when they changed. */
  async function syncProjectWatch() {
    const folders = [cwd, ...(await projectFolders(cwd))]
    const key = folders.join("\n")
    if (closed || key === watchedKey) return
    watchedKey = key
    const previous = projectWatch
    projectWatch = null
    await previous?.close()
    const next = await watchProject(folders, onProjectEvents)
    if (closed || watchedKey !== key) await next.close()
    else projectWatch = next
  }

  /** The extra folders of the project that starts in this folder, those that still exist. */
  async function projectFolders(folder: string) {
    const project = await projectStore.forRoot(folder)
    if (!project) return []
    const exist = await Promise.all(project.folders.map((f) => stat(f).then((s) => s.isDirectory(), () => false)))
    return project.folders.filter((_, i) => exist[i])
  }

  /** The files Tango keeps in the own folder of the project that starts in `folder`; a failure is logged. */
  async function prepareProjectFolder(folder: string, folders: string[]) {
    const project = await projectStore.forRoot(folder)
    if (!project) return
    try {
      await writeProjectFiles(project, folders)
    } catch (error) {
      console.error(`Could not prepare the folder of the project "${project.name}":`, error)
    }
  }

  /** A project change; a refused one is the user's error. */
  async function changeProjects(work: () => Promise<unknown>) {
    try {
      await work()
    } catch (error) {
      if (error instanceof ProjectError) throw new UserError(error.message)
      throw error
    }
    await sendProjects()
    // Its linked folders' repositories are the Git panel's.
    void scanWorkspace(true)
    void sendRepos(true)
    void sendProjectFolders()
  }

  /**
   * A project's folders changed. The session on screen, if it works in that project and is not
   * replying, starts again with them: the same conversation, like a folder change. A session that
   * replies gets them when it starts again (the UI says so).
   */
  async function restartWithFolders(projectId: string) {
    const previous = session
    if (!previous || !previous.canLoad || view?.busy) return
    const project = (await projectStore.list()).find((p) => p.id === projectId)
    if (!project || project.root !== cwd) return
    const log = view?.log ?? []
    // Its worktrees stay its own (not removed with the slot that closes).
    const tree = view?.worktree
    if (view) view.worktree = undefined
    const next = await ensureSession(previous.connector.id, previous.id, true, tree)
    // The same conversation: what is on screen stays (it was not sent again).
    if (view) view.log = log
    await restoreSelection(previous, next)
  }

  /** Sends a message of a session: on screen it goes to the UI; it is always kept for later. */
  function emit(slot: Slot, message: { type: string } & Record<string, unknown>) {
    if (LOGGED.has(message.type)) slot.log.push(message)
    if (slot === view) send(message)
  }

  /** Reports the messages waiting in a session (also when it is shown again). */
  function queueChanged(slot: Slot) {
    const message = { type: "queue", items: [...slot.queue] }
    slot.state.set("queue", message)
    if (slot === view) send(message)
  }

  /** The reply did not end as usual: what waited is not sent, but given back. */
  function returnQueue(slot: Slot) {
    if (slot.queue.length === 0) return
    const items = slot.queue.splice(0)
    queueChanged(slot)
    if (slot === view) send({ type: "queue_returned", items })
  }

  /** Ends a session for good: its open questions are withdrawn and its agent stopped. */
  function closeSlot(slot: Slot) {
    for (const [id, answer] of slot.asks) {
      answer(null)
      emit(slot, { type: "permission_closed", id })
    }
    slot.session?.close()
    background.delete(slot)
    if (slot === view) {
      view = undefined
      session = undefined
    }
    // Archived while it was open: its worktrees may go now.
    if (slot.removeOnClose && slot.session) {
      const { connector, id } = slot.session
      void removeArchivedWorktree(connector.id, id).catch((error) => console.error("Could not remove the worktrees:", error))
    }
    releaseWorktree(slot.worktree, slot)
  }

  /**
   * Worktrees go when nothing uses them: no stored session (e.g. one that never got a prompt) and
   * no open slot but `leaving`. Safe without a check: git refuses to remove a worktree with
   * changes, and keeps a branch with commits no other branch has.
   */
  function releaseWorktree(tree: Worktree | undefined, leaving?: Slot) {
    if (!tree) return
    void (async () => {
      if ((await sessionStore.list()).some((s) => s.worktree?.id === tree.id)) return
      if ([...background, ...(view ? [view] : [])].some((s) => s !== leaving && s.worktree?.id === tree.id)) return
      await removeWorktrees(tree)
    })().catch((error) => console.error(`Could not remove the worktrees in ${tree.dir}:`, error))
  }

  /**
   * What keeps a session's worktrees from being removed (worktrees.ts, checkWorktrees), also that
   * its reply still runs or another session works in them. Empty: nothing.
   */
  async function worktreeProblems(connectorId: string, sessionId: string, tree: Worktree) {
    const problems: string[] = []
    const slot = [...background, ...(view ? [view] : [])].find(
      (s) => s.session?.connector.id === connectorId && s.session.id === sessionId
    )
    if (slot?.busy) problems.push("its reply is still running")
    const others = (await sessionStore.list()).some(
      (s) => s.worktree?.id === tree.id && !(s.connectorId === connectorId && s.sessionId === sessionId)
    )
    if (others) problems.push("another session works in them")
    return problems.length > 0 ? problems : checkWorktrees(tree)
  }

  /**
   * An archived session's worktrees go when nothing would be lost: no changes, and every commit
   * also on another branch (pushed, or merged). The record stays: opening the session again makes
   * them again (restoreWorktrees). What keeps them is told ("worktree_check").
   */
  async function removeArchivedWorktree(connectorId: string, sessionId: string) {
    const stored = await sessionStore.get(connectorId, sessionId)
    const tree = readWorktree(stored?.worktree)
    if (!stored?.archived || !tree) return
    const problems = await worktreeProblems(connectorId, sessionId, tree)
    if (problems.length > 0) {
      send({ type: "worktree_check", branch: tree.branch, problems })
      return
    }
    const kept = await removeWorktrees(tree)
    console.log(`Removed the worktrees of ${tree.branch}${kept.length ? ` (branch kept in ${kept.join(", ")})` : ""}`)
  }

  /** The projects folder of the app settings (worktrees go in its WORKTREES_DIR). */
  async function projectsParent() {
    const folder = (await settingsStore.get()).projectsFolder
    if (folder === undefined) return projectStore.folder
    return folder === "~" || folder.startsWith("~/") ? path.join(homeDir, folder.slice(1)) : folder
  }

  /**
   * New worktrees of the repositories among the project root and its linked folders, for a new
   * session's first prompt; the project's name names their folder. When the project has no
   * repository or git fails, the toggle goes off and the prompt is refused (the user wanted the
   * work kept apart).
   */
  async function makeWorktree() {
    try {
      const name = (await projectStore.forRoot(cwd))?.name ?? path.basename(cwd)
      return await createWorktrees(await projectsParent(), folderNameOf(name), [cwd, ...(await projectFolders(cwd))])
    } catch (error) {
      if (!(error instanceof WorktreeError)) throw error
      worktreeWanted = false
      send({ type: "worktree_mode", enabled: false })
      throw new UserError(`Could not make the worktrees: ${error.message}`)
    }
  }

  /**
   * The user leaves the session on screen: one that is replying (or waiting for an answer)
   * works on in the background, any other one is closed.
   */
  const endSession = () => {
    const leaving = view
    if (!leaving) return
    view = undefined
    session = undefined
    if (leaving.busy) background.add(leaving)
    else closeSlot(leaving)
    updatePolling()
  }

  /** The session on screen becomes `slot` (a new one, or one from the background). */
  function show(slot: Slot) {
    background.delete(slot)
    view = slot
    session = slot.session
    updatePolling()
  }

  /** While the reply on screen runs, the changed files are looked up every CHANGES_POLL_MS. */
  function updatePolling() {
    if (view?.busy && !changesPoll) {
      changesPoll = setInterval(() => void sendChanges(), CHANGES_POLL_MS)
    } else if (!view?.busy && changesPoll) {
      clearInterval(changesPoll)
      changesPoll = undefined
    }
  }

  /** Stops the running prompt; open permission requests are answered "cancelled", as ACP asks. */
  async function cancel() {
    const slot = view
    if (!slot?.session) return
    try {
      if (!(await slot.session.cancel())) return
    } catch (error) {
      send({ type: "error", message: error instanceof Error ? error.message : String(error) })
      return
    }
    for (const [id, answer] of slot.asks) {
      answer(null)
      emit(slot, { type: "permission_closed", id })
    }
  }

  /** Asks the user for a session's agent; the question waits while the session is not on screen. */
  function askPermission(slot: Slot, connectorId: string, request: PermissionRequest, signal: AbortSignal) {
    return new Promise<string | null>((resolve) => {
      const id = `p${nextPermissionId++}`
      // The user's rules may answer it: shown as a request that is answered at once.
      const approved = autoApproveOption(autoApprove, connectorId, request)
      if (approved !== null) {
        emit(slot, { type: "permission_request", id, ...request })
        const answered = { type: "permission_answered", id, optionId: approved, auto: true }
        slot.log.push(answered)
        if (slot === view) send(answered)
        resolve(approved)
        return
      }
      const answer = (optionId: string | null) => {
        if (!slot.asks.delete(id)) return
        pendingPermissions.delete(id)
        // Kept, so the card shows the answer when the session is shown again.
        if (optionId !== null) slot.log.push({ type: "permission_answered", id, optionId })
        resolve(optionId)
        void sendSessions()
      }
      slot.asks.set(id, answer)
      pendingPermissions.set(id, answer)
      signal.addEventListener(
        "abort",
        () => {
          if (!slot.asks.has(id)) return
          answer(null)
          emit(slot, { type: "permission_closed", id })
        },
        { once: true }
      )
      emit(slot, { type: "permission_request", id, ...request })
      void sendSessions()
    })
  }

  /**
   * Returns a session for the connector, starting one if needed; with `openId`, always starts
   * the agent with that saved session. `quiet`: its replayed history is not sent (it is already
   * on screen).
   */
  async function ensureSession(connectorId: unknown, openId?: string, quiet = false, carried?: Worktree) {
    const connector = connectors.find((c) => c.id === connectorId)
    if (!connector) throw new UserError(`Unknown connector "${String(connectorId)}"`)
    if (openId === undefined && session?.connector.id === connector.id) return session

    endSession()
    if (closed) throw new StartCancelled()
    let started: AgentSession | undefined
    const controller = new AbortController()
    starting = { controller, connectorId: connector.id }
    const slot: Slot = { session: undefined, log: [], asks: new Map(), folderNote: null, handoverFrom: null, handoverNote: null, folders: [], root: cwd, foldersNote: null, busy: false, queue: [], state: new Map(), repos: [], files: new Map(), missing: new Set(), turnStarted: 0, placing: true, bookmarks: [], unbookmarked: [], newBookmarks: [] }
    view = slot
    const stored = openId === undefined ? undefined : await sessionStore.get(connector.id, openId)
    slot.handoverFrom = stored?.handoverFrom ?? null
    slot.repos = readRepos(stored?.repos)
    slot.files = readWorkFiles(stored?.files)
    slot.bookmarks = readPathList(stored?.bookmarks, MAX_BOOKMARKS)
    slot.unbookmarked = readPathList(stored?.unbookmarked, MAX_UNBOOKMARKED)
    slot.newBookmarks = readPathList(stored?.newBookmarks, MAX_BOOKMARKS).filter((p) => slot.bookmarks.includes(p))
    void sendFiles(true)
    void sendBookmarks(true)
    // The project's own folder is brought up to date for the agent first (project-files.ts).
    const linked = await projectFolders(cwd)
    slot.ownFolder = (await projectStore.forRoot(cwd))?.own === true
    await prepareProjectFolder(cwd, linked)
    // Its worktrees: those it had, or those it takes over (new ones are made at its first prompt).
    // Those removed when it was archived are made again.
    let tree = carried ?? readWorktree(stored?.worktree)
    if (tree) {
      const gone = await Promise.all(tree.repos.map((r) => stat(r.path).then((s) => !s.isDirectory(), () => true)))
      if (gone.some(Boolean)) {
        try {
          tree = await restoreWorktrees(tree)
        } catch (error) {
          if (view === slot) {
            view = undefined
            void sendProjectFolders()
          }
          if (starting?.controller === controller) starting = null
          throw new UserError(`Could not make the worktrees of this session again: ${error instanceof Error ? error.message : String(error)}`)
        }
        if (stored) await sessionStore.update(connector.id, stored.sessionId, { worktree: tree })
      }
    }
    slot.worktree = tree
    slot.placing = false
    if (view === slot) void sendProjectFolders()
    const agentCwd = worktreeOf(tree, cwd)
    slot.folders = linked.map((folder) => worktreeOf(tree, folder))
    // Another conversation: the Git panel shows its default repository again (its worktree's).
    if (selectedRepo !== null || tree || gitTree) {
      selectedRepo = null
      gitTree = tree?.id
      void sendGit()
      void sendChanges(true)
    } else void sendRepos()
    try {
      session = await AgentSession.start(
        connector,
        agentCwd,
        (event) => {
          // The agent's own session titles are not used: a session is "New session" until a reply
          // names it in a ```title block (or the user renames it).
          if (event.type === "title") return
          // Not part of the conversation: the latest one counts, also before the start ends.
          if (event.type === "quota") {
            const message = { ...event, connectorId: connector.id }
            quotas.set(connector.id, message)
            if (slot === view || view?.session?.connector.id === connector.id) send(message)
            return
          }
          if (event.type === "commands" || event.type === "plan" || event.type === "usage") {
            slot.state.set(event.type, event)
            if (slot === view) send(event)
            // Kept, to show again when the session is opened later.
            if (event.type === "usage" && slot.session) {
              const { type: _, ...usage } = event
              void sessionStore.update(slot.session.connector.id, slot.session.id, { usage })
            }
            return
          }
          if (quiet && !started && event.type !== "config_changed") {
            // Not sent (it is on screen already), but kept: to show it again, and its transcript.
            const message =
              event.type === "subagent"
                ? { type: "subagent", ...event.info }
                : event.type === "tool_call"
                  ? { type: "tool_call", ...event.call, ...(event.subagent ? { subagent: event.subagent } : {}) }
                  : event
            if (LOGGED.has(message.type)) slot.log.push(message)
            return
          }
          if (event.type === "config_changed") {
            if (started && slot === view) sendSession(started)
          } else if (event.type === "subagent") {
            emit(slot, { type: "subagent", ...event.info })
          } else if (event.type === "tool_call") {
            emit(slot, { type: "tool_call", ...event.call, ...(event.subagent ? { subagent: event.subagent } : {}) })
            // A finished tool call may have changed files.
            const done = event.call.status === "completed" || event.call.status === "failed"
            if (done && slot === view) scheduleChanges()
            // Before it runs: the files it may write that do not exist yet (it then creates them).
            if (!done) void noteMissing(slot, event.call)
            // Files in another repository add it to the conversation's.
            // A command that failed may have written files before it did.
            if (event.call.status === "completed" || (done && event.call.command)) void noteRepos(slot, event.call)
            if (done && slot.watch) void noteFiles(slot, slot.watch.take())
          } else emit(slot, event)
        },
        (request, signal) => askPermission(slot, connector.id, request, signal),
        openId,
        controller.signal,
        readMessageIds(stored?.messageIds),
        slot.folders,
        processes
      )
    } catch (error) {
      if (view === slot) view = undefined
      session = undefined
      // New worktrees nobody got to use go again.
      releaseWorktree(slot.worktree, slot)
      if (error instanceof UserError || error instanceof StartCancelled) throw error
      throw new StartError(connector.id, error instanceof Error ? error.message : String(error))
    } finally {
      if (starting?.controller === controller) starting = null
    }
    slot.session = session
    started = session
    if (stored?.tangoId) uiIds.set(session, stored.tangoId)
    if (slot.bookmarksUnsaved) void storeBookmarks(slot)
    // The socket closed while it started (after the last check of the signal).
    if (closed) {
      closeSlot(slot)
      throw new StartCancelled()
    }
    // Moved (now or earlier): its context names another folder, so tell it with the next prompt.
    if (stored && stored.createdIn !== agentCwd) slot.folderNote = agentCwd
    if (stored && connector.foldersOnlyAtStart && !sameFolders(stored.createdWith ?? [], slot.folders)) {
      slot.foldersNote = slot.folders
    }
    await session.whenEffortsKnown() // so the first "session" message has them
    sendSession(session)
    // An opened session's replayed history: the copy to show it at once next time.
    if (openId !== undefined) saveTranscript(slot)
    return session
  }

  /** Stores the conversation of a session as its transcript (not awaited; a failure is logged). */
  function saveTranscript(slot: Slot) {
    const active = slot.session
    if (!active) return
    transcriptStore
      .write(active.connector.id, active.id, slot.log)
      .catch((error) => console.error("Could not store the transcript:", error))
  }

  /**
   * The agent named the conversation in a ```title block. That title stays until the user renames
   * the session or the agent names it again.
   */
  async function storeTitle(connectorId: string, sessionId: string, title: string) {
    const stored = await sessionStore.get(connectorId, sessionId)
    if (!stored || stored.renamed || stored.title === title) return
    await sessionStore.update(connectorId, sessionId, { title })
    await sendSessions()
  }

  /**
   * Applies the previous session's values to a new one, where it offers the same option and
   * value. Options that may bring their own model or effort go first (an agent brings its
   * model), then the model, which decides the effort levels, then effort.
   */
  async function restoreSelection(previous: { config: { options: ConfigOption[] } }, next: AgentSession) {
    const rank = (category: string | null) =>
      category === "thought_level" ? 2 : category === "model" ? 1 : 0
    const wanted = previous.config.options
      .filter((o) => o.currentId !== null)
      .sort((a, b) => rank(a.category) - rank(b.category))
    const before = JSON.stringify(next.config)
    for (const { id, currentId } of wanted) {
      // Read again after each change: one change may change other options.
      const option = next.config.options.find((o) => o.id === id)
      if (!option || option.currentId === currentId) continue
      if (option.choices.some((c) => c.id === currentId)) await next.setOption(id, currentId!)
    }
    if (JSON.stringify(next.config) !== before) sendSession(next)
  }

  /** Sends a message and then the ones queued meanwhile, until none waits. */
  async function reply(slot: Slot, active: AgentSession, first: { text: string; images: Image[] }) {
    /** The opening of the latest reply with prose, for the session list. */
    let preview: string | null = null
    let failed = false
    // The project's folders: the working one and the linked ones.
    const watch = watchAll([active.cwd, ...slot.folders])
    slot.watch = watch
    try {
      let next: { text: string; images: Image[] } | undefined = first
      while (next) {
        let stopReason: string
        if (active.canCompact && next.text.trim() === "/compact" && next.images.length === 0) {
          // Kiro runs its built-in commands only through their own methods.
          await active.compact()
          emit(slot, { type: "agent_text", text: "Compacted: the conversation goes on from a summary." })
          stopReason = "end_turn"
        } else {
          const note = slot.folderNote
          const tree = slot.worktreeNote ? slot.worktree : undefined
          const handover = slot.handoverNote
          const folders = slot.foldersNote
          const logStart = slot.log.length
          // Commits of the user, told to this session only (a new one never saw those changes).
          const commits = pendingCommits?.session === active ? pendingCommits.commits : []
          pendingCommits = null
          const stored = await sessionStore.get(active.connector.id, active.id)
          // Not before a slash command, which must start the prompt (and end with its own text).
          const isCommand = next.text.startsWith("/")
          stopReason = await active.prompt(
            (handover ?? "") +
              (choices ? choicesNote() : "") +
              (note ? folderNote(note) : "") +
              (tree && !isCommand ? worktreeNote(tree) : "") +
              (folders ? foldersNote(folders) : "") +
              (commits.length > 0 ? commitNote(commits) : "") +
              // Not before a slash command, which must start the prompt.
              (isCommand ? "" : behaviourNote + bookmarksNote + (slot.ownFolder ? projectNote : "")) +
              next.text +
              (isCommand ? "" : titleNote(stored?.title)),
            next.images
          )
          if (handover !== null && slot.handoverNote === handover) {
            slot.handoverNote = null
            slot.handoverFrom = null
            await sessionStore.update(active.connector.id, active.id, { handoverFrom: undefined })
          }
          if (slot.folderNote === note) slot.folderNote = null
          if (tree && !isCommand) slot.worktreeNote = false
          if (slot.foldersNote === folders) slot.foldersNote = null
          // The agent may name the conversation in a ```title block of its reply.
          const reply = slot.log
            .slice(logStart)
            .filter((m) => m.type === "agent_text" && !m.subagent)
            .map((m) => String(m.text))
            .join("")
          const title = titleFromReply(reply)
          if (title) await storeTitle(active.connector.id, active.id, title)
          // And bookmark files and folders in a ```bookmarks block.
          await noteBookmarks(slot, bookmarksFromReply(reply, active.cwd, homeDir))
          preview = previewFromReply(reply) ?? preview
        }
        emit(slot, { type: "turn_end", stopReason })
        saveTranscript(slot)
        if (stopReason === "cancelled") returnQueue(slot)
        next = slot.queue.shift()
        if (next) {
          queueChanged(slot)
          emit(slot, {
            type: "queued_sent",
            text: next.text,
            ...(next.images.length ? { images: next.images } : {}),
          })
        }
      }
    } catch (error) {
      failed = true
      emit(slot, {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof QuotaExceeded && error.resetsAt ? { resetsAt: error.resetsAt } : {}),
      })
      returnQueue(slot)
      slot.busy = false
      // The agent may be broken (e.g. its process died): a new one starts next time. A refused
      // prompt (e.g. a usage limit) leaves it as it was.
      if (!(error instanceof UserError)) closeSlot(slot)
    } finally {
      // Events of the last writes may still be on their way. Not awaited: nothing may come
      // between the last look at the queue and `busy` going false.
      setTimeout(() => {
        void noteFiles(slot, watch.take()).finally(() => {
          watch.close()
          if (slot.watch === watch) slot.watch = undefined
        })
      }, 100)
      slot.busy = false
      updatePolling()
      await sessionStore.update(active.connector.id, active.id, {
        updatedAt: new Date().toISOString(),
        // The agent may have switched it during the turn.
        branch: await gitBranch(active.cwd),
        ...(preview ? { preview } : {}),
        // Kiro named the turn's message: kept, to fork at it after the session is opened again.
        ...(active.messageIds().length ? { messageIds: active.messageIds() } : {}),
        ...(slot.repos.length ? { repos: slot.repos } : {}),
        ...(slot.files.size ? { files: [...slot.files.values()] } : {}),
        // Done out of sight: marked in the list until the user opens it.
        unread: slot !== view,
        archived: false,
        failed,
      })
      saveTranscript(slot)
      // Done in the background: nothing keeps it alive any more.
      if (slot !== view) closeSlot(slot)
      await sendSessions()
      if (slot === view) {
        await sendGit()
        await sendChanges()
      }
    }
  }

  function requireSession() {
    if (!session) throw new UserError("No agent session yet: pick a connector first")
    return session
  }

  const handlers: Record<string, (message: Record<string, unknown>) => Promise<void>> = {
    async start({ connectorId }) {
      const current = session
      const next = await ensureSession(connectorId)
      // Already running for this connector: report the current state again.
      if (next === current) sendSession(next)
    },

    async prompt({ connectorId, text, images: attached, queued }) {
      const images = readImages(attached)
      if (typeof text !== "string" || (!text.trim() && images.length === 0)) {
        throw new UserError("Expected { type: 'prompt', connectorId, text }")
      }
      let active = await ensureSession(connectorId)
      let slot = view!
      if (slot.busy) {
        if (slot.queue.length >= MAX_QUEUED) throw new UserError("Too many messages are waiting")
        slot.queue.push({ id: `q${nextQueuedId++}`, text, images })
        queueChanged(slot)
        return
      }
      // The first prompt of a new session with the toggle on: it moves to new worktrees first (its
      // folder is fixed when the agent starts it), with the same settings. The empty one goes.
      if (worktreeWanted && !slot.worktree && !(await sessionStore.get(active.connector.id, active.id))) {
        const tree = await makeWorktree()
        const previous = active
        const log = slot.log
        endSession()
        void previous.deleteFromAgent().catch(() => {
          // The agent may not have kept an empty session at all.
        })
        active = await ensureSession(previous.connector.id, undefined, false, tree)
        slot = view!
        slot.log = log
        slot.worktreeNote = true
        await restoreSelection(previous, active)
      }
      // The first prompt makes it a session worth listing (empty ones are not stored).
      const added = await sessionStore.add({
        connectorId: active.connector.id,
        sessionId: active.id,
        // A session that moved to this agent before its first prompt keeps the id the UI has.
        ...(uiIdOf(active) !== active.id ? { tangoId: uiIdOf(active) } : {}),
        cwd: slot.root,
        createdIn: active.cwd,
        createdWith: slot.folders,
        ...(slot.worktree ? { worktree: slot.worktree } : {}),
        title: null,
        updatedAt: new Date().toISOString(),
        // Bookmarked by the user before the first prompt.
        ...(slot.bookmarks.length || slot.unbookmarked.length
          ? { bookmarks: slot.bookmarks, unbookmarked: slot.unbookmarked }
          : {}),
        ...(active.config.options.length > 0
          ? { settings: { options: active.config.options, images: active.canImage } }
          : {}),
      })
      if (added) await sendSessions()
      // The record of the conversation so far for an agent that took it over: with its first prompt
      // (not one that starts with "/", a command), made before this message is in the log.
      if (slot.handoverFrom && !text.startsWith("/")) {
        slot.handoverNote =
          handoverNote(compactTranscript(slot.log), { from: slot.handoverFrom, to: active.connector.name }) || null
      }
      const attachments = images.length ? { images } : {}
      // The UI shows what it sent itself; kept to show it again later. One it meant to queue
      // (the reply ended meanwhile) it has not shown yet.
      if (queued) emit(slot, { type: "queued_sent", text, ...attachments })
      else slot.log.push({ type: "user_text", text, ...attachments })
      // A new message to an archived session takes it out of Archived.
      if ((await sessionStore.get(active.connector.id, active.id))?.archived) {
        await sessionStore.update(active.connector.id, active.id, { archived: false })
        slot.removeOnClose = false
      }
      slot.busy = true
      slot.turnStarted = Date.now()
      updatePolling()
      void sendSessions()
      // The reply runs on its own: other messages (another session, git) do not wait for it.
      void reply(slot, active, { text, images })
    },

    async set_option({ optionId, value }) {
      if (typeof optionId !== "string" || typeof value !== "string") {
        throw new UserError("Expected { type: 'set_option', optionId, value }")
      }
      const active = requireSession()
      try {
        await active.setOption(optionId, value)
      } finally {
        // Also after a failure: the UI already shows the value it asked for.
        sendSession(active)
      }
    },

    async set_cwd({ path }) {
      if (typeof path !== "string") throw new UserError("Expected { type: 'set_cwd', path }")
      if (view?.busy) throw new UserError("Wait for the reply to finish before changing the folder")
      try {
        cwd = await resolveDirectory(path)
      } catch (error) {
        if (error instanceof DirectoryError) throw new UserError(error.message)
        throw error
      }
      void syncProjectWatch()
      selectedRepo = null
      const previous = session
      const resume = interruptedStart
      interruptedStart = null
      send({ type: "cwd", path: cwd })
      void sendProjectFolders()
      void sendGit()
      void sendChanges(true)
      if (!previous) {
        // The agent was still starting when the folder changed: start it in the new one.
        if (resume) await ensureSession(resume)
        return
      }
      // A session stays in its project (its folders and instructions are that project's): another
      // folder starts a new session, with the same connector, agent and model, so the pickers do
      // not reset.
      // One that never got a prompt is not in Tango's list, and the agent would keep it as an empty
      // "New Session": deleted in the background once its process is closed; nothing waits for it.
      const unprompted = !(await sessionStore.get(previous.connector.id, previous.id))
      endSession()
      send({ type: "conversation", sessionId: null })
      if (unprompted) {
        // On a shared process the delete follows the close there (the agent is told in order).
        void previous.deleteFromAgent().catch(() => {
          // The agent may not have kept an empty session at all.
        })
      }
      await restoreSelection(previous, await ensureSession(previous.connector.id))
    },

    async new_session({ connectorId }) {
      const previous = session
      endSession()
      send({ type: "conversation", sessionId: null })
      const next = await ensureSession(connectorId)
      if (previous && previous.connector.id === next.connector.id) {
        await restoreSelection(previous, next)
      }
    },

    async switch_connector({ connectorId, modelId }) {
      if (typeof connectorId !== "string" || (modelId !== undefined && typeof modelId !== "string")) {
        throw new UserError("Expected { type: 'switch_connector', connectorId, modelId? }")
      }
      const connector = connectors.find((c) => c.id === connectorId)
      if (!connector) throw new UserError(`Unknown connector "${connectorId}"`)
      const previous = requireSession()
      if (previous.connector.id === connector.id) throw new UserError(`The conversation is with ${connector.name} already`)
      if (view?.busy) throw new UserError("Wait for the reply to finish before switching the agent")
      const left = view!
      const log = left.log
      const stored = await sessionStore.get(previous.connector.id, previous.id)
      // The next agent takes its worktrees over: they do not go with this session.
      const tree = left.worktree
      const treeNote = left.worktreeNote
      left.worktree = undefined
      endSession()
      let next: AgentSession
      try {
        next = await ensureSession(connector.id, undefined, false, tree)
      } catch (error) {
        if (error instanceof StartCancelled || error instanceof UserError) throw error
        // The new agent did not start: the conversation goes on with the one it had.
        const again = await ensureSession(previous.connector.id, stored ? previous.id : undefined, stored !== undefined, tree)
        if (view) view.log = log
        await restoreSelection(previous, again)
        send({
          type: "error",
          message: `Could not switch to ${connector.name}: ${error instanceof Error ? error.message : String(error)}`,
        })
        return
      }
      const slot = view!
      // The same conversation: what was said before comes with it, then the divider.
      slot.log = [...log]
      slot.repos = left.repos
      slot.files = left.files
      slot.worktreeNote = treeNote
      void sendFiles(true)
      // The UI keeps the id it knows the session by.
      uiIds.set(next, uiIdOf(previous))
      send({ type: "connector_changed", connectorId: connector.id, sessionId: uiIdOf(next) })
      if (log.length > 0) emit(slot, { type: "agent_switched", connectorId: connector.id, name: connector.name })
      if (stored) {
        // It has a new agent session id; its stored entry and transcript move to it.
        await sessionStore.replace(previous.connector.id, previous.id, {
          connectorId: next.connector.id,
          sessionId: next.id,
          cwd: slot.root,
          createdIn: next.cwd,
          createdWith: slot.folders,
          handoverFrom: previous.connector.name,
        })
        slot.handoverFrom = previous.connector.name
        await transcriptStore.write(next.connector.id, next.id, slot.log)
        await transcriptStore.remove(previous.connector.id, previous.id)
        await sendSessions()
      }
      const model = next.config.options.find((o) => o.category === "model")
      try {
        // Tango's own record of this connector's settings decides, with the model that was picked:
        // the pickers showed them already. A connector never used before has none, only the model is set.
        const stored = (await optionsStore.all())[connector.id]
        if (stored) {
          const options = stored.options.map((o) => (o.category === "model" && modelId ? { ...o, currentId: modelId } : o))
          await restoreSelection({ config: { options } }, next)
        }
        const current = next.config.options.find((o) => o.id === model?.id)
        if (modelId && model?.choices.some((c) => c.id === modelId) && current?.currentId !== modelId) {
          await next.setOption(model.id, modelId)
        }
      } finally {
        sendSession(next)
      }
    },

    async create_project({ name, folder, location, open }) {
      if (
        typeof name !== "string" ||
        (folder !== undefined && typeof folder !== "string") ||
        (location !== undefined && typeof location !== "string")
      ) {
        throw new UserError("Expected { type: 'create_project', name, folder?, location?, open? }")
      }
      // An empty one goes to the projects folder of the app settings, if one is set.
      const projectsFolder = (await settingsStore.get()).projectsFolder
      const parent =
        projectsFolder === undefined ? undefined : projectsFolder.startsWith("~") ? path.join(os.homedir(), projectsFolder.slice(1)) : projectsFolder
      // A blank project: its work folder is made in `location`, named as the project, and linked.
      const home = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(homeDir, p.slice(1)) : p)
      let linked = folder === undefined ? undefined : home(folder)
      let made: string | null = null
      if (location !== undefined) {
        const base = home(location)
        // The projects folder is made with the first project in it.
        if (path.resolve(base) === path.resolve(parent ?? projectStore.folder)) await mkdir(base, { recursive: true })
        if (!path.isAbsolute(base) || !(await stat(base).then((s) => s.isDirectory(), () => false))) {
          throw new UserError(`Not a folder: ${location}`)
        }
        if (!name.trim()) throw new UserError("A project needs a name")
        const folderName = folderNameOf(name)
        if (folderName === PROJECT_FILES_DIR) throw new UserError(`"${PROJECT_FILES_DIR}" is the name of the folder of Tango's project files`)
        if (folderName === WORKTREES_DIR) throw new UserError(`"${WORKTREES_DIR}" is the name of the folder of Tango's worktrees`)
        made = path.join(base, folderName)
        // Never a folder that is there already (it may hold the user's files).
        if (await stat(made).then(() => true, () => false)) throw new UserError(`${made} exists already`)
        await mkdir(made)
        linked = made
      }
      let project: Project | undefined
      try {
        await changeProjects(async () => {
          project = await projectStore.create(name, linked, parent)
        })
      } catch (error) {
        // The work folder made for it stays only with the project (it is still empty).
        if (made) await rmdir(made).catch(() => {})
        throw error
      }
      // Then work in it, in a new session of the same agent: the one on screen stays in its
      // project (picking a project moves it, set_cwd).
      if (open !== true || !project) return
      const previous = session
      if (previous) {
        endSession()
        send({ type: "conversation", sessionId: null })
      }
      await handlers.set_cwd({ path: project.root })
      if (previous) await restoreSelection(previous, await ensureSession(previous.connector.id))
    },

    async rename_project({ id, name }) {
      if (typeof id !== "string" || typeof name !== "string") throw new UserError("Expected { type: 'rename_project', id, name }")
      await changeProjects(() => projectStore.rename(id, name))
    },

    async delete_project({ id }) {
      if (typeof id !== "string") throw new UserError("Expected { type: 'delete_project', id }")
      const project = (await projectStore.list()).find((p) => p.id === id)
      if (project && (await sessionStore.list()).some((s) => s.cwd === project.root)) {
        throw new UserError("Delete the project's sessions first")
      }
      await changeProjects(async () => {
        await projectStore.remove(id)
        // Tango's own folder of it goes (a file someone else put there keeps it); the linked
        // folders, a blank project's work folder too, stay.
        if (project?.own) {
          await removeProjectFiles(project.root).catch((error) => console.error("Could not remove the project's folder:", error))
        }
      })
      // Worked in it: on to the project used last (of the newest session), else the oldest one.
      if (!project || project.root !== cwd) return
      const left = await projectStore.list()
      if (left.length === 0) return
      const sessions = (await sessionStore.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const next = sessions.map((s) => left.find((p) => p.root === s.cwd)).find((p) => p !== undefined) ?? left[0]
      await handlers.set_cwd({ path: next.root })
    },

    async add_project_folder({ id, path: folder }) {
      if (typeof id !== "string" || typeof folder !== "string") throw new UserError("Expected { type: 'add_project_folder', id, path }")
      await changeProjects(() => projectStore.addFolder(id, folder))
      await restartWithFolders(id)
    },

    async remove_project_folder({ id, path: folder }) {
      if (typeof id !== "string" || typeof folder !== "string") throw new UserError("Expected { type: 'remove_project_folder', id, path }")
      await changeProjects(() => projectStore.removeFolder(id, folder))
      await restartWithFolders(id)
    },

    async rename_session({ connectorId, sessionId, title }) {
      if (typeof connectorId !== "string" || typeof sessionId !== "string" || typeof title !== "string" || !title.trim()) {
        throw new UserError("Expected { type: 'rename_session', connectorId, sessionId, title }")
      }
      const stored = await storedByUiId(connectorId, sessionId)
      await sessionStore.update(stored?.connectorId ?? connectorId, stored?.sessionId ?? sessionId, {
        title: title.trim().slice(0, 200),
        renamed: true,
      })
      await sendSessions()
    },

    async archive_session({ connectorId, sessionId, archived }) {
      if (typeof connectorId !== "string" || typeof sessionId !== "string" || typeof archived !== "boolean") {
        throw new UserError("Expected { type: 'archive_session', connectorId, sessionId, archived }")
      }
      const stored = await storedByUiId(connectorId, sessionId)
      await sessionStore.update(stored?.connectorId ?? connectorId, stored?.sessionId ?? sessionId, { archived })
      await sendSessions()
      if (!stored?.worktree) return
      // Done with it: its worktrees go if nothing would be lost. One still open goes when it closes
      // (the UI opens another); one that replies is taken out of Archived when its turn ends.
      const slot = [...background, ...(view ? [view] : [])].find(
        (s) => s.session?.connector.id === stored.connectorId && s.session.id === stored.sessionId
      )
      if (slot) {
        slot.removeOnClose = archived && !slot.busy
        return
      }
      if (archived) {
        void removeArchivedWorktree(stored.connectorId, stored.sessionId).catch((error) =>
          console.error("Could not remove the worktrees:", error)
        )
      }
    },

    async set_worktree({ enabled }) {
      if (typeof enabled !== "boolean") throw new UserError("Expected { type: 'set_worktree', enabled }")
      // Only a flag: the worktrees are made with the first prompt of a new session.
      worktreeWanted = enabled
      send({ type: "worktree_mode", enabled })
    },

    async delete_session({ connectorId, sessionId }) {
      const stored =
        typeof connectorId === "string" && typeof sessionId === "string"
          ? await storedByUiId(connectorId, sessionId)
          : undefined
      if (!stored) throw new UserError("Unknown session")
      const is = (slot: Slot) =>
        slot.session?.connector.id === stored.connectorId && slot.session.id === stored.sessionId
      await sessionStore.remove(stored.connectorId, stored.sessionId)
      await transcriptStore.remove(stored.connectorId, stored.sessionId)
      const onScreen = view !== undefined && is(view)
      const openSlots = [...background, ...(view ? [view] : [])].filter(is)
      // An open one is closed and deleted by its own process (on a shared one, in that order).
      const live = openSlots.find((slot) => slot.session)?.session
      for (const slot of openSlots) closeSlot(slot)
      // Its worktrees go too, unless another session uses them (a fork) or they have changes.
      if (openSlots.length === 0) releaseWorktree(readWorktree(stored.worktree))
      const connector = connectors.find((c) => c.id === stored.connectorId)
      // Not waited for: an agent can take seconds to start.
      if (live) {
        void live
          .deleteFromAgent()
          .catch((error) => console.error(`Could not delete the session from ${live.connector.name}:`, error))
      } else if (connector) {
        void resolveDirectory(stored.cwd)
          .catch(() => cwd)
          .then((folder) => AgentSession.deleteSaved(connector, folder, stored.sessionId, processes))
          .catch((error) => console.error(`Could not delete the session from ${connector.name}:`, error))
      }
      await sendSessions()
      if (onScreen) {
        send({ type: "conversation", sessionId: null })
        await ensureSession(stored.connectorId)
      }
    },

    async open_session({ connectorId: wantedConnector, sessionId: shownId }) {
      if (typeof shownId !== "string" || !shownId || typeof wantedConnector !== "string") {
        throw new UserError("Expected { type: 'open_session', connectorId, sessionId }")
      }
      // The UI's id and agent: the session may have moved to another agent since.
      const known = await storedByUiId(wantedConnector, shownId)
      const connectorId = known?.connectorId ?? wantedConnector
      const sessionId = known?.sessionId ?? shownId
      if (session?.connector.id === connectorId && session.id === sessionId) return // already open
      // Still working in the background: show it again as it is, without loading it.
      const live = [...background].find(
        (slot) => slot.session?.connector.id === connectorId && slot.session.id === sessionId
      )
      // Opened: seen. The list says so at once.
      if ((await sessionStore.get(connectorId, sessionId))?.unread) {
        await sessionStore.update(connectorId, sessionId, { unread: false })
        await sendSessions()
      }
      if (live?.session) {
        endSession()
        show(live)
        selectedRepo = null
        void sendFiles(true)
        void sendBookmarks(true)
        if (live.root !== cwd) {
          cwd = live.root
          void syncProjectWatch()
          send({ type: "cwd", path: cwd })
        }
        void sendGit()
        void sendChanges(true)
        send({ type: "conversation", sessionId: shownId })
        void sendProjectFolders()
        for (const message of live.log) send(message)
        for (const message of live.state.values()) send(message)
        sendSession(live.session)
        if (live.busy) send({ type: "turn_start" })
        await sendSessions()
        return
      }
      const stored = await sessionStore.get(connectorId, sessionId)
      if (!stored) throw new UserError(`Unknown session "${sessionId}"`)
      const folder = stored.cwd
      let target: string
      try {
        target = await resolveDirectory(folder)
      } catch (error) {
        if (error instanceof DirectoryError) {
          throw new UserError(`The folder of this session no longer exists: ${folder}`)
        }
        throw error
      }
      if (target !== cwd) {
        cwd = target
        void syncProjectWatch()
        selectedRepo = null
        send({ type: "cwd", path: cwd })
        void sendGit()
        void sendChanges(true)
      }
      send({ type: "conversation", sessionId: shownId })
      // Its own settings show at once, before the agent has loaded it (null: none are known yet).
      // A copy: the agent's own report, once it has loaded the session, replaces the stored ones.
      const saved = stored.settings ? structuredClone(stored.settings) : undefined
      send({ type: "session_settings", connectorId, sessionId: shownId, settings: saved ?? null })
      // Its copy shows at once; the agent then starts and replays the history out of sight.
      const cached = await transcriptStore.read(connectorId, sessionId)
      if (cached?.length) {
        send({ type: "history", messages: cached })
        send({ type: "history_shown" })
      }
      const loaded = await ensureSession(connectorId, sessionId, Boolean(cached?.length))
      // Tango's record decides, not whatever the agent had kept: what differs goes to the agent.
      if (saved && loaded.id === sessionId) await restoreSelection({ config: { options: saved.options } }, loaded)
      // Used elsewhere since the copy was made (more user messages): the agent's history replaces it.
      // An agent that replays nothing keeps the copy (it may have lost its history): the copy goes on
      // as the conversation's log, and is stored again. So does a session that moved from another
      // agent: its agent only knows the part since the move, the copy is the whole conversation.
      if (cached?.length && view && (stored.switched || userTurns(view.log) === 0)) {
        view.log = [...cached]
        saveTranscript(view)
      }
      if (cached?.length && view && userTurns(view.log) !== userTurns(cached)) {
        send({ type: "history_reset" })
        send({ type: "history", messages: compactTranscript(view.log) })
        send({ type: "history_shown" })
      }
      // Agents report the context use only during a reply: until then, the last one known.
      const usage = (await sessionStore.get(connectorId, sessionId))?.usage
      if (usage && view && !view.state.has("usage")) {
        const message = { type: "usage", ...usage }
        view.state.set("usage", message)
        send(message)
      }
    },

    async fork({ point }) {
      if (typeof point !== "number" || !Number.isInteger(point) || point < 0) {
        throw new UserError("Expected { type: 'fork', point }")
      }
      const source = requireSession()
      if (view?.busy) throw new UserError("Wait for the reply to finish before forking")
      const connectorId = source.connector.id
      const stored = await sessionStore.get(connectorId, source.id)
      const sessionId = await source.fork(point)
      // Listed like a session started in Tango; its context names the folder of the original.
      await sessionStore.add({
        connectorId,
        sessionId,
        cwd: view?.root ?? source.cwd,
        createdIn: stored?.createdIn ?? source.cwd,
        // A fork copies the conversation, and with it the folders its context names.
        ...(stored?.createdWith ? { createdWith: stored.createdWith } : {}),
        // It works in the same worktrees.
        ...(stored?.worktree ? { worktree: stored.worktree } : {}),
        title: stored?.title ? `${stored.title} (fork)` : null,
        updatedAt: new Date().toISOString(),
        // Kiro keeps the messages' ids in the fork.
        ...(source.messageIds(point).length ? { messageIds: source.messageIds(point) } : {}),
        // Its bookmarks, as they are now.
        ...(view?.bookmarks.length ? { bookmarks: [...view.bookmarks] } : {}),
        ...(view?.unbookmarked.length ? { unbookmarked: [...view.unbookmarked] } : {}),
      })
      await sendSessions()
      await handlers.open_session({ connectorId, sessionId })
      // The same agent, model and other settings as the original.
      if (session && session.id === sessionId) await restoreSelection(source, session)
    },
  }

  /** Git actions: their own queue, so they never wait for the agent. */
  const gitHandlers: Record<string, (message: Record<string, unknown>) => Promise<void>> = {
    async select_repo({ root }) {
      if (typeof root !== "string") throw new UserError("Expected { type: 'select_repo', root }")
      if (!(await knownRepos()).includes(root)) throw new UserError(`Not a repository of this conversation: ${root}`)
      selectedRepo = root
      await sendGit()
      await sendChanges(true)
    },

    async switch_branch({ branch }) {
      if (typeof branch !== "string" || !branch) {
        throw new UserError("Expected { type: 'switch_branch', branch }")
      }
      try {
        await gitSwitch(await repoDir(), branch)
      } catch (error) {
        if (error instanceof GitError) throw new UserError(error.message)
        throw error
      } finally {
        await sendGit() // the current state either way
        await sendChanges()
      }
    },

    async create_branch({ name }) {
      if (typeof name !== "string") throw new UserError("Expected { type: 'create_branch', name }")
      try {
        send({ type: "branch_result", branch: await gitCreateBranch(await repoDir(), name) })
      } catch (error) {
        if (!(error instanceof GitError)) throw error
        send({ type: "branch_result", error: error.message })
      } finally {
        await sendGit() // the current state either way
        await sendChanges()
      }
    },

    async fetch() {
      await syncAction("fetch", gitFetch)
    },

    async stash({ files, message }) {
      if (!Array.isArray(files) || !files.every((f) => typeof f === "string") || typeof message !== "string") {
        throw new UserError("Expected { type: 'stash', files, message }")
      }
      await stashAnswer("stash", async () => {
        await gitStashPush(await repoDir(), files as string[], message)
        return "Stashed."
      })
    },

    async stash_action({ action, index, hash }) {
      if ((action !== "apply" && action !== "pop" && action !== "drop") || typeof index !== "number" || typeof hash !== "string") {
        throw new UserError("Expected { type: 'stash_action', action, index, hash }")
      }
      await stashAnswer(action, async () => gitStashAction(await repoDir(), action, index, hash))
    },

    async pull() {
      await syncAction("pull", gitPull)
    },

    async push() {
      await syncAction("push", gitPush)
    },

    async commit({ files, message, parts }) {
      if (!Array.isArray(files) || !files.every((f) => typeof f === "string") || typeof message !== "string") {
        throw new UserError("Expected { type: 'commit', files, message, parts? }")
      }
      const isPart = (p: unknown): p is CommitPart => {
        const part = p as CommitPart
        return (
          typeof part === "object" && part !== null &&
          typeof part.path === "string" &&
          Number.isInteger(part.total) &&
          Array.isArray(part.blocks) && part.blocks.every((b) => Number.isInteger(b))
        )
      }
      if (parts !== undefined && !(Array.isArray(parts) && parts.every(isPart))) {
        throw new UserError("Expected parts: [{ path, blocks, total }]")
      }
      try {
        const dir = await repoDir()
        const { hash, subject } = await gitCommit(dir, files as string[], message, (parts as CommitPart[] | undefined) ?? [])
        send({ type: "commit_result", hash, subject })
        // Tell the agent of this session with its next message (there is none to tell without one).
        // Files of a repository outside the folder are named by their full path.
        const outside = path.relative(dir, cwd).startsWith("..") || path.isAbsolute(path.relative(dir, cwd))
        const named = (files as string[]).map((file) => (outside ? path.join(dir, file) : file))
        if (session) {
          const earlier = pendingCommits?.session === session ? pendingCommits.commits : []
          pendingCommits = {
            session,
            commits: [...earlier, { hash, subject, files: named }],
          }
        }
      } catch (error) {
        send({ type: "commit_result", error: error instanceof Error ? error.message : String(error) })
      }
      await sendGit()
      await sendChanges()
    },

    async discard({ files }) {
      if (!Array.isArray(files) || !files.every((f) => typeof f === "string")) {
        throw new UserError("Expected { type: 'discard', files }")
      }
      try {
        await gitDiscard(await repoDir(), files as string[])
        send({ type: "discard_result", files })
      } catch (error) {
        if (!(error instanceof GitError)) throw error
        send({ type: "discard_result", error: error.message })
      }
      await sendChanges()
    },
  }

  // The settings come with hello: the UI applies them before it chooses an agent.
  void settingsStore.get().then((settings) => {
    send({ type: "hello", connectors: connectors.map(publicConnector), cwd, settings })
    void syncProjectWatch()
    void sendProjectFolders()
    void sendGit()
    void sendChanges()
    void sendSessions().then(sendProjects)
    void sendModels()
    void sendAgents()
    void sendRemembered()
  })
  // Changed by another window (of this server): the same settings everywhere.
  const stopSettings = settingsStore.subscribe((settings) => send({ type: "settings", settings }))

  socket.on("message", (data) => {
    let message: Record<string, unknown>
    try {
      message = JSON.parse(data.toString())
    } catch {
      send({ type: "error", message: "Invalid JSON" })
      return
    }
    // Cancel and permission answers go straight to the agent: the prompt they concern is still
    // running in the queue.
    // The diff of a file and a refresh of the changes are wanted while a reply runs too.
    if (message?.type === "get_diff") {
      void sendDiff(message.path, message.repo)
      return
    }
    if (message?.type === "get_file") {
      void sendFileContent(message.path)
      return
    }
    if (message?.type === "write_file") {
      void sendFileSaved(message.path, message.text, message.baseMtime, message.force)
      return
    }
    if (message?.type === "create_path") {
      void sendPathOp("create", { path: message.path, name: message.name, dir: message.dir })
      return
    }
    if (message?.type === "move_path") {
      void sendPathOp("move", { path: message.path, to: message.to })
      return
    }
    if (message?.type === "rename_path") {
      void sendPathOp("rename", { path: message.path, name: message.name })
      return
    }
    if (message?.type === "trash_path") {
      void sendPathOp("trash", { path: message.path })
      return
    }
    if (message?.type === "list_dir") {
      void sendDirListing(message.path)
      return
    }
    if (message?.type === "list_files") {
      void sendFileList()
      return
    }
    if (message?.type === "add_bookmark" || message?.type === "remove_bookmark") {
      void changeBookmark(message.path, message.type === "add_bookmark")
      return
    }
    if (message?.type === "open_path") {
      void openPath(message.path)
      return
    }
    if (message?.type === "seen_bookmarks") {
      const slot = view
      if (slot && slot.newBookmarks.length > 0) {
        slot.newBookmarks = []
        void storeBookmarks(slot).then(() => sendBookmarks())
      }
      return
    }
    if (message?.type === "get_log") {
      void answer({ type: "log" }, async () => {
        const log = await gitLog(await repoDir(), message.all === true)
        if (!log) throw new GitError("Not a git repository")
        const { rows, width } = layoutGraph(log.commits)
        return {
          commits: log.commits.map((commit, i) => ({ ...commit, graph: rows[i] })),
          width,
          truncated: log.truncated,
        }
      })
      return
    }
    if (message?.type === "get_stashes") {
      void answer({ type: "stashes" }, async () => {
        const stashes = await gitStashList(await repoDir())
        if (!stashes) throw new GitError("Not a git repository")
        return { stashes }
      })
      return
    }
    if (message?.type === "get_commit") {
      const hash = String(message.hash)
      void answer({ type: "commit_files", hash }, async () => ({ ...(await gitCommitFiles(await repoDir(), hash)) }))
      return
    }
    if (message?.type === "get_commit_diff") {
      const hash = String(message.hash)
      const file = String(message.path)
      void answer({ type: "commit_diff", hash, path: file }, async () => ({ ...(await gitCommitDiff(await repoDir(), hash, file)) }))
      return
    }
    if (message?.type === "refresh_changes") {
      // `quiet`: the Files panel looking again; only a difference is sent.
      void sendChanges(message.quiet !== true)
      return
    }
    if (message?.type === "get_project_folders") {
      void sendProjectFolders()
      return
    }
    // Looks for repositories under the folder again (new clones), then sends "repos".
    if (message?.type === "refresh_repos") {
      void scanWorkspace(true)
      void sendRepos(true)
      return
    }
    // Its own short-lived agent process: never waits for the session's agent.
    if (message?.type === "refresh_lists") {
      void refreshLists(message.connectorId)
      return
    }
    if (message?.type === "remove_queued") {
      if (view) {
        view.queue = view.queue.filter((item) => item.id !== message.id)
        queueChanged(view)
      }
      return
    }
    if (message?.type === "set_settings") {
      // Stored; every connection (this one too) gets "settings".
      if (!message.settings || typeof message.settings !== "object") {
        send({ type: "error", message: "Expected { type: 'set_settings', settings: { ... } }" })
      } else {
        void settingsStore.update(message.settings).catch((error) =>
          send({ type: "error", message: `Could not save the settings: ${error instanceof Error ? error.message : String(error)}` })
        )
      }
      return
    }
    if (message?.type === "set_choices") {
      choices = message.enabled === true
      return
    }
    if (message?.type === "set_auto_approve") {
      const rules = parseAutoApprove(message)
      if (rules) autoApprove = rules
      else send({ type: "error", message: "Expected { type: 'set_auto_approve', kinds: [...], mcp: { connectorId: [...] } }" })
      return
    }
    if (message?.type === "cancel") {
      void cancel()
      return
    }
    if (message?.type === "cancel_subagent") {
      if (typeof message.id !== "string") {
        send({ type: "error", message: "Expected { type: 'cancel_subagent', id }" })
      } else void view?.session?.cancelSubagent(message.id).catch(() => {})
      return
    }
    if (message?.type === "permission_response") {
      const answer = pendingPermissions.get(String(message.id))
      const { optionId } = message
      if (!answer) send({ type: "error", message: "No such permission request" })
      else if (optionId !== null && typeof optionId !== "string") {
        send({ type: "error", message: "Expected { type: 'permission_response', id, optionId }" })
      } else answer(optionId)
      return
    }

    const type = typeof message?.type === "string" ? message.type : ""
    const gitHandler = Object.hasOwn(gitHandlers, type) ? gitHandlers[type] : undefined
    if (gitHandler) {
      gitQueue = gitQueue.then(async () => {
        try {
          await gitHandler(message)
        } catch (error) {
          send({ type: "error", message: error instanceof Error ? error.message : String(error) })
        }
      })
      return
    }
    const handler = Object.hasOwn(handlers, type) ? handlers[type] : undefined
    if (!handler) {
      send({ type: "error", message: "Unknown message type" })
      return
    }

    // Something else was chosen while an agent is still starting: call that start off instead
    // of waiting for it (Kiro takes seconds). A prompt, or a start of the same agent, waits.
    if (
      starting &&
      (type === "new_session" ||
        type === "open_session" ||
        type === "set_cwd" ||
        (type === "start" && message.connectorId !== starting.connectorId))
    ) {
      if (type === "set_cwd") interruptedStart = starting.connectorId
      starting.controller.abort()
    }

    queue = queue.then(async () => {
      try {
        await handler(message)
      } catch (error) {
        // Called off on purpose: nothing to report.
        if (error instanceof StartCancelled) return
        // Only invalid input keeps the session; anything else may have broken it (e.g. the
        // process died), so start a fresh one next time.
        if (!(error instanceof UserError) && view) closeSlot(view)
        send({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
          // An agent that could not start: the UI shows it with that agent.
          ...(error instanceof StartError ? { connectorId: error.connectorId } : {}),
        })
      }
    })
  })

  socket.on("close", () => {
    closed = true
    // An agent still starting would outlive the connection.
    starting?.controller.abort()
    stopSettings()
    clearInterval(changesPoll)
    clearTimeout(changesDebounce)
    clearTimeout(statusTimer)
    void projectWatch?.close()
    if (view) closeSlot(view)
    for (const slot of [...background]) closeSlot(slot)
    // Processes of this connection's own (no shared pool given) end with it.
    if (!options.processes) processes.closeAll()
  })
}
