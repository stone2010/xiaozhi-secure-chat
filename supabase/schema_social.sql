-- 小智密聊：账号、好友、设备配对与消息权限

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[A-Za-z0-9_]{3,20}$'),
  display_name text not null default '',
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "Profiles readable by users" on public.profiles;
create policy "Profiles readable by users" on public.profiles for select to authenticated using (true);
drop policy if exists "Users insert own profile" on public.profiles;
create policy "Users insert own profile" on public.profiles for insert to authenticated with check (auth.uid() = id);
drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile" on public.profiles for update to authenticated using (auth.uid() = id) with check (auth.uid() = id);

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  base text;
  candidate text;
begin
  base := coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1), 'user');
  base := regexp_replace(base, '[^A-Za-z0-9_]', '', 'g');
  if length(base) < 3 then base := 'user' || substr(new.id::text, 1, 4); end if;
  base := left(base, 20);
  candidate := base;
  while exists (select 1 from public.profiles where username = candidate) loop
    candidate := left(base, 15) || '_' || substr(new.id::text, 1, 4);
  end loop;
  insert into public.profiles (id, username, display_name)
  values (new.id, candidate, coalesce(new.raw_user_meta_data->>'display_name', candidate))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create table if not exists public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references public.profiles(id) on delete cascade,
  to_user uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','rejected')),
  created_at timestamptz not null default now(),
  unique (from_user, to_user)
);
alter table public.friend_requests enable row level security;
drop policy if exists "Read own friend requests" on public.friend_requests;
create policy "Read own friend requests" on public.friend_requests for select to authenticated using (auth.uid() in (from_user, to_user));
drop policy if exists "Send friend request" on public.friend_requests;
create policy "Send friend request" on public.friend_requests for insert to authenticated with check (auth.uid() = from_user);
drop policy if exists "Respond friend request" on public.friend_requests;
create policy "Respond friend request" on public.friend_requests for update to authenticated using (auth.uid() = to_user) with check (auth.uid() = to_user);

create table if not exists public.friends (
  user_a uuid not null references public.profiles(id) on delete cascade,
  user_b uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
alter table public.friends enable row level security;
drop policy if exists "Read own friends" on public.friends;
create policy "Read own friends" on public.friends for select to authenticated using (auth.uid() in (user_a, user_b));
drop policy if exists "Create own friendship" on public.friends;
create policy "Create own friendship" on public.friends for insert to authenticated with check (auth.uid() in (user_a, user_b));
drop policy if exists "Delete own friendship" on public.friends;
create policy "Delete own friendship" on public.friends for delete to authenticated using (auth.uid() in (user_a, user_b));

create table if not exists public.pairing_codes (
  code text primary key check (code ~ '^[0-9]{4}$'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.pairing_codes enable row level security;
drop policy if exists "Read own pairing codes" on public.pairing_codes;
create policy "Read own pairing codes" on public.pairing_codes for select to authenticated using (auth.uid() = user_id);
drop policy if exists "Create own pairing codes" on public.pairing_codes;
create policy "Create own pairing codes" on public.pairing_codes for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "Delete own pairing codes" on public.pairing_codes;
create policy "Delete own pairing codes" on public.pairing_codes for delete to authenticated using (auth.uid() = user_id);

-- Messages: authenticated users only, limited to global room or own DM rooms.
alter table public.messages drop column if exists sender_name;
alter table public.messages add column sender_name text;
alter table public.messages drop constraint if exists messages_sender_check;
alter table public.messages add constraint messages_sender_check check (sender <> '');
drop policy if exists "Allow anon read room messages" on public.messages;
drop policy if exists "Allow anon insert room messages" on public.messages;
drop policy if exists "Read allowed rooms" on public.messages;
create policy "Read allowed rooms" on public.messages for select to authenticated
  using (room_id = 'main-room' or (room_id like 'dm:%' and room_id like '%' || auth.uid()::text || '%'));
drop policy if exists "Send own messages" on public.messages;
create policy "Send own messages" on public.messages for insert to authenticated with check (auth.uid() = sender::uuid);

do $$
begin
  alter publication supabase_realtime add table public.friend_requests;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.friends;
exception when duplicate_object then null;
end $$;
