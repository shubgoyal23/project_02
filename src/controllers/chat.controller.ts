import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { bodyOf, intInRange, messageId, str, uuid, uuidList } from "../utils/validate.js";
import { missingUserIds } from "../models/user.model.js";
import {
   addMembers,
   createGroupChat,
   findChat,
   findChatWithMembers,
   findMemberRole,
   getOrCreateDirectChat,
   removeMembers,
   renameGroup,
   setMemberRole,
   touchLastMessage,
} from "../models/chat.model.js";
import {
   createMessage,
   deleteChatData,
   deleteMessage,
   editMessage,
   listLastSeen,
   listMessages,
   markMessageRead,
   updateLastSeen,
} from "../models/message.model.js";
import type { Chat, MemberRole } from "../types/index.js";

type ChatParams = { chatId: string };
type MessageParams = { chatId: string; messageId: string };

const MAX_GROUP_MEMBERS = 256;
const MAX_MESSAGE_LENGTH = 4000;

const assertUsersExist = async (ids: string[]): Promise<void> => {
   const missing = await missingUserIds(ids);
   if (missing.length) throw new ApiError(404, "User not found", missing);
};

// Loads the chat and makes sure `userId` belongs to it.
const loadChatForMember = async (
   chatIdParam: string,
   userId: string,
   { admin = false, group = false } = {}
): Promise<{ chat: Chat; role: MemberRole }> => {
   const chat = await findChat(uuid(chatIdParam, "chatId"));
   if (!chat) throw new ApiError(404, "Chat not found");
   const role = await findMemberRole(chat.id, userId);
   if (!role) throw new ApiError(403, "User is not a member of this chat");
   if (group && chat.type !== "group") throw new ApiError(400, "This is not a group chat");
   if (admin && role !== "admin") throw new ApiError(403, "Only group admins can do this");
   return { chat, role };
};

// POST /chat/create
const createOrGetChat = asyncHandler(async (req, res) => {
   const userAId = uuid(bodyOf(req).userAId, "userAId");
   const userBId = uuid(bodyOf(req).userBId, "userBId");
   if (userAId === userBId) throw new ApiError(400, "A chat needs two different users");
   await assertUsersExist([userAId, userBId]);

   const { chat, created } = await getOrCreateDirectChat(userAId, userBId);
   const status = created ? 201 : 200;
   return res
      .status(status)
      .json(new ApiResponse(status, { chatId: chat.id, chat }, created ? "Chat created" : "Chat already exists"));
});

// POST /chat/:chatId/message/send
const sendMessage = asyncHandler<ChatParams>(async (req, res) => {
   const senderId = uuid(bodyOf(req).senderId, "senderId");
   const text = str(bodyOf(req).text, "text", { max: MAX_MESSAGE_LENGTH });
   const { chat } = await loadChatForMember(req.params.chatId, senderId);

   const message = await createMessage(chat.id, senderId, text);
   // Only used to sort the chat list; the message is already stored, so a
   // failure here must not make the client retry and send it twice.
   await touchLastMessage(chat.id, new Date(message.createdAt)).catch((err: unknown) =>
      console.error("failed to update last_message_at", chat.id, err)
   );
   return res.status(201).json(new ApiResponse(201, message, "Message sent"));
});

// GET /chat/:chatId/messages?limit=50&before=<messageId>
const getMessages = asyncHandler<ChatParams>(async (req, res) => {
   const chatId = uuid(req.params.chatId, "chatId");
   const limit = intInRange(req.query.limit, "limit", { min: 1, max: 100, fallback: 50 });
   const before = req.query.before === undefined ? undefined : messageId(req.query.before);
   if (!(await findChat(chatId))) throw new ApiError(404, "Chat not found");

   const page = await listMessages(chatId, before ? { limit, before } : { limit });
   return res.status(200).json(new ApiResponse(200, page, "Messages fetched"));
});

// POST /chat/:chatId/message/:messageId/read
const markRead = asyncHandler<MessageParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const msgId = messageId(req.params.messageId);
   const { chat } = await loadChatForMember(req.params.chatId, userId);

   const message = await markMessageRead(chat.id, msgId, userId);
   return res.status(200).json(new ApiResponse(200, message, "Message marked as read"));
});

// POST /chat/:chatId/lastseen
const setLastSeen = asyncHandler<ChatParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const msgId = messageId(bodyOf(req).messageId);
   const { chat } = await loadChatForMember(req.params.chatId, userId);

   const { lastSeen, updated } = await updateLastSeen(chat.id, userId, msgId);
   return res
      .status(200)
      .json(
         new ApiResponse(
            200,
            { ...lastSeen, updated },
            updated ? "Last seen updated" : "A newer message is already marked as last seen"
         )
      );
});

// GET /chat/:chatId/lastseen
const getLastSeen = asyncHandler<ChatParams>(async (req, res) => {
   const chatId = uuid(req.params.chatId, "chatId");
   if (!(await findChat(chatId))) throw new ApiError(404, "Chat not found");
   return res.status(200).json(new ApiResponse(200, await listLastSeen(chatId), "Last seen fetched"));
});

// POST /chat/:chatId/message/:messageId/edit
const editOwnMessage = asyncHandler<MessageParams>(async (req, res) => {
   const senderId = uuid(bodyOf(req).senderId, "senderId");
   const text = str(bodyOf(req).text, "text", { max: MAX_MESSAGE_LENGTH });
   const msgId = messageId(req.params.messageId);
   const { chat } = await loadChatForMember(req.params.chatId, senderId);

   const message = await editMessage(chat.id, msgId, senderId, text);
   return res.status(200).json(new ApiResponse(200, message, "Message edited"));
});

// POST /chat/:chatId/message/:messageId/delete
const deleteOwnMessage = asyncHandler<MessageParams>(async (req, res) => {
   const senderId = uuid(bodyOf(req).senderId, "senderId");
   const msgId = messageId(req.params.messageId);
   const { chat } = await loadChatForMember(req.params.chatId, senderId);

   const message = await deleteMessage(chat.id, msgId, senderId);
   return res.status(200).json(new ApiResponse(200, message, "Message deleted"));
});

// POST /chat/group/create
const createGroup = asyncHandler(async (req, res) => {
   const creatorId = uuid(bodyOf(req).creatorId, "creatorId");
   const name = str(bodyOf(req).name, "name", { max: 64 });
   const memberIds = uuidList(bodyOf(req).memberIds ?? []).filter((id) => id !== creatorId);
   if (memberIds.length < 1) throw new ApiError(400, "Add at least one member");
   if (memberIds.length + 1 > MAX_GROUP_MEMBERS) {
      throw new ApiError(400, `A group can have at most ${MAX_GROUP_MEMBERS} members`);
   }
   await assertUsersExist([creatorId, ...memberIds]);

   const chat = await createGroupChat(creatorId, name, memberIds);
   return res.status(201).json(new ApiResponse(201, { chatId: chat.id, chat }, "Group created"));
});

// POST /chat/:chatId/members/add
const addGroupMembers = asyncHandler<ChatParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const memberIds = uuidList(bodyOf(req).memberIds);
   if (memberIds.length < 1) throw new ApiError(400, "Select at least one member");
   const { chat } = await loadChatForMember(req.params.chatId, userId, { group: true, admin: true });
   await assertUsersExist(memberIds);

   const result = await addMembers(chat.id, memberIds, MAX_GROUP_MEMBERS);
   if (result === "too_many") {
      throw new ApiError(400, `A group can have at most ${MAX_GROUP_MEMBERS} members`);
   }
   return res.status(200).json(new ApiResponse(200, result, "Members added"));
});

// POST /chat/:chatId/members/remove — admins remove anyone, members only themselves
const removeGroupMembers = asyncHandler<ChatParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const memberIds = uuidList(bodyOf(req).memberIds);
   if (memberIds.length < 1) throw new ApiError(400, "Select at least one member");
   const { chat, role } = await loadChatForMember(req.params.chatId, userId, { group: true });
   if (role !== "admin" && memberIds.some((id) => id !== userId)) {
      throw new ApiError(403, "Only group admins can remove other members");
   }

   const { chat: updated, deleted } = await removeMembers(chat.id, memberIds);
   if (deleted) {
      await deleteChatData(chat.id).catch((err: unknown) =>
         console.error("failed to delete firestore data of chat", chat.id, err)
      );
   }
   return res
      .status(200)
      .json(new ApiResponse(200, updated, deleted ? "Group deleted, no members left" : "Members removed"));
});

// POST /chat/:chatId/members/role
const changeMemberRole = asyncHandler<ChatParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const memberId = uuid(bodyOf(req).memberId, "memberId");
   const role = bodyOf(req).role;
   if (role !== "admin" && role !== "member") throw new ApiError(400, 'role must be "admin" or "member"');
   const { chat } = await loadChatForMember(req.params.chatId, userId, { group: true, admin: true });
   if (!(await findMemberRole(chat.id, memberId))) {
      throw new ApiError(404, "User is not a member of this group");
   }

   if (!(await setMemberRole(chat.id, memberId, role))) {
      throw new ApiError(400, "A group needs at least one admin");
   }
   return res.status(200).json(new ApiResponse(200, { chatId: chat.id, userId: memberId, role }, "Role updated"));
});

// POST /chat/:chatId/rename
const renameGroupChat = asyncHandler<ChatParams>(async (req, res) => {
   const userId = uuid(bodyOf(req).userId, "userId");
   const name = str(bodyOf(req).name, "name", { max: 64 });
   const { chat } = await loadChatForMember(req.params.chatId, userId, { group: true, admin: true });

   await renameGroup(chat.id, name);
   return res.status(200).json(new ApiResponse(200, await findChatWithMembers(chat.id), "Group renamed"));
});

export {
   createOrGetChat,
   sendMessage,
   getMessages,
   markRead,
   setLastSeen,
   getLastSeen,
   editOwnMessage,
   deleteOwnMessage,
   createGroup,
   addGroupMembers,
   removeGroupMembers,
   changeMemberRole,
   renameGroupChat,
};
