// WebSocket proxy for XiaoZhi native voice calls.
// Mirrors the official xiaozhi-esp32-server web test client:
//   - OTA request obtains websocket URL + token
//   - Browser connects here (cannot set custom WS headers itself)
//   - This function connects upstream with the required headers and relays
//     raw Opus packets (16 kHz mono, 60 ms) and JSON control messages both ways.

import WebSocket from "npm:ws@8";

const DEVICE_ID = "02:00:00:00:00:01";
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const OTA_URL = "https://api.tenclass.net/xiaozhi/ota/";

function otaBody() {
  return {
    version: 0,
    uuid: "",
    application: {
      name: "xiaozhi-web-test",
      version: "1.0.0",
      compile_time: "2025-04-16 10:00:00",
      idf_version: "4.4.3",
      elf_sha256: "1234567890abcdef1234567890abcdef1234567890abcdef",
    },
    ota: { label: "xiaozhi-web-test" },
    board: {
      type: "xiaozhi-web-test",
      ssid: "xiaozhi-web-test",
      rssi: 0,
      channel: 0,
      ip: "192.168.1.1",
      mac: DEVICE_ID,
    },
    flash_size: 0,
    minimum_free_heap_size: 0,
    mac_address: DEVICE_ID,
    chip_model_name: "",
    chip_info: { model: 0, cores: 0, revision: 0, features: 0 },
    partition_table: [{ label: "", type: 0, subtype: 0, address: 0, size: 0 }],
  };
}

async function getBridgeConfig() {
  const res = await fetch(OTA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Device-Id": DEVICE_ID,
      "Client-Id": CLIENT_ID,
    },
    body: JSON.stringify(otaBody()),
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

  browser.onmessage = (event) => {
    if (closed) return;
    if (typeof event.data === "string") {
      let parsed: unknown;
      try { parsed = JSON.parse(event.data); } catch { notify("消息格式错误"); return; }
      // The proxy owns the upstream hello (it must add the device identity and
      // negotiated audio format). Forwarding the browser hello would create a
      // duplicate upstream session with two competing audio streams.
      if ((parsed as { type?: string })?.type === "hello") return;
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

    // The official web client appends auth/device fields to the WS URL
    // because browsers cannot set custom handshake headers.
    const url = new URL(cfg.url);
    const token = cfg.token.startsWith("Bearer ") ? cfg.token : `Bearer ${cfg.token}`;
    url.searchParams.append("authorization", token);
    url.searchParams.append("device-id", DEVICE_ID);
    url.searchParams.append("client-id", CLIENT_ID);

    upstream = new WebSocket(url.toString(), {
      headers: {
        Authorization: token,
        "Protocol-Version": "1",
        "Device-Id": DEVICE_ID,
        "Client-Id": CLIENT_ID,
        "User-Agent": "xiaozhi-web-test/1.0.0",
      },
    });

    upstream.on("open", () => {
      // The free XiaoZhi server ignores PCM negotiation and always echoes
      // Opus. Its decoder expects 16 kHz mono, 60 ms Opus packets, so hello
      // must declare exactly that format.
      upstream?.send(JSON.stringify({
        type: "hello",
        version: 1,
        device_id: DEVICE_ID,
        device_name: "xiaozhi-web-test",
        device_mac: DEVICE_ID,
        token: cfg.token,
        transport: "websocket",
        features: { mcp: true, emoji: false },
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
      if (closed || browser.readyState !== 1) return;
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
