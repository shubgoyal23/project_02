import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { ApiError } from "./utils/ApiError.js";
import { pingPostgres } from "./db/postgres.js";
import chatRouter from "./routes/chat.route.js";
import userRouter from "./routes/user.route.js";

const app = express();

// Behind nginx: trust the first proxy so rate limiting sees the real client IP.
app.set("trust proxy", Number(process.env.TRUST_PROXY ?? 1));
app.disable("x-powered-by");

app.use(helmet());
app.use(
   cors({
      origin: (process.env.CORS_ORIGIN ?? "")
         .split(",")
         .map((o) => o.trim())
         .filter(Boolean),
   })
);
app.use(
   rateLimit({
      windowMs: 60 * 1000,
      limit: 300,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      skip: (req) => req.path === "/ping",
      message: { success: false, message: "Too many requests, slow down." },
   })
);
app.use(express.json({ limit: "16kb" }));

app.get("/ping", async (_req, res) => {
   // lets the container health check catch a lost database
   if (!(await pingPostgres())) {
      res.status(503).send("database unavailable");
      return;
   }
   res.send("pong");
});

// API tester page at "/" (public/ sits next to src/ and dist/)
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));

// Paths follow the task spec (/chat/..., /user/...).
app.use("/chat", chatRouter);
app.use("/user", userRouter);

app.use((_req, res) => {
   res.status(404).json({ success: false, message: "Not found" });
});

// Postgres error codes: https://www.postgresql.org/docs/current/errcodes-appendix.html
const PG_UNIQUE_VIOLATION = "23505";
const PG_FOREIGN_KEY_VIOLATION = "23503";
// Firestore (gRPC) status codes
const GRPC_NOT_FOUND = 5;

const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
   if (err instanceof ApiError) {
      res.status(err.statusCode).json({ success: false, message: err.message, errors: err.errors });
      return;
   }
   const e = (err ?? {}) as { type?: string; code?: string | number; constraint?: string };
   if (e.type === "entity.too.large") {
      res.status(413).json({ success: false, message: "Request is too large" });
      return;
   }
   if (e.type === "entity.parse.failed") {
      res.status(400).json({ success: false, message: "Invalid JSON body" });
      return;
   }
   if (e.code === PG_UNIQUE_VIOLATION) {
      const field = e.constraint?.replace(/^users_|_key$/g, "") ?? "value";
      res.status(409).json({ success: false, message: `This ${field} is already taken` });
      return;
   }
   if (e.code === PG_FOREIGN_KEY_VIOLATION) {
      // a referenced user or chat was deleted while the request ran
      res.status(404).json({ success: false, message: "Referenced user or chat no longer exists" });
      return;
   }
   if (e.code === GRPC_NOT_FOUND) {
      res.status(404).json({ success: false, message: "Not found" });
      return;
   }
   console.error(err);
   // never leak internal error details to clients
   res.status(500).json({ success: false, message: "Internal Server Error" });
};

app.use(errorHandler);

export { app };
