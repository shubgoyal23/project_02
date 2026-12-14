import { Router } from "express";
import { getUsers, getUser, getUserChats, registerUser } from "../controllers/user.controller.js";

const router = Router();

router.get("/", getUsers);
router.route("/create").post(registerUser);
router.route("/:userId").get(getUser);
router.route("/:userId/chats").get(getUserChats);

export default router;
