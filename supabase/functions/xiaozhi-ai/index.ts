// XiaoZhi free model text bridge.
// Browsers cannot set WebSocket headers, so this Edge Function does the
// device-protocol handshake server-side and returns only the reply text.

import WebSocket from "npm:ws@8";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const DEVICE_ID = "02:00:00:00:00:01";
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const OTA_URL = "https://api.tenclass.net/xiaozhi/ota/";

type BridgeConfig = { url: string; token: string };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

async function getBridgeConfig(): Promise<BridgeConfig> {
  const res = await fetch(OTA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Device-Id": DEVICE_ID,
      "Client-Id": CLIENT_ID,
      "User-Agent": "xiaozhi-web-bridge/1.0.0",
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
      application: { name: "xiaozhi-web-bridge", version: "1.0.0" },
      board: { type: "xiaozhi-web-bridge", name: "xiaozhi-web-bridge" },
      protocol: { features: { mcp: false, aec: false } },
    }),
  });
  if (!res.ok) throw new Error(`OTA 配置获取失败 (${res.status})`);
  const data = await res.json();
  if (!data?.websocket?.url || !data?.websocket?.token) {
    throw new Error("OTA 响应缺少 WebSocket 配置");
  }
  return data.websocket as BridgeConfig;
}

function isInternalLine(line: string): boolean {
  if (!line) return true;
  if (line.startsWith("%")) return true;
  if (/^<\/?tool_call\b/i.test(line)) return true;
  if (/^(?:system|assistant|user|developer)\s*[:：]/i.test(line)) return true;
  if (/^(?:系统|助手|用户|开发者)(?:提示词?|消息|指令)?\s*[:：]/.test(line)) return true;
  if (/^(?:工具调用|调用工具|工具结果|系统提示|系统消息|思考过程)\s*[:：]?/.test(line)) return true;
  if (/^(?:thought|action|action input|observation|tool call)\s*[:：]/i.test(line)) return true;
  if (/^```/.test(line)) return true;
  if (/^[a-zA-Z_][A-Za-z0-9_]*\s*\(.*\)\s*;?$/.test(line)) return true;
  if (/^(?:get|set|search|query|call|invoke|use)_[a-z0-9_]+\b/i.test(line)) return true;
  if (/^\{.*"(?:name|arguments|tool|function|parameters)"\s*:/i.test(line)) return true;
  return false;
}

function cleanReply(text: string): string {
  const withoutToolBlocks = String(text || "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<\|[^|]*\|>/g, "");
  return withoutToolBlocks
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isInternalLine(line))
    .join("\n")
    .trim();
}

function askXiaoZhi(text: string, timeoutMs = 45000): Promise<string> {
  return new Promise(async (resolve, reject) => {
    let ws: InstanceType<typeof WebSocket> | null = null;
    let settled = false;
    let greeted = false;
    const sentences: string[] = [];

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* ignore */ }
      if (err) reject(err);
      else resolve(sentences.join("\n").trim());
    };

    const timer = setTimeout(() => finish(new Error("小智回复超时，请重试")), timeoutMs);

    try {
      const cfg = await getBridgeConfig();
      ws = new WebSocket(cfg.url, {
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          "Protocol-Version": "1",
          "Device-Id": DEVICE_ID,
          "Client-Id": CLIENT_ID,
          "User-Agent": "xiaozhi-web-bridge/1.0.0",
        },
      });

      ws.on("open", () => {
        ws?.send(JSON.stringify({
          type: "hello",
          version: 1,
          transport: "websocket",
          features: { mcp: false, aec: false },
          audio_params: { format: "opus", sample_rate: 16000, channels: 1, frame_duration: 60 },
        }));
      });

      ws.on("message", (raw: unknown, isBinary: boolean) => {
        if (isBinary) return; // TTS audio frames are not needed for text chat.
        let msg: Record<string, unknown>;
        try { msg = JSON.parse(String(raw)); } catch { return; }

        if (msg.type === "hello" && !greeted) {
          greeted = true;
          ws?.send(JSON.stringify({
            type: "listen",
            state: "detect",
            mode: "manual",
            text,
          }));
          return;
        }

        if (msg.type === "tts" && msg.state === "sentence_start" && typeof msg.text === "string") {
          const cleaned = cleanReply(msg.text);
          if (cleaned) sentences.push(cleaned);
          return;
        }

        if (msg.type === "tts" && msg.state === "stop") {
          finish();
        }
      });

      ws.on("error", (err: Error) => finish(err));
      ws.on("close", () => finish());
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "Method not allowed" }, 405);
  }

  try {
    const body = await req.json();
    const text = String(body?.text || "").trim();
    if (!text) return json({ ok: false, error: "缺少消息内容" }, 400);
    if (text.length > 2000) return json({ ok: false, error: "消息过长" }, 400);

    // The official protocol only accepts short wake-word-like text here.
    // Longer prompts are rejected by the server, so pass the user text as-is.
    const reply = await askXiaoZhi(text);
    return json({ ok: true, reply: reply || "抱歉，我这次没说出话来，请再问一遍。" });
  } catch (err) {
    return json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      500,
    );
  }
});
