create table if not exists public.songs (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Untitled Arrangement',
  bpm integer not null default 120 check (bpm between 30 and 300),
  abc_content text not null default '',
  member_ranges jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.songs
  add column if not exists member_ranges jsonb not null default '{}'::jsonb;

grant select, insert, update, delete on table public.songs to anon;

alter table public.songs enable row level security;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'songs'
      and policyname = 'Allow anonymous song access'
  ) then
    create policy "Allow anonymous song access"
      on public.songs
      for all
      to anon
      using (true)
      with check (true);
  end if;
end;
$$;
