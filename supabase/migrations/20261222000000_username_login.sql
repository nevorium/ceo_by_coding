-- DroneHarvest: login dengan email, username, dan password.
-- Jalankan di Supabase Dashboard → SQL Editor (aman dijalankan ulang), atau `supabase db push`.
--
-- Password tidak disimpan di tabel buatan sendiri. Supabase Auth menyimpannya di
-- auth.users.encrypted_password sebagai hash bcrypt dari kunci turunan password
-- (lihat src/utils/passwordKey.js).

create extension if not exists pgcrypto with schema extensions;

-- ── Username ─────────────────────────────────────────────────────────────
create table if not exists public.usernames (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  created_at timestamptz not null default now()
);
alter table public.usernames enable row level security;
drop policy if exists "usernames: baca milik sendiri" on public.usernames;
create policy "usernames: baca milik sendiri" on public.usernames
  for select to authenticated using (user_id = auth.uid());

-- Username dikirim lewat metadata saat daftar, lalu disimpan otomatis.
create or replace function public.save_new_username()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_username text := lower(trim(new.raw_user_meta_data ->> 'username'));
begin
  if v_username <> '' then
    insert into public.usernames (user_id, username) values (new.id, v_username);
  end if;
  return new;
end;
$$;

drop trigger if exists save_new_username on auth.users;
create trigger save_new_username after insert on auth.users
  for each row execute function public.save_new_username();

-- ── Cek ketersediaan username (form daftar) ──────────────────────────────
create or replace function public.is_username_available(p_username text)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.usernames where username = lower(trim(p_username)));
$$;

-- ── Login pakai username ─────────────────────────────────────────────────
-- Email hanya dikembalikan kalau password cocok, jadi orang lain tidak bisa
-- mengintip email dari username. Setelah 5 kali salah, login lewat username
-- dikunci 15 menit (login lewat email tetap bisa).
create table if not exists public.username_login_failures (
  username     text primary key references public.usernames (username) on delete cascade,
  failures     int not null default 1,
  last_failure timestamptz not null default now()
);
alter table public.username_login_failures enable row level security; -- tanpa policy: hanya fungsi di bawah

create or replace function public.email_for_username_login(p_username text, p_password_key text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_username text := lower(trim(p_username));
  v_email    text;
  v_hash     text;
  v_attempt  int;
begin
  select u.email, u.encrypted_password into v_email, v_hash
  from public.usernames n join auth.users u on u.id = n.user_id
  where n.username = v_username;

  if v_email is null or coalesce(v_hash, '') = '' then
    return null;
  end if;

  -- Hitung percobaan dulu (row lock: percobaan paralel antre), hapus lagi kalau berhasil.
  insert into public.username_login_failures as f (username) values (v_username)
  on conflict (username) do update set
    failures = case when f.last_failure > now() - interval '15 minutes' then f.failures + 1 else 1 end,
    last_failure = now()
  returning failures into v_attempt;

  if v_attempt > 5 then
    -- Exception membatalkan update di atas, jadi kunci tetap lepas 15 menit setelah gagal ke-5.
    raise exception 'Terlalu banyak percobaan. Coba lagi 15 menit lagi, atau login pakai email.';
  end if;

  if extensions.crypt(p_password_key, v_hash) = v_hash then
    delete from public.username_login_failures where username = v_username;
    return v_email;
  end if;

  return null;
end;
$$;

revoke execute on function public.is_username_available(text) from public;
revoke execute on function public.email_for_username_login(text, text) from public;
grant execute on function public.is_username_available(text) to anon, authenticated;
grant execute on function public.email_for_username_login(text, text) to anon, authenticated;

-- ── Cloud save (tabel yang dipakai CloudSaveSystem) ──────────────────────
create table if not exists public.user_saves (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  profile_data jsonb,
  scripts_data jsonb,
  updated_at   timestamptz not null default now()
);
alter table public.user_saves enable row level security;
drop policy if exists "user_saves: milik sendiri" on public.user_saves;
create policy "user_saves: milik sendiri" on public.user_saves
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
