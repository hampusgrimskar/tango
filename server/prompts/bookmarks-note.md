<!--
Put before every prompt (bookmarksNote in server/src/agent-socket.ts), except slash commands. A
reply's ```bookmarks block adds its paths to the conversation's Bookmarks tab (reply-bookmarks.ts).
Everything after this comment is sent as it is; it must not vary between turns (Kiro's messages are
found again in a replayed history by a hash of their text).
-->

<tango-context>Tango, the app the user reads this in, keeps bookmarks of files and folders for this conversation, so the user can open them again with one click. When the user will want to reopen a file or folder of this work, such as a spec, a plan or an image, end your reply with a ```bookmarks block holding its path, one per line. Never bookmark source files only because you read or edited them. Tango hides the block from the user.</tango-context>
