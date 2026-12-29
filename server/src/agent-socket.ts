import { readFileSync } from "node:fs"
import { mkdir, open, readdir, realpath, rmdir, stat, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { WebSocket, RawData } from "ws"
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
  type Usage,
} from "./acp-session.js"
import { autoApproveOption } from "./auto-approve.js"
import { publicConnector, type Connector } from "./connectors.js"
import { DirectoryError, resolveDirectory } from "./dirs.js"
import { listFiles } from "./file-list.js"
import { layoutGraph } from "./graph.js"
import { watchProject, type ProjectEvent, type ProjectWatch } from "./project-watch.js"
import { titleFromReply } from "./reply-title.js"
import { bookmarksFromReply } from "./reply-bookmarks.js"
import { previewFromReply } from "./reply-preview.js"
import {
  GitError,
  findRepos,
  gitBranch,
  gitPlace,
  gitBranchLists,
  type BranchLists,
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
  gitRepoOf,
  gitRepoRoot,
  gitRepoSummary,
  lastRepoSummary,
  gitSync,
  gitStashAction,
  gitStashList,
  gitStashPush,
  gitStatus,
  gitSwitch,
  type CommitPart,
  type RepoSummary,
} from "./git.js"
import type { ToolCallInfo } from "./tool-calls.js"
import { handoverNote } from "./handover.js"
import {
  MAX_RUNNING_SUBSESSIONS,
  isTangoCommand,
  reportNote,
  subsessionNote,
  type ReportStatus,
  type SubsessionHub,
} from "./subsessions.js"
import { uiId, type SessionStore, type StoredSession } from "./session-store.js"
import type { ChoiceCache } from "./model-cache.js"
import type { SessionOptionsStore } from "./session-options-store.js"
import type { AppSettings, SettingsStore } from "./settings-store.js"
import { compactTranscript, userTurns, type TranscriptStore } from "./transcript-store.js"
import type { Work } from "./work.js"
import { folderChains, ownersOf, type ProjectFolder } from "./folder-guard.js"
import { allowedSomewhere, PROFILE_GONE, ProfileError, profileFor, refusalOf, type ModelPick, type Profile, type ProfileQuestion, type ProfileState, type ProfileStore } from "./profile-store.js"
import { removeProjectFiles, writeProjectFiles } from "./project-files.js"
import { SKILLS_DIR, type SkillStore } from "./skills.js"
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
 *   { type: "start", connectorId? }            start (or keep) a session, to learn its options: with
 *                                              the model for new sessions of the project's profile,
 *                                              or of this connector when the user picked one
 *   { type: "prompt", connectorId, text, images? }   starts a session first if needed; images:
 *                                              [{ mimeType, data (base64) }] when "session" says
 *                                              the agent takes them
 *   { type: "set_option", optionId, value }    pick a value of one of the session's options;
 *                                              answered with "session" (also after an error)
 *   { type: "set_cwd", path }                  change the working directory (another project): a
 *                                              new session of the same agent starts there
 *                                              ("conversation"); the open one stays in its folder
 *   { type: "new_session", connectorId? }      start a new conversation, like "start"; the other
 *                                              option values stay (with the same connector)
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
 *   { type: "get_branches", repo }             the branches of one repository of the conversation,
 *                                              answered with "branches"; "switch_branch" and
 *                                              "create_branch" take that `repo` too (else the
 *                                              panel's repository)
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
 *                                              its bookmarks (at most 512 KB); the answer is
 *                                              "file_content" (at once)
 *   { type: "write_file", path, text, baseMtime, force? }   replaces the text of an existing file of the
 *                                              project's folders (the editor's autosave). Refused as a
 *                                              "conflict" when the file's modified time is not `baseMtime`
 *                                              (the one of the "file_content" the editor started from, or of
 *                                              the last "file_saved"), unless `force`; the answer is
 *                                              "file_saved" (at once)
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
 *   { type: "refresh_changes" }                send "changes" again (at once)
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
 *   { type: "get_skills" }                      the skill library and the connectors' skills
 *                                              (answer "skills", with "error" if a change failed)
 *   { type: "set_skill", name, connectorId, enabled }   link a library skill into a connector's
 *                                              skills folder, or remove the link
 *   { type: "import_skill", path }              copy a folder with a SKILL.md into the library
 *   { type: "adopt_skill", name, connectorId }  move a connector's own skill into the library
 *   { type: "delete_skill", name }              remove it from the library (to the trash) and its links
 *   { type: "set_settings", settings }         store these app settings in settings.json (the
 *                                              others stay); answered with "settings" (at once).
 *                                              Stored only: interactive replies apply through
 *                                              set_choices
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
 *                                              given; `profileId`: its profile, needed when there
 *                                              are several; with `location` (a blank project) the folder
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
 *   Changes of the profiles (profile-store.ts), each handled at once and told to every connection
 *   ("profiles"). All may have `request`, for the answer, and `confirmed` (see "profile_saved").
 *   A model is { connectorId, model?, effort? }; ids of new things are the UI's.
 *   { type: "add_profile", id, name }          a new profile, with the first one's model for new sessions
 *   { type: "update_profile", id, changes }    changes: any of { name, connectors, standard,
 *                                              subsessions, autoApprove, favouriteModels,
 *                                              favouriteAgents }: true or false by connector id,
 *                                              the model for new sessions, whether agents are told
 *                                              they can start subsessions, the rules, and the
 *                                              starred models and agent configs by connector id
 *   { type: "remove_profile", id }             refused while projects use it, and for the first one
 *                                              autoApprove: { kinds, mcp }, the permission requests
 *                                              Tango answers itself with the agent's "allow once":
 *                                              kinds = tool kinds ("read", "edit", "execute",
 *                                              "fetch", "other"), mcp = MCP servers by connector id
 *                                              ({ claude: ["jira"] }); an MCP tool follows its
 *                                              server only (auto-approve.ts)
 *   { type: "add_task", profileId, id }        a task of the profile; also update_task (profileId, id,
 *                                              changes: any of { name, instructions, pick }, pick: its
 *                                              model, null: same as new sessions) and remove_task
 *                                              (profileId, id)
 *   { type: "import_tasks", profileId, from }  copies tasks of other profiles into profileId, as new
 *                                              tasks; from: [{ profileId, taskId }]. A model that is
 *                                              off or not offered there becomes its model for new
 *                                              sessions; a name it has gets " (2)"
 *   { type: "set_project_profile", root, id }  the profile of the project in that folder. What it does
 *                                              not allow is refused from then on: replies of its
 *                                              sessions with other connectors are stopped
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
 *                                              Also `profiles`, as in "profiles" (null: unreadable,
 *                                              and `profilesError` says why)
 *   { type: "profiles", profiles, projects }
 *                                              all profiles (`connectors`: those that are on), the
 *                                              chosen one's id by project folder,
 *                                              after any connection changed them
 *   { type: "profile_saved", request?, error?, question? }   the answer to each change of the
 *                                              profiles, after its "profiles" (error: why it was
 *                                              refused; question: not made yet, the user has to
 *                                              confirm it, ProfileQuestion)
 *   { type: "session_continued", message }    a blocked conversation on screen went on with the profile's
 *                                              default model (message: the note to show until the next prompt)
 *   { type: "session_blocked", message }       the conversation on screen has no agent: its project's
 *                                              profile does not allow the connector, or is not there
 *                                              any more. A saved session's stored transcript came before it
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
 *                                              was on screen, and it has not been opened since (false while one of its
 *                                              subsessions works); archived = the user archived it; turnStarted = when its running reply started (ms), else null;
 *                                              state =
 *                                              "running" while it replies (a subsession: until its
 *                                              parent has its report), "waiting" while it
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
 *   { type: "repos", repos, selected, cached? }   the repositories of the conversation: the folder's
 *                                              own, those in the folders one or two levels under
 *                                              it, and those its agent changed files in
 *                                              (StoredSession.repos); repos: [{ root, name, branch,
 *                                              files, added, removed, truncated, changes }]
 *                                              (changes: the files as in "changes"); selected = the
 *                                              root the Git panel shows (null: none). Sent when it
 *                                              differs, after each lookup of "changes"; cached = as
 *                                              last known, git's answer follows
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
 *   { type: "dir_listing", path, entries: [{ name, dir, link? }], truncated }   answer to list_dir,
 *                                              folders first; .git and .DS_Store left out; or
 *                                              { path, error }
 *   { type: "git", own, branch, branches, remoteBranches, sync?, ahead? }   git branch of the directory
 *                                              (short hash when detached, null outside a repo),
 *                                              own = it is the repository the folder itself is in,
 *                                              its local branches, the remote branches without a
 *                                              local one ("origin/feat") and the upstream state
 *                                              { upstream, ahead, behind, hasRemote }; after
 *                                              hello, each directory change, each turn and
 *                                              switch_branch
 *                                              (sync: after fetch, pull and push only; ahead: the
 *                                              branches as last known, the full message follows)
 *   { type: "branches", repo, branches, remoteBranches }   the answer to "get_branches"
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
 *                                              "session" follows. sessionId null: a new session has
 *                                              this connector; "session_settings" with what its
 *                                              pickers show until then may follow
 *   { type: "queue", items: [{ id, text, images }] }   the messages waiting to be sent
 *   { type: "queued_sent", text, images? }     a queued message is sent now; its reply follows
 *   { type: "queue_returned", items }          stopped or failed: the queued messages were not
 *                                              sent and are given back
 *   { type: "turn_start" }                     the session shown again is still replying, or a
 *                                              subsession's report started a turn
 *   { type: "efforts", connectorId, model, efforts, error? }   the model's effort levels
 *                                              (after get_efforts, for the subsession rules)
 *   { type: "permission_answered", id, optionId, auto? }   how a permission_request was
 *                                              answered: sent when a session is shown again, and
 *                                              right after the request when the auto-approve
 *                                              rules answered it (auto: true)
 *   { type: "error", message, connectorId? }   connectorId: that connector could not start
 *     resetsAt?                                a usage limit of the plan is reached until then
 */
export type ClientMessage =
  | { type: "start"; connectorId?: string }
  | { type: "prompt"; connectorId: string; text: string; images?: Image[] }
  | { type: "set_option"; optionId: string; value: string }
  | { type: "set_cwd"; path: string }
  | { type: "new_session"; connectorId?: string }
  | { type: "switch_connector"; connectorId: string; modelId?: string }
  | { type: "open_session"; connectorId: string; sessionId: string }
  | { type: "fork"; point: number }
  | { type: "rename_session"; connectorId: string; sessionId: string; title: string }
  | { type: "archive_session"; connectorId: string; sessionId: string; archived: boolean }
  | { type: "set_worktree"; enabled: boolean }
  | { type: "delete_session"; connectorId: string; sessionId: string }
  | { type: "switch_branch"; branch: string; repo?: string }
  | { type: "create_branch"; name: string; repo?: string }
  | { type: "get_branches"; repo: string }
  | { type: "fetch" }
  | { type: "pull" }
  | { type: "push" }
  | { type: "get_diff"; path: string; repo?: string }
  | { type: "get_file"; path: string }
  | { type: "write_file"; path: string; text: string; baseMtime: number | null; force?: boolean }
  | { type: "list_dir"; path: string }
  | { type: "refresh_changes" }
  | { type: "select_repo"; root: string }
  | { type: "refresh_repos" }
  | { type: "get_project_folders" }
  | { type: "refresh_lists"; connectorId: string }
  | { type: "get_skills" }
  | { type: "set_skill"; name: string; connectorId: string; enabled: boolean }
  | { type: "import_skill"; path: string }
  | { type: "adopt_skill"; name: string; connectorId: string }
  | { type: "delete_skill"; name: string }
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
  | { type: "cancel_subagent"; id: string }
  | { type: "get_efforts"; connectorId: string; model: string }

/** How long a page that lost its connection has to come back before its sessions are stopped. */
const REATTACH_MS = 30_000

/**
 * The connections whose socket closed while a session was working, by their page's id: the same tab
 * takes its own over when it comes back (a reload, a lost connection). See handleAgentSocket.
 */
export class Detached {
  private waiting = new Map<string, { attach: (socket: WebSocket) => void; end: () => void; timer: NodeJS.Timeout }>()
  private stopped = false
  /** The latest socket of each page. */
  private sockets = new Map<string, WebSocket>()

  constructor(private readonly ms = REATTACH_MS) {}

  /** Keeps a connection until its page is back or the time is up; false once the server closes. */
  hold(client: string, attach: (socket: WebSocket) => void, end: () => void) {
    if (this.stopped) return false
    const timer = setTimeout(() => {
      this.waiting.delete(client)
      end()
    }, this.ms)
    this.waiting.set(client, { attach, end, timer })
    return true
  }

  /**
   * A page connected: it gets its held connection back, or a new one from `create`. A reload can
   * connect before its old socket is seen to close, so that is waited for briefly first. (A copy of
   * a tab has the same id, and its old socket stays open: it then gets a new connection.)
   */
  join(client: string, socket: WebSocket, create: () => void) {
    const before = this.sockets.get(client)
    this.sockets.set(client, socket)
    const go = () => {
      if (socket.readyState === socket.OPEN && !this.take(client, socket)) create()
    }
    if (!before || before.readyState === before.CLOSED) return go()
    // What the page sends meanwhile is read once something listens.
    socket.pause()
    const closed = () => {
      clearTimeout(timer)
      before.off("close", closed)
      go()
      socket.resume()
    }
    const timer = setTimeout(closed, 500)
    before.once("close", closed)
  }

  /** Gives the held connection of `client` this socket; false if there is none. */
  take(client: string, socket: WebSocket) {
    const held = this.waiting.get(client)
    if (!held) return false
    this.waiting.delete(client)
    clearTimeout(held.timer)
    held.attach(socket)
    return true
  }

  /** The server closes: every held connection ends now. */
  stop() {
    this.stopped = true
    for (const { end, timer } of this.waiting.values()) {
      clearTimeout(timer)
      end()
    }
    this.waiting.clear()
  }
}

export interface AgentSocketOptions {
  /** Where this connection waits for its page after a lost connection, with the page's id. */
  reattach?: { detached: Detached; client: string }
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
  /** What runs on its own, for the server to wait for when it closes. */
  work: Work
  /** The skill library and the connectors' skill folders. */
  skillStore: SkillStore
  /** Where agents are asked for their global agent configs (refresh_lists). Defaults to ~. */
  homeDir?: string
  /** The app settings (settings.json). */
  settingsStore: SettingsStore
  /** Copies of the sessions' conversations, shown at once when a session is opened. */
  transcriptStore: TranscriptStore
  /** The projects: a session's extra folders are its project's. */
  projectStore: ProjectStore
  /** What each project may use. */
  profileStore: ProfileStore
  /** Lets the agents start subsessions; without it they are not told about them. */
  subsessions?: SubsessionHub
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

/** A folder's list (list_dir) has at most this many entries. */
const MAX_DIR_ENTRIES = 2000
/** Left out of a folder's list, as in VS Code (everything else shows, git-ignored files too). */
const HIDDEN_ENTRIES = new Set([".git", ".DS_Store"])
/** The viewer shows at most this much of a file. */
const MAX_FILE_BYTES = 512 * 1024

/** How often the changed files are looked up while a reply runs. */
const CHANGES_POLL_MS = 1500
/** How long an agent may take to start and report its lists (refresh_lists). */
const LISTS_TIMEOUT_MS = 60_000
/** A finished tool call is followed by a lookup after this pause (several often come at once). */
const CHANGES_DEBOUNCE_MS = 300
/** Git is looked at again at most this often after events in the project's folders. */
const STATUS_THROTTLE_MS = 500

/** The branches of each repository, as last looked up. */
const branchLists = new Map<string, BranchLists>()

/** The context window (tokens) of each connector's models, as last reported. */
const contextWindows = new Map<string, number>()
const windowKey = (connectorId: string, usage: Usage) => `${connectorId}\n${usage.model ?? ""}`
function noteWindow(connectorId: string, usage: Usage) {
  if (usage.size) contextWindows.set(windowKey(connectorId, usage), usage.size)
}

/** A live agent session of a connection (see `view` and `background` in handleAgentSocket). */
interface Slot {
  /** The last context use its agent reported with a smaller window than known (steadyUsage). */
  doubtedUsage?: Usage & { type: "usage" }
  /** Its worktrees are still being looked up or made again. */
  placing: boolean
  /** Set once the agent has started. */
  session: AgentSession | undefined
  /** A session without its agent, which the project's profile refuses: only its transcript shows, and what it waits for stays. */
  shown?: { connectorId: string; sessionId: string; refusal: string; /** The switch to the profile's default was tried. */ tried?: boolean }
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
  /** When the running (or last) reply started (ms). */
  turnStarted: number
  /** Its Bookmarks tab, in the order they were added (StoredSession.bookmarks). */
  bookmarks: string[]
  /** Those the user removed (StoredSession.unbookmarked). */
  unbookmarked: string[]
  /** Those its agent added that the user has not seen yet (StoredSession.newBookmarks). */
  newBookmarks: string[]
  /** Changed before its agent had started: stored once it has. */
  bookmarksUnsaved?: boolean
  /** What its agent gives the `tango` command to say which session it is (subsessions.ts). */
  key?: string
  /** The model for new sessions it started with, while neither the user picked another one nor its profile has one. */
  standard?: ModelPick
  /** Its settings are being made those it starts with: the UI hears of them once they are. */
  settling?: boolean
  /** It is a subsession: its agent cannot start any. */
  child?: boolean
  /** A subsession's task whose end its parent is told. */
  task?: { parent: Slot; userJoined: boolean }
  /** The last reply and how it ended, for the report. */
  outcome?: { status: ReportStatus; text: string }
  /** Its subsessions that work on a task. */
  tasks?: Set<Slot>
  /** Reports of subsessions not sent to its agent yet (reportNote). */
  reports?: string[]
  /** The user stopped it: reports wait for their next message. */
  held?: boolean
}

/** What a turn sends. `reports`: its text is these reports of subsessions. */
interface Message {
  text: string
  images: Image[]
  reports?: string[]
}

/** The slot has the session with the agent's id `sessionId`. */
const holds = (slot: Slot, connectorId: string, sessionId: string) =>
  slot.session
    ? slot.session.connector.id === connectorId && slot.session.id === sessionId
    : slot.shown?.connectorId === connectorId && slot.shown.sessionId === sessionId

/** A slot without its agent yet, with what is stored of its session. */
const newSlot = (root: string, stored?: StoredSession): Slot => {
  const bookmarks = readPathList(stored?.bookmarks, MAX_BOOKMARKS)
  return {
    session: undefined, log: [], asks: new Map(), folderNote: null, handoverFrom: stored?.handoverFrom ?? null, handoverNote: null, folders: [], root,
    foldersNote: null, busy: false, queue: [], state: new Map(), repos: readRepos(stored?.repos), turnStarted: 0, placing: false, bookmarks,
    unbookmarked: readPathList(stored?.unbookmarked, MAX_UNBOOKMARKED),
    newBookmarks: readPathList(stored?.newBookmarks, MAX_BOOKMARKS).filter((p) => bookmarks.includes(p)),
  }
}

/** Still wanted when the user is elsewhere: it replies, has a task to report, or waits for subsessions. */
const pending = (slot: Slot) => slot.busy || slot.task !== undefined || Boolean(slot.tasks?.size) || Boolean(slot.reports?.length)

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
export function handleAgentSocket(first: WebSocket, options: AgentSocketOptions) {
  /** The page's socket; another one after it reconnected (see Detached). */
  let socket = first
  const { connectors, sessionStore, modelCache, agentCache, optionsStore, settingsStore, transcriptStore, projectStore, profileStore, skillStore, work } = options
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
  /** `byProfile`: with the connector of the profile, not one that was picked. */
  let starting: { controller: AbortController; connectorId: string; openId?: string; root: string; byProfile: boolean } | null = null
  /** Subsessions being started, to call off when the socket closes. */
  const childStarts = new Map<AbortController, { slot: Slot; connector: Connector }>()
  /** The socket closed: no agent may start for it any more. */
  let closed = false
  /** A start that a folder change called off, or that no profile allowed yet, goes on in the next folder: with the connector picked for it, or the profile's. */
  let interruptedStart: { connectorId?: string } | null = null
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

  /** False while a page that came back waits for its hello (attach). */
  let greeted = true
  const send = (message: object) => {
    if (greeted && socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }

  /**
   * The repository the Git panel shows, picked with select_repo; null = the default one (see
   * repoDir). Set back to null when the folder or the conversation changes.
   */
  let selectedRepo: string | null = null
  /** The worktrees whose repositories the Git panel shows (the session on screen's), if any. */
  let gitTree: string | undefined
  /** Another folder is open, and the Git panel does not show it yet: it waits for the session's worktrees. */
  let gitBehind = false
  /** The repositories of the folder, looked up once per folder (refresh_repos looks again). */
  let workspaceRepos: { folder: string; repos: Promise<string[]> } | null = null
  /** The repository of each folder of a changed file, so a tool call costs no git call twice. */
  const repoOfDir = new Map<string, Promise<string | null>>()

  /**
   * The folder's own repository, then the ones in the folders under it, then the same for each
   * folder linked to its project, as git names their roots.
   */
  function scanWorkspace(force = false) {
    // The session on screen may work in worktrees of the repositories: those are its.
    const tree = view?.worktree
    const key = `${cwd}\n${tree?.id ?? ""}`
    if (force || !workspaceRepos || workspaceRepos.folder !== key) {
      workspaceRepos = { folder: key, repos: findWorkspace(cwd, tree) }
    }
    return workspaceRepos.repos
  }

  async function findWorkspace(folder: string, tree: Worktree | undefined) {
    const found: Array<string | null> = []
    for (const dir of [folder, ...(await projectFolders(folder))].map((d) => worktreeOf(tree, d))) {
      found.push(await gitRepoRoot(dir), ...(await Promise.all((await findRepos(dir)).map(gitRepoRoot))))
    }
    return [...new Set(found.filter((root): root is string => root !== null))]
  }

  /** The repositories of the conversation on screen: its folder's, then the ones its agent changed files in. */
  async function knownRepos() {
    return [...new Set([...(await scanWorkspace()), ...(view?.repos ?? [])])]
  }

  /** `repo` as named by the UI: only a repository of this conversation. */
  async function namedRepo(repo: unknown): Promise<string> {
    if (typeof repo !== "string" || !(await knownRepos()).includes(repo)) {
      throw new UserError(`Not a repository of this conversation: ${String(repo)}`)
    }
    return repo
  }

  /** Where the Git panel's git commands run: the picked repository, else the folder's, else the first one known. */
  async function repoDir() {
    if (selectedRepo) return selectedRepo
    return (await gitRepoRoot(worktreeOf(view?.worktree, cwd))) ?? (await knownRepos())[0] ?? cwd
  }

  /** Adds the repositories of the files a finished tool call changed to the slot's. */
  async function noteRepos(slot: Slot, call: ToolCallInfo) {
    const base = slot.session?.cwd ?? cwd
    let reposAdded = false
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
    // Only the project's folders count: what the agent does elsewhere is not followed.
    for (const file of changedPaths(call, base)) {
      if (!(await inProject(file, slot))) continue
      const root = await rootOf(path.dirname(file), () => gitRepoOf(file))
      add(root)
    }
    if (!reposAdded) return
    await storeWork(slot)
    if (slot === view) void sendRepos()
  }

  /** Saves a slot's repositories with its session. */
  async function storeWork(slot: Slot) {
    if (!slot.session) return
    await sessionStore.update(slot.session.connector.id, slot.session.id, {
      repos: slot.repos,
    })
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
    const saved = slot.session ? { connectorId: slot.session.connector.id, sessionId: slot.session.id } : slot.shown
    if (!saved) {
      slot.bookmarksUnsaved = true
      return
    }
    slot.bookmarksUnsaved = false
    await sessionStore.update(saved.connectorId, saved.sessionId, {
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

  /** list_dir: one folder of the project (a bookmarked one), folders first. */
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

  /** A file of the project, or a bookmarked one, as text for the viewer (the path comes from the UI). */
  async function sendFileContent(file: unknown) {
    const base = { type: "file_content", path: file }
    try {
      if (typeof file !== "string" || !((await shownInProject(file)) || (await inBookmarks(file)))) {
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
      // The Git panel's marks: git is looked at again (no reply is running, so nothing else would).
      scheduleChanges()
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT"
      send({ ...base, error: missing ? "The file no longer exists." : error instanceof Error ? error.message : String(error) })
    }
  }

  /** The last "repos" message, so only differences are sent. */
  let lastRepos = ""
  /** Counts the folders and sessions shown: a lookup that began for an earlier one is not sent. */
  let reposShown = 0
  /** The `reposShown` a lookup runs for, if one does. */
  let reposBusy: number | null = null
  let reposAgain = false

  /**
   * The repository the panel shows of `repos`, `selected` being its default: while none was picked,
   * the first with changes goes before one without (the list of repositories folds those away).
   */
  function preferredRepo(repos: RepoSummary[], selected: string | null): string | null {
    if (selectedRepo !== null || repos.length < 2) return selected
    const changed = repos.filter((repo) => repo.files > 0)
    return (changed.find((repo) => repo.root === selected) ?? changed[0])?.root ?? selected
  }

  /**
   * Sends the repositories as they were when git was last asked (`cached`); the ones it was not
   * asked about yet are looked up first. `opening`: a session that is about to be opened, before it
   * is the view. `wait`: for those lookups too.
   */
  async function sendCachedRepos(opening?: { tree: Worktree | undefined; repos: string[] }, wait = false) {
    if (opening) {
      reposShown++
      lastRepos = ""
    }
    const shown = reposShown
    const roots = opening ? [...new Set([...(await findWorkspace(cwd, opening.tree)), ...opening.repos])] : await knownRepos()
    const selected = opening
      ? ((await gitRepoRoot(worktreeOf(opening.tree, cwd))) ?? roots[0] ?? null)
      : await gitRepoRoot(await repoDir())
    if (opening) await sendGitAhead(selected ?? cwd, selected !== null && selected === (await gitRepoRoot(worktreeOf(opening.tree, cwd))), () => shown === reposShown)
    const show = () => {
      const repos = roots.map(lastRepoSummary).filter((r) => r !== undefined)
      if (repos.length === 0 || repos.length < roots.length) return
      // Git's answer came first, or another folder or session.
      if (lastRepos !== "" || shown !== reposShown || socket.readyState !== socket.OPEN) return
      send({ type: "repos", repos, selected: preferredRepo(repos, selected), cached: true })
    }
    const missing = roots.filter((root) => !lastRepoSummary(root))
    if (missing.length === 0) return show()
    // A lookup that runs already will do (0).
    const found = Promise.all(missing.map((root) => gitRepoSummary(root, 0))).then(show)
    if (wait) await found
  }

  /**
   * Sends the repositories of the conversation with their changes, and the one the Git panel shows.
   * `force`: for another folder or session. The last known ones go first, and it does not wait for
   * a lookup of the earlier one. `since`: a lookup from this time or later will do (gitRepoSummary).
   */
  async function sendRepos(force = false, since = performance.now()) {
    if (force) {
      reposShown++
      lastRepos = ""
    } else if (reposBusy === reposShown) {
      reposAgain = true
      return
    }
    const shown = reposShown
    reposBusy = shown
    try {
      if (force) await sendCachedRepos(undefined, true)
      if (shown !== reposShown) return
      do {
        reposAgain = false
        const roots = await knownRepos()
        const from = since
        const repos = (await Promise.all(roots.map((root) => gitRepoSummary(root, from)))).filter((r): r is RepoSummary => r !== null)
        let selected = await gitRepoRoot(await repoDir())
        if (shown !== reposShown || socket.readyState !== socket.OPEN) return
        const pick = preferredRepo(repos, selected)
        if (selectedRepo === null && repos.length > 1 && pick !== null && repos.some((repo) => repo.files > 0)) {
          selectedRepo = pick
          if (pick !== selected) {
            selected = pick
            void sendGit({ first: true })
            void sendChanges()
          }
        }
        const message = { type: "repos", repos, selected }
        const json = JSON.stringify(message)
        if (json !== lastRepos) {
          lastRepos = json
          send(message)
        }
        since = performance.now()
      } while (reposAgain)
    } finally {
      if (reposBusy === shown) reposBusy = null
    }
  }

  /** Counts the lookups of sendProjectFolders: only the last one is sent. */
  let foldersAsked = 0

  /**
   * The Project view's list: the folder and the folders linked to its project, each followed by
   * the repositories under it. A session with worktrees gets its worktrees' paths. Sent ahead too,
   * when the session or its project changes: a new terminal's menu and the status bar show it at once.
   * `opening`: the stored worktrees of a session that is about to be opened, before it is the view.
   */
  async function sendProjectFolders(opening?: { tree: Worktree | undefined }): Promise<void> {
    // Its worktrees are not known yet: ensureSession sends the list once they are.
    if (!opening && view?.placing) return
    const asked = ++foldersAsked
    const folder = cwd
    const tree = opening ? opening.tree : view?.worktree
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
    // Asked for again meanwhile: that answer is the newer one.
    if (asked !== foldersAsked || socket.readyState !== socket.OPEN) return
    if (opening) {
      if (folder === cwd) send({ type: "project_folders", folder, entries: groups.flat() })
      return
    }
    // Another folder or session meanwhile: its list instead, the UI waits for an answer.
    if (folder !== cwd || tree?.id !== view?.worktree?.id || view?.placing) return sendProjectFolders()
    send({ type: "project_folders", folder, entries: groups.flat() })
  }

  /**
   * Sends the git branch of the repository the panel shows (the agent may switch it during a turn).
   * `first`: for another folder or session, so what needs no git process is sent ahead. `withSync`:
   * how far it is from its upstream too, four git processes one after the other.
   */
  async function sendGit({ first = false, withSync = false } = {}) {
    const folder = cwd
    const picked = selectedRepo
    const dir = await repoDir()
    const own = (await gitRepoRoot(worktreeOf(view?.worktree, folder))) === (await gitRepoRoot(dir)) ? dir : null
    if (first) await sendGitAhead(dir, own !== null, () => folder === cwd && picked === selectedRepo)
    const [found, sync] = await Promise.all([gitBranchLists(dir), withSync ? gitSync(dir) : undefined])
    // Last: it may have been switched while git listed the branches.
    const place = await gitPlace(dir)
    // None in a repository that had some: git took too long.
    const lists = place && found.branches.length === 0 ? (branchLists.get(dir) ?? found) : found
    branchLists.set(dir, lists)
    if (folder !== cwd || picked !== selectedRepo) return
    send({ type: "git", own: own !== null && place !== null, branch: place?.branch ?? null, ...lists, ...(sync === undefined ? {} : { sync }) })
  }

  /** The branch, read from git's files, with the branches to switch to as last known. */
  async function sendGitAhead(dir: string, own: boolean, current: () => boolean) {
    const place = await gitPlace(dir)
    if (!current()) return
    send({ type: "git", own: own && place !== null, branch: place?.branch ?? null, ...(branchLists.get(dir) ?? { branches: [], remoteBranches: [] }), ahead: true })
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
    // The repositories are looked up side by side with the panel's one (one lookup for both); for
    // another folder (`force`) without waiting for a lookup that runs.
    let since = performance.now()
    if (force) {
      lastChanges = ""
      void sendRepos(true, since)
    }
    if (changesBusy) {
      changesAgain = true
      return
    }
    changesBusy = true
    let first = true
    try {
      do {
        changesAgain = false
        if (!first) since = performance.now()
        if (!force || !first) void sendRepos(false, since)
        first = false
        const folder = cwd
        const picked = selectedRepo
        const dir = await repoDir()
        const changes = await gitStatus(dir, since)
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
      await sendGit({ withSync: true })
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
    work.track(cacheModels(active), "Could not save the model list")
    work.track(rememberOptions(active), "Could not save the session settings")
    // A listed session keeps its own settings too (not one that has had no prompt: it is not stored).
    const { options } = active.config
    if (options.length > 0) {
      const settings = { options, images: active.canImage }
      work.track(sessionStore.update(active.connector.id, active.id, { settings }), "Could not save the session's settings")
    }
  }

  /** The profiles; a change that is refused, or a file that cannot be read, is the user's to know. */
  async function changingProfiles<T>(work: () => Promise<T>) {
    try {
      return await work()
    } catch (error) {
      throw error instanceof ProfileError ? new UserError(error.message) : error
    }
  }
  const profiles = () => changingProfiles(() => profileStore.get())

  /**
   * Why an agent of the connector may not work for the project in `root` with these folders; null when
   * it may. The UI is not asked. Every session has this as its guard (startAgent): it is asked right
   * before anything is given to its agent. The other calls only refuse before something else changes.
   */
  async function refusal(root: string, connector: { id: string; name: string }, folders: string[], tree?: Worktree) {
    const state = await profiles()
    return refusalOf(state, root, connector) ?? (await foreignFolder(state, root, [connector], folders, tree))
  }
  const slotRefusal = (slot: Slot, connector: Connector) => refusal(slot.root, connector, slot.folders, slot.worktree)

  /**
   * Whether the project in `root`, with these linked `folders` and worktrees, works in a folder that
   * concerns another project (ownersOf in folder-guard.ts) which does not allow one of these
   * connectors: what to tell the user, else null.
   */
  async function foreignFolder(
    state: ProfileState,
    root: string,
    wanted: Array<{ id: string; name: string }>,
    folders: string[],
    tree?: Worktree
  ) {
    // These are on in every profile: there is nothing to keep apart.
    if (
      state.profiles.every((p) => wanted.every((c) => p.connectors.includes(c.id))) &&
      Object.keys(state.projects).every((other) => profileFor(state, other))
    ) {
      return null
    }
    try {
      const names = new Map<string, string>()
      const all: ProjectFolder[] = []
      const add = (project: string, folder: string, kind: ProjectFolder["kind"]) => all.push({ project, folder, kind })
      for (const p of await projectStore.all()) {
        names.set(p.root, p.name)
        add(p.root, p.root, "root")
        for (const folder of p.folders) add(p.root, folder, "linked")
      }
      for (const at of [root, ...Object.keys(state.projects)]) if (at && !names.has(at)) add(at, at, "root")
      // The repositories of its worktrees count as linked: they are around or in its folders.
      const repos = tree?.repos.map((r) => r.repo) ?? []
      for (const folder of [...folders, ...repos]) add(root, folder, "linked")
      const trees = (await sessionStore.list()).flatMap((s) => {
        const own = readWorktree(s.worktree)
        return own ? [{ ...own, project: s.cwd }] : []
      })
      if (tree) trees.push({ ...tree, project: root })
      for (const { project, dir } of trees) add(project, dir, "worktrees")

      const chain = folderChains()
      const own = new Set([root, ...folders, ...repos, ...(tree?.repos ?? []).map((r) => r.path)].filter(Boolean))
      for (const folder of [...own]) {
        const chained = await chain(folder)
        const inTrees = []
        for (const other of trees) {
          const dir = (await chain(other.dir))[0]
          const inside = chained.includes(dir)
          if (inside) inTrees.push(other)
          // A worktree has the code of its repository, which may be another project's too.
          if (inside || (await chain(other.dir)).includes(chained[0])) for (const { repo } of other.repos) own.add(repo)
        }
        for (const parent of new Set([await projectsParent(), projectStore.folder])) {
          const known = await chain(path.join(parent, WORKTREES_DIR))
          const inside = chained.includes(known[0])
          // Without the sessions nobody knows whose the worktrees are.
          if (inside ? inTrees.length === 0 : known.includes(chained[0]) && (await sessionStore.damaged())) {
            return inside
              ? `${folder} is in the folder of Tango's worktrees, and no session has it, so its project is not known`
              : `${folder} contains Tango's worktrees, and their projects are not known because sessions.json could not be read`
          }
        }
        // In a worktree, a project of its own does not hide the one whose worktree it is.
        for (const { project } of inTrees) {
          const refused = project !== root && refusedBy(project, wanted)
          if (refused) return `${folder} belongs to ${refused}`
        }
      }
      for (const folder of own) {
        const owners = await ownersOf(folder, root, all, chain)
        for (const { project, around } of owners) {
          const refused = around && refusedBy(project, wanted)
          if (refused) return `${folder} belongs to ${refused}`
        }
        const inner = [...new Set(owners.filter((o) => !o.around).map((o) => o.project))].filter((p) => refusedBy(p, wanted))
        if (inner.length > 0) {
          const more = inner.length > 1 ? `. It contains folders of ${inner.length} such projects` : ""
          return `${folder} contains a folder of ${refusedBy(inner[0], wanted)}${more}`
        }
      }
      return null

      function refusedBy(project: string, wanted: Array<{ id: string; name: string }>) {
        const connector = wanted.find((c) => refusalOf(state, project, c))
        if (!connector) return null
        const profile = profileFor(state, project)
        return `the project ${names.get(project) ?? (path.basename(project) || project)}: ${
          profile ? `the profile ${profile.name} does not allow ${connector.name}` : "its profile no longer exists"
        }`
      }
    } catch (error) {
      throw new UserError(`Could not check which projects the folders belong to: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The same for a session that has not started yet, in the folders that the project has now. */
  const projectRefusal = async (root: string, connector: { id: string; name: string }, tree?: Worktree) =>
    refusal(root, connector, await projectFolders(root), tree)

  async function requireAllowed(root: string, connector: Connector, tree?: Worktree) {
    const refused = await projectRefusal(root, connector, tree)
    if (refused) throw new UserError(refused)
  }

  /** Before `folder` is linked to the project in `root` (none yet: undefined) with this profile. */
  async function requireLinkable(state: ProfileState, root: string | undefined, profile: Profile | null | undefined, folder: string) {
    const refused = await foreignFolder(state, root ?? "", connectors.filter((c) => profile?.connectors.includes(c.id)), [folder])
    if (refused) throw new UserError(refused)
  }

  /** For what belongs to no project: its lists for the settings. */
  async function requireAllowedSomewhere(connector: Connector) {
    if (!allowedSomewhere(await profiles(), connector.id)) throw new UserError(`No profile allows ${connector.name}`)
  }

  /**
   * A new session in the project on screen, with the model for new sessions of its profile; `picked`:
   * the user picked this connector for it, which counts if it is allowed. When its
   * profile is gone none starts until another one is chosen (followProfiles).
   * `previous`: the session whose other settings it takes, if it has the same connector.
   */
  async function startNew(picked?: string, previous?: AgentSession) {
    const profile = profileFor(await profiles(), cwd)
    const allowed = connectors.filter((c) => profile?.connectors.includes(c.id))
    const connector = allowed.find((c) => c.id === picked) ?? allowed.find((c) => c.id === profile?.standard?.connectorId) ?? allowed[0]
    const refused = !profile
      ? PROFILE_GONE
      : connector
        ? await projectRefusal(cwd, connector)
        : `The profile ${profile.name} has no connector that is there`
    if (refused) {
      endSession()
      interruptedStart = picked === undefined ? {} : { connectorId: picked }
      send({ type: "session_blocked", message: refused })
      return
    }
    if (connector.id !== picked) send({ type: "connector_changed", connectorId: connector.id, sessionId: null })
    if (!session) await sendExpected(connector, profile!.standard, previous)
    await ensureSession(connector.id, undefined, false, undefined, { previous, byProfile: connector.id !== picked })
  }

  /** What the pickers show while a new session starts: its connector's last settings, with the profile's model. */
  async function sendExpected(connector: Connector, standard: ModelPick | null, previous?: AgentSession) {
    const last =
      previous?.connector.id === connector.id
        ? { options: previous.config.options, images: previous.canImage }
        : (await optionsStore.all())[connector.id]
    if (!last) return
    const wanted: Record<string, string | undefined> =
      standard?.connectorId === connector.id ? { model: standard.model, thought_level: standard.effort } : {}
    const options = last.options.map((o) => {
      const value = wanted[o.category ?? ""]
      return value && o.choices.some((c) => c.id === value) ? { ...o, currentId: value } : o
    })
    send({ type: "session_settings", connectorId: connector.id, sessionId: null, settings: { ...last, options } })
  }

  /**
   * Gives a new session the model and effort for new sessions of its project's profile, and the other
   * settings of `previous`. A model that is not offered any more leaves the connector's default.
   */
  async function applyStandard(slot: Slot, active: AgentSession, previous?: AgentSession) {
    if (previous?.connector.id === active.connector.id) {
      await select(previous.config.options.filter((o) => o.category !== "model" && o.category !== "thought_level"), active)
    }
    const standard = profileFor(await profiles(), slot.root)?.standard
    if (standard?.connectorId !== active.connector.id) return
    slot.standard = standard
    for (const [category, wanted] of [["model", standard.model], ["thought_level", standard.effort]]) {
      const option = active.config.options.find((o) => o.category === category)
      if (!wanted || option?.currentId === wanted) continue
      if (!option?.choices.some((c) => c.id === wanted)) return
      await active.setOption(option.id, wanted)
    }
  }

  /** A saved session whose agent may not run: what is stored of it, to read. */
  function showWithoutAgent(stored: StoredSession, log: Slot["log"], tree: Worktree | undefined, refused: string) {
    endSession()
    view = {
      ...newSlot(cwd, stored),
      log: [...log],
      ...(tree ? { worktree: tree } : {}),
      shown: { connectorId: stored.connectorId, sessionId: stored.sessionId, refusal: refused },
    }
    takeOver(view, stored.connectorId, stored.sessionId)
    gitBehind = false
    selectedRepo = null
    gitTree = tree?.id
    void sendBookmarks(true)
    void sendProjectFolders()
    void sendGit({ first: true })
    void sendChanges(true)
    send({ type: "session_blocked", message: refused })
  }

  /** What a blocked session waits for (its subsessions, their reports) goes to the slot that shows it now. */
  function takeOver(slot: Slot, connectorId: string, sessionId: string) {
    const old = [...background].find((s) => !s.session && holds(s, connectorId, sessionId))
    if (!old) return
    slot.tasks = old.tasks
    slot.reports = old.reports
    slot.held = old.held
    for (const child of slot.tasks ?? []) if (child.task) child.task.parent = slot
    old.tasks = old.reports = undefined
    if (!pending(old)) closeSlot(old)
  }

  /**
   * The blocked conversation on screen goes on with the profile's default model (switch_connector's path).
   * Nothing is sent to the new agent until the next prompt. Without a result the state stays blocked.
   */
  async function continueWithDefault() {
    const shown = view?.shown
    if (!view || !shown || shown.tried) return
    shown.tried = true
    const profile = profileFor(await profiles(), view.root)
    const standard = profile?.standard
    const connector = connectors.find((c) => c.id === standard?.connectorId)
    if (!profile || !standard || !connector || connector.id === shown.connectorId || !profile.connectors.includes(connector.id)) return
    if (!(await sessionStore.get(shown.connectorId, shown.sessionId))) return
    const from = connectors.find((c) => c.id === shown.connectorId)?.name ?? shown.connectorId
    try {
      await handlers.switch_connector({ type: "switch_connector", connectorId: connector.id, modelId: standard.model })
    } catch {
      // The default did not start or is not allowed: the conversation stays blocked.
      return
    }
    const active = view?.session
    if (!active || active.connector.id !== connector.id) return
    // The effort of the default, when the model offers it.
    const effort = active.config.options.find((o) => o.category === "thought_level")
    if (standard.effort && effort && effort.currentId !== standard.effort && effort.choices.some((c) => c.id === standard.effort)) {
      await active.setOption(effort.id, standard.effort).catch(() => {})
      sendSession(active)
    }
    const model = active.config.options.find((o) => o.category === "model")
    const name = model?.choices.find((c) => c.id === model.currentId)?.name
    send({ type: "session_continued", message: `${from} is off in ${profile.name}. Continues with ${[connector.name, name].filter(Boolean).join(", ")}.` })
  }

  /** A session whose connector is not allowed any more: its agent closes it, with all that runs in it. Its transcript stays. */
  async function block(slot: Slot, refused: string) {
    const active = slot.session
    // Without a prompt yet: another connector takes its place (followProfiles).
    if (!active || (!slot.busy && !(await sessionStore.get(active.connector.id, active.id)))) return
    if (slot.session !== active) return
    // Reports of its subsessions wait for the user.
    slot.held = true
    for (const [id, answer] of slot.asks) {
      answer(null)
      emit(slot, { type: "permission_closed", id })
    }
    slot.shown = { connectorId: active.connector.id, sessionId: active.id, refusal: refused }
    slot.session = undefined
    active.close()
    if (slot === view) {
      session = undefined
      send({ type: "session_blocked", message: refused })
    } else if (!pending(slot)) closeSlot(slot)
  }

  /**
   * The profiles or the projects' folders changed: sessions that are not allowed any more are closed,
   * also in the background and while they start. What waited for a profile, or was blocked and is
   * allowed now, goes on.
   */
  async function followProfiles() {
    if (closed) return
    // What is not known is not allowed.
    const refusedNow = (check: Promise<string | null>) =>
      check.catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    const called = starting
    const connector = connectors.find((c) => c.id === called?.connectorId)
    await Promise.all([
      ...[...childStarts].map(async ([controller, start]) => {
        if (await refusedNow(slotRefusal(start.slot, start.connector))) controller.abort()
      }),
      (async () => {
        if (called && connector && (await refusedNow(projectRefusal(called.root, connector)))) called.controller.abort()
      })(),
    ])
    const seen = new Set<Slot>()
    for (;;) {
      // Again for those whose start ended meanwhile.
      const next = [...(view ? [view] : []), ...background].filter((s) => s.session && !seen.has(s))
      if (next.length === 0) break
      await Promise.all(
        next.map(async (slot) => {
          seen.add(slot)
          const refused = await refusedNow(slotRefusal(slot, slot.session!.connector))
          if (refused) await block(slot, refused)
        })
      )
    }
    queue = queue.then(async () => {
      if (closed || socket.readyState !== socket.OPEN) return
      try {
        const { session: active, shown } = view ?? {}
        // Its start was called off.
        if (!view && called?.controller.signal.aborted && called.root === cwd) {
          if (called.openId !== undefined) return await openStored(called.connectorId, called.openId)
          send({ type: "conversation", sessionId: null })
          return await startNew(called.byProfile ? undefined : called.connectorId)
        }
        if (!view && interruptedStart && profileFor(await profiles(), cwd)) {
          const wanted = interruptedStart
          interruptedStart = null
          return await startNew(wanted.connectorId)
        }
        if (view && shown) {
          const of = connectors.find((c) => c.id === shown.connectorId) ?? { id: "", name: "" }
          const refused = await projectRefusal(view.root, of, view.worktree)
          if (!refused) await openStored(shown.connectorId, shown.sessionId)
          else if (refused !== shown.refusal) {
            shown.refusal = refused
            shown.tried = false
            send({ type: "session_blocked", message: refused })
          }
          if (refused) await continueWithDefault()
          return
        }
        // A new session without a prompt yet: with the profile's model now, or another connector.
        if (!view || !active || (await sessionStore.get(active.connector.id, active.id))) return
        const standard = profileFor(await profiles(), view.root)?.standard
        const changed = view.standard !== undefined && !isDeepStrictEqual(view.standard, standard)
        if (!changed && !(await slotRefusal(view, active.connector))) return
        endSession()
        send({ type: "conversation", sessionId: null })
        deleteEmpty(active)
        await startNew(undefined, active)
      } catch (error) {
        if (!(error instanceof StartCancelled)) send({ type: "error", message: error instanceof Error ? error.message : String(error) })
      }
    })
  }

  /** Deletes a session without a prompt from its agent, which may not have kept it at all; not of one that is not allowed. */
  const deleteEmpty = (active: AgentSession) => work.track(active.deleteFromAgent().catch(() => {}), "Could not delete an empty session")

  /** Opens a stored session again, by its agent's id. */
  async function openStored(connectorId: string, sessionId: string) {
    const stored = await sessionStore.get(connectorId, sessionId)
    if (stored) await handlers.open_session({ connectorId, sessionId: uiId(stored) })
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
      await requireAllowedSomewhere(connector)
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
    const made = await projectStore.ensure(stored.map((s) => s.cwd)).catch((error: unknown) => {
      // The file cannot be read, and stays as it is.
      if (!(error instanceof ProjectError)) throw error
      console.error(error.message)
      return 0
    })
    if (made > 0) await sendProjects()
    const slotOf = (s: StoredSession) => live.find((l) => holds(l, s.connectorId, s.sessionId))
    // Subsessions whose parent has not got their report yet: they still work, also when their own
    // turn is over (their slot may even be closed). So no list has both idle just before the
    // parent's reply to the report starts.
    const onTask = live.flatMap((l) => [...(l.tasks ?? [])])
    const taskOf = (s: StoredSession) => onTask.find((l) => holds(l, s.connectorId, s.sessionId))
    const working = (s: StoredSession) => taskOf(s) ?? (slotOf(s)?.busy ? slotOf(s) : undefined)
    // The parents of the subsessions that work now (also for the user, without a task).
    const waitedFor = new Set(stored.filter(working).map((s) => s.parent))
    const sessions = stored.map((s) => {
      const slot = slotOf(s)
      return {
        connectorId: s.connectorId,
        id: uiId(s),
        cwd: s.cwd,
        title: s.title,
        updatedAt: s.updatedAt,
        preview: s.preview ?? null,
        branch: s.branch ?? null,
        contextPercent: s.usage?.percent ?? null,
        // Not done while a subsession works; stored as it is, so the mark shows afterwards.
        unread: s.unread === true && !waitedFor.has(uiId(s)),
        parent: s.parent ?? null,
        started: s.started ?? null,
        archived: s.archived === true,
        turnStarted: working(s)?.turnStarted ?? null,
        // Live sessions: working, or waiting for the user's answer to a permission request; else
        // "error" when its last turn failed.
        state: slot?.asks.size ? "waiting" : working(s) ? "running" : s.failed ? "error" : null,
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
      if (error instanceof ProjectError || error instanceof ProfileError) throw new UserError(error.message)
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
    if (!previous || !previous.canLoad || !view || pending(view)) return
    const project = (await projectStore.list()).find((p) => p.id === projectId)
    if (!project || project.root !== cwd) return
    await reloadSession(previous)
  }

  /** Opens the session on screen again (its agent reads its folders or skills anew). */
  async function reloadSession(previous: AgentSession) {
    const log = view?.log ?? []
    // Its worktrees stay its own (not removed with the slot that closes).
    const tree = view?.worktree
    if (view) view.worktree = undefined
    const next = await ensureSession(previous.connector.id, previous.id, true, tree)
    // The same conversation: what is on screen stays (it was not sent again).
    if (view) view.log = log
    await restoreSelection(previous, next)
  }

  /**
   * The connector's process was replaced (its skills changed). Once the new one is up, the
   * session on screen moves to it, unless it is replying: that one keeps the old skills.
   */
  function moveToNewProcess(connectorId: string) {
    void processes.restarted(connectorId).then(() => {
      queue = queue.then(async () => {
        const previous = session
        if (closed || !previous || previous.connector.id !== connectorId || !view || pending(view)) return
        try {
          // One that never got a prompt is not saved: a new one instead, as for a folder change.
          if (!(await sessionStore.get(connectorId, previous.id))) {
            endSession()
            send({ type: "conversation", sessionId: null })
            deleteEmpty(previous)
            await restoreSelection(previous, await ensureSession(connectorId))
          } else if (previous.canLoad) await reloadSession(previous)
        } catch (error) {
          if (!(error instanceof StartCancelled)) send({ type: "error", message: error instanceof Error ? error.message : String(error) })
        }
      })
    })
  }

  const stopSkills = skillStore.subscribe((changed) => {
    for (const connector of connectors) {
      if (connector.skills?.restartOnChange && changed.includes(connector.id)) moveToNewProcess(connector.id)
    }
  })

  /** Sends the skills, after the change `work` if given. */
  async function answerSkills(work?: () => Promise<unknown>) {
    let failed: string | undefined
    try {
      await work?.()
    } catch (error) {
      failed = error instanceof Error ? error.message : String(error)
    }
    const skills = await skillStore.list()
    send({ type: "skills", skills, ...(failed === undefined ? {} : { error: failed }) })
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
    if (slot.key) options.subsessions?.unregister(slot.key)
    // Closed before its task ended (e.g. deleted).
    finishTask(slot, "closed")
    slot.session?.close()
    background.delete(slot)
    if (slot === view) {
      view = undefined
      session = undefined
    }
    // Archived while it was open: its worktrees may go now.
    const own = slot.session ? { connectorId: slot.session.connector.id, sessionId: slot.session.id } : slot.shown
    if (slot.removeOnClose && own) {
      work.track(removeArchivedWorktree(own.connectorId, own.sessionId), "Could not remove the worktrees")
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
    const release = async () => {
      if ((await sessionStore.list()).some((s) => s.worktree?.id === tree.id)) return
      if ([...background, ...(view ? [view] : [])].some((s) => s !== leaving && s.worktree?.id === tree.id)) return
      await removeWorktrees(tree)
    }
    work.track(release(), `Could not remove the worktrees in ${tree.dir}`)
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
    const own = await sessionStore.get(connectorId, sessionId)
    const others = (await sessionStore.list()).some(
      (s) =>
        s.worktree?.id === tree.id &&
        !(s.connectorId === connectorId && s.sessionId === sessionId) &&
        // Its archived subsessions are done with them too.
        !(own && s.archived && s.parent === uiId(own))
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
    if (pending(leaving)) background.add(leaving)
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
    if (view) await stopReply(view)
  }

  async function stopReply(slot: Slot) {
    if (!slot.session) return
    try {
      if (!(await slot.session.cancel())) return
      slot.held = true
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
  async function askPermission(slot: Slot, connector: Connector, request: PermissionRequest, signal: AbortSignal) {
    const state = await profiles().catch(() => null)
    // Blocked while it asked (its reply is being stopped), or withdrawn.
    if (!state || (await slotRefusal(slot, connector).catch(() => true)) || signal.aborted) return null
    const profile = profileFor(state, slot.root)!
    return new Promise<string | null>((resolve) => {
      const id = `p${nextPermissionId++}`
      // The user's rules may answer it: shown as a request that is answered at once.
      const approved = ownRequestOption(slot, request, profile.id) ?? autoApproveOption(profile.autoApprove, connector.id, request)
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

  /** Starts the agent session of `slot`, or opens the saved one `openId`. */
  async function startAgent(
    slot: Slot,
    connector: Connector,
    agentCwd: string,
    { openId, quiet = false, signal, messageIds }: { openId?: string; quiet?: boolean; signal: AbortSignal; messageIds: MessageId[] }
  ) {
    let started: AgentSession | undefined
    started = await AgentSession.start(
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
      if (event.type === "usage") event = steadyUsage(slot, connector.id, event)
      // Kiro replays every context use of the history: only the last one counts (open_session).
      if (event.type === "usage" && openId !== undefined && !started) {
        slot.state.set("usage", event)
        return
      }
      if (event.type === "commands" || event.type === "plan" || event.type === "usage") {
        slot.state.set(event.type, event)
        if (slot === view) send(event)
        // Kept, to show again when the session is opened later.
        if (event.type === "usage" && slot.session) {
          const { type: _, ...usage } = event
          work.track(sessionStore.update(slot.session.connector.id, slot.session.id, { usage }), "Could not save the context use")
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
        if (started && slot === view && !slot.settling) sendSession(started)
      } else if (event.type === "subagent") {
        emit(slot, { type: "subagent", ...event.info })
      } else if (event.type === "tool_call") {
        emit(slot, { type: "tool_call", ...event.call, ...(event.subagent ? { subagent: event.subagent } : {}) })
        // A finished tool call may have changed files.
        const done = event.call.status === "completed" || event.call.status === "failed"
        if (done && slot === view) scheduleChanges()
        // Files in another repository add it to the conversation's.
        // A command that failed may have written files before it did.
        if (event.call.status === "completed" || (done && event.call.command)) work.track(noteRepos(slot, event.call), "Could not look up the changed repositories")
      } else emit(slot, event)
    },
      (request, signal) => askPermission(slot, connector, request, signal),
      openId,
      signal,
      messageIds,
      slot.folders,
      processes,
      async () => {
        const refused = await slotRefusal(slot, connector)
        if (refused) throw new UserError(refused)
      }
    )
    return started
  }

  /**
   * Returns a session for the connector, starting one if needed; with `openId`, always starts
   * the agent with that saved session. `quiet`: its replayed history is not sent (it is already
   * on screen). A new one gets the model of the profile (applyStandard).
   */
  async function ensureSession(
    connectorId: unknown,
    openId?: string,
    quiet = false,
    carried?: Worktree,
    { previous, byProfile = false }: { previous?: AgentSession; byProfile?: boolean } = {}
  ) {
    const connector = connectors.find((c) => c.id === connectorId)
    if (!connector) throw new UserError(`Unknown connector "${String(connectorId)}"`)
    // The folder on screen may change while it waits.
    const root = cwd
    const current = session
    if (openId === undefined && current?.connector.id === connector.id) {
      await requireAllowed(root, connector, view?.worktree)
      return current
    }

    const controller = new AbortController()
    starting = { controller, connectorId: connector.id, openId, root, byProfile }
    let stored: StoredSession | undefined
    try {
      // Before the session on screen ends: a refusal changes nothing.
      stored = openId === undefined ? undefined : await sessionStore.get(connector.id, openId)
      await requireAllowed(root, connector, carried ?? readWorktree(stored?.worktree))
    } catch (error) {
      if (starting?.controller === controller) starting = null
      throw error
    }
    endSession()
    if (closed) throw new StartCancelled()
    const slot: Slot = { ...newSlot(root, stored), placing: true }
    view = slot
    void sendBookmarks(true)
    // The project's own folder is brought up to date for the agent first (project-files.ts).
    const linked = await projectFolders(root)
    slot.ownFolder = (await projectStore.forRoot(root))?.own === true
    await prepareProjectFolder(root, linked)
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
    const agentCwd = worktreeOf(tree, root)
    slot.folders = linked.map((folder) => worktreeOf(tree, folder))
    // Another conversation: the Git panel shows its default repository again (its worktree's).
    if (gitBehind || selectedRepo !== null || tree || gitTree) {
      gitBehind = false
      selectedRepo = null
      gitTree = tree?.id
      void sendGit({ first: true })
      void sendChanges(true)
    } else void sendRepos(true)
    try {
      session = await startAgent(slot, connector, agentCwd, {
        openId,
        quiet,
        signal: controller.signal,
        messageIds: readMessageIds(stored?.messageIds),
      })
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
    if (openId !== undefined) takeOver(slot, connector.id, openId)
    slot.child = stored?.parent !== undefined
    if (stored?.tangoId) uiIds.set(session, stored.tangoId)
    if (slot.bookmarksUnsaved) work.track(storeBookmarks(slot), "Could not save the bookmarks")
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
    if (openId === undefined) {
      slot.settling = true
      try {
        await applyStandard(slot, session, previous)
      } catch (error) {
        // Not allowed any more. Else the agent did not take it, and the session goes on without.
        if (error instanceof UserError) throw error
        console.error(`Could not set the model of a new session of ${connector.name}:`, error)
      } finally {
        slot.settling = false
      }
    }
    sendSession(session)
    // An opened session's replayed history: the copy to show it at once next time.
    if (openId !== undefined) saveTranscript(slot)
    return session
  }

  /** Stores the conversation of a session as its transcript (not awaited; a failure is logged). */
  function saveTranscript(slot: Slot, active = slot.session) {
    if (!active) return
    work.track(transcriptStore.write(active.connector.id, active.id, slot.log), "Could not store the transcript")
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
    const before = JSON.stringify(next.config)
    await select(previous.config.options, next)
    if (JSON.stringify(next.config) !== before) sendSession(next)
  }

  async function select(options: ConfigOption[], next: AgentSession) {
    const rank = (category: string | null) =>
      category === "thought_level" ? 2 : category === "model" ? 1 : 0
    const wanted = options
      .filter((o) => o.currentId !== null)
      .sort((a, b) => rank(a.category) - rank(b.category))
    for (const { id, currentId } of wanted) {
      // Read again after each change: one change may change other options.
      const option = next.config.options.find((o) => o.id === id)
      if (!option || option.currentId === currentId) continue
      if (option.choices.some((c) => c.id === currentId)) await next.setOption(id, currentId!)
    }
  }

  /**
   * The context use to show. Claude Code's adapter assumes a window of 200,000 tokens until Claude
   * Code has told the real one, up to the end of the first reply: with 206,000 of 1,000,000 tokens
   * used, the meter would be full until then. The larger window known for the model counts meanwhile.
   */
  function steadyUsage(slot: Slot, connectorId: string, usage: Usage & { type: "usage" }) {
    slot.doubtedUsage = undefined
    const known = contextWindows.get(windowKey(connectorId, usage))
    if (!slot.busy || !usage.used || !usage.size || !known || usage.size >= known) {
      noteWindow(connectorId, usage)
      return usage
    }
    slot.doubtedUsage = usage
    return { ...usage, size: known, percent: (usage.used / known) * 100 }
  }

  /** The window was smaller to the end of the reply: it is (e.g. another plan). */
  function settleUsage(slot: Slot, active: AgentSession) {
    const usage = slot.doubtedUsage
    if (!usage) return
    slot.doubtedUsage = undefined
    noteWindow(active.connector.id, usage)
    slot.state.set("usage", usage)
    if (slot === view) send(usage)
    const { type: _, ...stored } = usage
    work.track(sessionStore.update(active.connector.id, active.id, { usage: stored }), "Could not save the context use")
  }

  /** Sends a message and then the ones queued meanwhile, until none waits. */
  async function reply(slot: Slot, active: AgentSession, first: Message) {
    /** The opening of the latest reply with prose, for the session list. */
    let preview: string | null = null
    let failed = false
    try {
      let next: Message | undefined = first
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
          // Reports held back since the user stopped it go with this message.
          const waiting = slot.reports?.splice(0) ?? []
          const reports = waiting.join("")
          if (reports) emit(slot, { type: "user_text", text: reports })
          // Commits of the user, told to this session only (a new one never saw those changes).
          const commits = pendingCommits?.session === active ? pendingCommits.commits : []
          pendingCommits = null
          const stored = await sessionStore.get(active.connector.id, active.id)
          // Not before a slash command, which must start the prompt (and end with its own text).
          const isCommand = next.text.startsWith("/")
          const text =
            (handover ?? "") +
              (choices ? choicesNote() : "") +
              (note ? folderNote(note) : "") +
              (tree && !isCommand ? worktreeNote(tree) : "") +
              (folders ? foldersNote(folders) : "") +
              (commits.length > 0 ? commitNote(commits) : "") +
              // Not before a slash command, which must start the prompt.
              (isCommand ? "" : behaviourNote + bookmarksNote + (slot.ownFolder ? projectNote : "")) +
              (isCommand ? "" : await subsessionsNote(slot)) +
              reports +
              next.text +
              (isCommand ? "" : titleNote(stored?.title))
          let ended: string | null = null
          try {
            ended = await active.prompt(text, next.images)
          } finally {
            // Not sent, or refused: the agent has not seen them.
            if (ended === null) {
              slot.reports = [...(next.reports ?? []), ...waiting, ...(slot.reports ?? [])]
              if (commits.length > 0 && !pendingCommits) pendingCommits = { session: active, commits }
            }
          }
          if (ended === null) {
            emit(slot, { type: "turn_end", stopReason: "cancelled" })
            saveTranscript(slot, active)
            returnQueue(slot)
            slot.outcome = { status: "stopped", text: "" }
            break
          }
          stopReason = ended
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
          slot.outcome = { status: stopReason === "cancelled" ? "stopped" : "done", text: reply }
        }
        // The reply is complete: what the agent says about its context window now is right.
        if (stopReason === "end_turn") settleUsage(slot, active)
        emit(slot, { type: "turn_end", stopReason })
        saveTranscript(slot, active)
        if (stopReason === "cancelled") returnQueue(slot)
        next = slot.queue.shift()
        if (next) {
          queueChanged(slot)
          emit(slot, {
            type: "queued_sent",
            text: next.text,
            ...(next.images.length ? { images: next.images } : {}),
          })
        } else if (slot.reports?.length && !slot.held) {
          // Subsessions finished meanwhile: the reports are the next message.
          const reports = slot.reports.splice(0)
          next = { text: reports.join(""), images: [], reports }
          emit(slot, { type: "user_text", text: next.text })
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
      slot.outcome = { status: "failed", text: error instanceof Error ? error.message : String(error) }
      finishTask(slot, "failed", active)
      // The agent may be broken (e.g. its process died): a new one starts next time. A refused
      // prompt (e.g. a usage limit) leaves it as it was.
      if (!(error instanceof UserError)) closeSlot(slot)
    } finally {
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
        // Done out of sight: marked in the list until the user opens it. Not a subsession's task:
        // its report goes to its parent.
        unread: slot !== view && !slot.task,
        archived: false,
        failed,
      })
      saveTranscript(slot, active)
      finishTask(slot, slot.outcome?.status ?? "done", active)
      // Done in the background: nothing keeps it alive any more.
      if (slot !== view && !pending(slot)) closeSlot(slot)
      await sendSessions()
      if (slot === view) {
        await sendGit()
        await sendChanges()
      }
    }
  }

  /** The note that tells a session's agent about subsessions; none for a subsession. */
  async function subsessionsNote(slot: Slot) {
    const hub = options.subsessions
    const state = await profiles()
    const profile = profileFor(state, slot.root)
    if (!hub || slot.child || !profile || !profile.subsessions) return ""
    slot.key ??= hub.register({ run: (request) => runSubsession(slot, request) })
    await hub.written()
    return subsessionNote(hub.doc(profile.id), slot.key, profile.tasks.map((t) => t.name))
  }

  /**
   * Reading Tango's instructions file and running its command are approved without asking; the
   * command not in a mode that only plans.
   */
  function ownRequestOption(slot: Slot, request: PermissionRequest, profileId: string) {
    const hub = options.subsessions
    if (!hub || !slot.key || request.mcpServer !== null) return null
    const once = request.options.find((o) => o.kind === "allow_once")?.id ?? null
    if (request.kind === "read") {
      // The request names no file; its tool call does.
      const call = slot.log.findLast((m) => m.type === "tool_call" && m.id === request.toolCallId)
      return call?.path === hub.doc(profileId) ? once : null
    }
    if (request.kind !== "execute" || !request.command || !isTangoCommand(request.command, hub.command)) return null
    return slot.session?.config.options.some((o) => o.category === "mode" && o.currentId === "plan") ? null : once
  }

  const alive = (slot: Slot) => slot === view || background.has(slot)

  /** The reply of `slot` to a task has ended: its parent gets it. */
  function finishTask(slot: Slot, status: ReportStatus, active = slot.session) {
    const task = slot.task
    if (!task) return
    slot.task = undefined
    if (closed || !active || !alive(task.parent)) {
      task.parent.tasks?.delete(slot)
      return
    }
    const text = status === "closed" ? "" : (slot.outcome?.text ?? "")
    const report = async () => {
      const stored = await sessionStore.get(active.connector.id, active.id)
      const ended = {
        id: uiIdOf(active),
        connectorId: active.connector.id,
        title: stored?.title ?? "Subsession",
        status,
        userJoined: task.userJoined,
      }
      // Not before: another slot may show the parent by now (takeOver).
      const { parent } = task
      // Until here the parent counts it as working (pending), so it is not closed meanwhile.
      // Not when `send` has given it a new task.
      if (slot.task === undefined) parent.tasks?.delete(slot)
      ;(parent.reports ??= []).push(reportNote(ended, text))
      await sendReports(parent)
      // A stopped parent starts no turn: the list must still say its subsession is done.
      await sendSessions()
    }
    work.track(report(), "Could not report a subsession")
  }

  /** Starts a turn of `slot` with the reports that wait, unless it replies or was stopped. */
  async function sendReports(slot: Slot) {
    if (slot.busy || slot.held || !slot.session || !slot.reports?.length || !alive(slot)) return
    const reports = slot.reports.splice(0)
    startTurn(slot, slot.session, reports.join(""), reports)
    if (slot === view) send({ type: "turn_start" })
  }

  /** A turn that the server starts: a subsession's task, or reports. */
  function startTurn(slot: Slot, active: AgentSession, text: string, reports?: string[]) {
    emit(slot, { type: "user_text", text })
    slot.busy = true
    slot.turnStarted = Date.now()
    updatePolling()
    void sendSessions()
    work.track(reply(slot, active, { text, images: [], ...(reports ? { reports } : {}) }), "A reply failed")
  }

  /** A slot for a subsession of `parent`, in the background, with its agent started. */
  async function startChild(parent: Slot, childCwd: string, connector: Connector, openId?: string) {
    const stored = openId === undefined ? undefined : await sessionStore.get(connector.id, openId)
    const slot: Slot = { ...newSlot(parent.root, stored), folders: parent.folders, worktree: parent.worktree, ownFolder: parent.ownFolder, child: true }
    const controller = new AbortController()
    childStarts.set(controller, { slot, connector })
    try {
      // Opened again, its replayed history is kept for its transcript, not sent.
      slot.session = await startAgent(slot, connector, childCwd, {
        openId,
        quiet: true,
        signal: controller.signal,
        messageIds: readMessageIds(stored?.messageIds),
      })
    } finally {
      childStarts.delete(controller)
    }
    if (stored?.tangoId) uiIds.set(slot.session, stored.tangoId)
    background.add(slot)
    if (closed) {
      closeSlot(slot)
      throw new StartCancelled()
    }
    await slot.session.whenEffortsKnown()
    return slot
  }

  /** Sets the model or effort a `tango spawn` asked for. */
  async function choose(active: AgentSession, category: string, flag: string, wanted: string) {
    const option = active.config.options.find((o) => o.category === category)
    const found = option?.choices.find((c) => c.id === wanted) ?? option?.choices.find((c) => c.name.toLowerCase() === wanted.toLowerCase())
    if (!option || !found) {
      const offered = option?.choices.map((c) => c.id).join(", ")
      throw new UserError(
        `${active.connector.name} has no ${flag} "${wanted}". ${offered ? `It offers: ${offered}` : "It offers none."}`
      )
    }
    if (option.currentId !== found.id) await active.setOption(option.id, found.id)
  }

  /** A `tango` command of the agent of `parent`. */
  async function runSubsession(
    parent: Slot,
    { action, target, text, model, effort }: { action: "spawn" | "send"; target: string; text: string; model?: string; effort?: string }
  ) {
    const own = parent.session
    if (closed || !own || !alive(parent)) throw new UserError("This session is closed")
    if (parent.child) throw new UserError("A subsession cannot start subsessions")
    const state = await profiles()
    if (!profileFor(state, parent.root)?.subsessions) throw new UserError("Subsessions are off in the settings")
    const running = parent.tasks?.size ?? 0

    if (action === "send") {
      const stored = (await sessionStore.list()).find((s) => uiId(s) === target && s.parent === uiIdOf(own))
      const connector = connectors.find((c) => c.id === stored?.connectorId)
      if (!stored || !connector) throw new UserError(`You have no subsession "${target}"`)
      let slot = [...background, ...(view ? [view] : [])].find(
        (s) => s.session?.connector.id === connector.id && s.session.id === stored.sessionId
      )
      if (!slot?.task && running >= MAX_RUNNING_SUBSESSIONS) throw new UserError(`${running} subsessions are working already`)
      slot ??= await startChild(parent, own.cwd, connector, stored.sessionId)
      slot.task = { parent, userJoined: slot.task?.userJoined ?? false }
      ;(parent.tasks ??= new Set()).add(slot)
      if (slot.busy) {
        slot.queue.push({ id: `q${nextQueuedId++}`, text, images: [] })
        queueChanged(slot)
      } else startTurn(slot, slot.session!, text)
      return `Sent to subsession ${target}. Its reply reaches you as a new message.`
    }

    if (running >= MAX_RUNNING_SUBSESSIONS) throw new UserError(`${running} subsessions are working already`)
    const connector = connectors.find((c) => c.id === target || c.name.toLowerCase() === target.toLowerCase())
    if (!connector) throw new UserError(`Unknown connector "${target}". Use one of: ${profileFor(state, parent.root)?.connectors.join(", ")}`)
    const slot = await startChild(parent, own.cwd, connector)
    const active = slot.session!
    try {
      // The same agent works in the same permission mode.
      if (connector.id === own.connector.id && connector.agentOption !== "mode") {
        const mode = own.config.options.find((o) => o.category === "mode")
        if (mode?.currentId) await choose(active, "mode", "mode", mode.currentId)
      }
      if (model) await choose(active, "model", "model", model)
      if (effort) await choose(active, "thought_level", "effort", effort)
    } catch (error) {
      closeSlot(slot)
      deleteEmpty(active)
      throw error
    }
    slot.worktreeNote = slot.worktree !== undefined
    await sessionStore.add({
      connectorId: connector.id,
      sessionId: active.id,
      parent: uiIdOf(own),
      started: new Date().toISOString(),
      cwd: slot.root,
      createdIn: active.cwd,
      createdWith: slot.folders,
      ...(slot.worktree ? { worktree: slot.worktree } : {}),
      // Until a reply names it.
      title: text.trim().split("\n")[0].slice(0, 60),
      updatedAt: new Date().toISOString(),
      ...(active.config.options.length > 0 ? { settings: { options: active.config.options, images: active.canImage } } : {}),
    })
    slot.task = { parent, userJoined: false }
    ;(parent.tasks ??= new Set()).add(slot)
    startTurn(slot, active, text)
    return `Started subsession ${uiIdOf(active)} (${connector.name}). Its reply reaches you as a new message; do not wait for it.`
  }

  /** The effort levels of one model of a connector, asked with a session made for it. */
  async function sendEfforts(connectorId: unknown, model: unknown) {
    const connector = connectors.find((c) => c.id === connectorId)
    if (!connector || typeof model !== "string") return
    try {
      await requireAllowedSomewhere(connector)
      const efforts = await AgentSession.listEfforts(connector, homeDir, model, processes)
      send({ type: "efforts", connectorId: connector.id, model, efforts })
    } catch (error) {
      send({ type: "efforts", connectorId: connector.id, model, efforts: [], error: error instanceof Error ? error.message : String(error) })
    }
  }

  /** Removes a stored session, closes it where it is open and deletes it from its agent. */
  async function removeSession(stored: StoredSession, openSlots: Slot[], blocked: boolean) {
    await sessionStore.remove(stored.connectorId, stored.sessionId)
    await transcriptStore.remove(stored.connectorId, stored.sessionId)
    // An open one is closed and deleted by its own process (on a shared one, in that order).
    const live = openSlots.find((slot) => slot.session)?.session
    for (const slot of openSlots) closeSlot(slot)
    // Its worktrees go too, unless another session uses them (a fork) or they have changes.
    if (openSlots.length === 0) releaseWorktree(readWorktree(stored.worktree))
    const connector = connectors.find((c) => c.id === stored.connectorId)
    // Not waited for: an agent can take seconds to start.
    if (live) {
      work.track(live.deleteFromAgent(), `Could not delete the session from ${live.connector.name}`)
    } else if (connector && !blocked) {
      const deleting = resolveDirectory(stored.cwd)
        .catch(() => homeDir)
        .then((folder) => AgentSession.deleteSaved(connector, folder, stored.sessionId, processes))
      work.track(deleting, `Could not delete the session from ${connector.name}`)
    }
  }

  function requireConnector(id: unknown) {
    const connector = connectors.find((c) => c.id === id)
    if (!connector) throw new UserError(`Unknown connector "${String(id)}"`)
    return connector
  }

  function requireSession() {
    if (view?.shown) throw new UserError(view.shown.refusal)
    if (!session) throw new UserError("No agent session yet: pick a connector first")
    return session
  }

  const handlers: Record<string, (message: Record<string, unknown>) => Promise<void>> = {
    async start({ connectorId }) {
      const current = session
      const picked = connectorId === undefined ? undefined : requireConnector(connectorId)
      if (current && (picked ?? current.connector) === current.connector) {
        // Already running for this connector: report the current state again.
        sendSession(await ensureSession(current.connector.id))
        return
      }
      // Without a profile it starts once one is chosen.
      if (picked && profileFor(await profiles(), cwd)) await requireAllowed(cwd, picked)
      await startNew(picked?.id)
    },

    async prompt({ connectorId, text, images: attached, queued }) {
      const images = readImages(attached)
      if (typeof text !== "string" || (!text.trim() && images.length === 0)) {
        throw new UserError("Expected { type: 'prompt', connectorId, text }")
      }
      if (view?.shown) throw new UserError(view.shown.refusal)
      let active = await ensureSession(connectorId)
      let slot = view!
      // The user takes part: reports wait no longer, and a task's report says so.
      slot.held = false
      if (slot.task) slot.task.userJoined = true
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
        deleteEmpty(previous)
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
      work.track(reply(slot, active, { text, images }), "A reply failed")
    },

    async set_option({ optionId, value }) {
      if (typeof optionId !== "string" || typeof value !== "string") {
        throw new UserError("Expected { type: 'set_option', optionId, value }")
      }
      const active = requireSession()
      const { category } = active.config.options.find((o) => o.id === optionId) ?? {}
      if (view && (category === "model" || category === "thought_level")) view.standard = undefined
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
      const resume = interruptedStart ?? (view?.shown ? {} : null)
      interruptedStart = null
      send({ type: "cwd", path: cwd })
      void sendProjectFolders()
      void sendGit({ first: true })
      void sendChanges(true)
      if (!previous) {
        if (view?.shown) {
          endSession()
          send({ type: "conversation", sessionId: null })
        }
        // The agent was still starting when the folder changed: start it in the new one.
        if (resume) await startNew(resume.connectorId)
        return
      }
      // A session stays in its project (its folders and instructions are that project's): another
      // folder starts a new session, with the model of that project's profile, and the same agent if
      // the connector is the same.
      // One that never got a prompt is not in Tango's list, and the agent would keep it as an empty
      // "New Session": deleted in the background once its process is closed; nothing waits for it.
      const unprompted = !(await sessionStore.get(previous.connector.id, previous.id))
      endSession()
      send({ type: "conversation", sessionId: null })
      if (unprompted) {
        // On a shared process the delete follows the close there (the agent is told in order).
        deleteEmpty(previous)
      }
      await startNew(undefined, previous)
    },

    async new_session({ connectorId }) {
      const previous = session
      const picked = connectorId === undefined ? undefined : requireConnector(connectorId)
      // Not without a profile: the new session shows that one has to be chosen.
      if (picked && profileFor(await profiles(), cwd)) await requireAllowed(cwd, picked)
      endSession()
      send({ type: "conversation", sessionId: null })
      await startNew(picked?.id, previous)
    },

    async switch_connector({ connectorId, modelId }) {
      if (typeof connectorId !== "string" || (modelId !== undefined && typeof modelId !== "string")) {
        throw new UserError("Expected { type: 'switch_connector', connectorId, modelId? }")
      }
      const connector = connectors.find((c) => c.id === connectorId)
      if (!connector) throw new UserError(`Unknown connector "${connectorId}"`)
      // A blocked session has no agent: it goes on with its stored entry and transcript.
      const shown = view?.shown
      const live = shown ? undefined : requireSession()
      const from = shown
        ? { id: shown.connectorId, name: connectors.find((c) => c.id === shown.connectorId)?.name ?? shown.connectorId, sessionId: shown.sessionId }
        : { id: live!.connector.id, name: live!.connector.name, sessionId: live!.id }
      if (from.id === connector.id) throw new UserError(`The conversation is with ${connector.name} already`)
      if (view?.busy) throw new UserError("Wait for the reply to finish before switching the agent")
      if (view?.tasks?.size) throw new UserError("Wait for the subsessions to finish before switching the agent")
      await requireAllowed(cwd, connector, view?.worktree)
      const left = view!
      const log = left.log
      const stored = await sessionStore.get(from.id, from.sessionId)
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
        if (shown && stored) {
          showWithoutAgent(stored, log, tree, shown.refusal)
          throw error
        }
        const previous = live!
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
      // The user picked this model.
      slot.standard = undefined
      // The same conversation: what was said before comes with it, then the divider.
      slot.log = [...log]
      slot.repos = left.repos
      slot.worktreeNote = treeNote
      // The UI keeps the id it knows the session by.
      uiIds.set(next, live ? uiIdOf(live) : stored ? uiId(stored) : from.sessionId)
      send({ type: "connector_changed", connectorId: connector.id, sessionId: uiIdOf(next) })
      if (log.length > 0) emit(slot, { type: "agent_switched", connectorId: connector.id, name: connector.name })
      if (stored) {
        // It has a new agent session id; its stored entry and transcript move to it.
        await sessionStore.replace(from.id, from.sessionId, {
          connectorId: next.connector.id,
          sessionId: next.id,
          cwd: slot.root,
          createdIn: next.cwd,
          createdWith: slot.folders,
          handoverFrom: from.name,
        })
        slot.handoverFrom = from.name
        await transcriptStore.write(next.connector.id, next.id, slot.log)
        await transcriptStore.remove(from.id, from.sessionId)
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

    async create_project({ name, folder, location, open, profileId }) {
      if (
        typeof name !== "string" ||
        (folder !== undefined && typeof folder !== "string") ||
        (location !== undefined && typeof location !== "string")
      ) {
        throw new UserError("Expected { type: 'create_project', name, folder?, location?, open?, profileId? }")
      }
      // Before anything is made for it.
      await changingProfiles(() => profileStore.checkChoice(profileId))
      // An empty one goes to the projects folder of the app settings, if one is set.
      const projectsFolder = (await settingsStore.get()).projectsFolder
      const parent =
        projectsFolder === undefined ? undefined : projectsFolder.startsWith("~") ? path.join(os.homedir(), projectsFolder.slice(1)) : projectsFolder
      // A blank project: its work folder is made in `location`, named as the project, and linked.
      const home = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(homeDir, p.slice(1)) : p)
      let linked = folder === undefined ? undefined : home(folder)
      const state = await profiles()
      const linkable = (at: string) => requireLinkable(state, undefined, state.profiles.find((p) => profileId === undefined || p.id === profileId), at)
      if (linked !== undefined && path.isAbsolute(linked)) await linkable(linked)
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
        if (folderName === SKILLS_DIR) throw new UserError(`"${SKILLS_DIR}" is the name of the folder of Tango's skills`)
        if (folderName === WORKTREES_DIR) throw new UserError(`"${WORKTREES_DIR}" is the name of the folder of Tango's worktrees`)
        made = path.join(base, folderName)
        // Never a folder that is there already (it may hold the user's files).
        if (await stat(made).then(() => true, () => false)) throw new UserError(`${made} exists already`)
        await linkable(made)
        await mkdir(made)
        linked = made
      }
      let project: Project | undefined
      try {
        await changeProjects(async () => {
          project = await projectStore.create(name, linked, parent)
          if (profileId !== undefined) await profileStore.choose(project.root, profileId)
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
      if (previous) await startNew(undefined, previous)
    },

    async rename_project({ id, name }) {
      if (typeof id !== "string" || typeof name !== "string") throw new UserError("Expected { type: 'rename_project', id, name }")
      await changeProjects(() => projectStore.rename(id, name))
    },

    async delete_project({ id }) {
      if (typeof id !== "string") throw new UserError("Expected { type: 'delete_project', id }")
      // Its choice goes with it: not half when the profiles cannot be read.
      await profiles()
      const project = (await projectStore.list()).find((p) => p.id === id)
      if (project && (await sessionStore.list()).some((s) => s.cwd === project.root)) {
        throw new UserError("Delete the project's sessions first")
      }
      await changeProjects(async () => {
        await projectStore.remove(id)
        if (project) await profileStore.forget(project.root)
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
      const project = (await projectStore.list()).find((p) => p.id === id)
      const state = await profiles()
      if (project) await requireLinkable(state, project.root, profileFor(state, project.root), folder)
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
      // Its subsessions go with it.
      if (stored) {
        for (const child of await sessionStore.list()) {
          if (child.parent === uiId(stored)) await sessionStore.update(child.connectorId, child.sessionId, { archived })
        }
      }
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
        work.track(removeArchivedWorktree(stored.connectorId, stored.sessionId), "Could not remove the worktrees")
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
      // Its subsessions go with it.
      const doomed = [...(await sessionStore.list()).filter((s) => s.parent === uiId(stored)), stored]
      const slots = [...background, ...(view ? [view] : [])]
      const of = (session: StoredSession) =>
        slots.filter((slot) => holds(slot, session.connectorId, session.sessionId))
      // A blocked one is not deleted from its agent: that would start it. Asked before anything is
      // removed: when the profiles cannot be read, nothing is.
      const blocked: boolean[] = []
      for (const s of doomed) blocked.push(Boolean(await refusal(s.cwd, { id: s.connectorId, name: s.connectorId }, [])))
      const onScreen = view !== undefined && doomed.some((s) => of(s).includes(view!))
      // No reports from subsessions that go with their parent.
      if (doomed.length > 1) {
        for (const slot of doomed.slice(0, -1).flatMap(of)) {
          slot.task?.parent.tasks?.delete(slot)
          slot.task = undefined
        }
      }
      for (const [i, session] of doomed.entries()) await removeSession(session, of(session), blocked[i])
      await sendSessions()
      if (onScreen) {
        send({ type: "conversation", sessionId: null })
        await startNew()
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
      // A blocked one that waits for its subsessions too, unless it is allowed now.
      const live = [...background].find((slot) => holds(slot, connectorId, sessionId))
      const stays =
        live?.session !== undefined ||
        (live?.shown !== undefined &&
          (await projectRefusal(live.root, connectors.find((c) => c.id === connectorId) ?? { id: "", name: "" }, live.worktree)) !== null)
      // Opened: seen. The list says so at once.
      if ((await sessionStore.get(connectorId, sessionId))?.unread) {
        await sessionStore.update(connectorId, sessionId, { unread: false })
        await sendSessions()
      }
      if (live && stays) {
        endSession()
        show(live)
        selectedRepo = null
        void sendBookmarks(true)
        if (live.root !== cwd) {
          cwd = live.root
          void syncProjectWatch()
          send({ type: "cwd", path: cwd })
        }
        void sendGit({ first: true })
        void sendChanges(true)
        send({ type: "conversation", sessionId: shownId })
        void sendProjectFolders()
        // Before the history: a long one takes the UI a while to draw.
        await sendCachedRepos()
        for (const message of live.log) send(message)
        for (const message of live.state.values()) send(message)
        if (live.session) sendSession(live.session)
        else if (live.shown) send({ type: "session_blocked", message: live.shown.refusal })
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
        // Its git state follows in ensureSession: until then the last session's repositories count.
        gitBehind = true
      }
      send({ type: "conversation", sessionId: shownId })
      // Its context use and folders too: the agent may take seconds to load it.
      const usage = stored.usage && { type: "usage", ...stored.usage }
      if (usage) {
        noteWindow(connectorId, usage)
        send(usage)
      }
      const tree = readWorktree(stored.worktree)
      // Worktrees removed when it was archived are made again first (ensureSession).
      const placed = await Promise.all((tree?.repos ?? []).map((r) => stat(r.path).then((s) => s.isDirectory(), () => false)))
      if (placed.every(Boolean)) {
        void sendProjectFolders({ tree })
        // Before the history: a long one takes the UI a while to draw.
        await sendCachedRepos({ tree, repos: readRepos(stored.repos) })
      }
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
      const connector = connectors.find((c) => c.id === connectorId)
      const refused = connector && (await projectRefusal(cwd, connector, tree))
      if (refused) {
        showWithoutAgent(stored, cached ?? [], placed.every(Boolean) ? tree : undefined, refused)
        if (usage) view?.state.set("usage", usage)
        if (cached?.length) {
          await continueWithDefault()
          return
        }
        // From before Tango kept copies: only its agent has the conversation.
        if (!cached?.length) send({ type: "error", message: `${refused}. Tango has no copy of this conversation to show without its agent.` })
        return
      }
      const loaded = await ensureSession(connectorId, sessionId, Boolean(cached?.length)).finally(() => {
        // It failed before it got there.
        if (!gitBehind) return
        gitBehind = false
        void sendGit({ first: true })
        void sendChanges(true)
      })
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
      const replayed = view?.state.get("usage")
      if (replayed) send(replayed)
      else if (usage) view?.state.set("usage", usage)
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
      await sendGit({ first: true })
      await sendChanges(true)
    },

    async get_branches({ repo }) {
      const dir = await namedRepo(repo)
      send({ type: "branches", repo: dir, ...(await gitBranchLists(dir)) })
    },

    async switch_branch({ branch, repo }) {
      if (typeof branch !== "string" || !branch) {
        throw new UserError("Expected { type: 'switch_branch', branch, repo? }")
      }
      const dir = repo === undefined ? await repoDir() : await namedRepo(repo)
      try {
        await gitSwitch(dir, branch)
      } catch (error) {
        if (error instanceof GitError) throw new UserError(error.message)
        throw error
      } finally {
        await sendGit() // the current state either way
        await sendChanges()
      }
    },

    async create_branch({ name, repo }) {
      if (typeof name !== "string") throw new UserError("Expected { type: 'create_branch', name, repo? }")
      const dir = repo === undefined ? await repoDir() : await namedRepo(repo)
      try {
        send({ type: "branch_result", branch: await gitCreateBranch(dir, name) })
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
  const readProfiles = () =>
    profiles().then(
      (profiles) => ({ profiles }),
      (error: unknown) => ({ profiles: null, profilesError: error instanceof Error ? error.message : String(error) })
    )
  const greet = (reattached: boolean) => void Promise.all([settingsStore.get(), readProfiles()]).then(([settings, known]) => {
    send({ type: "hello", connectors: connectors.map(publicConnector), cwd, settings, ...known, reattached })
    void syncProjectWatch()
    void sendProjectFolders()
    void sendGit({ first: true })
    void sendChanges(true)
    void sendSessions().then(sendProjects)
    void sendModels()
    void sendAgents()
    void sendRemembered()
    for (const quota of quotas.values()) send(quota)
  })
  greet(false)
  // Changed by another window (of this server): the same settings everywhere.
  const stopSettings = settingsStore.subscribe((settings) => send({ type: "settings", settings }))
  const stopProfiles = profileStore.subscribe((state) => {
    send({ type: "profiles", ...state })
    work.track(followProfiles(), "Could not follow the profiles")
  })
  const stopProjects = projectStore.subscribe(() => work.track(followProfiles(), "Could not follow the profiles"))

  const receive = (data: RawData) => {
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
      void sendChanges(true)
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
    if (message?.type === "get_efforts") {
      void sendEfforts(message.connectorId, message.model)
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
    // Not in the agent's queue: a reply under way does not hold them up.
    const skillChange = ((): (() => Promise<unknown>) | null => {
      const m = message as { type?: unknown; name?: unknown; connectorId?: unknown; enabled?: unknown; path?: unknown } | null
      const text = (value: unknown) => (typeof value === "string" ? value : "")
      if (m?.type === "set_skill") return () => skillStore.set(text(m.name), text(m.connectorId), m.enabled === true)
      if (m?.type === "import_skill") return () => skillStore.import(text(m.path))
      if (m?.type === "adopt_skill") return () => skillStore.adopt(text(m.name), text(m.connectorId))
      if (m?.type === "delete_skill") return () => skillStore.delete(text(m.name))
      return null
    })()
    if (skillChange || message?.type === "get_skills") {
      void answerSkills(skillChange ?? undefined).catch((error) =>
        send({ type: "error", message: `Could not read the skills: ${error instanceof Error ? error.message : String(error)}` })
      )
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
    // Not in the agent's queue either: a connector that is turned off stops its replies at once.
    const profileChange = ((): (() => Promise<ProfileQuestion | null>) | null => {
      if (message?.type === "set_project_profile") {
        return async () => {
          const { root } = message
          if (typeof root !== "string" || (root !== cwd && !(await projectStore.forRoot(root)))) throw new ProfileError("Unknown project")
          return profileStore.choose(root, message.id)
        }
      }
      return message && profileStore.changes(message) ? () => profileStore.apply(message, () => sessionStore.list(), () => modelCache.all()) : null
    })()
    if (profileChange) {
      void profileChange().then(
        (question) => send({ type: "profile_saved", request: message.request, ...(question ? { question } : {}) }),
        (error) => send({ type: "profile_saved", request: message.request, error: error instanceof Error ? error.message : String(error) })
      )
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
        (type === "start" && message.connectorId !== undefined && message.connectorId !== starting.connectorId))
    ) {
      if (type === "set_cwd") interruptedStart = starting.byProfile ? {} : { connectorId: starting.connectorId }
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
  }

  /** Stops everything the connection runs. */
  const end = () => {
    closed = true
    // An agent still starting would outlive the connection.
    starting?.controller.abort()
    for (const controller of childStarts.keys()) controller.abort()
    stopSettings()
    stopProfiles()
    stopProjects()
    stopSkills()
    clearInterval(changesPoll)
    clearTimeout(changesDebounce)
    clearTimeout(statusTimer)
    void projectWatch?.close()
    if (view) closeSlot(view)
    for (const slot of [...background]) closeSlot(slot)
    // Processes of this connection's own (no shared pool given) end with it.
    if (!options.processes) void processes.closeAll()
    work.track(queue, "A request failed")
    work.track(gitQueue, "A git request failed")
  }

  /** The page is back on a new socket: it is told everything, like a new one. */
  const attach = (next: WebSocket) => {
    socket = next
    // What the old page asked for may still run, with its folder: the new page hears nothing of it.
    greeted = false
    listen()
    queue = queue.then(() => {
      endSession()
      cwd = options.cwd
      interruptedStart = null
      worktreeWanted = false
      selectedRepo = null
      gitTree = undefined
      lastRepos = lastBookmarks = lastChanges = ""
      listedDirs.clear()
      openFiles.clear()
      greeted = true
      greet(true)
    })
  }

  /**
   * The socket closed. A session that works goes on for a while, in case its page comes back (a
   * reload); queued messages stay with it. The session on screen is left like on a switch.
   */
  const lost = () => {
    const working = (view !== undefined && pending(view)) || background.size > 0
    const held = working && options.reattach
    if (!held || !held.detached.hold(held.client, attach, end)) return end()
    starting?.controller.abort()
    endSession()
  }

  function listen() {
    socket.on("message", receive)
    socket.on("close", lost)
  }
  listen()
}
