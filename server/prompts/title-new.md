<!--
The note put after the user's text while the session has no title (titleNote in
server/src/agent-socket.ts). Sent with every prompt of such a session, whether or not interactive
replies are on. Everything after this comment is sent as it is.
-->

<tango-context>This conversation has no name yet. End your reply with a ```title block holding a name of at most six words for what the user is working on. Do not copy their message. Tango hides the block from the user. Example:
```title
Fix recent files storage
```
</tango-context>
