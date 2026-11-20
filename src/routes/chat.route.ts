import { Router } from "express";
import {
   addGroupMembers,
   changeMemberRole,
   createGroup,
   createOrGetChat,
   deleteOwnMessage,
   editOwnMessage,
   getLastSeen,
   getMessages,
   markRead,
   removeGroupMembers,
   renameGroupChat,
   sendMessage,
   setLastSeen,
} from "../controllers/chat.controller.js";

const router = Router();

router.route("/create").post(createOrGetChat);
router.route("/:chatId/message/send").post(sendMessage);
router.route("/:chatId/messages").get(getMessages);
router.route("/:chatId/message/:messageId/read").post(markRead);
router.route("/:chatId/lastseen").post(setLastSeen).get(getLastSeen);

// bonus: message edit / delete
router.route("/:chatId/message/:messageId/edit").post(editOwnMessage);
router.route("/:chatId/message/:messageId/delete").post(deleteOwnMessage);

// bonus: group chats
router.route("/group/create").post(createGroup);
router.route("/:chatId/members/add").post(addGroupMembers);
router.route("/:chatId/members/remove").post(removeGroupMembers);
router.route("/:chatId/members/role").post(changeMemberRole);
router.route("/:chatId/rename").post(renameGroupChat);

export default router;
