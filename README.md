# OmniHub

A fresh, responsive social workspace prototype and messaging-platform foundation.

## Current frontend

- Responsive Feed, Chats, Inbox, and Profile views.
- Demo post publishing, likes, comments, stories, profile editing, and follow state.
- Demo chat interactions currently remain browser-local; the chat UI has **not yet been switched to live accounts or cross-device messaging**.

## Supabase backend foundation

Connected project: **OmniHub v2** (`qpnxgyqeswgqgdrqhpqz`).

The initial chat backend has been provisioned with:
- User profiles.
- Direct, group, and channel conversation records.
- Conversation membership and roles.
- Persistent messages with reply/forward references, edit/delete/pin timestamps, and message types.
- Message reactions and attachment metadata.
- A private `chat-media` Storage bucket (50 MB per object; approved image, video, audio, PDF, and text MIME types).
- Row Level Security policies for signed-in users, membership-scoped message access, and private media access.
- Realtime publication enabled for message inserts/updates/deletes.

The browser client is initialized from `supabase-config.js` using the **publishable** key. This key is designed for browser use; never add a service-role or secret key to frontend files.

## Current limitations

The Supabase schema and client initialization are in place, but the existing chat UI still uses demo/local browser state. Authentication screens, live conversation loading, real-time message delivery, member management, upload flows, calls, and end-to-end encryption are not yet implemented. Do not describe the app as a complete Telegram replacement yet.

## Run locally

Open `index.html` in a modern browser, or serve the repository:

```bash
python -m http.server 8000
```

Then visit http://localhost:8000.

## Source of truth

This is the new OmniHub project. Do not reuse code from previous builds.


## Live Chats integration (current build)

The Chats view now includes:
- Email/password sign-up and sign-in through Supabase Auth.
- Automatic profile creation when an auth user is created.
- A signed-in user's conversation list, direct-message creation by exact username, and persisted message history.
- Realtime message inserts and updates for the open conversation.
- Membership-scoped database access and a private media bucket foundation.

The legacy Feed, Inbox, and Profile demo features remain browser-local. Group/channel creation UI, message editing/replies/reactions, uploads, push notifications, voice/video calls, moderation workflows, and end-to-end encryption remain future work. This build has passed JavaScript syntax validation and the Supabase security linter; it has not yet been browser-tested with two real accounts.
