-- Move the policy helper functions out of the API-exposed `public` schema.
-- Supabase's security advisor flags SECURITY DEFINER functions in `public`
-- because the REST API lets anyone call them (/rest/v1/rpc/...). They only
-- ever answered about the caller's own access, but they have no business
-- being API endpoints. In a private schema the policies still use them;
-- the API cannot reach them.

create schema if not exists studio_private;
revoke all on schema studio_private from public;
grant usage on schema studio_private to authenticated;

create or replace function studio_private.role(pid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select m.role from public.studio_members m
  where m.project_id = pid and m.email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;
create or replace function studio_private.is_owner(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.studio_projects p where p.id = pid and p.owner = auth.uid())
$$;
revoke all on function studio_private.role(uuid) from public;
revoke all on function studio_private.is_owner(uuid) from public;
grant execute on function studio_private.role(uuid) to authenticated;
grant execute on function studio_private.is_owner(uuid) to authenticated;

-- Same rules as before, now through the private helpers.
drop policy if exists "read own or shared" on public.studio_projects;
create policy "read own or shared" on public.studio_projects for select to authenticated
  using (owner = (select auth.uid()) or studio_private.role(id) is not null);
drop policy if exists "save own or as editor" on public.studio_projects;
create policy "save own or as editor" on public.studio_projects for update to authenticated
  using (owner = (select auth.uid()) or studio_private.role(id) = 'editor')
  with check (owner = (select auth.uid()) or studio_private.role(id) = 'editor');

drop policy if exists "owner manages, members see themselves" on public.studio_members;
create policy "owner manages, members see themselves" on public.studio_members for select to authenticated
  using (studio_private.is_owner(project_id) or email = lower(coalesce((select auth.jwt()) ->> 'email', '')));
drop policy if exists "owner adds" on public.studio_members;
create policy "owner adds" on public.studio_members for insert to authenticated
  with check (studio_private.is_owner(project_id));
drop policy if exists "owner changes" on public.studio_members;
create policy "owner changes" on public.studio_members for update to authenticated
  using (studio_private.is_owner(project_id)) with check (studio_private.is_owner(project_id));
drop policy if exists "owner removes, members leave" on public.studio_members;
create policy "owner removes, members leave" on public.studio_members for delete to authenticated
  using (studio_private.is_owner(project_id) or email = lower(coalesce((select auth.jwt()) ->> 'email', '')));

drop function if exists public.studio_role(uuid);
drop function if exists public.studio_is_owner(uuid);
