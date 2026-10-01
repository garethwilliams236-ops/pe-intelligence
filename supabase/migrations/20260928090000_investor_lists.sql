-- =====================================================================
-- pe-intelligence :: 0030 the Library — saved investor lists
-- =====================================================================
-- "B Online Series B List - 2026": the book, filtered, with a human deciding
-- fund by fund who is actually in. That is the Investor Control Sheet, and
-- automating the filtering step is what this whole project is for.
--
-- Forty-three of these already exist. WP6 loaded the Distribution folders into
-- mandates + mandate_investor_outcomes — 1,712 rows of who Ardent actually
-- approached, going back to 2014. They are Investor Lists that have never had
-- a screen. So the Library holds both, and the two are ONE concept.
--
-- The historical ones are NOT copied in. A list whose origin is 'ics' keeps
-- mandate_investor_outcomes as its source of truth and reads through the view
-- below; copying 1,712 rows would create a second answer to "who was on the
-- Fenwick list" that could drift from the first. New lists own their rows.
-- Both read identically through v_investor_list_members, so no screen has to
-- know which kind it is looking at.

create table if not exists public.investor_lists (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  description  text,

  -- Set for the historical ICS lists, and available to a new list that is
  -- later attached to a real mandate. Null is the ordinary case: a list is
  -- allowed to exist before anyone has opened a client file for it.
  mandate_id   uuid references public.mandates(id) on delete set null,

  -- 'analyst' — built here by ticking boxes. 'ics' — loaded from a
  -- Distribution folder, read-only, members come from the outcomes table.
  origin       text not null default 'analyst'
                 check (origin in ('analyst', 'ics')),

  -- The filters the list was drawn with, verbatim. Six months on, "why is
  -- Apax not on this" is answerable: either it failed the filter or somebody
  -- unticked it, and those are different conversations.
  filters      jsonb not null default '{}'::jsonb,

  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  archived_at  timestamptz,

  constraint investor_lists_name_not_blank check (btrim(name) <> '')
);

create unique index if not exists investor_lists_name_uniq
  on public.investor_lists (lower(btrim(name))) where archived_at is null;

create index if not exists investor_lists_mandate_idx
  on public.investor_lists (mandate_id) where mandate_id is not null;

comment on table public.investor_lists is
  'The Library. A named, saved selection of investors — Ardent''s Investor '
  'Control Sheet for a mandate. origin ''ics'' means it came from a '
  'Distribution folder and its members live in mandate_investor_outcomes.';

comment on column public.investor_lists.filters is
  'The Bible filters the list was drawn with. Kept so a list can say HOW it '
  'was drawn, not only what came out.';

drop trigger if exists investor_lists_set_updated_at on public.investor_lists;
create trigger investor_lists_set_updated_at
  before update on public.investor_lists
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- Membership, for analyst-built lists.
--
-- `note` is per fund per list, because the reason Apax is on the B Online list
-- is not the reason Apax is on any other one.
-- ---------------------------------------------------------------------
create table if not exists public.investor_list_members (
  list_id     uuid not null references public.investor_lists(id) on delete cascade,
  company_id  uuid not null references public.investors(company_id) on delete cascade,
  note        text,
  added_by    uuid references public.profiles(id) on delete set null,
  added_at    timestamptz not null default now(),
  primary key (list_id, company_id)
);

create index if not exists investor_list_members_company_idx
  on public.investor_list_members (company_id);

-- A historical list is a record of what happened, not a working document.
-- Enforced here rather than only in the API: the service-role key bypasses
-- RLS, so a route that forgot to check would otherwise rewrite history.
create or replace function public.reject_ics_list_edit()
returns trigger language plpgsql as $$
declare
  o text;
begin
  select origin into o from public.investor_lists
   where id = coalesce(new.list_id, old.list_id);
  if o = 'ics' then
    raise exception
      'That list came from a Distribution folder and is a record of what '
      'happened. Duplicate it to build on it.';
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists investor_list_members_guard on public.investor_list_members;
create trigger investor_list_members_guard
  before insert or update or delete on public.investor_list_members
  for each row execute function public.reject_ics_list_edit();

-- ---------------------------------------------------------------------
-- Every list's members, whichever kind it is.
--
-- The ICS arm reads mandate_investor_outcomes, which has one row per investor
-- PER STAGE — approached, nda, declined. A list wants the investor once, so
-- the stages collapse into an array and the furthest one reached becomes the
-- note. That is the most useful thing a historical list can tell you.
-- ---------------------------------------------------------------------
create or replace view public.v_investor_list_members as
select
  m.list_id,
  m.company_id,
  c.legal_name,
  m.note,
  m.added_at,
  '{}'::text[] as stages
from public.investor_list_members m
join public.companies c on c.id = m.company_id
union all
select
  l.id           as list_id,
  o.investor_company_id as company_id,
  c.legal_name,
  null           as note,
  min(o.created_at) as added_at,
  array_agg(distinct o.stage order by o.stage) as stages
from public.investor_lists l
join public.mandate_investor_outcomes o on o.mandate_id = l.mandate_id
join public.companies c on c.id = o.investor_company_id
where l.origin = 'ics'
group by l.id, o.investor_company_id, c.legal_name;

comment on view public.v_investor_list_members is
  'Members of every list, analyst-built and historical alike, so no screen has '
  'to know which kind it is reading. `stages` is empty for an analyst list and '
  'carries the ICS outcome stages for a historical one.';

-- The Library index: one row per list with its size, so the screen is one read.
create or replace view public.v_investor_lists as
select
  l.id,
  l.name,
  l.description,
  l.origin,
  l.mandate_id,
  l.filters,
  l.created_at,
  l.updated_at,
  l.archived_at,
  p.email as created_by_email,
  cl.name as client_name,
  md.code as mandate_code,
  (select count(*) from public.v_investor_list_members v where v.list_id = l.id)
    as member_count
from public.investor_lists l
left join public.profiles p on p.id = l.created_by
left join public.mandates md on md.id = l.mandate_id
left join public.clients cl on cl.id = md.client_id;

-- ---------------------------------------------------------------------
-- Backfill: one Library entry per historical ICS mandate.
--
-- Named from the client and the mandate, because "Fenwick" on its own is not
-- a list name you can find again in three years. Mandates with no outcomes
-- are skipped — an empty list is noise in a library.
-- ---------------------------------------------------------------------
insert into public.investor_lists (name, mandate_id, origin, description)
select
  trim(coalesce(cl.name || ' — ', '') || md.name)
    || ' (' || to_char(coalesce(
         (select min(o2.outcome_date) from public.mandate_investor_outcomes o2
           where o2.mandate_id = md.id),
         md.created_at::date), 'YYYY') || ')' as name,
  md.id,
  'ics',
  'Loaded from the Distribution folder. A record of who was actually '
    || 'approached, not a working list.'
from public.mandates md
left join public.clients cl on cl.id = md.client_id
where exists (select 1 from public.mandate_investor_outcomes o
               where o.mandate_id = md.id)
  and not exists (select 1 from public.investor_lists l
                   where l.mandate_id = md.id and l.origin = 'ics')
on conflict do nothing;

alter table public.investor_lists enable row level security;
alter table public.investor_list_members enable row level security;

drop policy if exists investor_lists_read on public.investor_lists;
create policy investor_lists_read on public.investor_lists
  for select to authenticated using (true);

drop policy if exists investor_list_members_read on public.investor_list_members;
create policy investor_list_members_read on public.investor_list_members
  for select to authenticated using (true);
