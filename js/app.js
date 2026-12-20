import {
  deriveRoomKey,
  getKeyFingerprint,
  encryptPayload,
  decryptPayload,
  generatePassphrase,
} from "./crypto.js";
import { XiaoZhiAdapter, BRIDGE_PROTOCOL_SPEC } from "./adapters/xiaozhi-adapter.js";
import { SupabaseAdapter } from "./adapters/supabase-adapter.js";
import { XiaoZhiAIAdapter } from "./adapters/xiaozhi-ai-adapter.js";
import { XiaoZhiVoiceAdapter } from "./adapters/xiaozhi-voice-adapter.js";

const STORAGE_CONFIG = "xz_link_config_v1";
const STORAGE_MESSAGES = "xz_link_messages_v1";
const STORAGE_THEME = "xz_link_theme_v1";

const DEFAULT_CONFIG = {
  mode: "supabase",
  supabaseUrl: "https://bbfxexlojtsnbzlidnvg.supabase.co",
  supabaseKey: "sb_publishable_QeK3aWjo-8xWJkb52_Izqw_GnZABhLp",
  roomId: "main-room",
  robotName: "小智 · 朋友端",
  deviceId: "xz-node-01",
  wsUrl: "",
  autoSimulate: true,
  passphrase: "xiaozhi-demo-key-change-me",
};

const ROLE_META = {
  me: { label: "我", avatar: "我", cls: "me" },
  collaborator: { label: "协作者（小智维护）", avatar: "协", cls: "collab" },
  friend: { label: "朋友 · 小智端", avatar: "智", cls: "friend" },
  system: { label: "系统", avatar: "!", cls: "system" },
};

// State
let config = loadConfig();
let roomKey = null;
let currentRole = "me";
let ttsEnabled = true;
let showCipher = false;
let messages = [];

// Voice recording state
let mediaRecorder = null;
let recChunks = [];
let recStream = null;
let recStartTs = 0;
let recTimerId = null;

// Call overlay state
let callTimerId = null;
let callSeconds = 0;
let callMuted = false;

const xiaozhi = new XiaoZhiAdapter(config);
const supabase = new SupabaseAdapter();
const xiaozhiAI = new XiaoZhiAIAdapter(
  "https://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/xiaozhi-ai",
  "sb_publishable_QeK3aWjo-8xWJkb52_Izqw_GnZABhLp",
);
const aiVoiceEndpoint = "wss://bbfxexlojtsnbzlidnvg.supabase.co/functions/v1/xiaozhi-voice";

// AI assistant state (kept in memory; this chat is not encrypted or persisted).
let aiMessages = [];
let aiBusy = false;
let aiVoice = null;
let aiCallTimerId = null;
let aiCallSeconds = 0;
let aiMuted = false;

// DOM shortcuts
const $ = (id) => document.getElementById(id);

const els = {
  sidebar: $("sidebar"),
  drawerBackdrop: $("drawerBackdrop"),
  openSidebarBtn: $("openSidebarBtn"),
  closeSidebarBtn: $("closeSidebarBtn"),
  sidebarCallBtn: $("sidebarCallBtn"),
  headerCallBtn: $("headerCallBtn"),
  sidebarRobotName: $("sidebarRobotName"),
  sidebarRobotStatus: $("sidebarRobotStatus"),
  sidebarDeviceId: $("sidebarDeviceId"),
  modeChip: $("modeChip"),
  supabaseBadge: $("supabaseBadge"),
  headerRoomName: $("headerRoomName"),
  headerStatusText: $("headerStatusText"),
  demoBanner: $("demoBanner"),
  bannerConfigBtn: $("bannerConfigBtn"),
  bannerCloseBtn: $("bannerCloseBtn"),
  messagesViewport: $("messagesViewport"),
  messagesList: $("messagesList"),
  composerForm: $("composerForm"),
  messageInput: $("messageInput"),
  sendBtn: $("sendBtn"),
  ttsToggleBtn: $("ttsToggleBtn"),
  ttsStatusHint: $("ttsStatusHint"),
  composerRoleHint: $("composerRoleHint"),
  voiceRecordBtn: $("voiceRecordBtn"),
  recordingBar: $("recordingBar"),
  recTimer: $("recTimer"),
  cancelRecBtn: $("cancelRecBtn"),
  sendRecBtn: $("sendRecBtn"),
  toggleCipherBtn: $("toggleCipherBtn"),
  themeToggleBtn: $("themeToggleBtn"),
  themeLabel: $("themeLabel"),
  clearChatBtn: $("clearChatBtn"),
  // Call overlay
  callOverlay: $("callOverlay"),
  callTargetName: $("callTargetName"),
  callStatusText: $("callStatusText"),
  callTimer: $("callTimer"),
  callMuteBtn: $("callMuteBtn"),
  callHangupBtn: $("callHangupBtn"),
  callSpeakerBtn: $("callSpeakerBtn"),
  // Settings modal
  settingsModal: $("settingsModal"),
  closeSettingsBtn: $("closeSettingsBtn"),
  saveSettingsBtn: $("saveSettingsBtn"),
  resetSettingsBtn: $("resetSettingsBtn"),
  headerSettingsBtn: $("headerSettingsBtn"),
  openSupabaseSettingsBtn: $("openSupabaseSettingsBtn"),
  openRobotSettingsBtn: $("openRobotSettingsBtn"),
  openSecuritySettingsBtn: $("openSecuritySettingsBtn"),
  openProtocolBtn: $("openProtocolBtn"),
  cfgMode: $("cfgMode"),
  cfgSupabaseUrl: $("cfgSupabaseUrl"),
  cfgSupabaseKey: $("cfgSupabaseKey"),
  cfgRoomId: $("cfgRoomId"),
  cfgRobotName: $("cfgRobotName"),
  cfgDeviceId: $("cfgDeviceId"),
  cfgWsUrl: $("cfgWsUrl"),
  cfgAutoSimulate: $("cfgAutoSimulate"),
  cfgPassphrase: $("cfgPassphrase"),
  togglePassVisBtn: $("togglePassVisBtn"),
  keyFingerprint: $("keyFingerprint"),
  genPassphraseBtn: $("genPassphraseBtn"),
  copyPassphraseBtn: $("copyPassphraseBtn"),
  protocolSpec: $("protocolSpec"),
  copyProtocolBtn: $("copyProtocolBtn"),
  // AI assistant
  openAiAssistantBtn: $("openAiAssistantBtn"),
  aiModal: $("aiModal"),
  closeAiModalBtn: $("closeAiModalBtn"),
  aiChatLog: $("aiChatLog"),
  aiComposer: $("aiComposer"),
  aiInput: $("aiInput"),
  aiSendBtn: $("aiSendBtn"),
  aiStatus: $("aiStatus"),
  aiCallBtn: $("aiCallBtn"),
  aiCallOverlay: $("aiCallOverlay"),
  aiCallStatus: $("aiCallStatus"),
  aiCallTimer: $("aiCallTimer"),
  aiSubtitle: $("aiSubtitle"),
  aiMuteBtn: $("aiMuteBtn"),
  aiHangupBtn: $("aiHangupBtn"),
  toast: $("toast"),
};

// ---------------- Utilities ----------------

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_CONFIG);
    if (!raw) return { ...DEFAULT_CONFIG };
    const stored = JSON.parse(raw);
    const merged = { ...DEFAULT_CONFIG, ...stored };
    // Migrate older demo-only configs to the bundled Supabase project.
    if (!stored.supabaseUrl && !stored.supabaseKey) {
      merged.mode = DEFAULT_CONFIG.mode;
      merged.supabaseUrl = DEFAULT_CONFIG.supabaseUrl;
      merged.supabaseKey = DEFAULT_CONFIG.supabaseKey;
    }
    return merged;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfigLocal() {
  localStorage.setItem(STORAGE_CONFIG, JSON.stringify(config));
}

function saveMessagesLocal() {
  try {
    // Store only encrypted envelopes so localStorage never keeps plaintext
    const envelopes = messages.map(({ _plain, _audioUrl, ...env }) => env);
    localStorage.setItem(STORAGE_MESSAGES, JSON.stringify(envelopes.slice(-80)));
  } catch {
    // Ignore quota errors
  }
}

let toastTimer = null;
function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
}

function formatTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatDuration(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// ---------------- Theme ----------------

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(STORAGE_THEME, theme);
  els.themeLabel.textContent = theme === "dark" ? "深色模式" : "浅色模式";
  const meta = document.getElementById("theme-color-meta");
  if (meta) meta.setAttribute("content", theme === "dark" ? "#131314" : "#FFFFFF");
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  applyTheme(current === "dark" ? "light" : "dark");
}

// ---------------- Sidebar Drawer ----------------

function setSidebarOpen(open) {
  els.sidebar.classList.toggle("open", open);
  els.drawerBackdrop.classList.toggle("open", open);
}

// ---------------- Settings Modal ----------------

function openSettings(tab = "supabase") {
  fillSettingsForm();
  switchSettingsTab(tab);
  els.settingsModal.hidden = false;
  setSidebarOpen(false);
}

function closeSettings() {
  els.settingsModal.hidden = true;
}

function switchSettingsTab(tabName) {
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.dataset.pane === tabName);
  });
}

async function fillSettingsForm() {
  els.cfgMode.value = config.mode;
  els.cfgSupabaseUrl.value = config.supabaseUrl;
  els.cfgSupabaseKey.value = config.supabaseKey;
  els.cfgRoomId.value = config.roomId;
  els.cfgRobotName.value = config.robotName;
  els.cfgDeviceId.value = config.deviceId;
  els.cfgWsUrl.value = config.wsUrl;
  els.cfgAutoSimulate.checked = config.autoSimulate;
  els.cfgPassphrase.value = config.passphrase;
  els.protocolSpec.textContent = JSON.stringify(
    { ...BRIDGE_PROTOCOL_SPEC, room_id: config.roomId },
    null,
    2
  );
  els.keyFingerprint.textContent = await getKeyFingerprint(config.passphrase, config.roomId);
}

async function handleSaveSettings() {
  const next = {
    mode: els.cfgMode.value,
    supabaseUrl: els.cfgSupabaseUrl.value.trim(),
    supabaseKey: els.cfgSupabaseKey.value.trim(),
    roomId: els.cfgRoomId.value.trim() || "main-room",
    robotName: els.cfgRobotName.value.trim() || "小智 · 朋友端",
    deviceId: els.cfgDeviceId.value.trim() || "xz-node-01",
    wsUrl: els.cfgWsUrl.value.trim(),
    autoSimulate: els.cfgAutoSimulate.checked,
    passphrase: els.cfgPassphrase.value || DEFAULT_CONFIG.passphrase,
  };

  config = next;
  saveConfigLocal();
  await initRuntime({ reloadMessages: true });
  closeSettings();
  showToast("设置已保存并重新建立加密通道");
}

// ---------------- Rendering ----------------

function updateChromeUI() {
  els.sidebarRobotName.textContent = config.robotName;
  els.sidebarDeviceId.textContent = config.deviceId;
  els.callTargetName.textContent = config.robotName;
  els.headerRoomName.textContent = config.roomId === "main-room" ? "主联络频道" : `频道 · ${config.roomId}`;

  const isSupa = config.mode === "supabase" && config.supabaseUrl && config.supabaseKey;
  const live = isSupa && supabase.connected;
  els.modeChip.textContent = live ? "Supabase 实时" : isSupa ? "连接中…" : "演示模式";
  els.supabaseBadge.textContent = live ? "已连接" : isSupa ? "未连接" : "未连接";
  els.supabaseBadge.classList.toggle("connected", live);
  els.sidebarRobotStatus.textContent = live ? "Realtime 通道就绪" : isSupa ? "正在连接 Supabase…" : "待机中 · 演示桥接";
  els.headerStatusText.textContent = live
    ? `${config.robotName} · Supabase 加密通道`
    : isSupa
      ? `${config.robotName} · 正在连接 Supabase…`
      : `${config.robotName} 待机 · 语音播报已就绪`;
  els.demoBanner.style.display = live ? "none" : "flex";
}

function renderMessages() {
  const list = els.messagesList;
  list.innerHTML = "";

  const dateBadge = document.createElement("div");
  dateBadge.className = "date-divider";
  dateBadge.textContent = "今天 · 端到端加密对话";
  list.appendChild(dateBadge);

  for (const msg of messages) {
    if (msg.sender === "system") {
      const sys = document.createElement("div");
      sys.className = "system-msg";
      sys.textContent = msg._plain?.text || "系统消息";
      list.appendChild(sys);
      continue;
    }

    const role = ROLE_META[msg.sender] || ROLE_META.friend;
    const isMe = msg.sender === "me";
    const row = document.createElement("div");
    row.className = `msg-row ${role.cls}`;

    const plain = msg._plain;
    const decryptedOk = Boolean(plain);
    const senderLabel = msg.sender === "friend" ? config.robotName : role.label;

    let bubbleInner = "";
    if (!decryptedOk) {
      bubbleInner = `<span>🔒 无法解密（请确认房间口令一致）</span>`;
    } else if (msg.type === "voice") {
      const dur = plain.duration_sec || 1;
      const bars = [8, 16, 12, 20, 14, 18, 10, 15, 11, 7]
        .map((h) => `<span style="height:${h}px"></span>`)
        .join("");
      bubbleInner = `
        <div class="voice-player">
          <button class="voice-play-btn" type="button" data-msg-id="${escapeHtml(msg.id)}" aria-label="播放语音">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          </button>
          <div class="voice-bars">${bars}</div>
          <span class="voice-dur">${formatDuration(dur)}</span>
        </div>
      `;
    } else {
      bubbleInner = escapeHtml(plain.text);
    }

    const cipherHtml = showCipher
      ? `<div class="cipher-preview" title="AES-256-GCM 密文摘要">iv:${escapeHtml(msg.iv.slice(0, 10))}… · ct:${escapeHtml(msg.ciphertext.slice(0, 26))}…</div>`
      : "";

    const ttsBadge =
      isMe && plain?.tts
        ? `<span class="tts-tag">· 小智播报</span>`
        : "";

    row.innerHTML = `
      <div class="msg-avatar ${role.cls}">${role.avatar}</div>
      <div class="msg-col">
        ${isMe ? "" : `<div class="msg-sender"><span>${escapeHtml(senderLabel)}</span></div>`}
        <div class="msg-bubble">${bubbleInner}</div>
        <div class="msg-meta">
          <span>🔒</span>
          <span>${formatTime(msg.created_at)}</span>
          ${ttsBadge}
        </div>
        ${cipherHtml}
      </div>
    `;

    list.appendChild(row);
  }

  // Bind audio playback buttons
  list.querySelectorAll(".voice-play-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = messages.find((m) => String(m.id) === btn.dataset.msgId);
      if (!target) return;
      if (target._audioUrl) {
        const audio = new Audio(target._audioUrl);
        audio.play().catch(() => showToast("浏览器阻止了自动播放"));
        showToast("正在播放加密语音消息");
      } else if (target._plain?.audio_data_url) {
        const audio = new Audio(target._plain.audio_data_url);
        audio.play().catch(() => showToast("浏览器阻止了自动播放"));
        showToast("正在播放加密语音消息");
      } else {
        showToast("语音演示消息（无音频文件）");
      }
    });
  });

  requestAnimationFrame(() => {
    els.messagesViewport.scrollTop = els.messagesViewport.scrollHeight;
  });
}

// ---------------- Encryption & Message Pipeline ----------------

async function createEncryptedEnvelope({ sender, type = "text", payload }) {
  const encrypted = await encryptPayload(roomKey, {
    ...payload,
    device_id: config.deviceId,
  });

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `msg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    room_id: config.roomId,
    sender,
    type,
    alg: encrypted.alg,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    device_id: config.deviceId,
    created_at: new Date().toISOString(),
  };
}

async function hydrateEnvelope(envelope) {
  try {
    const _plain = await decryptPayload(roomKey, envelope.iv, envelope.ciphertext);
    return { ...envelope, _plain };
  } catch {
    return { ...envelope, _plain: null };
  }
}

async function appendEnvelope(envelope, { persistLocal = true } = {}) {
  if (messages.some((m) => m.id === envelope.id)) return;
  const hydrated = await hydrateEnvelope(envelope);
  messages.push(hydrated);
  if (persistLocal) saveMessagesLocal();
  renderMessages();
}

async function sendChatMessage({ text, type = "text", sender = currentRole, extraPayload = {} }) {
  const trimmed = (text || "").trim();
  if (type === "text" && !trimmed) return;

  const payload = {
    text: trimmed,
    tts: type === "text" ? ttsEnabled && sender === "me" : true,
    ...extraPayload,
  };

  const envelope = await createEncryptedEnvelope({ sender, type, payload });
  await appendEnvelope(envelope);

  // Forward to optional WebSocket bridge
  xiaozhi.forwardEnvelope(envelope);

  // Send to Supabase if active
  if (config.mode === "supabase" && supabase.connected) {
    try {
      const { id, ...dbPayload } = envelope;
      await supabase.sendMessage(dbPayload);
    } catch (err) {
      showToast(`Supabase 发送失败：${err.message}`);
    }
  } else if (sender !== "friend" && config.autoSimulate) {
    // Demo mode simulated XiaoZhi reply
    els.headerStatusText.textContent = `${config.robotName} 正在语音播报…`;
    xiaozhi.simulateReply(type, async (reply) => {
      const replyEnv = await createEncryptedEnvelope({
        sender: "friend",
        type: "text",
        payload: { text: reply.text, tts: false },
      });
      await appendEnvelope(replyEnv);
      updateChromeUI();
    });
  }
}

async function seedDemoMessages() {
  const intro = [
    {
      sender: "system",
      type: "text",
      text: "已启用 AES-256-GCM 端到端加密通道 · 点击右上角盾牌可随时查看真实密文",
    },
    {
      sender: "collaborator",
      type: "text",
      text: "我这边小智机器人的接口协议已经对齐啦！等下接上 Supabase URL 和口令，你发的消息就能直接推给它语音播报了。",
    },
    {
      sender: "friend",
      type: "text",
      text: "（小智端就绪）嗨！我随时在这里帮你们传话和收发语音，点右上角电话按钮还能预览加密通话界面。",
    },
  ];

  messages = [];
  for (const item of intro) {
    const env = await createEncryptedEnvelope({
      sender: item.sender,
      type: item.type,
      payload: { text: item.text, tts: false },
    });
    await appendEnvelope(env, { persistLocal: false });
  }
  saveMessagesLocal();
}

// ---------------- Voice Recording ----------------

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function startVoiceRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showToast("当前浏览器不支持录音，请使用 Chrome / Safari / Edge");
    return;
  }

  try {
    recStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    mediaRecorder = new MediaRecorder(recStream);
    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recChunks.push(e.data);
    };
    mediaRecorder.start();

    recStartTs = Date.now();
    els.recordingBar.hidden = false;
    els.composerForm.hidden = true;
    els.recTimer.textContent = "00:00";
    recTimerId = setInterval(() => {
      const sec = Math.floor((Date.now() - recStartTs) / 1000);
      els.recTimer.textContent = formatDuration(sec);
    }, 250);
  } catch {
    showToast("未获取麦克风权限，无法录制语音");
  }
}

function stopMediaStream() {
  clearInterval(recTimerId);
  recTimerId = null;
  if (recStream) {
    recStream.getTracks().forEach((t) => t.stop());
    recStream = null;
  }
  els.recordingBar.hidden = true;
  els.composerForm.hidden = false;
}

function cancelVoiceRecording() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.stop();
  }
  recChunks = [];
  stopMediaStream();
}

async function finishAndSendRecording() {
  if (!mediaRecorder || mediaRecorder.state === "inactive") return;
  const durationSec = Math.max(1, Math.round((Date.now() - recStartTs) / 1000));

  mediaRecorder.onstop = async () => {
    const blob = new Blob(recChunks, { type: mediaRecorder.mimeType || "audio/webm" });
    stopMediaStream();
    recChunks = [];
    try {
      const audioDataUrl = await blobToDataUrl(blob);
      await sendChatMessage({
        text: "[加密语音消息]",
        type: "voice",
        extraPayload: { duration_sec: durationSec, audio_data_url: audioDataUrl },
      });
      showToast("加密语音已发送");
    } catch {
      showToast("语音编码失败，请重试");
    }
  };
  mediaRecorder.stop();
}

// ---------------- Encrypted Voice Call Overlay ----------------

function openCallOverlay() {
  setSidebarOpen(false);
  els.callOverlay.hidden = false;
  callMuted = false;
  els.callMuteBtn.classList.remove("muted");
  callSeconds = 0;
  els.callTimer.textContent = "00:00";
  els.callStatusText.textContent = "正在呼叫小智桥接节点…";

  if (config.mode === "supabase" && supabase.connected) {
    supabase.sendCallSignal({
      room_id: config.roomId,
      sender: currentRole,
      action: "offer",
      created_at: new Date().toISOString(),
    });
  }

  clearInterval(callTimerId);
  setTimeout(() => {
    if (els.callOverlay.hidden) return;
    els.callStatusText.textContent = "加密通话已连接（演示信道）";
    callTimerId = setInterval(() => {
      callSeconds += 1;
      els.callTimer.textContent = formatDuration(callSeconds);
    }, 1000);
  }, 1200);
}

function closeCallOverlay() {
  clearInterval(callTimerId);
  callTimerId = null;
  els.callOverlay.hidden = true;
  if (config.mode === "supabase" && supabase.connected) {
    supabase.sendCallSignal({
      room_id: config.roomId,
      sender: currentRole,
      action: "hangup",
      created_at: new Date().toISOString(),
    });
  }
  showToast(`通话已结束（${formatDuration(callSeconds)}）`);
}

// ---------------- Initialization ----------------

async function initRuntime({ reloadMessages = false } = {}) {
  roomKey = await deriveRoomKey(config.passphrase, config.roomId);
  xiaozhi.updateConfig(config);
  updateChromeUI();

  // Optional direct WebSocket bridge
  if (config.wsUrl) {
    xiaozhi.connectWs(
      (envelope) => appendEnvelope(envelope),
      (status) => {
        if (status === "ws_connected") showToast("小智 WebSocket 桥接已连接");
      }
    );
  }

  // Supabase mode
  if (config.mode === "supabase" && config.supabaseUrl && config.supabaseKey) {
    try {
      const remoteRows = await supabase.connect({
        supabaseUrl: config.supabaseUrl,
        supabaseKey: config.supabaseKey,
        roomId: config.roomId,
        onMessage: (row) => appendEnvelope(row, { persistLocal: false }),
        onCallSignal: (sig) => {
          if (sig.sender !== currentRole && sig.action === "offer") {
            showToast(`收到来自 ${sig.sender} 的加密通话呼叫`);
          }
        },
      });
      messages = [];
      for (const row of remoteRows) {
        await appendEnvelope(row, { persistLocal: false });
      }
      renderMessages();
      updateChromeUI();
      showToast("已连接 Supabase Realtime 加密通道");
      return;
    } catch (err) {
      supabase.disconnect();
      updateChromeUI();
      showToast(`Supabase 连接失败，已回退演示模式：${err.message}`);
    }
  } else {
    supabase.disconnect();
  }

  // Local demo mode
  if (reloadMessages || messages.length === 0) {
    const raw = localStorage.getItem(STORAGE_MESSAGES);
    if (raw) {
      try {
        const stored = JSON.parse(raw);
        if (Array.isArray(stored) && stored.length > 0) {
          messages = [];
          for (const env of stored) {
            await appendEnvelope(env, { persistLocal: false });
          }
          return;
        }
      } catch {
        // Fallback to seed
      }
    }
    await seedDemoMessages();
  } else {
    renderMessages();
  }
}

// ---------------- XiaoZhi AI Assistant ----------------

function openAiAssistant() {
  els.aiModal.hidden = false;
  setSidebarOpen(false);
  renderAiMessages();
  els.aiInput.focus();
}

function closeAiAssistant() {
  els.aiModal.hidden = true;
}

function renderAiMessages() {
  const log = els.aiChatLog;
  log.innerHTML = "";
  if (!aiMessages.length) {
    const welcome = document.createElement("div");
    welcome.className = "ai-welcome";
    welcome.textContent = "你好！我是小智，由 xiaozhi.me 免费模型驱动。可以跟我闲聊、问问题、让我帮忙出主意。";
    log.appendChild(welcome);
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
  els.aiInput.value = "";
  els.aiInput.style.height = "auto";
  els.aiSendBtn.disabled = true;
  els.aiStatus.textContent = "小智思考中…";
  aiMessages.push({ role: "user", text: trimmed });
  renderAiMessages();

  const typing = document.createElement("div");
  typing.className = "ai-typing";
  typing.textContent = "小智正在回复…";
  els.aiChatLog.appendChild(typing);
  els.aiChatLog.scrollTop = els.aiChatLog.scrollHeight;

  try {
    const reply = await xiaozhiAI.ask(trimmed);
    aiMessages.push({ role: "bot", text: reply });
  } catch (err) {
    aiMessages.push({ role: "error", text: `连接失败：${err.message}` });
  } finally {
    aiBusy = false;
    els.aiSendBtn.disabled = false;
    els.aiStatus.textContent = "免费模型";
    renderAiMessages();
    els.aiInput.focus();
  }
}

async function openAiCall() {
  if (aiVoice) return;
  els.aiCallOverlay.hidden = false;
  els.aiCallStatus.textContent = "正在连接…";
  els.aiSubtitle.textContent = "接通后直接说话即可";
  els.aiCallTimer.textContent = "00:00";
  els.aiMuteBtn.classList.remove("muted");
  aiMuted = false;
  aiCallSeconds = 0;

  aiVoice = new XiaoZhiVoiceAdapter(aiVoiceEndpoint);
  try {
    await aiVoice.start({
      onStatus: (text) => { els.aiCallStatus.textContent = text; },
      onSubtitle: (text) => { els.aiSubtitle.textContent = text; },
    });
    clearInterval(aiCallTimerId);
    aiCallTimerId = setInterval(() => {
      aiCallSeconds += 1;
      els.aiCallTimer.textContent = formatDuration(aiCallSeconds);
    }, 1000);
  } catch (err) {
    els.aiCallStatus.textContent = `连接失败：${err.message}`;
    showToast(`语音通话失败：${err.message}`);
    aiVoice?.stop();
    aiVoice = null;
    els.aiCallOverlay.hidden = true;
  }
}

function closeAiCall() {
  clearInterval(aiCallTimerId);
  aiCallTimerId = null;
  aiVoice?.stop();
  aiVoice = null;
  els.aiCallOverlay.hidden = true;
  els.aiMuteBtn.classList.remove("muted");
  aiMuted = false;
}

function bindEvents() {
  // Theme
  els.themeToggleBtn.addEventListener("click", toggleTheme);

  // Mobile sidebar
  els.openSidebarBtn.addEventListener("click", () => setSidebarOpen(true));
  els.closeSidebarBtn.addEventListener("click", () => setSidebarOpen(false));
  els.drawerBackdrop.addEventListener("click", () => setSidebarOpen(false));

  // Role switcher
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".seg-btn").forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-selected", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");
      currentRole = btn.dataset.role;
      els.composerRoleHint.textContent = ROLE_META[currentRole].label.split("（")[0];
    });
  });

  // Composer submit & auto-resize
  els.composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = els.messageInput.value;
    if (!text.trim()) return;
    els.messageInput.value = "";
    els.messageInput.style.height = "auto";
    await sendChatMessage({ text });
  });

  els.messageInput.addEventListener("input", () => {
    els.messageInput.style.height = "auto";
    els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 132)}px`;
  });

  els.messageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      els.composerForm.requestSubmit();
    }
  });

  // Quick chips
  document.querySelectorAll(".quick-chip").forEach((chip) => {
    chip.addEventListener("click", () => sendChatMessage({ text: chip.dataset.text }));
  });

  // TTS toggle
  els.ttsToggleBtn.addEventListener("click", () => {
    ttsEnabled = !ttsEnabled;
    els.ttsToggleBtn.setAttribute("aria-pressed", String(ttsEnabled));
    els.ttsStatusHint.textContent = ttsEnabled ? "小智自动播报开" : "仅文本静默发送";
  });

  // Cipher preview toggle
  els.toggleCipherBtn.addEventListener("click", () => {
    showCipher = !showCipher;
    els.toggleCipherBtn.classList.toggle("active-state", showCipher);
    renderMessages();
    showToast(showCipher ? "已显示 AES-256-GCM 密文摘要" : "已隐藏密文摘要");
  });

  // Voice recording
  els.voiceRecordBtn.addEventListener("click", startVoiceRecording);
  els.cancelRecBtn.addEventListener("click", cancelVoiceRecording);
  els.sendRecBtn.addEventListener("click", finishAndSendRecording);

  // Call overlay
  els.sidebarCallBtn.addEventListener("click", openCallOverlay);
  els.headerCallBtn.addEventListener("click", openCallOverlay);
  els.callHangupBtn.addEventListener("click", closeCallOverlay);
  els.callMuteBtn.addEventListener("click", () => {
    callMuted = !callMuted;
    els.callMuteBtn.classList.toggle("muted", callMuted);
    showToast(callMuted ? "麦克风已静音" : "麦克风已开启");
  });
  els.callSpeakerBtn.addEventListener("click", () => showToast("已切换至小智免提播报通道"));

  // Banner
  els.bannerConfigBtn.addEventListener("click", () => openSettings("supabase"));
  els.bannerCloseBtn.addEventListener("click", () => (els.demoBanner.style.display = "none"));

  // Settings modal openers
  els.headerSettingsBtn.addEventListener("click", () => openSettings("supabase"));
  els.openSupabaseSettingsBtn.addEventListener("click", () => openSettings("supabase"));
  els.openRobotSettingsBtn.addEventListener("click", () => openSettings("robot"));
  els.openSecuritySettingsBtn.addEventListener("click", () => openSettings("security"));
  els.openProtocolBtn.addEventListener("click", () => openSettings("protocol"));
  els.closeSettingsBtn.addEventListener("click", closeSettings);
  els.settingsModal.addEventListener("click", (e) => {
    if (e.target === els.settingsModal) closeSettings();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchSettingsTab(btn.dataset.tab));
  });

  els.saveSettingsBtn.addEventListener("click", handleSaveSettings);
  els.resetSettingsBtn.addEventListener("click", () => {
    config = { ...DEFAULT_CONFIG };
    fillSettingsForm();
    showToast("已恢复表单默认值，点击保存生效");
  });

  // Security controls
  els.togglePassVisBtn.addEventListener("click", () => {
    const isPwd = els.cfgPassphrase.type === "password";
    els.cfgPassphrase.type = isPwd ? "text" : "password";
    els.togglePassVisBtn.textContent = isPwd ? "隐藏" : "显示";
  });

  els.genPassphraseBtn.addEventListener("click", async () => {
    const pwd = generatePassphrase(20);
    els.cfgPassphrase.value = pwd;
    els.cfgPassphrase.type = "text";
    els.togglePassVisBtn.textContent = "隐藏";
    els.keyFingerprint.textContent = await getKeyFingerprint(pwd, els.cfgRoomId.value || "main-room");
    showToast("已生成强口令，记得同步给协作者和小智端");
  });

  els.copyPassphraseBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(els.cfgPassphrase.value || "");
    showToast("口令已复制到剪贴板");
  });

  els.copyProtocolBtn.addEventListener("click", async () => {
    await navigator.clipboard.writeText(els.protocolSpec.textContent);
    showToast("协议 JSON 已复制，可直接发给协作者");
  });

  // Clear local chat
  els.clearChatBtn.addEventListener("click", async () => {
    localStorage.removeItem(STORAGE_MESSAGES);
    await seedDemoMessages();
    showToast("已清空本地记录并重置欢迎消息");
  });

  // AI assistant
  els.openAiAssistantBtn.addEventListener("click", openAiAssistant);
  els.closeAiModalBtn.addEventListener("click", closeAiAssistant);
  els.aiModal.addEventListener("click", (e) => {
    if (e.target === els.aiModal) closeAiAssistant();
  });
  els.aiComposer.addEventListener("submit", (e) => {
    e.preventDefault();
    sendAiMessage(els.aiInput.value);
  });
  els.aiInput.addEventListener("input", () => {
    els.aiInput.style.height = "auto";
    els.aiInput.style.height = `${Math.min(els.aiInput.scrollHeight, 120)}px`;
  });
  els.aiInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      els.aiComposer.requestSubmit();
    }
  });

  // AI voice call
  els.aiCallBtn.addEventListener("click", openAiCall);
  els.aiHangupBtn.addEventListener("click", closeAiCall);
  els.aiMuteBtn.addEventListener("click", () => {
    aiMuted = !aiMuted;
    aiVoice?.setMuted(aiMuted);
    els.aiMuteBtn.classList.toggle("muted", aiMuted);
    showToast(aiMuted ? "麦克风已静音" : "麦克风已开启");
  });

  // Escape closes any overlay
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!els.aiCallOverlay.hidden) closeAiCall();
    else if (!els.aiModal.hidden) closeAiAssistant();
    else if (!els.settingsModal.hidden) closeSettings();
    else if (!els.callOverlay.hidden) closeCallOverlay();
  });
}

// Boot
applyTheme(localStorage.getItem(STORAGE_THEME) || "light");
bindEvents();
initRuntime({ reloadMessages: true });
