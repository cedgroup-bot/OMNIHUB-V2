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

## Message tools — Build 005

- Reply to a message; replies store a reference to the original message.
- Add/remove emoji reactions, with reaction counts and Realtime refreshes.
- Edit your own messages; edited status is shown.
- Soft-delete your own messages for everyone in the conversation.
- Pin/unpin your own messages.
- Forward messages to another conversation where you are allowed to publish.
- Database trigger validates that reply targets belong to the same conversation and that a forwarded source is visible to the current user.
- Reactions are included in the Supabase Realtime publication.

## Chat experience & notifications — Build 007

- Conversation-scoped private Realtime channels authorize presence and broadcast access through conversation membership.
- Typing indicators use short-lived Broadcast events; online status uses Realtime Presence.
- Message delivery/read receipts are stored per message and member with RLS; chat opening and visibility return mark received messages read.
- Shared media gallery browses recent conversation attachments through expiring signed URLs.
- Added private push-subscription storage with owner-only RLS as the push-notification foundation. A service worker, VAPID sender, browser subscription flow, and end-to-end push delivery remain follow-up work.

## Notifications & activity center — Build 008

- Added a private per-user notifications feed with unread counters, history, and mark-one/mark-all-as-read actions.
- Notification preferences are stored per user for new messages, replies, mentions, and follows.
- A database trigger creates notifications for conversation members when a new message is sent; it classifies replies and @username mentions and respects each recipient's preferences.
- Notifications are delivered to the recipient through Supabase Realtime with user_id row filtering and RLS.
- Browser push remains a foundation only: push subscriptions were added in Build 007, but VAPID keys, service-worker registration, and a sender function are still required before device push can be enabled.
- Follow notifications are preference-ready; a follow graph/action is not yet part of the app.

- Build 008 JavaScript syntax validation passed. Notifications and preferences have RLS enabled, the message notification trigger is installed, and `notifications` is included in Supabase Realtime.
- Message inserts create per-recipient notifications for new messages, replies, and @username mentions; attachment-only messages use an attachment notification body.
- Browser push is not yet enabled; service worker, VAPID secrets, sender function, and real device delivery remain pending.
- End-to-end multi-account notification testing remains pending.

## Social connections & follow system — Build 009

- Added a user follow graph with accepted follows and pending private-account requests.
- Private account owners can approve or decline incoming follow requests; follow request status is enforced server-side.
- Added follower/following lists, live profile counts, people search, and private-account toggle to the profile view. Static suggested-person Follow buttons now route into authenticated profile search instead of changing only local demo state.
- Follow and follow-request events create notifications and respect the recipient's follow notification preference.
- Follow edges use RLS to scope reads and writes to the involved accounts; follow status cannot be forged by the browser.
- Browser-based end-to-end testing with multiple real accounts remains pending.

## Media & attachments — Build 006

- Upload images, MP4 video, audio, PDF, text, CSV, RTF, and common Word/Excel/PowerPoint documents in Chats.
- Multiple attachments per message, image previews, native video/audio playback, and signed private downloads.
- Per-file 50 MB limit and up to 10 attachments per message.
- Attachment objects use conversation/user/message paths in the private `chat-media` bucket; metadata is stored in `message_attachments` and delivered through Realtime.
- Upload failures clean up uploaded objects and the pending message record.
- The frontend never uses a service-role or secret key.

## Backend

Supabase project: `qpnxgyqeswgqgdrqhpqz`.

The database includes profiles, conversations, conversation membership and roles, messages, reactions, attachment metadata, and a private `chat-media` Storage bucket. The frontend uses the Supabase publishable key from `supabase-config.js`. Never put a service-role or secret key in browser code.

Channels created in this build are **private/invite-only**. Public channel discovery, join links, granular admin role promotion, push notifications, voice/video calls, and end-to-end encryption are not implemented yet.

## Run locally

Serve the repository with:

```bash
python -m http.server 8000
```

Then open http://localhost:8000.

## Verification status

- JavaScript syntax validation passed for the Build 006 `chats-live.js` implementation.
- The `chat-media` bucket remains private, has a 50 MB per-file limit, and allows the configured image/video/audio/document MIME types.
- Storage and attachment RLS are enabled; upload and metadata policies bind each object path to the signed-in conversation member and message sender.
- `message_attachments` is included in the Supabase Realtime publication.
- Supabase security checks completed with no security findings.
- End-to-end browser upload/download testing with multiple real accounts has not yet been performed.
- Supabase security checks returned no findings after the message tools changes.
- Message-reference validation trigger was inspected after deployment.
- Realtime publication was queried and includes both `messages` and `message_reactions`.
- Supporting indexes were added for message references and attachment/reaction lookups.
- Full browser testing with multiple real accounts has not yet been performed. Do not treat this build as fully end-to-end verified.

## Project integrity

OmniHub is a fresh project. Do not reuse prior builds or unrelated repositories.

## Personalized feed — Build 010

- Added authenticated posts with optional image URLs, follow-based feed visibility, and private-profile enforcement.
- Added persistent likes and comments, reposts, feed pagination, activity-based ranking within each page, and Realtime refreshes.
- Added RLS policies for posts, likes, and comments. Authors can edit/delete their own posts; users can interact only with posts they are allowed to view.
- Feed reads are limited to the signed-in user and accounts they actively follow. Private-account posts require an accepted follow.
- New feed tables are granted only to authenticated users; RLS remains the row-level boundary.
- Browser-based multi-account testing and live-device validation remain pending.

## Search & Discovery — Build 011

- Added a Discover view and navigation on desktop and mobile.
- Global search now opens live results for matching profiles and visible posts; supports @username searches and #hashtag queries.
- Added People, Posts, and Topics filters, live follow actions (including private-account follow requests), and suggested accounts that the current user does not already follow.
- Added trending hashtag summaries calculated from the most recent seven days of posts visible to the signed-in user; refreshed on sign-in and discover session initialization.
- Replaced static sidebar trends and demo follow suggestions with live database-backed sections.
- Uses existing profiles, posts, and user_follows tables and their existing RLS policies; no additional database tables or permissions were required.
- Search and recommendation behavior requires a signed-in account. Multi-account, browser, and device testing remain pending.

## Stories & Status — Build 012

- Added photo and text stories with server-enforced 24-hour expiry.
- Added live story tray, viewer navigation, signed private photo URLs, author-only seen-by lists, and story deletion.
- Added audience controls: accepted followers, or public visibility only when the author's profile is public. Private-profile stories remain limited to accepted followers.
- Added RLS for stories, view receipts, and the private `story-media` Storage bucket; media uploads are scoped to each user's own folder and limited to image formats up to 10 MB.
- Stories are included in Supabase Realtime. Expired stories are hidden by database policy and query filters; physical cleanup of expired rows/media is not yet scheduled.
- Multi-account browser/device verification remains pending because the project currently has no populated profiles or story data.

## Reactions & Engagement — Build 013

- Extended post reactions to six choices: Like, Love, Laugh, Wow, Sad, and Angry. Each user has one active reaction per post and can change or remove it.
- Added an inline reaction picker and updated feed counts to show reactions.
- Added one-level threaded replies to post comments, with reply-to selection and cancel support.
- Added engagement notifications for post comments, comment replies, and reactions. Notifications respect the existing reply preference and a new per-user `reactions_enabled` preference (default enabled).
- Added RLS-safe reaction updates, parent-comment validation, and Realtime publication coverage for reactions and comments.
- Existing likes are retained as the `like` reaction; no existing reaction rows are discarded.
- Multi-account notification delivery and comment-thread UI testing remain pending until test profiles/posts are available.

## Groups & Communities — Build 014

- Added public and private communities with unique slugs, names, descriptions, and owner identity.
- Community creators are automatically installed as the owner through a database trigger; the owner role cannot be self-assigned or removed through membership APIs.
- Added membership lifecycle: public communities activate joins immediately; private communities create pending requests that owners/admins can approve or decline.
- Added owner, admin, moderator, and member roles with database-enforced role assignment boundaries. Only owners can assign/remove admins; admins can manage moderators and members.
- Added community discussion posts with author editing/deletion and moderator/admin moderation.
- Added RLS to all three community tables, minimum authenticated CRUD grants (revoking inherited anon/public and TRUNCATE privileges), supporting indexes, and Supabase Realtime publication entries.
- Added the Communities desktop/mobile navigation view, searchable community list, creation flow, community discussion feed, member roster, membership requests, role controls, join/leave actions, and live refresh.
- Private community details and discussions remain visible only to members; pending applicants can see their own requested community state.
- Multi-account browser/device validation remains pending because this project currently has no populated profiles or community test accounts.

## Events & Meetups — Build 015

- Added community events with title, description, venue/location, start/end timestamps, timezone, and optional attendee capacity.
- Only active community owners, admins, and moderators can create events; event hosts and community moderators can update or remove them.
- Event visibility inherits community privacy: public-community events are visible to signed-in users; private-community events are visible only to active community members.
- Added attendee RSVPs with going/interested/cancelled states. Capacity is checked under an event-row lock in the database to prevent concurrent overbooking, and hosts cannot reduce capacity below the current number of confirmed attendees.
- Added event attendee lists and one-level threaded event discussions, with database-enforced author and moderator permissions.
- Added opt-in in-app reminders. Reminder schedules are stored in the database and checked while the app is open; browser notifications require browser permission. This is not server-side push delivery, so reminders do not fire while all app sessions are closed.
- Added event-created, RSVP, comment, and reply notifications, controlled by the new `events_enabled` preference.
- Added Events desktop/mobile navigation, searchable event list, event creation, RSVP controls, attendee roster, discussion composer/replies, reminder scheduling, and Realtime updates.
- Added RLS, minimum authenticated table grants, indexes, and Realtime publication coverage for events, RSVPs, comments, and reminders.
- Multi-account and real reminder-delivery tests remain pending because the project currently has no populated community/event test accounts.

 
## Marketplace — Build 016

- Added product categories, seller storefronts, product listings, pricing, condition, and location fields.
- Added private product image storage with signed image URLs, seller-scoped upload paths, and an 8 MB per-image limit for JPEG, PNG, WebP, and AVIF.
- Added marketplace browsing, text search, category filters, price sorting, favorites, seller inquiries, and seller listing management.
- Added listing and seller reporting with a moderator-only review queue foundation. Moderator membership is provisioned by trusted project administrators; users cannot grant themselves moderator status.
- Added Row Level Security, database ownership/immutability triggers, indexes, and Realtime coverage for listing changes, favorites, and seller inquiries.
- Marketplace tables are restricted to authenticated users; public/anonymous access is revoked.
- End-to-end multi-account image upload, inquiry, moderation, and browser/device testing remains pending.

 
## Orders & Checkout — Build 017

- Added a persistent per-user cart with quantity controls and server-validated checkout.
- Checkout locks product rows, reads authoritative prices from the database, reserves inventory, and creates one order per seller in a single transaction.
- Added buyer order history, seller order dashboard, item snapshots, status events, order-state validation, and stock restoration when an order is cancelled.
- Added cash-on-delivery and manual-transfer payment records. No payment gateway is activated; sellers manually confirm receipt until merchant credentials and a provider integration are configured.
- Added RLS to cart, orders, order items, and order events. Buyers and sellers can only view their own order records.
- Realtime order updates are enabled for buyer and seller dashboards.
- Browser-level multi-account checkout, concurrent inventory, payment reconciliation, and end-to-end fulfillment testing remain pending.

- Added seller review and approval of buyer refund requests. Payment settlement and refunds are recorded as order states only; no gateway or bank transfer verification is connected yet.

## Marketplace Notifications & Seller Analytics — Build 019

- Marketplace order creation sends an in-app notification to the seller.
- Order status changes and payment-state changes notify the other order party.
- Shipment status changes notify the buyer with the current delivery state.
- Notifications are inserted by a trigger function in the private schema; browser users cannot directly create notifications. Existing notification RLS keeps reads and updates scoped to each recipient.
- Added live notifications rendering, unread counts, mark-one-read and mark-all-read actions, and Realtime refreshes in the existing Notifications view.
- Added a Seller Analytics tab with order totals, recent order volume, open orders, paid-order count, paid revenue by currency, average paid order by currency, and top products by units sold.
- Added indexes for notification and marketplace history foreign keys.
- Analytics use existing marketplace orders and order items and are limited to the seller's RLS-visible orders. Revenue includes paid orders only and excludes cancelled/refunded orders.
- Notifications are in-app only; email, SMS, and browser push delivery are not added in this build.
- No products or orders were present during deployment verification, so populated seller analytics and end-to-end multi-account notification testing remain pending.
