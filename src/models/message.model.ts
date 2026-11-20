import {
   FieldPath,
   FieldValue,
   Timestamp,
   type CollectionReference,
   type DocumentSnapshot,
} from "firebase-admin/firestore";
import { firestore } from "../db/firebase.js";
import { ApiError } from "../utils/ApiError.js";
import type { LastSeen, Message } from "../types/index.js";

/*
 * Firestore layout
 *
 *   chats/{chatId}/messages/{messageId}
 *      senderId, text, createdAt (server time), editedAt, deletedAt,
 *      readBy: { [userId]: Timestamp }      <- read receipts
 *
 *   chats/{chatId}/lastSeen/{userId}
 *      messageId, messageCreatedAt, updatedAt
 *
 * Messages are ordered by (createdAt, document id). createdAt is the commit
 * time Firestore assigns, so it does not depend on any app server's clock;
 * the id breaks ties between messages committed in the same microsecond.
 */

interface MessageDoc {
   senderId: string;
   text: string;
   createdAt: Timestamp;
   editedAt: Timestamp | null;
   deletedAt: Timestamp | null;
   readBy: Record<string, Timestamp>;
}

interface LastSeenDoc {
   userId: string;
   messageId: string;
   messageCreatedAt: Timestamp;
   updatedAt: Timestamp;
}

const chatDoc = (chatId: string) => firestore().collection("chats").doc(chatId);
const messagesCol = (chatId: string) =>
   chatDoc(chatId).collection("messages") as CollectionReference<MessageDoc>;
const lastSeenCol = (chatId: string) =>
   chatDoc(chatId).collection("lastSeen") as CollectionReference<LastSeenDoc>;

const iso = (t: Timestamp): string => t.toDate().toISOString();

// Firestore keeps microseconds; compare the full value, not just milliseconds.
const compareTimestamps = (a: Timestamp, b: Timestamp): number =>
   a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;

const toMessage = (chatId: string, snap: DocumentSnapshot<MessageDoc>): Message => {
   const d = snap.data()!;
   return {
      id: snap.id,
      chatId,
      senderId: d.senderId,
      text: d.deletedAt ? "" : d.text,
      createdAt: iso(d.createdAt),
      editedAt: d.editedAt ? iso(d.editedAt) : null,
      deleted: Boolean(d.deletedAt),
      readBy: Object.fromEntries(Object.entries(d.readBy ?? {}).map(([u, t]) => [u, iso(t)])),
   };
};

const toLastSeen = (chatId: string, snap: DocumentSnapshot<LastSeenDoc>): LastSeen => {
   const d = snap.data()!;
   return {
      chatId,
      userId: snap.id,
      messageId: d.messageId,
      messageCreatedAt: iso(d.messageCreatedAt),
      updatedAt: iso(d.updatedAt),
   };
};

const messageNotFound = () => new ApiError(404, "Message not found");

export const createMessage = async (chatId: string, senderId: string, text: string): Promise<Message> => {
   const ref = messagesCol(chatId).doc();
   await ref.set({
      senderId,
      text,
      createdAt: FieldValue.serverTimestamp() as Timestamp,
      editedAt: null,
      deletedAt: null,
      readBy: {},
   });
   // read back to return the timestamp Firestore assigned
   return toMessage(chatId, await ref.get());
};

export const listMessages = async (
   chatId: string,
   { limit, before }: { limit: number; before?: string }
): Promise<{ messages: Message[]; nextCursor: string | null }> => {
   const col = messagesCol(chatId);
   let q = col.orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc").limit(limit);
   if (before) {
      const cursor = await col.doc(before).get();
      if (!cursor.exists) throw new ApiError(404, "Cursor message not found");
      q = q.startAfter(cursor);
   }
   const snap = await q.get();
   // fetched newest-first to get the latest page; returned oldest-first
   const messages = snap.docs.map((d) => toMessage(chatId, d)).reverse();
   const oldest = snap.docs[snap.docs.length - 1];
   return { messages, nextCursor: snap.size === limit && oldest ? oldest.id : null };
};

/**
 * Records that `userId` read the message. The first read time is kept, so
 * repeated calls are idempotent; senders do not get a receipt for their own message.
 */
export const markMessageRead = async (chatId: string, messageId: string, userId: string): Promise<Message> => {
   const ref = messagesCol(chatId).doc(messageId);
   await firestore().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.data();
      if (!d) throw messageNotFound();
      if (d.senderId === userId || d.readBy?.[userId]) return;
      // FieldPath, because user ids contain "-" which a dotted string path would reject
      tx.update(ref, new FieldPath("readBy", userId), FieldValue.serverTimestamp());
   });
   return toMessage(chatId, await ref.get());
};

/**
 * Moves the user's last seen pointer to `messageId`. It never moves backwards:
 * a delayed request for an older message leaves a newer pointer in place.
 */
export const updateLastSeen = async (
   chatId: string,
   userId: string,
   messageId: string
): Promise<{ lastSeen: LastSeen; updated: boolean }> => {
   const msgRef = messagesCol(chatId).doc(messageId);
   const seenRef = lastSeenCol(chatId).doc(userId);
   const updated = await firestore().runTransaction(async (tx) => {
      const [msgSnap, seenSnap] = await Promise.all([tx.get(msgRef), tx.get(seenRef)]);
      const msg = msgSnap.data();
      if (!msg) throw messageNotFound();
      const current = seenSnap.data();
      if (current) {
         const order =
            compareTimestamps(msg.createdAt, current.messageCreatedAt) ||
            (messageId === current.messageId ? 0 : messageId > current.messageId ? 1 : -1);
         if (order <= 0) return false;
      }
      tx.set(seenRef, {
         userId,
         messageId,
         messageCreatedAt: msg.createdAt,
         updatedAt: FieldValue.serverTimestamp() as Timestamp,
      });
      return true;
   });
   return { lastSeen: toLastSeen(chatId, await seenRef.get()), updated };
};

export const listLastSeen = async (chatId: string): Promise<LastSeen[]> => {
   const snap = await lastSeenCol(chatId).get();
   return snap.docs.map((d) => toLastSeen(chatId, d));
};

const changeOwnMessage = async (
   chatId: string,
   messageId: string,
   senderId: string,
   change: Partial<MessageDoc>
): Promise<Message> => {
   const ref = messagesCol(chatId).doc(messageId);
   await firestore().runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data();
      if (!d) throw messageNotFound();
      if (d.senderId !== senderId) throw new ApiError(403, "You can only change your own messages");
      if (d.deletedAt) throw new ApiError(410, "Message was deleted");
      tx.update(ref, change);
   });
   return toMessage(chatId, await ref.get());
};

export const editMessage = (chatId: string, messageId: string, senderId: string, text: string) =>
   changeOwnMessage(chatId, messageId, senderId, {
      text,
      editedAt: FieldValue.serverTimestamp() as Timestamp,
   });

// Soft delete: the message keeps its place in the history but loses its text.
export const deleteMessage = (chatId: string, messageId: string, senderId: string) =>
   changeOwnMessage(chatId, messageId, senderId, {
      text: "",
      deletedAt: FieldValue.serverTimestamp() as Timestamp,
   });

// Removes all messages and receipts of a chat (used when a group is deleted).
export const deleteChatData = async (chatId: string): Promise<void> => {
   await firestore().recursiveDelete(chatDoc(chatId));
};
