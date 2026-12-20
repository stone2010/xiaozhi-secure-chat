import { deriveRoomKey, encryptPayload, decryptPayload } from "./crypto.js?v=20261220j";
import { XiaoZhiAIAdapter } from "./adapters/xiaozhi-ai-adapter.js?v=20261220j";
import { XiaoZhiVoiceAdapter } from "./adapters/xiaozhi-voice-adapter.js?v=20261220j";

const SUPABASE_URL = "https://bbfxexlojtsnbzlidnvg.supabase.co";
const SUPABASE_KEY = "sb_publishable_QeK3aWjo-8xWJkb52_Izqw_GnZABhLp";
const AI_ENDPOINT = "https://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/xiaozhi-ai";
const USERNAME_LOGIN_ENDPOINT = "https://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/username-login";
const VOICE_ENDPOINT = "wss://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/xiaozhi-voice";
const ROOM_PASSPHRASE = "xiaozhi-link-room-key";

const $ = (id) => document.getElementById(id);
let sb = null;
let session = null;
let signedInUserId = null;
let profile = null;
const roomKeys = new Map();
let currentRoomId = null;
let currentRoomName = "";
let friends = [];
let requests = [];
let realtimeChannel = null;
let toastTimer = null;

let aiMessages = [];
let aiBusy = false;
let aiVoice = null;
let aiCallTimerId = null;
let aiCallSeconds = 0;
let aiMuted = false;

const xiaozhiAI = new XiaoZhiAIAdapter(AI_ENDPOINT, SUPABASE_KEY);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

function fmtTime(iso) {
  return new Date(iso || Date.now()).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

async function getRoomKey(roomId) {
  if (!roomKeys.has(roomId)) {
    roomKeys.set(roomId, deriveRoomKey(ROOM_PASSPHRASE, roomId));
  }
  return roomKeys.get(roomId);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("xz_link_theme_v1", theme);
  $("themeLabel").textContent = theme === "dark" ? "深色模式" : "浅色模式";
  $("theme-color-meta")?.setAttribute("content", theme === "dark" ? "#0E1013" : "#EEF2F7");
}

function setSidebarOpen(open) {
  $("sidebar").classList.toggle("open", open);
  $("drawerBackdrop").classList.toggle("open", open);
}

function switchView(view) {
  $("roomMain").hidden = view !== "room";
  $("pickerMain").hidden = view !== "picker";
  $("aiMain").hidden = view !== "ai";
  $("friendsMain").hidden = view !== "friends";
  $("navChatBtn").classList.toggle("active", view === "room" || view === "picker");
  $("navAiBtn").classList.toggle("active", view === "ai");
  $("navFriendsBtn").classList.toggle("active", view === "friends");
  setSidebarOpen(false);
  if (view === "ai") $("aiInput").focus();
}

// ---------------- Auth ----------------

let authMode = "login";

function setAuthMode(mode) {
  authMode = mode;
  $("authTabLogin").classList.toggle("active", mode === "login");
  $("authTabRegister").classList.toggle("active", mode === "register");
  $("usernameField").hidden = mode !== "register";
  $("displayNameField").hidden = mode !== "register";
  $("authSubmitBtn").textContent = mode === "login" ? "登录" : "注册并登录";
  $("authEmailLabel").textContent = mode === "login" ? "邮箱或用户名" : "邮箱";
  $("authEmail").placeholder = mode === "login" ? "邮箱或用户名" : "you@example.com";
  $("authError").textContent = "";
}

async function initSupabase() {
  const boot = $("bootGate");
  try {
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    const { data } = await sb.auth.getSession();
    session = data.session;
    if (session) await onSignedIn();
    else showAuth();
    if (boot) boot.hidden = true;

    sb.auth.onAuthStateChange((_event, next) => {
      session = next;
      if (next) onSignedIn();
      else showAuth();
    });
  } catch (err) {
    if (boot) boot.hidden = true;
    showAuth();
    throw err;
  }
}

function showAuth() {
  const boot = $("bootGate");
  if (boot) boot.hidden = true;
  $("authGate").hidden = false;
  $("appShell").hidden = true;
}

async function handleAuthSubmit(e) {
  e.preventDefault();
  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;
  const errorEl = $("authError");
  errorEl.textContent = "";
  if (!email || !password) {
    errorEl.textContent = authMode === "login" ? "请填写账号和密码" : "请填写邮箱和密码";
    return;
  }

  try {
    if (authMode === "register") {
      const username = $("authUsername").value.trim();
      const displayName = $("authDisplayName").value.trim() || username;
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        errorEl.textContent = "用户名需为 3-20 位字母、数字或下划线";
        return;
      }
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { username, display_name: displayName } },
      });
      if (error) throw error;
      if (!data.session) {
        errorEl.textContent = "注册成功，请查看邮箱确认后再登录";
        setAuthMode("login");
        return;
      }
      session = data.session;
      await onSignedIn();
    } else {
      if (email.includes("@")) {
        const { data, error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
        session = data.session;
      } else {
        const res = await fetch(USERNAME_LOGIN_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: email, password }),
        });
        const result = await res.json();
        if (!res.ok || result?.error) throw new Error(result?.error || "登录失败");
        const { data, error } = await sb.auth.setSession({
          access_token: result.access_token,
          refresh_token: result.refresh_token,
        });
        if (error) throw error;
        session = data.session;
      }
      await onSignedIn();
    }
  } catch (err) {
    errorEl.textContent = err.message || "操作失败";
  }
}

async function ensureProfile() {
  if (!session?.user) return null;
  const { data, error } = await sb.from("profiles").select("*").eq("id", session.user.id).maybeSingle();
  if (error) throw error;
  if (data) return data;
  const meta = session.user.user_metadata || {};
  const fallback = (meta.username || session.user.email?.split("@")[0] || "user").replace(/[^A-Za-z0-9_]/g, "").slice(0, 20) || "user";
  const { data: inserted, error: insErr } = await sb.from("profiles").insert({
    id: session.user.id,
    username: fallback,
    display_name: meta.display_name || fallback,
  }).select().single();
  if (insErr) throw insErr;
  return inserted;
}

async function onSignedIn() {
  if (!session?.user) return;
  if (signedInUserId === session.user.id) return;
  signedInUserId = session.user.id;
  profile = await ensureProfile();
  const boot = $("bootGate");
  if (boot) boot.hidden = true;
  $("authGate").hidden = true;
  $("appShell").hidden = false;
  const displayName = profile?.display_name || profile?.username || "已登录";
  $("sidebarUser").textContent = displayName;
  $("sidebarUserAvatar").textContent = displayName.slice(0, 1);
  $("sidebarUsername").textContent = profile?.username ? `@${profile.username}` : "";
  $("headerRoomName").textContent = "好友聊天";
  $("roomComposerWrap").hidden = true;
  $("friendHint").textContent = "";
  $("friendSearchInput").value = "";
  currentRoomId = null;
  currentRoomName = "";
  await Promise.all([loadSocial(), loadPairing()]);
  renderAiMessages();
  subscribeRealtime();
  switchView(friends.length ? "picker" : "friends");
}

async function logout() {
  await sb.auth.signOut();
  signedInUserId = null;
  profile = null;
  realtimeChannel && sb.removeChannel(realtimeChannel);
  realtimeChannel = null;
  friends = [];
  requests = [];
  aiMessages = [];
  currentRoomId = null;
  currentRoomName = "";
  roomKeys.clear();
  closeAiCall();
  $("roomComposerWrap").hidden = true;
  $("friendHint").textContent = "";
  $("friendSearchInput").value = "";
  $("friendBadge").hidden = true;
  $("friendBadgeInline").hidden = true;
  showAuth();
}

// ---------------- Room messages ----------------

function subscribeRealtime() {
  if (!sb || realtimeChannel) return;
  realtimeChannel = sb.channel("xiaozhi-link")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, (payload) => {
      const row = payload.new;
      if (row.room_id !== currentRoomId) return;
      appendMessage(row);
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "friend_requests" }, () => loadSocial())
    .on("postgres_changes", { event: "*", schema: "public", table: "friends" }, () => loadSocial())
    .subscribe();
}

async function loadMessages() {
  const roomId = currentRoomId;
  if (!sb || !roomId) {
    $("messagesList").innerHTML = "";
    $("roomEmpty").hidden = false;
    return;
  }
  const { data, error } = await sb.from("messages")
    .select("*").eq("room_id", roomId).order("created_at", { ascending: true }).limit(100);
  if (roomId !== currentRoomId) return;
  if (error) { showToast(`消息加载失败：${error.message}`); return; }
  const list = $("messagesList");
  list.innerHTML = "";
  $("roomEmpty").hidden = (data || []).length > 0;
  for (const row of data || []) appendMessage(row);
}

async function appendMessage(row) {
  if ($("messagesList").querySelector(`[data-id="${row.id}"]`)) return;
  const key = await getRoomKey(row.room_id);
  let text = "[无法解密]";
  let senderName = row.sender_name || "好友";
  try {
    const plain = await decryptPayload(key, row.iv, row.ciphertext);
    text = plain.text || "";
    senderName = plain.sender_name || senderName;
  } catch { /* keep placeholder */ }
  const mine = row.sender === session?.user?.id;
  const el = document.createElement("div");
  el.className = `msg-row ${mine ? "me" : "friend"}`;
  el.dataset.id = row.id;
  el.innerHTML = `
    <div class="msg-avatar ${mine ? "me" : "friend"}">${mine ? "我" : escapeHtml(senderName.slice(0, 1))}</div>
    <div class="msg-col">
      ${mine ? "" : `<div class="msg-sender"><span>${escapeHtml(senderName)}</span></div>`}
      <div class="msg-bubble">${escapeHtml(text)}</div>
      <div class="msg-meta"><span>${fmtTime(row.created_at)}</span></div>
    </div>`;
  $("messagesList").appendChild(el);
  $("roomEmpty").hidden = true;
  const vp = $("messagesViewport");
  requestAnimationFrame(() => { vp.scrollTop = vp.scrollHeight; });
}

function escapeHtml(str) {
  return String(str).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

async function sendRoomMessage(text) {
  const trimmed = (text || "").trim();
  if (!trimmed || !currentRoomId) return;
  const key = await getRoomKey(currentRoomId);
  const senderName = profile?.display_name || profile?.username || "我";
  const encrypted = await encryptPayload(key, { text: trimmed, sender_name: senderName });
  const { error } = await sb.from("messages").insert({
    room_id: currentRoomId,
    sender: session.user.id,
    sender_name: senderName,
    type: "text",
    alg: encrypted.alg,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    device_id: "web",
  });
  if (error) showToast(`发送失败：${error.message}`);
}

// ---------------- Friends ----------------

async function loadSocial() {
  if (!sb || !session) return;
  const [{ data: friendRows, error: fErr }, { data: requestRows, error: rErr }] = await Promise.all([
    sb.from("friends").select("*").or(`user_a.eq.${session.user.id},user_b.eq.${session.user.id}`),
    sb.from("friend_requests").select("*").eq("to_user", session.user.id).eq("status", "pending"),
  ]);
  if (fErr || rErr) return;
  const ids = new Set();
  friendRows?.forEach((f) => { ids.add(f.user_a); ids.add(f.user_b); });
  requestRows?.forEach((r) => ids.add(r.from_user));
  let profiles = [];
  if (ids.size) {
    const { data } = await sb.from("profiles").select("id,username,display_name").in("id", [...ids]);
    profiles = data || [];
  }
  const byId = Object.fromEntries(profiles.map((p) => [p.id, p]));
  friends = (friendRows || []).map((f) => byId[f.user_a === session.user.id ? f.user_b : f.user_a]).filter(Boolean);
  requests = (requestRows || []).map((r) => ({ ...r, from: byId[r.from_user] })).filter((r) => r.from);

  const count = requests.length;
  $("friendBadge").hidden = count === 0;
  $("friendBadge").textContent = count;
  $("friendBadgeInline").hidden = count === 0;
  $("friendBadgeInline").textContent = count;

  renderFriends();
  renderRequests();
  renderPicker();
}

function renderFriends() {
  const box = $("friendList");
  box.innerHTML = "";
  if (!friends.length) { box.innerHTML = '<p class="friend-hint">还没有好友。输入对方用户名发送申请吧。</p>'; return; }
  for (const f of friends) {
    const row = document.createElement("div");
    row.className = "friend-row";
    row.innerHTML = `<div class="friend-name">${escapeHtml(f.display_name || f.username)}</div><button class="pill-btn ghost" type="button">聊天</button>`;
    row.querySelector("button").addEventListener("click", () => startChatWithFriend(f));
    box.appendChild(row);
  }
}

function renderRequests() {
  const box = $("friendRequests");
  box.innerHTML = "";
  if (!requests.length) { box.innerHTML = '<p class="friend-hint">暂无新的好友申请。</p>'; return; }
  for (const r of requests) {
    const row = document.createElement("div");
    row.className = "friend-row";
    row.innerHTML = `<div class="friend-name">${escapeHtml(r.from.display_name || r.from.username)}<div class="friend-sub">@${escapeHtml(r.from.username)}</div></div><button class="pill-btn primary accept" type="button">接受</button><button class="pill-btn ghost reject" type="button">忽略</button>`;
    row.querySelector(".accept").addEventListener("click", () => respondRequest(r.id, "accepted"));
    row.querySelector(".reject").addEventListener("click", () => respondRequest(r.id, "rejected"));
    box.appendChild(row);
  }
}

async function sendFriendRequest() {
  const username = $("friendSearchInput").value.trim();
  const hint = $("friendHint");
  if (!username) { hint.textContent = "请输入用户名"; return; }
  const { data: target, error } = await sb.from("profiles").select("id,username").eq("username", username).maybeSingle();
  if (error || !target) { hint.textContent = "找不到这个用户名"; return; }
  const me = session.user.id;
  if (target.id === me) { hint.textContent = "不能添加自己"; return; }

  const pair = [me, target.id].sort();
  const { data: existingFriend } = await sb.from("friends")
    .select("user_a").eq("user_a", pair[0]).eq("user_b", pair[1]).maybeSingle();
  if (existingFriend) { hint.textContent = "已经是好友了"; return; }

  const { data: existingReqs, error: exErr } = await sb.from("friend_requests")
    .select("id,from_user,to_user,status")
    .or(`and(from_user.eq.${me},to_user.eq.${target.id}),and(from_user.eq.${target.id},to_user.eq.${me})`);
  if (exErr) { hint.textContent = exErr.message; return; }

  const incoming = existingReqs?.find((r) => r.from_user === target.id && r.to_user === me && r.status === "pending");
  if (incoming) {
    await respondRequest(incoming.id, "accepted");
    $("friendSearchInput").value = "";
    hint.textContent = "已添加为好友";
    return;
  }
  if (existingReqs?.some((r) => r.from_user === me && r.to_user === target.id)) {
    hint.textContent = "已经申请过了";
    return;
  }

  const { error: insErr } = await sb.from("friend_requests").insert({ from_user: me, to_user: target.id });
  if (insErr) { hint.textContent = insErr.message.includes("duplicate") ? "已经申请过了" : insErr.message; return; }
  $("friendSearchInput").value = "";
  hint.textContent = "申请已发送";
}

async function respondRequest(id, status) {
  const { error } = await sb.from("friend_requests").update({ status }).eq("id", id);
  if (error) { showToast(error.message); return; }
  if (status === "accepted") {
    const req = requests.find((r) => r.id === id);
    if (req) {
      const pair = [session.user.id, req.from_user].sort();
      await sb.from("friends").upsert({ user_a: pair[0], user_b: pair[1] });
    }
  }
  await loadSocial();
}

function dmRoomId(otherId) {
  return `dm:${[session.user.id, otherId].sort().join("_")}`;
}

function startChatWithFriend(friend) {
  currentRoomId = dmRoomId(friend.id);
  currentRoomName = friend.display_name || friend.username;
  $("headerRoomName").textContent = currentRoomName;
  $("headerAvatar").textContent = currentRoomName.slice(0, 1);
  $("messagesList").innerHTML = "";
  $("roomEmpty").hidden = true;
  $("roomComposerWrap").hidden = false;
  switchView("room");
  loadMessages();
}

function renderPicker() {
  const box = $("friendPickerList");
  box.innerHTML = "";
  $("pickerEmpty").hidden = friends.length > 0;
  for (const f of friends) {
    const name = f.display_name || f.username;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "picker-row";
    btn.innerHTML = `
      <div class="robot-avatar">${escapeHtml(name.slice(0, 1))}</div>
      <div class="picker-meta">
        <div class="picker-name">${escapeHtml(name)}</div>
        <div class="picker-username">@${escapeHtml(f.username)}</div>
      </div>
      <svg class="picker-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`;
    btn.addEventListener("click", () => startChatWithFriend(f));
    box.appendChild(btn);
  }
}

// ---------------- Pairing ----------------

async function loadPairing() {
  if (!sb || !session) return;
  const { data } = await sb.from("pairing_codes").select("code,expires_at").eq("user_id", session.user.id).gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(1);
  const row = data?.[0];
  if (row) {
    $("pairingCode").textContent = row.code;
    $("pairingExpiry").textContent = `有效期至 ${new Date(row.expires_at).toLocaleString("zh-CN")}`;
  } else {
    $("pairingCode").textContent = "----";
    $("pairingExpiry").textContent = "尚未生成配对码";
  }
}

async function generatePairing() {
  for (let i = 0; i < 10; i += 1) {
    const code = String(Math.floor(1000 + Math.random() * 9000));
    const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { error } = await sb.from("pairing_codes").upsert({ code, user_id: session.user.id, expires_at: expires, used_at: null });
    if (!error) { await loadPairing(); showToast("配对码已生成，24 小时内有效"); return; }
  }
  showToast("生成失败，请重试");
}

// ---------------- AI assistant ----------------

function renderAiMessages() {
  const log = $("aiChatLog");
  log.innerHTML = "";
  if (!aiMessages.length) {
    const hero = document.createElement("div");
    hero.className = "ai-hero";
    hero.innerHTML = `
      <div class="ai-hero-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="7" width="16" height="12" rx="4"/><path d="M12 3v4"/><circle cx="9.5" cy="13" r="1.3" fill="currentColor" stroke="none"/><circle cx="14.5" cy="13" r="1.3" fill="currentColor" stroke="none"/></svg>
      </div>
      <h2>你好，我是小智</h2>
      <div class="ai-suggestions">
        <button type="button" data-suggest="你好呀">你好呀</button>
        <button type="button" data-suggest="给我讲个冷笑话">讲个冷笑话</button>
        <button type="button" data-suggest="今天天气不错">聊聊天</button>
      </div>`;
    log.appendChild(hero);
    return;
  }
  for (const item of aiMessages) {
    const bubble = document.createElement("div");
    bubble.className = `ai-msg ${item.role}`;
    bubble.textContent = item.text;
    log.appendChild(bubble);
  }
  requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
}

async function sendAiMessage(text) {
  const trimmed = (text || "").trim();
  if (!trimmed || aiBusy) return;
  aiBusy = true;
  $("aiInput").value = "";
  $("aiInput").style.height = "auto";
  $("aiSendBtn").disabled = true;
  aiMessages.push({ role: "user", text: trimmed });
  renderAiMessages();
  const typing = document.createElement("div");
  typing.className = "ai-typing";
  typing.textContent = "小智正在回复…";
  $("aiChatLog").appendChild(typing);
  try {
    const reply = await xiaozhiAI.ask(trimmed, aiMessages.filter((m) => m.role !== "error"));
    aiMessages.push({ role: "bot", text: reply || "（小智没有返回文字内容）" });
  } catch (err) {
    aiMessages.push({ role: "error", text: `连接失败：${err.message}` });
  } finally {
    aiBusy = false;
    $("aiSendBtn").disabled = false;
    renderAiMessages();
    $("aiInput").focus();
  }
}

async function openAiCall() {
  if (aiVoice) return;
  $("aiCallOverlay").hidden = false;
  $("aiCallStatus").textContent = "正在连接…";
  $("aiSubtitle").textContent = "接通后直接说话";
  $("aiCallTimer").textContent = "00:00";
  $("aiMuteBtn").classList.remove("muted");
  aiMuted = false;
  aiCallSeconds = 0;
  aiVoice = new XiaoZhiVoiceAdapter(VOICE_ENDPOINT);
  try {
    await aiVoice.start({
      onStatus: (text) => { $("aiCallStatus").textContent = text; },
      onSubtitle: (text) => { $("aiSubtitle").textContent = text; },
      onState: (state) => {
        const labels = { listening: "在听你说…", speaking: "小智正在说…", thinking: "小智思考中…", closed: "通话已结束" };
        if (labels[state]) $("aiCallStatus").textContent = labels[state];
      },
    });
    clearInterval(aiCallTimerId);
    aiCallTimerId = setInterval(() => {
      aiCallSeconds += 1;
      $("aiCallTimer").textContent = `${String(Math.floor(aiCallSeconds / 60)).padStart(2, "0")}:${String(aiCallSeconds % 60).padStart(2, "0")}`;
    }, 1000);
  } catch (err) {
    $("aiCallStatus").textContent = `连接失败：${err.message}`;
    showToast(`语音通话失败：${err.message}`);
    aiVoice?.stop();
    aiVoice = null;
    $("aiCallOverlay").hidden = true;
  }
}

function closeAiCall() {
  clearInterval(aiCallTimerId);
  aiCallTimerId = null;
  aiVoice?.stop();
  aiVoice = null;
  $("aiCallOverlay").hidden = true;
}

// ---------------- Events ----------------

function bindEvents() {
  $("themeToggleBtn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
  $("openSidebarBtn").addEventListener("click", () => setSidebarOpen(true));
  $("openSidebarBtnPicker").addEventListener("click", () => setSidebarOpen(true));
  $("openSidebarBtnAi").addEventListener("click", () => setSidebarOpen(true));
  $("openSidebarBtnFriends").addEventListener("click", () => setSidebarOpen(true));
  $("closeSidebarBtn").addEventListener("click", () => setSidebarOpen(false));
  $("drawerBackdrop").addEventListener("click", () => setSidebarOpen(false));

  $("authTabLogin").addEventListener("click", () => setAuthMode("login"));
  $("authTabRegister").addEventListener("click", () => setAuthMode("register"));
  $("authForm").addEventListener("submit", handleAuthSubmit);
  $("logoutBtn").addEventListener("click", logout);

  $("navChatBtn").addEventListener("click", () => {
    if (!friends.length) {
      switchView("friends");
      showToast("先添加好友，再开始聊天");
      return;
    }
    switchView("picker");
  });
  $("chatBackBtn").addEventListener("click", () => {
    switchView(friends.length ? "picker" : "friends");
  });
  $("navAiBtn").addEventListener("click", () => switchView("ai"));
  $("navFriendsBtn").addEventListener("click", () => switchView("friends"));
  $("sendFriendRequestBtn").addEventListener("click", sendFriendRequest);
  $("generatePairingBtn").addEventListener("click", generatePairing);

  $("composerForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("messageInput").value;
    $("messageInput").value = "";
    $("messageInput").style.height = "auto";
    $("sendBtn").classList.add("is-empty");
    sendRoomMessage(v);
  });
  $("messageInput").addEventListener("input", () => {
    $("messageInput").style.height = "auto";
    $("messageInput").style.height = `${Math.min($("messageInput").scrollHeight, 132)}px`;
    $("sendBtn").classList.toggle("is-empty", !$("messageInput").value.trim());
  });
  $("messageInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("composerForm").requestSubmit(); }
  });

  $("aiComposer").addEventListener("submit", (e) => {
    e.preventDefault();
    sendAiMessage($("aiInput").value);
    $("aiSendBtn").classList.add("is-empty");
  });
  $("aiInput").addEventListener("input", () => {
    $("aiInput").style.height = "auto";
    $("aiInput").style.height = `${Math.min($("aiInput").scrollHeight, 120)}px`;
    $("aiSendBtn").classList.toggle("is-empty", !$("aiInput").value.trim());
  });
  $("aiInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("aiComposer").requestSubmit(); }
  });
  $("aiCallBtn").addEventListener("click", openAiCall);
  $("aiCallShortcutBtn").addEventListener("click", openAiCall);
  $("aiHangupBtn").addEventListener("click", closeAiCall);
  $("aiMuteBtn").addEventListener("click", () => {
    aiMuted = !aiMuted;
    aiVoice?.setMuted(aiMuted);
    $("aiMuteBtn").classList.toggle("muted", aiMuted);
  });

  document.addEventListener("click", (e) => {
    const goto = e.target.closest("[data-goto]");
    if (goto) switchView(goto.dataset.goto);
    const suggest = e.target.closest("[data-suggest]");
    if (suggest) sendAiMessage(suggest.dataset.suggest);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("aiCallOverlay").hidden) closeAiCall();
  });
}

applyTheme(localStorage.getItem("xz_link_theme_v1") || "light");
bindEvents();
renderAiMessages();
initSupabase().catch((err) => { showToast(`初始化失败：${err.message}`); showAuth(); });
