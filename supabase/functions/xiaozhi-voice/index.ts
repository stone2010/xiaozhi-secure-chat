// Bidirectional WebSocket proxy for XiaoZhi native voice calls.
// The browser cannot set WebSocket headers, so this function performs the
// device handshake server-side and relays raw Opus frames both ways.

import WebSocket from "npm:ws@8";

const DEVICE_ID = "02:00:00:00:00:01";
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const OTA_URL = "https://api.tenclass.net/xiaozhi/ota/";

async function getBridgeConfig() {
  const res = await fetch(OTA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Device-Id": DEVICE_ID,
      "Client-Id": CLIENT_ID,
      "User-Agent": "xiaozhi-web-voice/1.0.0",
      "Accept-Language": "zh-CN",
      "Activation-Version": "1",
    },
    body: JSON.stringify({
      version: 2,
      language: "zh-CN",
      flash_size: 16777216,
      minimum_free_heap_size: "65536",
      mac_address: DEVICE_ID,
      uuid: CLIENT_ID,
      chip_model_name: "esp32s3",
      application: { name: "xiaozhi-web-voice", version: "1.0.0" },
      board: { type: "xiaozhi-web-voice", name: "xiaozhi-web-voice" },
      protocol: { features: { mcp: false, aec: false } },
    }),
  });
  if (!res.ok) throw new Error(`OTA 配置获取失败 (${res.status})`);
  const data = await res.json();
  if (!data?.websocket?.url || !data?.websocket?.token) {
    throw new Error("OTA 响应缺少 WebSocket 配置");
  }
  return data.websocket as { url: string; token: string };
}

Deno.serve(async (req) => {
  if (req.headers.get("upgrade") !== "websocket") {
    return new Response("WebSocket required", { status: 426 });
  }

  const { socket: browser, response } = Deno.upgradeWebSocket(req);
  let upstream: InstanceType<typeof WebSocket> | null = null;
  let closed = false;
  const pending: Array<string | Uint8Array> = [];

  const notify = (message: string) => {
    if (browser.readyState === 1) {
      try { browser.send(JSON.stringify({ type: "error", message })); } catch { /* ignore */ }
    }
  };

  const shutdown = () => {
    if (closed) return;
    closed = true;
    try { upstream?.close(); } catch { /* ignore */ }
    try { browser.close(); } catch { /* ignore */ }
  };

  // Register browser handlers immediately. Messages sent before the upstream
  // handshake finishes are buffered rather than silently dropped.
  browser.onmessage = (event) => {
    if (closed) return;
    if (typeof event.data === "string") {
      // Reject malformed control frames locally so they never reach XiaoZhi.
      try { JSON.parse(event.data); } catch { notify("消息格式错误"); return; }
    }
    if (!upstream || upstream.readyState !== WebSocket.OPEN) {
      if (pending.length < 256) pending.push(event.data);
      return;
    }
    try {
      if (typeof event.data === "string") upstream.send(event.data);
      else upstream.send(new Uint8Array(event.data as ArrayBuffer));
    } catch { shutdown(); }
  };
  browser.onclose = shutdown;
  browser.onerror = shutdown;

  (async () => {
    const cfg = await getBridgeConfig();
    if (closed) return;

    upstream = new WebSocket(cfg.url, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Protocol-Version": "1",
        "Device-Id": DEVICE_ID,
        "Client-Id": CLIENT_ID,
        "User-Agent": "xiaozhi-web-voice/1.0.0",
      },
    });

    upstream.on("open", () => {
      upstream?.send(JSON.stringify({
        type: "hello",
        version: 1,
        transport: "websocket",
        features: { mcp: false, aec: false },
        audio_params: {
          format: "opus",
          sample_rate: 16000,
          channels: 1,
          frame_duration: 60,
        },
      }));
      for (const item of pending.splice(0)) {
        try { upstream?.send(item); } catch { /* ignore */ }
      }
    });

    upstream.on("message", (raw: unknown, isBinary: boolean) => {
      if (closed || browser.readyState !== 1) return; // 1 = OPEN
      try {
        if (isBinary) browser.send(new Uint8Array(raw as Buffer));
        else browser.send(String(raw));
      } catch { shutdown(); }
    });

    upstream.on("close", shutdown);
    upstream.on("error", () => {
      notify("小智服务连接失败，请稍后重试");
      shutdown();
    });
  })().catch(() => {
    notify("小智语音服务暂时不可用，请稍后重试");
    shutdown();
  });

  return response;
});
