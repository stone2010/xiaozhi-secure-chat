// Username + password login.
// Supabase Auth only signs in by email, so this function resolves a username
// to its email server-side with the service key and never exposes the email
// to the browser. The password is verified by Supabase Auth itself.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const API = "https://bbfxexlojtsnbzlidnvg.supabase.co/rest/v1";
const AUTH = "https://bbfxexlojtsnbzlidnvg.supabase.co/auth/v1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const key = Deno.env.get("XZ_SECRET_KEY");
  if (!key) return json({ error: "服务端密钥未配置" }, 500);

  try {
    const { username, password } = await req.json();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(String(username || ""))) {
      return json({ error: "用户名格式不正确" }, 400);
    }
    if (!password) return json({ error: "请输入密码" }, 400);

    const adminHeaders = { apikey: key, Authorization: `Bearer ${key}` };
    const profileRes = await fetch(
      `${API}/profiles?username=eq.${encodeURIComponent(username)}&select=id`,
      { headers: adminHeaders },
    );
    const profiles = await profileRes.json();
    const profileId = profiles?.[0]?.id;
    if (!profileId) return json({ error: "用户名或密码错误" }, 401);

    const userRes = await fetch(`${AUTH}/admin/users/${profileId}`, { headers: adminHeaders });
    if (!userRes.ok) return json({ error: "用户名或密码错误" }, 401);
    const user = await userRes.json();
    if (!user?.email) return json({ error: "该账号没有绑定邮箱" }, 401);

    const tokenRes = await fetch(`${AUTH}/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email, password }),
    });
    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens?.access_token) {
      return json({ error: "用户名或密码错误" }, 401);
    }

    return json({
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_in: tokens.expires_in,
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
