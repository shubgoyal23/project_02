import type { User, ChatWithMembers, Message, LastSeen } from "../src/types/index.js";

type Chat = Omit<ChatWithMembers, "createdAt" | "lastMessageAt"> & {
   createdAt: string;
   lastMessageAt: string | null;
};
type Page = { messages: Message[]; nextCursor: string | null };
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const esc = (s: string) =>
   s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const paths: Record<string, string> = {
   code: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
   plus: "M5 12h14M12 5v14",
   close: "M6 6l12 12M18 6 6 18",
   down: "m6 9 6 6 6-6",
   back: "M20 12H4m7-7-7 7 7 7",
   search: "M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM16 16l5 5",
   smile: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 14q4 5 8 0M9 9h.1M15 9h.1",
   send: "M21 3 14 21l-4-7-7-4Z M10 14 21 3",
   group: "M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20v-1q0-4 5-4h5q5 0 5 4v1M17 4q6 4 0 8m2 3q3 1 3 5",
   panel: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM15 3v18",
   copy: "M9 9h12v12H9zM5 15H3V3h12v2",
   hash: "M10 3 6 21M18 3l-4 18M4 9h17M3 15h17",
   clock: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2",
   check: "m4 12 5 5L20 6",
   read: "m1 12 5 5L17 6m-6 10 2 2L23 7",
   chat: "M21 11a9 9 0 0 1-13 8l-6 2 2-6A9 9 0 1 1 21 11Z",
};
const icon = (key: string, size = 20) =>
   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
document
   .querySelectorAll<HTMLElement>("[data-icon]")
   .forEach((el) => (el.innerHTML = icon(el.dataset.icon!)));
const tool = (id: string, title: string, key: string) =>
   `<button type="button" id="${id}" title="${title}" aria-label="${title}">${icon(key)}</button>`;
const time = (s: string) => new Date(s).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
function day(s: string) {
   const today = new Date(),
      date = new Date(s);
   if (date.toDateString() === today.toDateString()) return "Today";
   today.setDate(today.getDate() - 1);
   return date.toDateString() === today.toDateString()
      ? "Yesterday"
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
const stamp = (s: string) => (day(s) === "Today" ? time(s) : day(s));
const historyBox = $("#history"),
   list = $("#list"),
   heading = $("#heading"),
   details = $("aside");
const search = $<HTMLInputElement>("#search"),
   composer = $<HTMLFormElement>("#composer"),
   input = $<HTMLTextAreaElement>("textarea");
const dialog = $<HTMLDialogElement>("dialog"),
   modal = $<HTMLFormElement>("#modal");
let users: User[] = [],
   me = "",
   chats: Chat[] = [],
   current: Chat | undefined,
   filter = "";
let messages: Message[] = [],
   seen: LastSeen[] = [],
   cursor: string | null = null;
let expanded = matchMedia("(min-width:1081px)").matches;
let version = 0,
   noticeTimer = 0;
const previews = new Map<string, Message>();
const user = (id: string) => users.find((u) => u.id === id);
const name = (id: string) => esc(user(id)?.displayName ?? id);
const peer = (c: Chat) => c.memberIds.find((id) => id !== me)!;
const title = (c: Chat) => (c.name ? esc(c.name) : name(peer(c)));
const avatar = (id: string) =>
   `<img class="avatar" alt="" src="/avatars/${
      Math.max(
         0,
         users.findIndex((u) => u.id === id),
      ) % 12
   }.svg">`;
const portrait = (c: Chat) =>
   c.type === "direct" ? avatar(peer(c)) : `<span class="avatar group">${icon("group", 24)}</span>`;
const person = (id: string, sub: string) =>
   `${avatar(id)}<div class="copy"><b>${name(id)}${id === me ? " (you)" : ""}</b><small>${sub}</small></div>`;
const handle = (id: string) => "@" + esc(user(id)?.username ?? "unknown");
const content = (m: Message) => (m.deleted ? "Message deleted" : esc(m.text));

function notify(error: unknown) {
   const text = error instanceof Error ? error.message : String(error);
   if (dialog.open) {
      $("#error").textContent = text;
      return;
   }
   const el = $("#toast");
   el.textContent = text;
   el.hidden = false;
   clearTimeout(noticeTimer);
   noticeTimer = window.setTimeout(() => (el.hidden = true), 3500);
}
async function api<T>(path: string, body?: object): Promise<T> {
   const response = await fetch(path, {
      signal: AbortSignal.timeout(15000),
      ...(body
         ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
           }
         : {}),
   });
   const result = await response.json();
   if (!response.ok) throw Error(result.message || "Request failed");
   return result.data;
}
async function all<T>(url: string) {
   const items: T[] = [];
   while (true) {
      const page = await api<T[]>(url + "?limit=100&offset=" + items.length);
      items.push(...page);
      if (page.length < 100) return items;
   }
}
function renderList() {
   const matching = chats.filter(
      (c) =>
         (!filter || filter === c.type) &&
         [c.name, ...c.memberIds.filter((id) => id !== me).map((id) => user(id)?.displayName)]
            .join(" ")
            .toLowerCase()
            .includes(search.value.trim().toLowerCase()),
   );
   list.innerHTML =
      matching
         .map((c) => {
            const m = previews.get(c.id);
            const unread = m && m.senderId !== me && !m.readBy[me];
            return `<button data-chat="${c.id}" class="${current?.id === c.id ? "active" : ""}">
      ${portrait(c)}<div class="copy"><div class="line"><b>${title(c)}</b><time>${stamp(c.lastMessageAt || c.createdAt)}</time></div>
      <div class="line preview"><span>${m ? (m.senderId === me ? "You: " : c.name ? name(m.senderId).split(" ")[0] + ": " : "") + content(m) : c.lastMessageAt ? "…" : "No messages yet"}</span>
      ${unread ? '<em aria-label="Unread"></em>' : ""}</div></div></button>`;
         })
         .join("") || '<p class="empty">No chats found</p>';
}
search.oninput = renderList;
$("#filters").onclick = (e) => {
   const el = (e.target as Element).closest("button");
   if (!el) return;
   filter = el.dataset.type!;
   $("#filters .selected").classList.remove("selected");
   el.classList.add("selected");
   renderList();
};
list.onclick = (e) => {
   const id = (e.target as Element).closest("button")?.dataset.chat;
   if (id)
      select(
         chats.find((c) => c.id === id),
         true,
      );
};
function renderDetails() {
   const c = current;
   details.hidden = !expanded || !c;
   if (!c) return;
   const sub = c.name ? c.memberIds.length + " members" : handle(peer(c));
   heading.innerHTML = `${tool("back", "Back", "back")}${portrait(c)}<div class="copy"><b>${title(c)}</b><span class="muted">${sub}</span></div>
    ${tool("find", "Find messages", "search")}${tool("panel", "Chat details", "panel")}`;
   $("#back").onclick = () => $("main").classList.remove("open");
   $("#find").onclick = findMessages;
   $("#panel").classList.toggle("selected", expanded);
   $("#panel").onclick = () => {
      expanded = !expanded;
      renderDetails();
      scheduleRead();
   };
   if (!expanded) return;
   details.innerHTML = `<div class="line"><h2>Chat details</h2>${tool("closePanel", "Close details", "close")}</div>
    <div class="center">${portrait(c)}<h2>${title(c)}</h2><small>${sub}</small></div>
    <div class="block"><h3>Conversation info</h3>
      <div class="row">${icon("chat", 17)}<small>Type</small>${c.name ? "Group" : "Direct"}</div>
      <div class="row">${icon("clock", 17)}<small>Created</small>${day(c.createdAt)}</div>
      <div class="row">${icon("hash", 17)}<small>Chat ID</small>${c.id.slice(0, 8)}…${tool("copy", "Copy chat ID", "copy")}</div>
    </div>
    <div class="block"><h3>Members (${c.memberIds.length})</h3>
      ${c.memberIds.map((id) => `<div class="person">${person(id, handle(id))}</div>`).join("")}
      ${c.name ? '<button id="manage" class="accent">Manage group</button>' : ""}</div>
    <div class="block"><h3>Last seen</h3>${c.memberIds
       .map((id) => {
          const entry = seen.find((s) => s.userId === id);
          return `<div class="line row"><small>${id === me ? "You" : name(id)}</small><span title="${entry?.messageId || ""}">${entry ? stamp(entry.updatedAt) : "—"}</span></div>`;
       })
       .join("")}</div>`;
   $("#closePanel").onclick = $("#panel").onclick;
   $("#copy").onclick = () =>
      navigator.clipboard
         .writeText(c.id)
         .then(() => notify("Chat ID copied"))
         .catch(() => notify(c.id));
   if (c.name) $("#manage").onclick = () => manage(c);
}

function renderHistory(bottom = false) {
   const oldTop = historyBox.scrollTop;
   let date = "";
   historyBox.innerHTML =
      (cursor ? '<button id="older" class="accent">Load older messages</button>' : "") +
      messages
         .map((m) => {
            const mine = m.senderId === me;
            const divider =
               date === day(m.createdAt) ? "" : `<div class="date">${(date = day(m.createdAt))}</div>`;
            return `${divider}<article data-id="${m.id}" class="bubbleRow ${mine ? "mine" : ""}">
        ${mine ? "" : avatar(m.senderId)}<div class="message">
        ${current?.name && !mine ? `<small>${name(m.senderId)}</small>` : ""}
        <button class="bubble" title="Message details">${content(m)}</button>
        <div class="meta">${m.editedAt ? "Edited · " : ""}${time(m.createdAt)}${mine ? icon(Object.keys(m.readBy).length ? "read" : "check", 16) : ""}</div>
        </div></article>`;
         })
         .join("");
   if (!messages.length)
      historyBox.innerHTML = '<div class="empty">No messages yet. Start the conversation below.</div>';
   historyBox.scrollTop = bottom ? historyBox.scrollHeight : oldTop;
   scheduleRead();
}
historyBox.onclick = async (e) => {
   const el = e.target as HTMLElement;
   if (el.id === "older" && cursor && current) {
      const token = version;
      el.setAttribute("disabled", "");
      try {
         const page = await api<Page>(`/chat/${current.id}/messages?before=${cursor}`);
         if (token !== version) return;
         const height = historyBox.scrollHeight;
         messages.unshift(...page.messages);
         cursor = page.nextCursor;
         renderHistory();
         historyBox.scrollTop += historyBox.scrollHeight - height;
      } catch (err) {
         el.removeAttribute("disabled");
         notify(err);
      }
   }
   const id = el.closest("article")?.dataset.id;
   if (id && el.closest(".bubble")) inspect(messages.find((m) => m.id === id)!);
};

let readTimer = 0;
const reading = new Set<string>();
function scheduleRead() {
   clearTimeout(readTimer);
   readTimer = window.setTimeout(markVisible, 350);
}
historyBox.onscroll = scheduleRead;
document.addEventListener("visibilitychange", scheduleRead);
window.addEventListener("resize", scheduleRead);
async function markVisible() {
   if (
      !current ||
      document.hidden ||
      dialog.open ||
      !historyBox.clientWidth ||
      (expanded && matchMedia("(max-width:1080px)").matches)
   )
      return;
   const token = version,
      userId = me,
      url = "/chat/" + current.id;
   const { top, bottom } = historyBox.getBoundingClientRect();
   const visible = new Set(
      Array.from(historyBox.querySelectorAll("article"))
         .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.top < bottom - 20 && rect.bottom > top + 20;
         })
         .map((el) => el.dataset.id),
   );
   const items = messages.filter((m) => visible.has(m.id));
   const last = items.at(-1);
   if (!last) return;
   const previous = seen.find((s) => s.userId === userId);
   try {
      if (!previous || messages.findIndex((m) => m.id === previous.messageId) < messages.indexOf(last)) {
         const entry = await api<LastSeen>(url + "/lastseen", { userId, messageId: last.id });
         if (token !== version) return;
         seen = [...seen.filter((s) => s.userId !== userId), entry];
         renderDetails();
      }
      for (const m of items) {
         if (token !== version || document.hidden) return;
         if (m.senderId === userId || m.readBy[userId] || reading.has(m.id)) continue;
         reading.add(m.id);
         try {
            const updated = await api<Message>(url + "/message/" + m.id + "/read", { userId });
            if (token !== version) return;
            m.readBy = updated.readBy;
            if (previews.get(m.chatId)?.id === m.id) {
               previews.set(m.chatId, m);
               renderList();
            }
         } finally {
            reading.delete(m.id);
         }
      }
   } catch (err) {
      notify(err);
   }
}
let fetchNumber = 0;
async function loadThread(forceBottom = false) {
   if (!current) return;
   const request = ++fetchNumber,
      token = version,
      path = "/chat/" + current.id;
   const [page, receipts] = await Promise.all([
      api<Page>(path + "/messages"),
      api<LastSeen[]>(path + "/lastseen"),
   ]);
   if (token !== version || request !== fetchNumber) return;
   const overlap = messages.findIndex((m) => m.id === page.messages[0]?.id);
   const merged = overlap > 0 ? [...messages.slice(0, overlap), ...page.messages] : page.messages;
   if (overlap <= 0) cursor = page.nextCursor;
   if (JSON.stringify(seen) !== JSON.stringify(receipts)) {
      seen = receipts;
      renderDetails();
   }
   if (
      forceBottom ||
      !historyBox.querySelector("article, .empty") ||
      JSON.stringify(messages) !== JSON.stringify(merged)
   ) {
      const nearBottom = historyBox.scrollHeight - historyBox.scrollTop - historyBox.clientHeight < 70;
      messages = merged;
      const last = messages.at(-1);
      if (last) previews.set(current.id, last);
      else previews.delete(current.id);
      renderList();
      renderHistory(forceBottom || nearBottom);
   }
}
const drafts = new Map<string, string>();
function select(chat?: Chat, open = false) {
   if (current) drafts.set(me + current.id, input.value);
   if (open && matchMedia("(max-width:1080px)").matches) expanded = false;
   version++;
   current = chat;
   messages = [];
   seen = [];
   cursor = null;
   heading.hidden = composer.hidden = !chat;
   input.value = chat ? drafts.get(me + chat.id) || "" : "";
   input.style.height = "";
   renderDetails();
   renderList();
   if (!chat) {
      $("main").classList.remove("open");
      historyBox.innerHTML = `<div class="empty">${icon("chat", 44)}<h2>${me ? "Start a conversation" : "Welcome to Relay"}</h2>
    ${me ? "Choose someone to message or create a group." : "Create a user to start chatting."}
    <button class="primary" id="start">${me ? "New chat" : "Create user"}</button></div>`;
      $("#start").onclick = newChat;
      return;
   }
   if (open) $("main").classList.add("open");
   localStorage.setItem("chat:" + me, chat.id);
   historyBox.innerHTML = '<div class="empty">Loading messages…</div>';
   const token = version;
   loadThread(true).catch((err) => {
      if (token === version) {
         historyBox.textContent = "Unable to load messages.";
         notify(err);
      }
   });
}
let refreshNumber = 0;
async function refresh(preferred?: string, open = false) {
   const request = ++refreshNumber,
      token = version;
   const directory = await all<User>("/user");
   if (request !== refreshNumber || token !== version) return;
   const saved = localStorage.getItem("relay-user");
   const id = directory.find((u) => u.id === (me || saved))?.id || directory[0]?.id || "";
   const rows = id ? await all<Chat>("/user/" + id + "/chats") : [];
   if (request !== refreshNumber || token !== version) return;
   users = directory;
   me = id;
   $("#profile").innerHTML = me ? `${avatar(me)}<b>${name(me)}</b>${icon("down", 16)}` : "Create user";
   const changed = rows.filter(
      (c) =>
         c.lastMessageAt &&
         (!previews.has(c.id) || chats.find((old) => old.id === c.id)?.lastMessageAt !== c.lastMessageAt),
   );
   chats = rows;
   const active =
      chats.find((c) => c.id === (preferred || current?.id || localStorage.getItem("chat:" + me))) ||
      chats[0];
   if (!current || current.id !== active?.id || preferred) select(active, open);
   else if (active) {
      const updated = JSON.stringify(current) !== JSON.stringify(active);
      current = active;
      if (updated) renderDetails();
      renderList();
      await loadThread();
   }
   for (const c of changed) {
      if (request !== refreshNumber || id !== me) return;
      if (c.id === current?.id) continue;
      const {
         messages: [last],
      } = await api<Page>(`/chat/${c.id}/messages?limit=1`);
      if (last && me === id && current?.id !== c.id) previews.set(c.id, last);
   }
   renderList();
}
let syncing = false;
async function sync() {
   if (syncing || document.hidden || dialog.open) return;
   syncing = true;
   try {
      await refresh();
      $("#status").className = "ok";
      $("#status").textContent = "Connected";
   } catch (err) {
      $("#status").className = "";
      $("#status").textContent = "Retrying…";
      notify(err);
   } finally {
      syncing = false;
   }
}
input.oninput = () => {
   input.style.height = "auto";
   input.style.height = input.scrollHeight + "px";
};
input.onkeydown = (e) => {
   if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      composer.requestSubmit();
   }
};
composer.onsubmit = async (e) => {
   e.preventDefault();
   const text = input.value.trim(),
      chat = current,
      senderId = me;
   if (!text || !chat || input.disabled) return;
   input.disabled = true;
   try {
      const sent = await api<Message>(`/chat/${chat.id}/message/send`, { senderId, text });
      drafts.delete(senderId + chat.id);
      if (current?.id !== chat.id || senderId !== me) return;
      input.value = "";
      input.style.height = "";
      fetchNumber++;
      if (!messages.some((m) => m.id === sent.id)) messages.push(sent);
      previews.set(chat.id, sent);
      renderHistory(true);
      renderList();
      void sync();
   } catch (err) {
      notify(err);
   } finally {
      input.disabled = false;
      input.focus();
   }
};

function show(title: string, html: string, submit?: (data: FormData) => Promise<void>) {
   modal.innerHTML = `<div class="line"><h2>${title}</h2>${tool("close", "Close", "close")}</div>${html}<p class="danger" id="error" role="alert"></p>`;
   $("#close").onclick = () => dialog.close();
   modal.onsubmit = async (e) => {
      e.preventDefault();
      if (!submit) return;
      const data = new FormData(modal);
      const button = modal.querySelector<HTMLButtonElement>("button[type=submit]")!;
      button.disabled = true;
      try {
         await submit(data);
         dialog.close();
      } catch (err) {
         notify(err);
      } finally {
         button.disabled = false;
      }
   };
   if (!dialog.open) dialog.showModal();
}
dialog.onclose = scheduleRead;
const action = (s: string) => `<button type="submit" class="primary">${s}</button>`;
async function switchUser(id: string) {
   select();
   me = id;
   localStorage.setItem("relay-user", id);
   previews.clear();
   search.value = "";
   $<HTMLButtonElement>("#filters button").click();
   await refresh();
}
function register() {
   show(
      "Create user",
      `<label>Display name<input name="displayName" required maxlength="64"></label>
    <label>Username<input name="username" required minlength="3" maxlength="32" pattern="[a-zA-Z0-9_.]+" placeholder="alex.morgan"></label>
    ${action("Create and switch")}`,
      async (data) => {
         const u = await api<User>("/user/create", Object.fromEntries(data));
         await switchUser(u.id);
      },
   );
}
function choices(ids: string[]) {
   return `<div class="options">${ids.map((id) => `<button class="person" type="button" data-user="${id}">${person(id, handle(id))}</button>`).join("")}</div>`;
}
function pick(fn: (id: string) => Promise<void>) {
   modal.querySelectorAll<HTMLButtonElement>("[data-user]").forEach(
      (button) =>
         (button.onclick = async () => {
            button.disabled = true;
            try {
               await fn(button.dataset.user!);
               dialog.close();
            } catch (err) {
               notify(err);
            } finally {
               button.disabled = false;
            }
         }),
   );
}
$("#profile").onclick = () => {
   if (!users.length) return register();
   show(
      "Switch user",
      choices(users.map((u) => u.id)) +
         '<button type="button" id="register" class="primary">Create user</button>',
   );
   $("#register").onclick = register;
   pick(switchUser);
};
async function start(path: string, body: object) {
   const { chatId } = await api<{ chatId: string }>(path, body);
   search.value = "";
   $<HTMLButtonElement>("#filters button").click();
   await refresh(chatId, true);
}
function newChat() {
   if (users.length < 2) return register();
   const ids = users.map((u) => u.id).filter((id) => id !== me);
   show(
      "New chat",
      `<button type="button" id="group" class="primary">${icon("group")} New group</button>${choices(ids)}
    <button type="button" id="register" class="accent">Create user</button>`,
   );
   pick((userBId) => start("/chat/create", { userAId: me, userBId }));
   $("#register").onclick = register;
   $("#group").onclick = () =>
      show(
         "New group",
         `<label>Group name<input name="name" required maxlength="64"></label>
    <div class="options">${ids.map((id) => `<label><input type="checkbox" name="members" value="${id}"><span class="person">${person(id, handle(id))}</span></label>`).join("")}</div>
    ${action("Create group")}`,
         (data) =>
            start("/chat/group/create", {
               creatorId: me,
               name: data.get("name"),
               memberIds: data.getAll("members"),
            }),
      );
}
$("#new").onclick = newChat;
function manage(c: Chat) {
   show(
      "Manage group",
      `<label>Action<select name="action">
    <option value="rename">Rename group</option><option value="add">Add member</option><option value="remove">Remove member</option>
    <option value="admin">Make admin</option><option value="member">Make member</option><option value="leave">Leave group</option>
    </select></label><div id="fields"></div><small>Only admins can change the group. Any member can leave.</small>${action("Apply")}`,
      async (data) => {
         const op = String(data.get("action")),
            id = data.get("id");
         if (
            op === "leave" &&
            !confirm("Leave this group? If you are the last member, the chat will be deleted.")
         )
            return;
         const role = op === "admin" || op === "member";
         const route = op === "rename" ? op : "members/" + (role ? "role" : op === "leave" ? "remove" : op);
         const body =
            op === "rename"
               ? { name: data.get("name") }
               : role
                 ? { memberId: id, role: op }
                 : { memberIds: [op === "leave" ? me : id] };
         await api(`/chat/${c.id}/${route}`, { userId: me, ...body });
         await refresh();
      },
   );
   const select = $<HTMLSelectElement>("#modal select");
   function fields() {
      const op = select.value;
      const ids =
         op === "add"
            ? users.map((u) => u.id).filter((id) => !c.memberIds.includes(id))
            : c.memberIds.filter((id) => op !== "remove" || id !== me);
      $("#fields").innerHTML =
         op === "leave"
            ? ""
            : op === "rename"
              ? `<label>Name<input name="name" required maxlength="64" value="${title(c)}"></label>`
              : `<label>User<select required name="id">${ids.map((id) => `<option value="${id}">${name(id)}</option>`).join("")}</select></label>`;
   }
   select.onchange = fields;
   fields();
}
function inspect(m: Message) {
   const mine = m.senderId === me && !m.deleted;
   const route = `/chat/${m.chatId}/message/${m.id}/`;
   show(
      "Message details",
      `<small>${name(m.senderId)} · ${day(m.createdAt)} · ${time(m.createdAt)}</small>
    ${mine ? `<textarea aria-label="Edit message" name="text" rows="4" required maxlength="4000">${content(m)}</textarea>` : `<p>${content(m)}</p>`}
    <h3>Read receipts</h3>${
       Object.entries(m.readBy)
          .map(([id, t]) => `<div class="line">${name(id)}<small>${day(t)} · ${time(t)}</small></div>`)
          .join("") || "<small>No receipts yet</small>"
    }
    ${mine ? action("Save changes") + '<button type="button" class="danger" id="delete">Delete message</button>' : ""}`,
      async (data) => {
         await api(route + "edit", { senderId: me, text: data.get("text") });
         await loadThread();
      },
   );
   if (mine)
      $("#delete").onclick = async () => {
         if (!confirm("Delete this message?")) return;
         try {
            await api(route + "delete", { senderId: me });
            dialog.close();
            await loadThread();
         } catch (err) {
            notify(err);
         }
      };
}
function findMessages() {
   show(
      "Search loaded messages",
      '<input id="query" placeholder="Search messages" aria-label="Search messages"><div class="options" id="results"></div>',
   );
   const q = $<HTMLInputElement>("#query");
   q.oninput = () => {
      $("#results").innerHTML =
         messages
            .filter((m) => !m.deleted && m.text.toLowerCase().includes(q.value.toLowerCase()))
            .reverse()
            .map(
               (m) =>
                  `<button type="button" class="person" data-user="${m.id}">${person(m.senderId, content(m))}</button>`,
            )
            .join("") || "No results";
      pick(async (id) => $('article[data-id="' + id + '"]').scrollIntoView({ block: "center" }));
   };
   q.focus();
   q.dispatchEvent(new Event("input"));
}
$("#emoji").onclick = () => {
   show(
      "Emoji",
      `<div class="emojis">${Array.from("😀😂🥹😍😎🤔🙌👏👍👋💜🔥🎉✨🚀☕😊🙏")
         .map((s) => `<button type="button">${s}</button>`)
         .join("")}</div>`,
   );
   $(".emojis").onclick = (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (!b) return;
      if (input.value.length + b.textContent.length <= 4000)
         input.setRangeText(b.textContent, input.selectionStart, input.selectionEnd, "end");
      dialog.close();
      input.focus();
   };
};
void sync();
setInterval(sync, 10000);
