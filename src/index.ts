import "dotenv/config";
import { app } from "./app.js";
import { connectPostgres, pool } from "./db/postgres.js";
import { connectFirestore } from "./db/firebase.js";

const required = ["DATABASE_URL", "CORS_ORIGIN"];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) {
   console.error(`Missing required environment variables: ${missing.join(", ")}`);
   process.exit(1);
}

await connectPostgres();
connectFirestore();

const port = Number(process.env.PORT || 4000);
const server = app.listen(port, () => {
   console.log(`server Started at http://localhost:${port}`);
});

// docker stop sends SIGTERM: finish in-flight requests, then close the pool.
const shutdown = (signal: string) => {
   console.log(`${signal} received, shutting down`);
   server.close(() => {
      pool.end().finally(() => process.exit(0));
   });
   setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
