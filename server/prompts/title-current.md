<!--
The note put after the user's text while the session has a title (titleNote in
server/src/agent-socket.ts); {{title}} becomes that title. Sent with every prompt, whether or not
interactive replies are on. Everything after this comment is sent as it is.
-->

<tango-context>This conversation is named "{{title}}". If the conversation has moved on, with a new subject, a different task, or work the name does not cover, so that this name no longer describes it, end your reply with a ```title block holding a new name of at most six words. Otherwise write no title block.</tango-context>
