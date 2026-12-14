import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { bodyOf, intInRange, str, uuid } from "../utils/validate.js";
import { createUser, findUserById, listUsers } from "../models/user.model.js";
import { listUserChats } from "../models/chat.model.js";

const USERNAME_RE = /^[a-zA-Z0-9_.]{3,32}$/;

// POST /user/create — the task has no user API; this makes the others testable.
const registerUser = asyncHandler(async (req, res) => {
   const username = str(bodyOf(req).username, "username", { max: 32 });
   const displayName = str(bodyOf(req).displayName, "displayName", { max: 64, required: false });
   if (!USERNAME_RE.test(username)) {
      throw new ApiError(400, 'username must be 3 to 32 letters, digits, "." or "_"');
   }
   const user = await createUser(username, displayName || username);
   return res.status(201).json(new ApiResponse(201, user, "User created"));
});

// GET /user/:userId
const getUser = asyncHandler<{ userId: string }>(async (req, res) => {
   const user = await findUserById(uuid(req.params.userId, "userId"));
   if (!user) throw new ApiError(404, "User not found");
   return res.status(200).json(new ApiResponse(200, user, "User fetched"));
});

// GET /user/:userId/chats?limit=50&offset=0
const getUserChats = asyncHandler<{ userId: string }>(async (req, res) => {
   const userId = uuid(req.params.userId, "userId");
   const limit = intInRange(req.query.limit, "limit", { min: 1, max: 100, fallback: 50 });
   const offset = intInRange(req.query.offset, "offset", { min: 0, max: 100_000, fallback: 0 });
   if (!(await findUserById(userId))) throw new ApiError(404, "User not found");

   const chats = await listUserChats(userId, { limit, offset });
   return res.status(200).json(new ApiResponse(200, chats, "Chats fetched"));
});

export { registerUser, getUser, getUserChats };

export const getUsers = asyncHandler(async (req, res) => {
   const offset = intInRange(req.query.offset, "offset", { min: 0, max: 100_000, fallback: 0 });
   return res.json(new ApiResponse(200, await listUsers(offset), "Users fetched"));
});
