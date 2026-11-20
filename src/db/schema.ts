// Applied on startup. Every statement is idempotent so restarts are safe.
export const schema = /* sql */ `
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
   -- "<smaller user id>:<larger user id>" for 1:1 chats, so a pair only ever
   -- gets one chat even when both users create it at the same time.
   direct_key       TEXT UNIQUE,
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

-- "list chats of a user" looks members up by user
CREATE INDEX IF NOT EXISTS chat_members_user_idx ON chat_members (user_id, chat_id);
`;
