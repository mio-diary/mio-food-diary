-- 补丁：给 anon / authenticated 添加表级权限。
-- 在 Supabase Dashboard → SQL Editor 里粘贴运行一次即可。
-- RLS 策略仍然生效，authenticated 也只能操作 user_id = auth.uid() 的行。

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.entries to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.visits to authenticated;
grant insert on public.visits to anon, authenticated;
