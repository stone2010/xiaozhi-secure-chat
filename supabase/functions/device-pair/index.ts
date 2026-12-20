// Device pairing: exchange a 4-digit code for the account it belongs to.
// Used by ESP devices that cannot sign in with a browser account.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const API = "https://bbfxexlojtsnbzlidnvg.supabase.co/rest/v1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  const key = Deno.env.get("XZ_SECRET_KEY");
  if (!key) return json({ ok: false, error: "服务端密钥未配置" }, 500);

  try {
    const { code } = await req.json();
    if (!/^[0-9]{4}$/.test(String(code || ""))) {
      return json({ ok: false, error: "配对码必须是 4 位数字" }, 400);
    }

    const headers = { apikey: key, "Content-Type": "application/json" };
    const find = await fetch(`${API}/pairing_codes?code=eq.${code}&select=code,user_id,expires_at,used_at`, { headers });
    const rows = await find.json();
    const row = rows?.[0];
    if (!row) return json({ ok: false, error: "配对码无效" }, 404);
    if (row.used_at) return json({ ok: false, error: "配对码已使用" }, 409);
    if (new Date(row.expires_at).getTime() < Date.now()) return json({ ok: false, error: "配对码已过期" }, 410);

    const userRes = await fetch(`${API}/profiles?id=eq.${row.user_id}&select=id,username,display_name`, { headers });
    const users = await userRes.json();
    const profile = users?.[0];

    const upd = await fetch(`${API}/pairing_codes?code=eq.${code}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ used_at: new Date().toISOString() }),
    });
    if (!upd.ok) return json({ ok: false, error: "配对码状态更新失败" }, 500);

    return json({
      ok: true,
      user_id: row.user_id,
      username: profile?.username,
      display_name: profile?.display_name,
      room_id: "main-room",
    });
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
