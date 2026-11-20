import type pg from "pg";
import { query, withTransaction, type Queryable } from "../db/postgres.js";
import type { Chat, ChatType, ChatWithMembers, MemberRole } from "../types/index.js";

interface ChatRow {
   id: string;
   type: ChatType;
   name: string | null;
   created_by: string | null;
   created_at: Date;
   last_message_at: Date | null;
}

interface ChatWithMembersRow extends ChatRow {
   member_ids: string[];
}

const toChat = (r: ChatRow): Chat => ({
   id: r.id,
   type: r.type,
   name: r.name,
   createdBy: r.created_by,
   createdAt: r.created_at,
   lastMessageAt: r.last_message_at,
});

const toChatWithMembers = (r: ChatWithMembersRow): ChatWithMembers => ({
   ...toChat(r),
   memberIds: r.member_ids,
});

const CHAT_COLUMNS = `c.id, c.type, c.name, c.created_by, c.created_at, c.last_message_at`;

// Members in the order they joined, so the creator / first admin comes first.
const MEMBER_IDS = `
   ARRAY(
      SELECT cm.user_id FROM chat_members cm
      WHERE cm.chat_id = c.id
      ORDER BY cm.joined_at, cm.user_id
   ) AS member_ids`;

export const directKey = (a: string, b: string): string => [a, b].sort().join(":");

/**
 * Returns the 1:1 chat between two users, creating it if needed. The unique
 * direct_key makes concurrent calls for the same pair converge on one chat:
 * the losing INSERT waits for the winner to commit, does nothing, and then
 * reads the winner's row.
 */
export const getOrCreateDirectChat = async (
   userAId: string,
   userBId: string
): Promise<{ chat: ChatWithMembers; created: boolean }> =>
   withTransaction(async (client) => {
      const key = directKey(userAId, userBId);
      const inserted = await query<{ id: string }>(
         `INSERT INTO chats (type, direct_key, created_by)
          VALUES ('direct', $1, $2)
          ON CONFLICT (direct_key) DO NOTHING
          RETURNING id`,
         [key, userAId],
         client
      );
      const newId = inserted[0]?.id;
      if (newId) {
         await query(
            `INSERT INTO chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3)`,
            [newId, userAId, userBId],
            client
         );
      }
      const rows = await query<ChatWithMembersRow>(
         `SELECT ${CHAT_COLUMNS}, ${MEMBER_IDS} FROM chats c WHERE c.direct_key = $1`,
         [key],
         client
      );
      return { chat: toChatWithMembers(rows[0]!), created: Boolean(newId) };
   });

export const createGroupChat = async (
   creatorId: string,
   name: string,
   memberIds: string[]
): Promise<ChatWithMembers> =>
   withTransaction(async (client) => {
      const rows = await query<{ id: string }>(
         `INSERT INTO chats (type, name, created_by) VALUES ('group', $1, $2) RETURNING id`,
         [name, creatorId],
         client
      );
      const chatId = rows[0]!.id;
      // creator first so they sort first by joined_at
      await query(
         `INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1, $2, 'admin')`,
         [chatId, creatorId],
         client
      );
      await insertMembers(chatId, memberIds, client);
      return (await findChatWithMembers(chatId, client))!;
   });

export const findChatWithMembers = async (
   chatId: string,
   db?: Queryable
): Promise<ChatWithMembers | null> => {
   const rows = await query<ChatWithMembersRow>(
      `SELECT ${CHAT_COLUMNS}, ${MEMBER_IDS} FROM chats c WHERE c.id = $1`,
      [chatId],
      db
   );
   return rows[0] ? toChatWithMembers(rows[0]) : null;
};

export const findChat = async (chatId: string): Promise<Chat | null> => {
   const rows = await query<ChatRow>(`SELECT ${CHAT_COLUMNS} FROM chats c WHERE c.id = $1`, [chatId]);
   return rows[0] ? toChat(rows[0]) : null;
};

export const findMemberRole = async (chatId: string, userId: string): Promise<MemberRole | null> => {
   const rows = await query<{ role: MemberRole }>(
      `SELECT role FROM chat_members WHERE chat_id = $1 AND user_id = $2`,
      [chatId, userId]
   );
   return rows[0]?.role ?? null;
};

// Most recently active chats first; chats without messages sort by creation.
export const listUserChats = async (
   userId: string,
   { limit, offset }: { limit: number; offset: number }
): Promise<ChatWithMembers[]> => {
   const rows = await query<ChatWithMembersRow>(
      `SELECT ${CHAT_COLUMNS}, ${MEMBER_IDS}
       FROM chat_members me
       JOIN chats c ON c.id = me.chat_id
       WHERE me.user_id = $1
       ORDER BY COALESCE(c.last_message_at, c.created_at) DESC, c.id
       LIMIT $2 OFFSET $3`,
      [userId, limit, offset]
   );
   return rows.map(toChatWithMembers);
};

const insertMembers = async (chatId: string, userIds: string[], db: Queryable): Promise<void> => {
   if (userIds.length === 0) return;
   // clock_timestamp() so members added in one call keep their list order
   await query(
      `INSERT INTO chat_members (chat_id, user_id, joined_at)
       SELECT $1, u.id, clock_timestamp() FROM unnest($2::uuid[]) WITH ORDINALITY AS u(id, n)
       ORDER BY u.n
       ON CONFLICT (chat_id, user_id) DO NOTHING`,
      [chatId, userIds],
      db
   );
};

// Row lock on the chat serializes membership changes of one group.
const lockChat = async (client: pg.PoolClient, chatId: string): Promise<void> => {
   await query(`SELECT 1 FROM chats WHERE id = $1 FOR UPDATE`, [chatId], client);
};

export const countMembers = async (chatId: string, db?: Queryable): Promise<number> => {
   const rows = await query<{ count: string }>(
      `SELECT count(*) FROM chat_members WHERE chat_id = $1`,
      [chatId],
      db
   );
   return Number(rows[0]?.count ?? 0);
};

export const addMembers = async (
   chatId: string,
   userIds: string[],
   maxMembers: number
): Promise<ChatWithMembers | "too_many"> =>
   withTransaction(async (client) => {
      await lockChat(client, chatId);
      const existing = await findChatWithMembers(chatId, client);
      const newIds = userIds.filter((id) => !existing!.memberIds.includes(id));
      if (existing!.memberIds.length + newIds.length > maxMembers) return "too_many";
      await insertMembers(chatId, newIds, client);
      return (await findChatWithMembers(chatId, client))!;
   });

/**
 * Removes members from a group. A group never stays without an admin (the
 * longest-standing member is promoted), and a group nobody is left in is
 * deleted; `deleted` tells the caller to drop its Firestore data too.
 */
export const removeMembers = async (
   chatId: string,
   userIds: string[]
): Promise<{ chat: ChatWithMembers | null; deleted: boolean }> =>
   withTransaction(async (client) => {
      await lockChat(client, chatId);
      await query(
         `DELETE FROM chat_members WHERE chat_id = $1 AND user_id = ANY($2::uuid[])`,
         [chatId, userIds],
         client
      );
      if ((await countMembers(chatId, client)) === 0) {
         await query(`DELETE FROM chats WHERE id = $1`, [chatId], client);
         return { chat: null, deleted: true };
      }
      await query(
         `UPDATE chat_members SET role = 'admin'
          WHERE chat_id = $1
            AND NOT EXISTS (SELECT 1 FROM chat_members WHERE chat_id = $1 AND role = 'admin')
            AND user_id = (
               SELECT user_id FROM chat_members WHERE chat_id = $1
               ORDER BY joined_at, user_id LIMIT 1
            )`,
         [chatId],
         client
      );
      return { chat: await findChatWithMembers(chatId, client), deleted: false };
   });

// Returns false when the change would leave the group without an admin.
export const setMemberRole = async (chatId: string, userId: string, role: MemberRole): Promise<boolean> =>
   withTransaction(async (client) => {
      await lockChat(client, chatId);
      const rows = await query(
         `UPDATE chat_members SET role = $3
          WHERE chat_id = $1 AND user_id = $2
            AND ($3 = 'admin' OR EXISTS (
               SELECT 1 FROM chat_members
               WHERE chat_id = $1 AND role = 'admin' AND user_id <> $2
            ))
          RETURNING 1`,
         [chatId, userId, role],
         client
      );
      return rows.length > 0;
   });

export const renameGroup = async (chatId: string, name: string): Promise<void> => {
   await query(`UPDATE chats SET name = $2 WHERE id = $1 AND type = 'group'`, [chatId, name]);
};

// Only moves forward, so a late write for an older message cannot reorder the list.
export const touchLastMessage = async (chatId: string, at: Date): Promise<void> => {
   await query(
      `UPDATE chats SET last_message_at = $2
       WHERE id = $1 AND (last_message_at IS NULL OR last_message_at < $2)`,
      [chatId, at]
   );
};
