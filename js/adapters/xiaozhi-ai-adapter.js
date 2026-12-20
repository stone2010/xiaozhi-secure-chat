/**
 * XiaoZhi free AI text adapter.
 * Calls a Supabase Edge Function that speaks the official device WebSocket
 * protocol server-side and returns only the assistant's reply text.
 */
export class XiaoZhiAIAdapter {
  constructor(endpoint, apiKey) {
    this.endpoint = endpoint;
    this.apiKey = apiKey;
  }

  async ask(text, history = []) {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: this.apiKey,
      },
      body: JSON.stringify({ text, history }),
    });

    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error("小智服务返回了无效响应");
    }

    if (!response.ok || !data?.ok) {
      throw new Error(data?.error || `小智服务请求失败 (${response.status})`);
    }
    return cleanReply(data.reply || "");
  }
}

// Hide any raw tool-call or system-style lines the upstream model may leak.
function isInternalLine(line) {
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

function cleanReply(text) {
  return String(text || "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<\|[^|]*\|>/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isInternalLine(line))
    .join("\n")
    .trim();
}
