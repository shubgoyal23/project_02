# Chat Backend: PostgreSQL + Firebase Firestore

A chat backend built with **Node.js and TypeScript (strict mode)**. Users and chats are stored in **PostgreSQL**. Messages, read receipts and last seen are stored in **Firebase Firestore**.

It covers every required API (1:1 chats, sending messages, ordered history, read receipts, last seen and listing a user's chats) and both bonus items (group chat creation and management, message edit and delete).

---

## Contents

1. [Requirements checklist](#1-requirements-checklist)
2. [Tech stack](#2-tech-stack)
3. [Architecture](#3-architecture)
4. [Why two databases](#4-why-two-databases)
5. [PostgreSQL schema](#5-postgresql-schema)
6. [Firestore data model](#6-firestore-data-model)
7. [Design decisions](#7-design-decisions)
8. [API reference](#8-api-reference)
9. [Validation and error handling](#9-validation-and-error-handling)
10. [Project structure](#10-project-structure)
11. [Setup and running](#11-setup-and-running)
12. [Testing](#12-testing)
13. [Assumptions, limitations and future work](#13-assumptions-limitations-and-future-work)

---

## 1. Requirements checklist

| Requirement | Status | Where |
|---|---|---|
| Node.js + TypeScript with strict typing | ✅ `strict` plus extra checks (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | `tsconfig.json` |
| PostgreSQL for users and chats | ✅ tables `users`, `chats`, `chat_members` | `src/db/schema.ts` |
| Firestore for messages and read receipts | ✅ `chats/{chatId}/messages`, `readBy` map | `src/models/message.model.ts` |
| `POST /chat/create`: create or get a chat | ✅ race-safe, one chat per pair | §8.1 |
| `POST /chat/:chatId/message/send` | ✅ stored with a server timestamp | §8.2 |
| `GET /chat/:chatId/messages?limit=50` | ✅ ordered by timestamp, cursor paging | §8.3 |
| `POST /chat/:chatId/message/:messageId/read` | ✅ idempotent read receipt | §8.4 |
| `POST /chat/:chatId/lastseen` | ✅ last seen per user, never moves backwards | §8.5 |
| `GET /user/:userId/chats` | ✅ chats with member ids from Postgres | §8.6 |
| **Bonus:** group chat creation and management | ✅ create, add/remove members, roles, rename | §8.7 |
| **Bonus:** message edit and delete | ✅ sender only; soft delete | §8.8 |

---

## 2. Tech stack

| Concern | Choice | Reason |
|---|---|---|
| Runtime | Node.js 20+ (tested on 24) | |
| Language | TypeScript 7, strict | Required; catches null and shape errors at compile time |
| HTTP | Express 5 | Small and well known; Express 5 forwards async errors to the error handler |
| Relational DB | PostgreSQL 17 via `pg` | Constraints, transactions and row locks; plain parameterized SQL keeps every query visible |
| Document DB | Firebase Firestore via `firebase-admin` | Required; server timestamps and transactions |
| Security | `helmet`, `cors`, `express-rate-limit`, 16 KB JSON limit | Secure defaults for any public API |
| Dev tooling | `tsx` (watch mode), Docker Compose with the official Firestore emulator | The whole stack runs locally, with no Firebase account |

There is no ORM, on purpose: the schema is small, and plain SQL keeps the concurrency details (`ON CONFLICT`, `FOR UPDATE`, advisory locks) explicit and easy to review.

---

## 3. Architecture

```
                      HTTP (JSON)
                          │
              ┌───────────▼────────────┐
              │  app.ts                │  helmet · CORS · rate limit · JSON parser
              │                        │  central error handler
              └───────────┬────────────┘
              ┌───────────▼────────────┐
              │  routes/               │  URL + method → controller
              └───────────┬────────────┘
              ┌───────────▼────────────┐
              │  controllers/          │  input validation, permission checks,
              │                        │  HTTP status codes
              └─────┬─────────────┬────┘
        ┌───────────▼───┐   ┌─────▼─────────────┐
        │ models/       │   │ models/           │
        │ user, chat    │   │ message           │
        └───────┬───────┘   └─────┬─────────────┘
                ▼                 ▼
          ┌──────────┐     ┌────────────┐
          │PostgreSQL│     │ Firestore  │
          │ users    │     │ messages   │
          │ chats    │     │ readBy     │
          │ members  │     │ lastSeen   │
          └──────────┘     └────────────┘
```

- **Routes** only map URLs to controllers.
- **Controllers** validate input, check that the acting user may perform the action, call models and choose the HTTP status code.
- **Models** are the only code that talks to a database. Postgres models return typed objects (snake_case columns become camelCase fields). The Firestore model converts `Timestamp`s to ISO strings.
- **Postgres decides who may do what** (membership and roles). **Firestore holds the conversation.** Every request that touches Firestore first checks membership in Postgres.

---

## 4. Why two databases

The task requires both. The split also matches what each database does well:

| Data | Shape | Store | Reason |
|---|---|---|---|
| Users, chats, members | Small, relational, needs uniqueness and integrity rules | **PostgreSQL** | Unique constraints (one 1:1 chat per pair), foreign keys, transactions and row locks for membership changes, joins for "chats of a user" |
| Messages, receipts, last seen | High-volume, append-mostly, read in time order per chat | **Firestore** | Scales horizontally, server-assigned timestamps for ordering, per-document transactions, and real-time listeners if a client wants live updates later |

---

## 5. PostgreSQL schema

The schema is in `src/db/schema.ts`. It is applied automatically when the server starts (see [§7.8](#78-schema-migration-on-startup)).

```mermaid
erDiagram
    users ||--o{ chat_members : "is member of"
    chats ||--o{ chat_members : "has"
    users ||--o{ chats : "created_by"

    users {
        uuid id PK
        varchar username UK
        varchar display_name
        timestamptz created_at
    }
    chats {
        uuid id PK
        varchar type "direct | group"
        varchar name "groups only"
        text direct_key UK "1:1 chats only"
        uuid created_by FK
        timestamptz created_at
        timestamptz last_message_at
    }
    chat_members {
        uuid chat_id PK,FK
        uuid user_id PK,FK
        varchar role "admin | member"
        timestamptz joined_at
    }
```

```sql
CREATE TABLE IF NOT EXISTS users (
   id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
   username      VARCHAR(32) NOT NULL UNIQUE,
   display_name  VARCHAR(64) NOT NULL DEFAULT '',
   created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chats (
   id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
   type             VARCHAR(10) NOT NULL CHECK (type IN ('direct', 'group')),
   name             VARCHAR(64),
   direct_key       TEXT UNIQUE,      -- "<smaller user id>:<larger user id>" for 1:1 chats
   created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
   created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
   last_message_at  TIMESTAMPTZ,
   CHECK ((type = 'direct') = (direct_key IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS chat_members (
   chat_id    UUID NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
   user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   role       VARCHAR(10) NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
   joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
   PRIMARY KEY (chat_id, user_id)
);

CREATE INDEX IF NOT EXISTS chat_members_user_idx ON chat_members (user_id, chat_id);
```

### Why it is shaped this way

| Choice | Why |
|---|---|
| **UUID primary keys** | Ids can't be guessed or counted (unlike 1, 2, 3…). They are generated in the database with `gen_random_uuid()` (built into Postgres 13+). The same id is used as the Firestore document path, so no mapping table is needed. |
| **One `chats` table for 1:1 and groups** (`type` column) | Both kinds share the same members, messages, receipts and last seen. One table keeps "list my chats" a single query, and a group is just a chat with a name and roles. |
| **A separate `chat_members` join table** instead of `user_a`/`user_b` columns | Supports groups of any size with the same code, and "chats of a user" is an indexed lookup. Two columns would need `WHERE user_a = $1 OR user_b = $1` and wouldn't work for groups. |
| **`direct_key UNIQUE`** | Guarantees one 1:1 chat per pair at the **database** level, not only in application code. The key is built from the *sorted* ids, so A→B and B→A give the same key. See [§7.1](#71-one-11-chat-per-pair-race-safe). |
| **`CHECK ((type = 'direct') = (direct_key IS NOT NULL))`** | Makes invalid rows impossible: a direct chat always has a key, and a group never has one. |
| **Composite PK `(chat_id, user_id)`** | A user can't be added to the same chat twice, and this index also serves "members of a chat". |
| **Index `(user_id, chat_id)`** | Serves `GET /user/:userId/chats`, the reverse lookup the primary key can't answer. |
| **`ON DELETE CASCADE` on members** | Deleting a chat or a user removes their memberships automatically. |
| **`created_by … ON DELETE SET NULL`** | Deleting a user does not delete the chats they created. |
| **`role` on the membership** | Admin is a property of a user *in a specific group*, not of the user. |
| **`last_message_at` on `chats`** | Lets `GET /user/:userId/chats` sort by most recent activity without asking Firestore for every chat. |
| **`TIMESTAMPTZ`** | Stores absolute instants, so there's no time-zone confusion. |

---

## 6. Firestore data model

```
chats (collection)
└── {chatId}                                   ← same UUID as in Postgres
    ├── messages (subcollection)
    │   └── {messageId}                        ← Firestore auto id
    │         senderId:  "fb109da9-…"
    │         text:      "Hi Bob!"
    │         createdAt: Timestamp              ← server-assigned commit time
    │         editedAt:  Timestamp | null
    │         deletedAt: Timestamp | null
    │         readBy: {                         ← read receipts
    │           "a0b3da9c-…": Timestamp
    │         }
    └── lastSeen (subcollection)
        └── {userId}                            ← one doc per user per chat
              messageId:        "WjA1BSe69tpEOL2RSWtK"
              messageCreatedAt: Timestamp       ← copied from the message, for comparisons
              updatedAt:        Timestamp
```

### Why it is shaped this way

| Choice | Why |
|---|---|
| **Messages as a subcollection of the chat** | Fetching one chat's history is a query on one collection, with no `where chatId ==` filter and no composite index. Deleting a chat removes all of it with one recursive delete. |
| **Chat id = Postgres UUID** | Links the two stores without a lookup table. |
| **`createdAt` from `FieldValue.serverTimestamp()`** | Firestore sets it to the commit time, so ordering does not depend on the clocks of the API servers. See [§7.2](#72-message-ordering). |
| **Read receipts as a `readBy` map on the message** | Reading a message returns its receipts with no extra query. Each user writes their own key, so writes don't overwrite each other. A message document is far below the 1 MiB limit even for a full 256-member group. |
| **Last seen as one document per (chat, user)** | It changes often and is per user. Putting it on the message or the chat document would make every member's update contend on one document. `{userId}` as the document id makes it a direct lookup, and listing the subcollection gives "seen by" for the whole chat. |
| **`messageCreatedAt` copied into `lastSeen`** | The transaction can compare "is the new message newer than the current one?" without reading the old message. |
| **Soft delete (`deletedAt`)** | The message keeps its place in the history, so the conversation shows "message deleted" instead of a gap and read receipts stay consistent. The text is cleared when returned. |

**Indexes:** the history query orders by `createdAt` and then the document id. Firestore's automatic single-field index covers this, so no `firestore.indexes.json` is needed.

---

## 7. Design decisions

### 7.1 One 1:1 chat per pair (race-safe)

`POST /chat/create` must return the *existing* chat if one exists. A "read, then insert if missing" approach has a race: if Alice and Bob both open the chat at the same moment, both reads see nothing and both insert, creating two chats.

The implementation does the check and the insert in a single statement:

```sql
INSERT INTO chats (type, direct_key, created_by)
VALUES ('direct', $1, $2)
ON CONFLICT (direct_key) DO NOTHING
RETURNING id;
```

- If a row comes back, the chat is new: both members are inserted in the same transaction, and the response is **201**.
- If no row comes back, the chat already existed: it is read by `direct_key`, and the response is **200**.

When two transactions insert the same key at once, Postgres makes the second wait until the first commits, then skips its insert. The second then reads the committed row. The end-to-end test sends both requests concurrently and checks that both get the **same `chatId`**, with one 201 and one 200.

### 7.2 Message ordering

- `createdAt` is set by Firestore at commit time, not by `Date.now()` on the API server. With several API instances, local clocks can drift by milliseconds and reorder messages; one server-side clock avoids that.
- Sort key: `(createdAt, documentId)`. Firestore timestamps have microsecond precision, and the document id breaks the rare exact tie, so the order is always **deterministic**.
- `GET /messages?limit=50` fetches **newest first** with `limit`, so you get the *latest* 50, then reverses the page to **oldest → newest**, the order a chat screen shows.
- **Cursor paging:** the response has `nextCursor` (the id of the oldest message on the page). Pass it as `?before=<id>` to load older messages. A cursor is stable when new messages arrive, unlike `offset`, which shifts.
- After a send, the message is read back once to return the actual server timestamp to the client.

### 7.3 Read receipts

`POST …/message/:messageId/read` runs in a **Firestore transaction**:

1. Message not found → **404**.
2. The reader is the sender → no change (you don't get a receipt for your own message).
3. Already read by this user → no change. **The first read time is kept**, so the call is **idempotent** and retries or duplicate client events are harmless.
4. Otherwise `readBy.<userId> = serverTimestamp()`.

User ids contain `-`, which Firestore's dotted field paths don't allow, so the update uses `new FieldPath("readBy", userId)`.

### 7.4 Last seen never moves backwards

Clients send "last seen" often, and requests can arrive out of order: "seen #5" can be overtaken by an older "seen #3". `POST /lastseen` runs in a transaction that reads the target message and the user's current pointer, and only moves the pointer **forward** (compared by `(createdAt, id)`). An older update returns `updated: false` and leaves the pointer unchanged.

Read receipts and last seen are kept separate, as the task specifies. Receipts answer "who read *this* message"; last seen answers "how far has this user read" (for unread counts and "seen" ticks on the latest message).

### 7.5 Authorization

The task passes user ids in the request body (`senderId`, `userId`), so there is no login. Within that model, every action still checks the rules in Postgres:

- You must be a **member** of a chat to send messages, mark them read or update last seen (otherwise **403**).
- Only the **sender** can edit or delete a message.
- Group changes (add, role, rename) need the **admin** role. A member may remove only themselves (leave).

In production the acting user id would come from an authenticated session (JWT), not from the request body. See [§13](#13-assumptions-limitations-and-future-work).

### 7.6 Keeping the two stores consistent

A send writes to Firestore (the message) and then to Postgres (`chats.last_message_at`, used only to sort the chat list). They are different systems, so there is no transaction across both:

- The **Firestore write is the source of truth**. If it fails, the request fails and nothing is stored.
- If the later Postgres update fails, the error is **logged and the request still succeeds**. The message is stored; returning an error would make the client retry and send a **duplicate**. The only effect is a slightly stale chat-list order.
- `last_message_at` is only ever moved forward (`WHERE last_message_at < $2`), so a delayed update can't make a chat look older.
- When a group is deleted, Postgres is deleted first (inside a transaction), then Firestore data is removed recursively. If that cleanup fails, the leftover messages can't be reached through the API, because every request checks Postgres first.

### 7.7 Group rules and concurrency

- At most **256 members** per group, and at least one other member at creation.
- Membership changes **lock the chat row** (`SELECT … FOR UPDATE`), so two admins adding people at the same time can't push the group past the limit, and two members leaving at once can't leave it without an admin.
- **A group always keeps an admin.**
  - Demoting the last admin is rejected.
  - If the last admin leaves, the longest-standing member (earliest `joined_at`) is promoted.
- When the **last member leaves**, the group row is deleted (members cascade) and its Firestore data is removed.

### 7.8 Schema migration on startup

The schema is plain `CREATE … IF NOT EXISTS` SQL, so running it again does nothing. It runs on startup inside a transaction holding a **Postgres advisory lock**, so several instances starting together don't race each other. A larger project would use a migration tool (node-pg-migrate, Prisma Migrate, and so on); for three tables this keeps setup to "start the server".

---

## 8. API reference

**Base URL:** `http://localhost:4000`. Request bodies are JSON (`Content-Type: application/json`).

**Every response has the same envelope:**

```jsonc
// success
{ "statusCode": 200, "data": { … }, "message": "Messages fetched", "success": true }

// error
{ "success": false, "message": "User is not a member of this chat", "errors": [] }
```

### Endpoint summary

| Method | Path | Body / query | Purpose |
|---|---|---|---|
| POST | `/chat/create` | `userAId, userBId` | Create or get a 1:1 chat |
| POST | `/chat/:chatId/message/send` | `senderId, text` | Send a message |
| GET | `/chat/:chatId/messages` | `?limit=50&before=<messageId>` | Messages ordered by time |
| POST | `/chat/:chatId/message/:messageId/read` | `userId` | Mark a message read |
| POST | `/chat/:chatId/lastseen` | `userId, messageId` | Update last seen |
| GET | `/user/:userId/chats` | `?limit=50&offset=0` | List a user's chats |
| | **Bonus** | | |
| POST | `/chat/group/create` | `creatorId, name, memberIds[]` | Create a group |
| POST | `/chat/:chatId/members/add` | `userId, memberIds[]` | Add members (admin) |
| POST | `/chat/:chatId/members/remove` | `userId, memberIds[]` | Remove members (admin) or leave |
| POST | `/chat/:chatId/members/role` | `userId, memberId, role` | Make admin or member (admin) |
| POST | `/chat/:chatId/rename` | `userId, name` | Rename a group (admin) |
| POST | `/chat/:chatId/message/:messageId/edit` | `senderId, text` | Edit own message |
| POST | `/chat/:chatId/message/:messageId/delete` | `senderId` | Delete own message |
| | **Helpers** | | |
| POST | `/user/create` | `username, displayName?` | Create a user (the task has no user API) |
| GET | `/user/:userId` | | Get a user |
| GET | `/chat/:chatId/lastseen` | | Last seen of every member |
| GET | `/ping` | | Health check (503 when Postgres is down) |
| GET | `/` | | Chat dashboard |
| GET | `/tester.html` | | Browser API tester |
| GET | `/user?offset=0` | | List up to 100 users in creation order |

The example responses below are real output from the running server.

### 8.1 Create or get chat: `POST /chat/create`

```json
{ "userAId": "fb109da9-4932-4ce1-b793-6f03e65236d0", "userBId": "a0b3da9c-f764-4dab-a4d7-f7c6e2500303" }
```

**201 Created** (new chat) or **200 OK** (it already existed, `"message": "Chat already exists"`):

```json
{
  "statusCode": 201,
  "data": {
    "chatId": "1c0a6cf8-0eb3-46d7-9ddf-c1b52ef92080",
    "chat": {
      "id": "1c0a6cf8-0eb3-46d7-9ddf-c1b52ef92080",
      "type": "direct",
      "name": null,
      "createdBy": "fb109da9-4932-4ce1-b793-6f03e65236d0",
      "createdAt": "2026-11-20T04:14:45.555Z",
      "lastMessageAt": null,
      "memberIds": ["a0b3da9c-f764-4dab-a4d7-f7c6e2500303", "fb109da9-4932-4ce1-b793-6f03e65236d0"]
    }
  },
  "message": "Chat created",
  "success": true
}
```

Errors: **400** invalid ids or the same user twice · **404** a user does not exist (`errors` lists the missing ids).

### 8.2 Send message: `POST /chat/:chatId/message/send`

```json
{ "senderId": "fb109da9-4932-4ce1-b793-6f03e65236d0", "text": "Hi Bob!" }
```

**201 Created**:

```json
{
  "statusCode": 201,
  "data": {
    "id": "WjA1BSe69tpEOL2RSWtK",
    "chatId": "1c0a6cf8-0eb3-46d7-9ddf-c1b52ef92080",
    "senderId": "fb109da9-4932-4ce1-b793-6f03e65236d0",
    "text": "Hi Bob!",
    "createdAt": "2026-11-20T04:14:45.579Z",
    "editedAt": null,
    "deleted": false,
    "readBy": {}
  },
  "message": "Message sent",
  "success": true
}
```

Rules: `text` is trimmed, 1 to 4000 characters. Errors: **400** empty or invalid text · **403** sender is not a member · **404** chat not found.

### 8.3 Get messages: `GET /chat/:chatId/messages?limit=50`

| Query | Default | Rule |
|---|---|---|
| `limit` | 50 | integer 1 to 100 |
| `before` | (none) | a message id; returns messages older than it |

**200 OK**, with messages **oldest → newest**:

```json
{
  "statusCode": 200,
  "data": {
    "messages": [
      { "id": "WjA1BSe69tpEOL2RSWtK", "senderId": "fb109da9-…", "text": "Hi Bob!",   "createdAt": "2026-11-20T04:14:45.579Z", "editedAt": null, "deleted": false, "readBy": {}, "chatId": "1c0a6cf8-…" },
      { "id": "1VUY7WgTtfSjTci0PFAQ", "senderId": "a0b3da9c-…", "text": "Hey Alice", "createdAt": "2026-11-20T04:14:45.607Z", "editedAt": null, "deleted": false, "readBy": {}, "chatId": "1c0a6cf8-…" }
    ],
    "nextCursor": null
  },
  "message": "Messages fetched",
  "success": true
}
```

`nextCursor` is `null` when there are no older messages; otherwise pass it as `?before=` to get the previous page.

### 8.4 Mark message read: `POST /chat/:chatId/message/:messageId/read`

```json
{ "userId": "a0b3da9c-f764-4dab-a4d7-f7c6e2500303" }
```

**200 OK**: returns the message with its receipts.

```json
{
  "statusCode": 200,
  "data": {
    "id": "WjA1BSe69tpEOL2RSWtK",
    "text": "Hi Bob!",
    "readBy": { "a0b3da9c-f764-4dab-a4d7-f7c6e2500303": "2026-11-20T04:14:45.649Z" },
    "…": "…"
  },
  "message": "Message marked as read",
  "success": true
}
```

The first read time is kept, and a sender's own read is ignored. Errors: **403** not a member · **404** chat or message not found.

### 8.5 Update last seen: `POST /chat/:chatId/lastseen`

```json
{ "userId": "a0b3da9c-f764-4dab-a4d7-f7c6e2500303", "messageId": "WjA1BSe69tpEOL2RSWtK" }
```

**200 OK**:

```json
{
  "statusCode": 200,
  "data": {
    "chatId": "1c0a6cf8-0eb3-46d7-9ddf-c1b52ef92080",
    "userId": "a0b3da9c-f764-4dab-a4d7-f7c6e2500303",
    "messageId": "WjA1BSe69tpEOL2RSWtK",
    "messageCreatedAt": "2026-11-20T04:14:45.579Z",
    "updatedAt": "2026-11-20T04:14:45.673Z",
    "updated": true
  },
  "message": "Last seen updated",
  "success": true
}
```

If the message is older than the current pointer, the stored pointer is returned with `"updated": false`. `GET /chat/:chatId/lastseen` returns every member's pointer.

### 8.6 List user chats: `GET /user/:userId/chats`

| Query | Default | Rule |
|---|---|---|
| `limit` | 50 | integer 1 to 100 |
| `offset` | 0 | integer ≥ 0 |

**200 OK**, with the most recently active chat first:

```json
{
  "statusCode": 200,
  "data": [
    {
      "id": "1c0a6cf8-0eb3-46d7-9ddf-c1b52ef92080",
      "type": "direct",
      "name": null,
      "createdBy": "fb109da9-4932-4ce1-b793-6f03e65236d0",
      "createdAt": "2026-11-20T04:14:45.555Z",
      "lastMessageAt": "2026-11-20T04:14:45.607Z",
      "memberIds": ["a0b3da9c-f764-4dab-a4d7-f7c6e2500303", "fb109da9-4932-4ce1-b793-6f03e65236d0"]
    }
  ],
  "message": "Chats fetched",
  "success": true
}
```

Errors: **404** user not found.

### 8.7 Bonus: group chats

| Endpoint | Body | Who | Notes |
|---|---|---|---|
| `POST /chat/group/create` | `{ "creatorId", "name", "memberIds": [] }` | anyone | creator becomes admin; 1+ other members; max 256 |
| `POST /chat/:chatId/members/add` | `{ "userId", "memberIds": [] }` | admin | existing members are skipped |
| `POST /chat/:chatId/members/remove` | `{ "userId", "memberIds": [] }` | admin, or a member removing themselves | promotes a new admin if needed; deletes the group when empty |
| `POST /chat/:chatId/members/role` | `{ "userId", "memberId", "role": "admin" \| "member" }` | admin | the last admin can't be demoted |
| `POST /chat/:chatId/rename` | `{ "userId", "name" }` | admin | |

Groups use the same message, read, last seen and list APIs as 1:1 chats. Using a group-only endpoint on a 1:1 chat returns **400**.

### 8.8 Bonus: edit and delete messages

| Endpoint | Body | Result |
|---|---|---|
| `POST /chat/:chatId/message/:messageId/edit` | `{ "senderId", "text" }` | new `text`, `editedAt` set; `createdAt` (and so the order) is unchanged |
| `POST /chat/:chatId/message/:messageId/delete` | `{ "senderId" }` | `deleted: true`, `text: ""`; stays in the history |

Errors: **403** not the sender · **410 Gone** editing or deleting an already deleted message.

---

## 9. Validation and error handling

**Input validation** (`src/utils/validate.ts`). Bodies are untrusted JSON: a "string" field might arrive as a number, an array or `{"$ne": 1}`. Each field is converted to the exact type expected, or the request is rejected with a 400 that names the field:

| Helper | Accepts |
|---|---|
| `uuid()` | user and chat ids (canonical UUID format) |
| `uuidList()` | arrays of UUIDs (duplicates removed, max 256) |
| `messageId()` | Firestore ids (`[A-Za-z0-9]`, 1 to 64) |
| `str()` | trimmed strings with a max length |
| `intInRange()` | `limit`, `offset` |

All SQL uses parameters (`$1`, `$2`…), so input never becomes part of the SQL text.

**Error handler** (`src/app.ts`): every error ends up in one place.

| Status | When |
|---|---|
| 400 | invalid input, invalid JSON, group action on a 1:1 chat, the last admin would be removed |
| 403 | not a member, not the sender, not an admin |
| 404 | user, chat or message not found; unknown route |
| 409 | unique conflict (e.g. username taken) |
| 410 | message already deleted |
| 413 | body larger than 16 KB |
| 429 | rate limit (300 requests per minute per IP) |
| 500 | unexpected error: logged on the server; the client gets a generic message and no internal details |

---

## 10. Project structure

```
chat_backend/
├── src/
│   ├── index.ts                 # checks env vars, connects DBs, starts server, graceful shutdown
│   ├── app.ts                   # Express app, middleware, routes, error handler
│   ├── db/
│   │   ├── schema.ts            # PostgreSQL DDL
│   │   ├── postgres.ts          # pool, query(), withTransaction(), migration on startup
│   │   └── firebase.ts          # firebase-admin init (emulator / service account / ADC)
│   ├── models/
│   │   ├── user.model.ts        # users (Postgres)
│   │   ├── chat.model.ts        # chats, members, groups (Postgres)
│   │   └── message.model.ts     # messages, read receipts, last seen (Firestore)
│   ├── controllers/
│   │   ├── chat.controller.ts   # chat, message and group endpoints
│   │   └── user.controller.ts   # user endpoints
│   ├── routes/
│   │   ├── chat.route.ts        # /chat/*
│   │   └── user.route.ts        # /user/*
│   ├── types/index.ts           # User, Chat, Message, LastSeen…
│   └── utils/
│       ├── ApiError.ts          # error carrying an HTTP status
│       ├── ApiResponse.ts       # success envelope
│       ├── asyncHandler.ts      # forwards async errors to the error handler
│       └── validate.ts          # input validation helpers
├── public/                      # dashboard assets and API tester
├── ui/                          # strict TypeScript dashboard
├── scripts/e2e.mjs              # end-to-end test (43 checks)
├── Dockerfile                   # two-stage production image with health check
├── docker-compose.yml           # Postgres + Firestore emulator + app
├── .env.example
├── tsconfig.json
└── package.json
```

---

## 11. Setup and running

### Prerequisites

- Node.js 20+ and npm
- Docker (for PostgreSQL and the Firestore emulator). **No Firebase account is needed** for local runs.

### Option A: run the app locally (recommended for review)

```bash
cp .env.example .env
docker compose up -d postgres firestore   # PostgreSQL 17 + Firestore emulator
npm install
npm run dev                               # http://localhost:4000
```

The first run downloads the Firestore emulator image, which is large and can take a few minutes. Tables are created automatically on startup.

### Option B: everything in Docker

```bash
docker compose up --build                 # http://localhost:4000
```

### Using a real Firebase project

In `.env`, leave `FIRESTORE_EMULATOR_HOST` empty, set `FIREBASE_PROJECT_ID`, and provide credentials in **one** of these ways:

- `FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",…}'` (the key JSON on one line), or
- `GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json`.

### Environment variables

| Variable | Default (example) | Description |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `CORS_ORIGIN` | `http://localhost:5173` | allowed origins, comma-separated (**required**) |
| `TRUST_PROXY` | `1` | number of reverse proxies in front (used for client IPs); `0` if exposed directly |
| `DATABASE_URL` | `postgres://chat:chat@localhost:5432/chat` | PostgreSQL connection (**required**) |
| `DATABASE_SSL` | `false` | `true` for managed databases that require TLS |
| `DATABASE_POOL_SIZE` | `10` | max Postgres connections |
| `FIREBASE_PROJECT_ID` | `chat-backend-local` | Firebase project id |
| `FIREBASE_SERVICE_ACCOUNT` | (empty) | service account JSON (real Firebase) |
| `FIRESTORE_EMULATOR_HOST` | `localhost:8080` | set to use the emulator |

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | start with auto-reload (`tsx watch`) |
| `npm run build` | compile TypeScript to `dist/` |
| `npm start` | run the compiled build |
| `npm run typecheck` | strict type check only |
| `npm run test:e2e` | end-to-end test against a running server |

---

## 12. Testing

### Chat dashboard

Open [Relay](http://localhost:4000). Use the profile menu to create or switch users. Create two users, then select **+** to start a direct chat or a group. Click any message to inspect receipts or your own messages to edit or delete them. The details panel shows members, group controls and last-seen times.

For sample conversations on an **empty** local Compose database, run `node scripts/demo.mjs` after the API starts and before creating users or running tests. This optional script targets only the local Compose ports and project. The Firestore emulator loses its data on restart.

The dashboard polls every 10 seconds while visible. It marks visible messages as read and advances the active user's last-seen position. The profile switcher uses the existing ID-based API. Anyone with access can select any user, so keep this demo on a trusted local network. Add authentication and enforce membership on reads before public deployment.

`npm run dev` compiles the dashboard before starting the server. Run `npm run dev:ui` in another terminal to watch dashboard source changes. Refresh the page after a rebuild.

The profile illustrations are customized color and feature combinations from [Micah Lanier’s Avatar Illustration System](https://www.figma.com/community/file/829741575478342595), generated with DiceBear under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

### Browser tester

Open **http://localhost:4000/tester.html**. The page lists every route with its HTTP method, lets you edit the URL and JSON body, and shows the status, response time and response.

- Ids returned by the API are saved into variables automatically: creating users fills `userA`, `userB` and `userC`; creating a chat fills `chatId`; sending a message fills `messageId`.
- Those variables are used as `{{userA}}` in the other requests, so you can go from top to bottom without copying ids.

### Automated end-to-end test

With the server running (Option A or B):

```bash
npm run test:e2e           # BASE_URL=http://localhost:4000 by default
```

It runs **43 checks** against the real Postgres and Firestore emulator, including:

- **Create chat:** two *concurrent* requests (A→B and B→A) return the same chat (one 201, one 200); self-chat, unknown users and invalid ids are rejected.
- **Send:** members only; empty text and non-string text (`{"$ne":1}`) are rejected.
- **Get:** correct oldest → newest order; paging with `limit` and `before` returns the right pages; out-of-range `limit` is rejected.
- **Read receipts:** set once; the first read time is kept on repeat calls; the sender gets no receipt; unknown message gives 404.
- **Last seen:** moves forward, refuses to move backwards (`updated: false`), lists all members.
- **Edit/delete:** sender only; delete clears the text; editing a deleted message gives 410.
- **Groups:** admin-only actions are enforced; the last admin can't be demoted; when the admin leaves, another member is promoted; when the last member leaves, the group and its messages are deleted.
- **List chats:** correct chats, member ids and recent-first order; unknown user gives 404.
- Invalid JSON gives 400; a duplicate username gives 409.

### curl walkthrough

```bash
J='content-type: application/json'
A=$(curl -s localhost:4000/user/create -H "$J" -d '{"username":"alice"}' | jq -r .data.id)
B=$(curl -s localhost:4000/user/create -H "$J" -d '{"username":"bob"}'   | jq -r .data.id)

CHAT=$(curl -s localhost:4000/chat/create -H "$J" \
  -d "{\"userAId\":\"$A\",\"userBId\":\"$B\"}" | jq -r .data.chatId)

MSG=$(curl -s localhost:4000/chat/$CHAT/message/send -H "$J" \
  -d "{\"senderId\":\"$A\",\"text\":\"Hi Bob!\"}" | jq -r .data.id)

curl -s "localhost:4000/chat/$CHAT/messages?limit=50"
curl -s localhost:4000/chat/$CHAT/message/$MSG/read -H "$J" -d "{\"userId\":\"$B\"}"
curl -s localhost:4000/chat/$CHAT/lastseen         -H "$J" -d "{\"userId\":\"$B\",\"messageId\":\"$MSG\"}"
curl -s localhost:4000/user/$A/chats
```

---

## 13. Assumptions, limitations and future work

### Assumptions

- **No authentication**, because the task passes user ids (`senderId`, `userId`) in the request body. Membership and role checks are still enforced on those ids.
- The task has no user API, so `POST /user/create` was added to make the other endpoints usable.
- A **1:1 chat with yourself** is not allowed.
- "Read" (per message) and "last seen" (per user per chat) are separate features, as listed in the task. Marking a message read does not move last seen.
- Endpoint paths are exactly as given in the task (no `/api/v1` prefix).

### Known limitations

- **Anyone can act as any user**, since the acting user id comes from the client. For production, replace it with an authenticated identity (e.g. JWT middleware that sets `req.user`) and drop `senderId`/`userId` from the bodies.
- **No transaction across both databases** ([§7.6](#76-keeping-the-two-stores-consistent)). The only possible inconsistency is a slightly stale chat-list order.
- **No real-time delivery.** Clients poll `GET /messages`.
- **Chat list paging uses `offset`.** That's fine for a user's chat list (small); a cursor on `(last_message_at, id)` would be better at very large sizes.

### Future work

- JWT authentication and per-user rate limits.
- Real-time updates with Firestore listeners or WebSockets.
- Unread counts per chat (messages after the user's `lastSeen`), returned by `GET /user/:userId/chats`.
- Firestore security rules, if clients ever read Firestore directly.
- Typing indicators, attachments, reactions.
- Unit tests with mocked models, and CI that runs the e2e suite against the emulator.
