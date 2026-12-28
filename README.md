# OmniHub

A fresh, responsive social workspace prototype.

## Current build

- Feed, story creation, post publishing, likes, comments, and share action.
- Chats with selectable conversations and locally saved message history.
- Inbox navigation and creator profile editing.
- Follow/unfollow state.
- Responsive desktop and mobile navigation.
- Local browser persistence using `localStorage`.

## Run locally

Open `index.html` in a modern browser, or serve the repository:

```bash
python -m http.server 8000
```

Then visit http://localhost:8000.

## Important: demo vs production

This build stores demo content in the current browser/device only. It does **not** provide real multi-user accounts, cross-device sync, server-side storage, real-time delivery, push notifications, media hosting, moderation, or end-to-end encryption. Those require a configured backend and security rules. Do not treat the demo chat as private or encrypted.

## Source of truth

This is the new OmniHub project. Do not reuse code from previous builds.
