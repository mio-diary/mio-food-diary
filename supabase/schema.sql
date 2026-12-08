-- ============================================================
-- Mio 的美食日记 · Supabase 初始化脚本
-- 用法：Supabase Dashboard → SQL Editor → 新建查询 → 整段粘贴 → Run
-- 可重复执行（幂等），不会删除已有数据。
-- ============================================================

-- ------------------------------------------------------------
-- 1. profiles：每个账号一行（昵称、语言）
-- ------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) <= 40),
  language text not null default 'zh' check (char_length(language) <= 10),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 注册后自动建 profile；昵称默认取邮箱 @ 前面的部分
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), split_part(new.email, '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------
-- 2. entries：每顿饭一条（照片文件放 Storage，这里只存路径）
-- ------------------------------------------------------------
create table if not exists public.entries (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,
  slot int not null default 0 check (slot between 0 and 2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rating int not null default 0 check (rating between 0 and 5),
  review text not null default '' check (char_length(review) <= 300),
  food_crop jsonb,
  memory_note text not null default '' check (char_length(memory_note) <= 300),
  watching_note text not null default '' check (char_length(watching_note) <= 300),
  place jsonb,
  food_path text,
  memory_paths text[] not null default '{}',
  watching_path text
);

create index if not exists entries_user_date_idx
  on public.entries (user_id, date);

alter table public.entries enable row level security;

drop policy if exists "entries_select_own" on public.entries;
create policy "entries_select_own" on public.entries
  for select to authenticated
  using (auth.uid() = user_id);

drop policy if exists "entries_insert_own" on public.entries;
create policy "entries_insert_own" on public.entries
  for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "entries_update_own" on public.entries;
create policy "entries_update_own" on public.entries
  for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "entries_delete_own" on public.entries;
create policy "entries_delete_own" on public.entries
  for delete to authenticated
  using (auth.uid() = user_id);

-- updated_at 自动刷新
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists entries_touch_updated_at on public.entries;
create trigger entries_touch_updated_at
  before update on public.entries
  for each row execute function public.touch_updated_at();

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- ------------------------------------------------------------
-- 3. visits：访问记录（游客也记；只有站长能在 Dashboard 看全部）
-- ------------------------------------------------------------
create table if not exists public.visits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  visitor_id text check (char_length(visitor_id) <= 64),
  screen text check (char_length(screen) <= 40),
  path text check (char_length(path) <= 300),
  referrer text check (char_length(referrer) <= 500),
  user_agent text check (char_length(user_agent) <= 500),
  language text check (char_length(language) <= 20),
  timezone text check (char_length(timezone) <= 60),
  created_at timestamptz not null default now()
);

create index if not exists visits_created_at_idx
  on public.visits (created_at desc);

alter table public.visits enable row level security;

-- 游客（anon）和登录用户都可以写一条；游客不能伪造 user_id
drop policy if exists "visits_insert_anyone" on public.visits;
create policy "visits_insert_anyone" on public.visits
  for insert to anon, authenticated
  with check (user_id is null or user_id = auth.uid());

-- 登录用户只能看自己的访问记录；站长在 Dashboard（service role）能看全部
drop policy if exists "visits_select_own" on public.visits;
create policy "visits_select_own" on public.visits
  for select to authenticated
  using (auth.uid() = user_id);

grant insert on public.visits to anon, authenticated;

-- ------------------------------------------------------------
-- 4. 表级权限（除了 RLS，anon/authenticated 还需要表 grant）
-- ------------------------------------------------------------
grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.entries to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.visits to authenticated;
grant insert on public.visits to anon, authenticated;

-- ------------------------------------------------------------
-- 5. Storage：private 桶 food-photos，路径 {user_id}/{entry_id}/...
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('food-photos', 'food-photos', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "food_photos_select_own" on storage.objects;
create policy "food_photos_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'food-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "food_photos_insert_own" on storage.objects;
create policy "food_photos_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'food-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "food_photos_update_own" on storage.objects;
create policy "food_photos_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'food-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'food-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "food_photos_delete_own" on storage.objects;
create policy "food_photos_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'food-photos'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================================
-- 完成。表：profiles / entries / visits；桶：food-photos（私有）
-- ============================================================
