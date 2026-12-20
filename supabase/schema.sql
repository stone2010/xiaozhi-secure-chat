-- =========================================================
-- XiaoZhi Link · Supabase 数据库初始化脚本
-- 在 Supabase Dashboard -> SQL Editor 中粘贴并运行即可
-- =========================================================

-- 1. 加密消息表（所有正文均为前端 AES-256-GCM 加密后的 ciphertext）
create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  room_id text not null default 'main-room',
  sender text not null check (sender in ('me', 'collaborator', 'friend', 'system')),
  type text not null default 'text' check (type in ('text', 'voice', 'call_signal')),
  alg text not null default 'AES-256-GCM',
  iv text not null,
  ciphertext text not null,
  device_id text,
  created_at timestamptz not null default now()
);

create index if not exists idx_messages_room_created
  on public.messages (room_id, created_at asc);

-- 2. 启用行级安全 (RLS)
alter table public.messages enable row level security;

-- 原型期快速联调策略（生产环境建议接入 Supabase Auth 后收紧策略）
drop policy if exists "Allow anon read room messages" on public.messages;
create policy "Allow anon read room messages"
  on public.messages for select
  using (true);

drop policy if exists "Allow anon insert room messages" on public.messages;
create policy "Allow anon insert room messages"
  on public.messages for insert
  with check (true);

-- 3. 启用 Supabase Realtime 订阅
alter publication supabase_realtime add table public.messages;

-- 提示：
--   - 语音通话 WebRTC 信令 (offer / answer / ice / hangup) 通过 Realtime Broadcast 传输，
--     无需落盘数据库，延迟更低。
--   - 小智机器人桥接服务可使用同一套 room_id + 共享口令解密 TTS 文本并回传 ASR 文本。
