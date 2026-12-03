-- =====================================================================
-- pe-intelligence :: 0033 the queue can propose a fund that does not exist
-- =====================================================================
-- `ics_gap` found 1,518 investor names written onto Ardent's own control sheets
-- that the Bible has never heard of — 192 of them on two or more separate
-- mandates. BGF is on fourteen. Those are not matching failures; nobody ever
-- added them, because `ics_load` can only record an outcome against an
-- investor that already exists.
--
-- They belong in the review queue, not written straight in. But
-- investor_update_proposals.company_id is NOT NULL and references investors,
-- so the queue could only ever propose CHANGES to funds already in the book.
-- This lets it propose a fund's existence.
--
-- The alternative was a second review screen for candidate funds. One queue is
-- better: the accept / amend / reject habit, the audit trail and the "one
-- pending per thing" rule are already right here, and a reviewer should not
-- have to learn two screens to do one job.

alter table public.investor_update_proposals
  alter column company_id drop not null,
  add column if not exists proposed_name text;

comment on column public.investor_update_proposals.proposed_name is
  'For a new_fund proposal: the firm''s name as an analyst wrote it on a '
  'control sheet. Null for every other field, where company_id says which '
  'fund is being changed.';

-- A proposal must be about something. Either it names an existing fund, or it
-- is a new_fund proposal carrying a name — never neither.
do $$ begin
  alter table public.investor_update_proposals
    add constraint investor_update_proposals_has_target
    check (company_id is not null
           or (field = 'new_fund' and btrim(coalesce(proposed_name, '')) <> ''));
exception when duplicate_object then null; end $$;

-- The existing "one pending per (company_id, field)" index does not constrain
-- these: Postgres treats NULLs as distinct in a unique index, so every
-- new_fund row has a company_id of NULL and none of them collide. They need
-- their own rule, on the name, so a second harvest does not stack BGF twice.
create unique index if not exists investor_update_proposals_one_pending_name
  on public.investor_update_proposals (lower(btrim(proposed_name)))
  where status = 'pending' and company_id is null;

-- The view's join has to survive a null company_id, and the UI reads
-- `legal_name` for the heading — which for a new fund is the proposed name.
drop view if exists public.v_pending_proposals;
create view public.v_pending_proposals as
select
  p.*,
  coalesce(c.legal_name, p.proposed_name) as legal_name,
  c.website
from public.investor_update_proposals p
left join public.companies c on c.id = p.company_id
where p.status = 'pending';

comment on view public.v_pending_proposals is
  'The review queue. legal_name is the existing fund''s name, or the proposed '
  'name when the proposal is that the fund should exist at all.';

-- Provenance. The ICS is client-confidential — it records who a specific client
-- approached and who declined — but a FUND'S EXISTENCE is not client data, and
-- that is all this source contributes. The confidential part stays where it is,
-- in mandate_investor_outcomes.
insert into public.sources
  (code, name, source_kind, licence_class, is_redistributable,
   requires_attribution, default_confidence, notes)
values
  ('ics_harvest', 'Names harvested from Ardent control sheets', 'internal',
   'public_domain', true, false, 0.800,
   'Investor names an Ardent analyst wrote onto a client Investor Control '
   'Sheet, which the Bible does not hold. Higher default confidence than a '
   'scrape because a person typed it deliberately. Proposes the fund''s '
   'existence only; the client linkage is not carried over.')
on conflict (code) do nothing;
