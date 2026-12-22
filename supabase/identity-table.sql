-- Deploy only after review. This separate mapping leaves Site bindings unchanged.
create table public.crm_vercel_identities (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  staff_id uuid not null unique references public.crm_staff(id),
  created_at timestamptz not null default now()
);
alter table public.crm_vercel_identities enable row level security;
revoke all on table public.crm_vercel_identities from public, anon, authenticated;
