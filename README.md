# OmniHub

A new social and messaging platform foundation. The sole source of truth is this repository.

## Current app

- Responsive dark premium UI with Feed, Chats, Inbox, and Profile views.
- Feed, Inbox, and Profile interactions are still browser-local demo features.
- Chats uses Supabase Auth, PostgreSQL, and Realtime for live direct messages, groups, and private channels.

## Live Chats

- Email/password sign-up and sign-in.
- Automatic profile creation after account registration.
- Direct conversations created by exact username.
- Group creation with a title, optional description, and username invitations.
- Private channel creation with a title, optional description, and username invitations.
- Persistent message history and Realtime message inserts/updates.
- Member directory for each conversation.
- Group/channel owners and admins can add and remove members.
- Channel publishing is restricted by database Row Level Security to owners and admins; regular channel members are read-only.
- Membership-scoped access to conversations, messages, and private media.

## Backend

Supabase project: `qpnxgyqeswgqgdrqhpqz`.

The database includes profiles, conversations, conversation membership and roles, messages, reactions, attachment metadata, and a private `chat-media` Storage bucket. The frontend uses the Supabase publishable key from `supabase-config.js`. Never put a service-role or secret key in browser code.

Channels created in this build are **private/invite-only**. Public channel discovery, join links, granular admin role promotion, message replies/reactions/editing UI, media upload UI, push notifications, voice/video calls, and end-to-end encryption are not implemented yet.

## Run locally

Serve the repository with:

```bash
python -m http.server 8000
```

Then open http://localhost:8000.

## Verification status

- JavaScript syntax validation passed for `chats-live.js`.
- Supabase security checks returned no findings after the channel publishing policy change.
- The channel publishing policy was queried after deployment and is present.
- Full browser testing with multiple real accounts has not yet been performed. Do not treat this build as fully end-to-end verified.

## Project integrity

OmniHub is a fresh project. Do not reuse prior builds or unrelated repositories.
