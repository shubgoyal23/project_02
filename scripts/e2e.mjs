// End-to-end test: run against a live server (npm run dev) with Postgres + Firestore emulator.
//   BASE_URL=http://localhost:4000 npm run test:e2e
const B = process.env.BASE_URL ?? "http://localhost:4000";
let fails = 0;
const call = async (method, path, body) => {
  const r = await fetch(B + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const check = (name, cond, extra) => { if (!cond) { fails++; console.log("FAIL", name, JSON.stringify(extra)); } else console.log("ok  ", name); };
const s = Date.now().toString(36);
const mk = async (n) => (await call("POST", "/user/create", { username: `${n}_${s}` })).json.data.id;
const [a, b, c, d] = await Promise.all(["alice", "bob", "carol", "dave"].map(mk));

let found = false;
for (let offset = 0; !found; offset += 100) {
  const directory = await call("GET", `/user?offset=${offset}`);
  found = directory.json.data.some(u => u.id === a);
  if (directory.json.data.length < 100) break;
}
check("directory lists users", found);

// 1 create/get + race
const [r1, r2] = await Promise.all([call("POST", "/chat/create", { userAId: a, userBId: b }), call("POST", "/chat/create", { userAId: b, userBId: a })]);
check("concurrent create same chat", r1.json.data.chatId === r2.json.data.chatId && [r1.status, r2.status].sort().join() === "200,201", [r1, r2]);
const chat = r1.json.data.chatId;
check("self chat rejected", (await call("POST", "/chat/create", { userAId: a, userBId: a })).status === 400);
check("unknown user 404", (await call("POST", "/chat/create", { userAId: a, userBId: "00000000-0000-4000-8000-000000000000" })).status === 404);
check("bad uuid 400", (await call("POST", "/chat/create", { userAId: "x", userBId: b })).status === 400);

// 2 send
const ids = [];
for (let i = 0; i < 5; i++) {
  const r = await call("POST", `/chat/${chat}/message/send`, { senderId: i % 2 ? b : a, text: `m${i}` });
  ids.push(r.json.data.id);
  if (i === 0) check("send 201 + createdAt", r.status === 201 && r.json.data.createdAt, r);
}
check("non-member send 403", (await call("POST", `/chat/${chat}/message/send`, { senderId: c, text: "x" })).status === 403);
check("empty text 400", (await call("POST", `/chat/${chat}/message/send`, { senderId: a, text: "  " })).status === 400);
check("object text 400", (await call("POST", `/chat/${chat}/message/send`, { senderId: a, text: { $ne: 1 } })).status === 400);

// 3 get
let g = await call("GET", `/chat/${chat}/messages?limit=50`);
check("get ordered", g.json.data.messages.map((m) => m.text).join() === "m0,m1,m2,m3,m4" && g.json.data.nextCursor === null, g.json);
g = await call("GET", `/chat/${chat}/messages?limit=5`);
check("exact final page has no cursor", g.json.data.nextCursor === null, g.json);
g = await call("GET", `/chat/${chat}/messages?limit=2`);
check("page 1 newest", g.json.data.messages.map((m) => m.text).join() === "m3,m4", g.json);
g = await call("GET", `/chat/${chat}/messages?limit=2&before=${g.json.data.nextCursor}`);
check("page 2", g.json.data.messages.map((m) => m.text).join() === "m1,m2", g.json);
check("limit 0 400", (await call("GET", `/chat/${chat}/messages?limit=0`)).status === 400);
check("limit 101 400", (await call("GET", `/chat/${chat}/messages?limit=101`)).status === 400);

// 4 read
let rd = await call("POST", `/chat/${chat}/message/${ids[0]}/read`, { userId: b });
const t1 = rd.json.data.readBy[b];
check("read receipt", rd.status === 200 && t1, rd);
rd = await call("POST", `/chat/${chat}/message/${ids[0]}/read`, { userId: b });
check("read idempotent", rd.json.data.readBy[b] === t1, rd);
rd = await call("POST", `/chat/${chat}/message/${ids[0]}/read`, { userId: a });
check("sender no receipt", !(a in rd.json.data.readBy), rd);
check("read missing msg 404", (await call("POST", `/chat/${chat}/message/nope123/read`, { userId: b })).status === 404);

// 5 lastseen
let ls = await call("POST", `/chat/${chat}/lastseen`, { userId: b, messageId: ids[3] });
check("lastseen set", ls.json.data.messageId === ids[3] && ls.json.data.updated === true, ls);
ls = await call("POST", `/chat/${chat}/lastseen`, { userId: b, messageId: ids[1] });
check("lastseen no backwards", ls.json.data.messageId === ids[3] && ls.json.data.updated === false, ls);
ls = await call("POST", `/chat/${chat}/lastseen`, { userId: b, messageId: ids[4] });
check("lastseen forward", ls.json.data.messageId === ids[4], ls);
ls = await call("GET", `/chat/${chat}/lastseen`);
check("lastseen list", ls.json.data.length === 1 && ls.json.data[0].userId === b, ls);

// edit/delete
check("edit others 403", (await call("POST", `/chat/${chat}/message/${ids[1]}/edit`, { senderId: a, text: "x" })).status === 403);
let e = await call("POST", `/chat/${chat}/message/${ids[0]}/edit`, { senderId: a, text: "edited" });
check("edit", e.json.data.text === "edited" && e.json.data.editedAt, e);
e = await call("POST", `/chat/${chat}/message/${ids[0]}/delete`, { senderId: a });
check("delete", e.json.data.deleted && e.json.data.text === "", e);
check("edit deleted 410", (await call("POST", `/chat/${chat}/message/${ids[0]}/edit`, { senderId: a, text: "x" })).status === 410);

// groups
const gr = await call("POST", "/chat/group/create", { creatorId: a, name: "team", memberIds: [b, c] });
const grp = gr.json.data.chatId;
check("group create", gr.status === 201 && gr.json.data.chat.memberIds.join() === [a, b, c].join(), gr);
check("member cannot add", (await call("POST", `/chat/${grp}/members/add`, { userId: b, memberIds: [d] })).status === 403);
check("admin add", (await call("POST", `/chat/${grp}/members/add`, { userId: a, memberIds: [d] })).json.data.memberIds.length === 4);
check("member cannot remove other", (await call("POST", `/chat/${grp}/members/remove`, { userId: b, memberIds: [c] })).status === 403);
check("group ops on direct 400", (await call("POST", `/chat/${chat}/rename`, { userId: a, name: "x" })).status === 400);
check("rename", (await call("POST", `/chat/${grp}/rename`, { userId: a, name: "team2" })).json.data.name === "team2");
check("demote sole admin 400", (await call("POST", `/chat/${grp}/members/role`, { userId: a, memberId: a, role: "member" })).status === 400);
await call("POST", `/chat/${grp}/message/send`, { senderId: c, text: "hello group" });
const lv = await call("POST", `/chat/${grp}/members/remove`, { userId: a, memberIds: [a] });
check("admin leaves -> b promoted", lv.status === 200 && !lv.json.data.memberIds.includes(a), lv);
check("b can now rename", (await call("POST", `/chat/${grp}/rename`, { userId: b, name: "t3" })).status === 200);

// 6 list chats
const lc = await call("GET", `/user/${b}/chats`);
check("list chats", lc.json.data.length === 2 && lc.json.data[0].id === grp && lc.json.data[1].memberIds.length === 2, lc.json);
check("list chats a", (await call("GET", `/user/${a}/chats`)).json.data.length === 1);
check("unknown user chats 404", (await call("GET", `/user/00000000-0000-4000-8000-000000000000/chats`)).status === 404);

// delete group when empty
const rm = await call("POST", `/chat/${grp}/members/remove`, { userId: b, memberIds: [b, c, d] });
check("group deleted", rm.json.message.startsWith("Group deleted"), rm);
check("group messages gone", (await call("GET", `/chat/${grp}/messages`)).status === 404);
check("bad json 400", (await fetch(B + "/chat/create", { method: "POST", headers: { "content-type": "application/json" }, body: "{" })).status === 400);
check("dup username 409", (await call("POST", "/user/create", { username: `alice_${s}` })).status === 409);
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
