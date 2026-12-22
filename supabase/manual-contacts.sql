create table public.crm_manual_contacts (
 id uuid primary key,
 owner_id uuid not null references public.crm_staff(id),
 contact_name text not null default '' check (length(contact_name) <= 120),
 phone text not null check (length(phone) between 5 and 30),
 status text not null check (status in ('Interested','Not interested')),
 next_callback timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index crm_manual_contacts_owner_callback_idx on public.crm_manual_contacts(owner_id,next_callback);
alter table public.crm_manual_contacts enable row level security;
revoke all on public.crm_manual_contacts from public, anon, authenticated;
grant select, insert, update on public.crm_manual_contacts to service_role;
