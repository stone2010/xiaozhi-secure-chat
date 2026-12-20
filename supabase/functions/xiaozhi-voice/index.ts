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

  const shutdown = () => {
    if (closed) return;
    closed = true;
    try { upstream?.close(); } catch { /* ignore */ }
    try { browser.close(); } catch { /* ignore */ }
  };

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
    });

    upstream.on("message", (raw: unknown, isBinary: boolean) => {
      if (closed || browser.readyState !== 1) return; // 1 = OPEN
      try {
        if (isBinary) browser.send(new Uint8Array(raw as ArrayBuffer));
        else browser.send(String(raw));
      } catch { shutdown(); }
    });

    upstream.on("close", shutdown);
    upstream.on("error", shutdown);

    browser.onmessage = (event) => {
      if (closed || !upstream || upstream.readyState !== WebSocket.OPEN) return;
      try {
        if (typeof event.data === "string") upstream.send(event.data);
        else upstream.send(new Uint8Array(event.data as ArrayBuffer));
      } catch { shutdown(); }
    };
    browser.onclose = shutdown;
    browser.onerror = shutdown;
  })().catch(() => shutdown());

  return response;
});
