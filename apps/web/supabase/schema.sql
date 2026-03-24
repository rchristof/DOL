create table if not exists public.vaults (
  vault_id text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  display_name text not null,
  passphrase_verifier text not null,
  recovery_verifier text not null,
  created_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.vault_wrapped_keys (
  vault_id text primary key references public.vaults(vault_id) on delete cascade,
  wrapped_keys jsonb not null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.vault_devices (
  vault_id text not null references public.vaults(vault_id) on delete cascade,
  device_id text not null,
  device_name text not null,
  token_hash text not null,
  created_at timestamptz not null default timezone('utc', now()),
  last_seen_at timestamptz not null default timezone('utc', now()),
  primary key (vault_id, device_id)
);

create unique index if not exists vault_devices_token_hash_idx on public.vault_devices (vault_id, token_hash);

create table if not exists public.vault_files_current (
  vault_id text not null references public.vaults(vault_id) on delete cascade,
  file_id text not null,
  revision integer not null,
  sync_hash text not null,
  size integer not null,
  is_deleted boolean not null default false,
  ciphertext text,
  nonce text,
  updated_by_device text not null,
  updated_at timestamptz not null,
  primary key (vault_id, file_id)
);

alter table public.vaults enable row level security;
alter table public.vault_wrapped_keys enable row level security;
alter table public.vault_devices enable row level security;
alter table public.vault_files_current enable row level security;

drop policy if exists "vault owners can read vaults" on public.vaults;
create policy "vault owners can read vaults"
on public.vaults
for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "vault owners can read wrapped keys" on public.vault_wrapped_keys;
create policy "vault owners can read wrapped keys"
on public.vault_wrapped_keys
for select
to authenticated
using (
  exists (
    select 1
    from public.vaults
    where public.vaults.vault_id = vault_wrapped_keys.vault_id
      and public.vaults.user_id = (select auth.uid())
  )
);

drop policy if exists "vault owners can read devices" on public.vault_devices;
create policy "vault owners can read devices"
on public.vault_devices
for select
to authenticated
using (
  exists (
    select 1
    from public.vaults
    where public.vaults.vault_id = vault_devices.vault_id
      and public.vaults.user_id = (select auth.uid())
  )
);

drop policy if exists "vault owners can read files" on public.vault_files_current;
create policy "vault owners can read files"
on public.vault_files_current
for select
to authenticated
using (
  exists (
    select 1
    from public.vaults
    where public.vaults.vault_id = vault_files_current.vault_id
      and public.vaults.user_id = (select auth.uid())
  )
);
