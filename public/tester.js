const VARS = ["userA", "userB", "userC", "chatId", "groupId", "messageId"];

const ROUTES = [
   { group: "Users", method: "GET", path: "/user?offset=0", desc: "List users (100 per page)" },
   { group: "Users", method: "POST", path: "/user/create", desc: "Create a user (fills userA, then userB, then userC)",
     body: { username: "alice", displayName: "Alice" }, capture: "user" },
   { group: "Users", method: "GET", path: "/user/{{userA}}", desc: "Get a user" },
   { group: "Users", method: "GET", path: "/user/{{userA}}/chats?limit=50&offset=0", desc: "List a user's chats with member ids" },

   { group: "Chat", method: "POST", path: "/chat/create", desc: "Create or get the 1:1 chat",
     body: { userAId: "{{userA}}", userBId: "{{userB}}" }, capture: "chatId" },
   { group: "Chat", method: "POST", path: "/chat/{{chatId}}/message/send", desc: "Send a message",
     body: { senderId: "{{userA}}", text: "hello" }, capture: "messageId" },
   { group: "Chat", method: "GET", path: "/chat/{{chatId}}/messages?limit=50", desc: "Messages, oldest first (add &before=<id> for older pages)" },
   { group: "Chat", method: "POST", path: "/chat/{{chatId}}/message/{{messageId}}/read", desc: "Mark a message read",
     body: { userId: "{{userB}}" } },
   { group: "Chat", method: "POST", path: "/chat/{{chatId}}/lastseen", desc: "Update the user's last seen message",
     body: { userId: "{{userB}}", messageId: "{{messageId}}" } },
   { group: "Chat", method: "GET", path: "/chat/{{chatId}}/lastseen", desc: "Last seen of every member" },

   { group: "Message edit / delete", method: "POST", path: "/chat/{{chatId}}/message/{{messageId}}/edit", desc: "Edit your own message",
     body: { senderId: "{{userA}}", text: "edited text" } },
   { group: "Message edit / delete", method: "POST", path: "/chat/{{chatId}}/message/{{messageId}}/delete", desc: "Soft delete your own message",
     body: { senderId: "{{userA}}" } },

   { group: "Groups", method: "POST", path: "/chat/group/create", desc: "Create a group (creator becomes admin)",
     body: { creatorId: "{{userA}}", name: "Team", memberIds: ["{{userB}}"] }, capture: "groupId" },
   { group: "Groups", method: "POST", path: "/chat/{{groupId}}/members/add", desc: "Add members (admin)",
     body: { userId: "{{userA}}", memberIds: ["{{userC}}"] } },
   { group: "Groups", method: "POST", path: "/chat/{{groupId}}/members/remove", desc: "Remove members (admin, or yourself)",
     body: { userId: "{{userA}}", memberIds: ["{{userC}}"] } },
   { group: "Groups", method: "POST", path: "/chat/{{groupId}}/members/role", desc: "Make a member admin or member (admin)",
     body: { userId: "{{userA}}", memberId: "{{userB}}", role: "admin" } },
   { group: "Groups", method: "POST", path: "/chat/{{groupId}}/rename", desc: "Rename the group (admin)",
     body: { userId: "{{userA}}", name: "Team renamed" } },
   { group: "Groups", method: "POST", path: "/chat/{{groupId}}/message/send", desc: "Send a message to the group",
     body: { senderId: "{{userA}}", text: "hello team" }, capture: "messageId" },

   { group: "Health", method: "GET", path: "/ping", desc: "Health check (pong when Postgres is reachable)" },
];

// Variables are a convenience only, so storage failures are ignored.
const store = {
   load() { try { return JSON.parse(localStorage.getItem("chat-tester-vars") || "{}"); } catch { return {}; } },
   save(v) { try { localStorage.setItem("chat-tester-vars", JSON.stringify(v)); } catch {} },
};
const vars = Object.assign(Object.fromEntries(VARS.map((k) => [k, ""])), store.load());

const el = (tag, props = {}, ...children) => {
   const n = Object.assign(document.createElement(tag), props);
   n.append(...children);
   return n;
};

const varInputs = {};
const renderVars = () => {
   const box = document.getElementById("vars");
   for (const k of VARS) {
      const input = el("input", { className: "mono", value: vars[k], placeholder: "(empty)" });
      input.addEventListener("input", () => { vars[k] = input.value.trim(); store.save(vars); });
      varInputs[k] = input;
      box.append(el("label", {}, k, input));
   }
   const clear = el("button", { className: "secondary", textContent: "Clear variables" });
   clear.addEventListener("click", () => setVars(Object.fromEntries(VARS.map((k) => [k, ""]))));
   box.append(el("label", {}, " ", clear));
};
const setVars = (changes) => {
   Object.assign(vars, changes);
   for (const k of Object.keys(changes)) varInputs[k].value = vars[k];
   store.save(vars);
};

const fill = (text) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));

// Names of {{variables}} used in `texts` that have no value yet.
const emptyVars = (...texts) => [
   ...new Set(texts.flatMap((t) => [...t.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))),
].filter((k) => k in vars && !vars[k]);

// Which route fills each variable, for the "empty variable" hint.
const FILLED_BY = {
   userA: "POST /user/create", userB: "POST /user/create (2nd time)", userC: "POST /user/create (3rd time)",
   chatId: "POST /chat/create", groupId: "POST /chat/group/create", messageId: "POST /chat/.../message/send",
};

const capture = (route, data) => {
   if (!data) return;
   if (route.capture === "user" && data.id) {
      const slot = ["userA", "userB", "userC"].find((k) => !vars[k]) || "userC";
      setVars({ [slot]: data.id });
   } else if ((route.capture === "chatId" || route.capture === "groupId") && data.chatId) {
      setVars({ [route.capture]: data.chatId });
   } else if (route.capture === "messageId" && data.id) {
      setVars({ messageId: data.id });
   }
};

const renderRoute = (route) => {
   const url = el("input", { className: "mono", value: route.path });
   const body = route.body
      ? el("textarea", { rows: Math.min(8, JSON.stringify(route.body, null, 2).split("\n").length), value: JSON.stringify(route.body, null, 2) })
      : null;
   const status = el("span", { className: "status" });
   const out = el("pre", { hidden: true });
   const send = el("button", { textContent: "Send" });

   send.addEventListener("click", async () => {
      const empty = emptyVars(url.value, body ? body.value : "");
      if (empty.length) {
         status.className = "status err";
         status.textContent = `Not sent: ${empty.map((k) => `{{${k}}}`).join(", ")} ${empty.length > 1 ? "are" : "is"} empty`;
         out.textContent = empty.map((k) => `${k}: run ${FILLED_BY[k]} or type a value in the variables bar`).join("\n");
         out.hidden = false;
         return;
      }
      const path = fill(url.value.trim());
      const opts = { method: route.method, headers: {} };
      if (body) {
         opts.headers["content-type"] = "application/json";
         opts.body = fill(body.value);
      }
      status.className = "status";
      status.textContent = "…";
      const started = performance.now();
      try {
         const res = await fetch(path, opts);
         const text = await res.text();
         let json = null;
         try { json = JSON.parse(text); } catch {}
         status.className = `status ${res.ok ? "ok" : "err"}`;
         status.textContent = `${res.status} ${res.statusText} · ${Math.round(performance.now() - started)} ms · ${route.method} ${path}`;
         out.textContent = json ? JSON.stringify(json, null, 2) : text;
         if (res.ok) capture(route, json?.data);
      } catch (err) {
         status.className = "status err";
         status.textContent = `Request failed: ${err.message}`;
         out.textContent = "";
      }
      out.hidden = false;
   });

   return el("details", { className: "route" },
      el("summary", {},
         el("span", { className: `method ${route.method}`, textContent: route.method }),
         el("span", { className: "path", textContent: route.path }),
         el("span", { className: "desc", textContent: route.desc })),
      el("div", { className: "body" },
         url,
         ...(body ? [body] : [el("span", { className: "hint", textContent: "No request body" })]),
         el("div", { className: "row" }, send),
         status,
         out));
};

renderVars();
const routesBox = document.getElementById("routes");
let current = "";
for (const route of ROUTES) {
   if (route.group !== current) {
      current = route.group;
      routesBox.append(el("h2", { textContent: current }));
   }
   routesBox.append(renderRoute(route));
}
