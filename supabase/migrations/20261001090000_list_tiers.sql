-- =====================================================================
-- pe-intelligence :: 0031 tiers, and the ranking snapshot, on a list
-- =====================================================================
-- The Ardent ICS template is organised in Tier 1 / Tier 2 / Tier 3 blocks,
-- each with its own subtotal row, and the Summary of Pipeline tab counts by
-- tier. So a list member is not simply in or out — it sits in a tier, and the
-- export cannot be built without one.
--
-- The score and the rationale are SNAPSHOTTED rather than recomputed. The
-- ranker will move; a list that went to a client has to keep saying what it
-- said at the time, and "Rationale for Investment" is a column the client
-- reads. Recomputing it on export would quietly rewrite history.

alter table public.investor_list_members
  add column if not exists tier          smallint not null default 1
    check (tier between 1 and 3),
  add column if not exists rank_position integer,
  add column if not exists score         numeric(6,4),
  add column if not exists rationale     text;

comment on column public.investor_list_members.tier is
  'Ardent ICS tier, 1-3. The export groups the Control Sheet by this and the '
  'Summary of Pipeline counts by it.';

comment on column public.investor_list_members.rationale is
  'Why this fund is on this list, as at the moment it was added. Becomes the '
  'template''s "Rationale for Investment" column. Snapshotted, never recomputed.';

create index if not exists investor_list_members_tier_idx
  on public.investor_list_members (list_id, tier, rank_position);

-- ---------------------------------------------------------------------
-- Both views, in dependency order.
--
-- v_investor_lists selects member_count out of v_investor_list_members, so
-- dropping the members view alone fails with DependentObjectsStillExist. The
-- dependent goes first and is rebuilt after — unchanged, but it has to be
-- restated because dropping it is the only way to get at the one beneath.
-- ---------------------------------------------------------------------
drop view if exists public.v_investor_lists;
drop view if exists public.v_investor_list_members;

create view public.v_investor_list_members as
select
  m.list_id, m.company_id, c.legal_name, m.note, m.added_at,
  m.tier, m.rank_position, m.score, m.rationale,
  '{}'::text[] as stages
from public.investor_list_members m
join public.companies c on c.id = m.company_id
union all
select
  l.id, o.investor_company_id, c.legal_name, null, min(o.created_at),
  1::smallint, null::integer, null::numeric(6,4), null::text,
  array_agg(distinct o.stage order by o.stage)
from public.investor_lists l
join public.mandate_investor_outcomes o on o.mandate_id = l.mandate_id
join public.companies c on c.id = o.investor_company_id
where l.origin = 'ics'
group by l.id, o.investor_company_id, c.legal_name;

comment on view public.v_investor_list_members is
  'Members of every list, analyst-built and historical alike. stages is empty '
  'for an analyst list and carries the ICS outcome stages for a historical one.';

create view public.v_investor_lists as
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

comment on view public.v_investor_lists is
  'The Library index: one row per list with its size, so the screen is one read.';
