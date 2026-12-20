/**
 * XiaoZhi Robot Bridge Adapter
 *
 * Designed so the collaborator building the "小智" robot can connect via:
 *   1. Supabase Realtime (recommended when backend is ready)
 *   2. Custom WebSocket bridge URL (optional direct link)
 *   3. Local demo simulation (for static GitHub Pages preview)
 */

export const BRIDGE_PROTOCOL_SPEC = {
  version: "1.0",
  room_id: "main-room",
  sender: "me | collaborator | friend",
  type: "text | voice | call_signal",
  alg: "AES-256-GCM",
  iv: "<base64 12-byte nonce>",
  ciphertext: "<base64 encrypted JSON payload>",
  decrypted_payload_example: {
    text: "你好，今天过得怎么样？",
    tts: true,
    device_id: "xz-node-01",
    duration_sec: 0,
    mime: "text/plain",
  },
  call_signal_example: {
    action: "offer | answer | ice | hangup",
    sdp: "<optional WebRTC SDP>",
  },
  created_at: "2026-12-20T00:00:00.000Z",
};

const DEMO_REPLIES = [
  "（小智已语音播报）收到啦！朋友刚笑着说今天挺好的，刚喝了杯热水。",
  "（小智转写 · ASR）“哈哈我听到你说话了，这个机器人声音还挺清楚的！”",
  "（小智状态）播报完成，等待朋友对着麦克风说话…",
  "（小智转写 · ASR）“谢谢你一直惦记着我，晚点有空再聊呀！”",
];

let replyCursor = 0;

export class XiaoZhiAdapter {
  constructor(config = {}) {
    this.config = config;
    this.ws = null;
  }

  updateConfig(config) {
    this.config = config;
    if (!config.wsUrl && this.ws) {
      this.disconnectWs();
    }
  }

  /**
   * Optional direct WebSocket connection to collaborator's XiaoZhi bridge server.
   */
  connectWs(onEnvelope, onStatus) {
    if (!this.config.wsUrl) return;
    this.disconnectWs();
    try {
      this.ws = new WebSocket(this.config.wsUrl);
      this.ws.onopen = () => onStatus?.("ws_connected");
      this.ws.onclose = () => onStatus?.("ws_closed");
      this.ws.onerror = () => onStatus?.("ws_error");
      this.ws.onmessage = (event) => {
        try {
          const envelope = JSON.parse(event.data);
          onEnvelope?.(envelope);
        } catch {
          // Ignore malformed frames
        }
      };
    } catch {
      onStatus?.("ws_error");
    }
  }

  disconnectWs() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * Send encrypted envelope to optional WebSocket bridge.
   */
  forwardEnvelope(envelope) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(envelope));
      return true;
    }
    return false;
  }

  /**
   * Simulate a XiaoZhi robot response in static demo mode.
   */
  simulateReply(incomingType, onReply) {
    if (!this.config.autoSimulate) return;
    const delay = 1100 + Math.floor(Math.random() * 900);
    setTimeout(() => {
      const text =
        incomingType === "voice"
          ? "（小智已播放你的加密语音）朋友点点头，刚刚回了一句：“收到啦，听得很清楚！”"
          : DEMO_REPLIES[replyCursor % DEMO_REPLIES.length];
      replyCursor += 1;
      onReply({
        sender: "friend",
        type: "text",
        text,
        device_id: this.config.deviceId || "xz-node-01",
      });
    }, delay);
  }
}
