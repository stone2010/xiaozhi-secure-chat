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
    return data.reply || "";
  }
}
