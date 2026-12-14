// Local Compose databases only. Run on an empty database after starting the API.
import pg from "pg";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
const db = getFirestore(initializeApp({ projectId: "chat-backend-local" }));
const sql = new pg.Client("postgres://chat:chat@127.0.0.1:5432/chat");
await sql.connect();
try {
   await sql.query("BEGIN");
   if ((await sql.query("SELECT 1 FROM users LIMIT 1")).rowCount)
      throw Error("Demo requires an empty local database");
   const people = [];
   for (const name of [
      "Alex Morgan",
      "Maya Chen",
      "Noah Williams",
      "Sofia Patel",
      "Arjun Singh",
      "Zoe Brooks",
      "Marcus Reed",
      "Ethan Park",
   ]) {
      const { rows } = await sql.query(
         "INSERT INTO users(username,display_name,created_at) VALUES ($1,$2,clock_timestamp()) RETURNING id",
         [name.toLowerCase().replace(" ", "."), name],
      );
      people.push(rows[0].id);
   }
   const batch = db.batch();
   async function chat(minutes, members, messages, name = null, unread = false) {
      const ids = [people[0], ...members.map((i) => people[i])];
      const last = Date.now() - minutes * 60000;
      const { rows } = await sql.query(
         "INSERT INTO chats(type,name,created_by,direct_key,created_at,last_message_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
         [
            name ? "group" : "direct",
            name,
            ids[0],
            name ? null : [...ids].sort().join(":"),
            new Date(last - 604800000),
            new Date(last),
         ],
      );
      const id = rows[0].id;
      for (const user of ids)
         await sql.query("INSERT INTO chat_members(chat_id,user_id,role) VALUES ($1,$2,$3)", [
            id,
            user,
            name && user === ids[0] ? "admin" : "member",
         ]);
      const root = db.collection("chats").doc(id);
      messages.forEach(([sender, text], index) => {
         const ref = root.collection("messages").doc();
         const at = last - (messages.length - index - 1) * 120000;
         const createdAt = Timestamp.fromMillis(at);
         const seen = Timestamp.fromMillis(at + 10000);
         const readBy = {};
         for (const user of ids) {
            if (unread && user === ids[0]) continue;
            if (user !== people[sender]) readBy[user] = seen;
            if (index === messages.length - 1)
               batch.set(root.collection("lastSeen").doc(user), {
                  userId: user,
                  messageId: ref.id,
                  messageCreatedAt: createdAt,
                  updatedAt: seen,
               });
         }
         batch.set(ref, {
            senderId: people[sender],
            text,
            createdAt,
            readBy,
            deletedAt: null,
            editedAt: null,
         });
      });
   }
   await chat(
      3,
      [1],
      [
         [1, "Hey Alex! 👋 How’s the new dashboard coming along?"],
         [0, "Just finished the chat view. I’m testing read receipts now."],
         [1, "Nice! Can we try it with the whole design team?"],
         [0, "Yep, I set up a group for us. You should see it in your inbox."],
         [1, "Found it! The illustrations look great ✨"],
         [0, "Thanks! Want to walk through it together at 3?"],
         [1, "Sounds good, see you then! 🙌"],
      ],
   );
   await chat(22, [1, 2, 3], [[3, "I added the new icons to Figma."]], "Design Team", true);
   await chat(53, [2], [[0, "Let’s go with the first option."]]);
   await chat(111, [3], [[3, "Coffee after lunch? ☕"]], null, true);
   await chat(196, [4, 5, 6, 7], [[4, "The staging build is ready 🚀"]], "Project Atlas");
   await chat(1450, [4], [[4, "Thanks for the quick review!"]]);
   await chat(1640, [5], [[0, "See you tomorrow!"]]);
   await chat(3200, [6], [[6, "Just sent over the notes."]]);
   await chat(4500, [7], [[7, "Let’s catch up next week."]]);
   await batch.commit();
   await sql.query("COMMIT");
} finally {
   await sql.end();
   await db.terminate();
}
