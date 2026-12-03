-- =====================================================================
-- pe-intelligence :: 0034 Quality, Engagement and Priority become 1-5
-- =====================================================================
-- These three exist to screen a fund quickly: how good is it, how warm are we,
-- and does it go near the top of a list. Two of them arrived from the control
-- sheet as free text and have never been comparable — you cannot sort or
-- filter a column holding whatever an analyst typed in 2019.
--
-- All three become smallint, 1 to 5, checked. The existing engagement and
-- priority values are cleared: a scale is only worth having if every row is on
-- the same one.
--
-- NOTHING IS LOST. `load_control_sheet` audited every value it set into
-- investor_field_history with source 'ics_import', and this migration records
-- the clearing on top of that. "What did engagement say before we renumbered"
-- has an answer.
--
-- ── Why the whole thing is inside one guarded block ──────────────────
-- `alter column ... type smallint using null::smallint` re-runs its USING
-- clause even when the column is ALREADY smallint. So applying this twice
-- would silently wipe every score screened in between. Testing it twice is
-- what caught that. The guard makes a second run a no-op instead of a
-- disaster.
--
-- ── Why the view is captured, not restated ───────────────────────────
-- v_investor_universe has been redefined five times across 0017, 0019, 0021,
-- 0022 and 0026. Pasting a copy that is one revision stale would silently drop
-- whatever the newest one added, so it is read back with pg_get_viewdef.

do $$
declare
  already boolean;
  vdef    text;
begin
  select data_type = 'smallint' into already
    from information_schema.columns
   where table_schema = 'public' and table_name = 'investors'
     and column_name = 'engagement_level';

  if coalesce(already, false) then
    raise notice
      'Already applied: the screening scores are smallint. Doing nothing — '
      'running the type change again would null every score set since.';
    return;
  end if;

  -- 1. Record what is about to be cleared.
  insert into public.investor_field_history
    (company_id, field, old_value, new_value, source, rationale)
  select company_id, 'engagement_level', engagement_level, null, 'schema_change',
         'cleared when the field became a 1-5 scale'
  from public.investors where engagement_level is not null;

  insert into public.investor_field_history
    (company_id, field, old_value, new_value, source, rationale)
  select company_id, 'priority', priority, null, 'schema_change',
         'cleared when the field became a 1-5 scale'
  from public.investors where priority is not null;

  -- quality_score was ALREADY numeric, so it is kept — except where it is not
  -- on a 1-5 scale. `load_control_sheet` accepted any digit the sheet held
  -- (`if rec["quality"].isdigit()`), so zeroes and tens are in there, and the
  -- first attempt at this migration failed on exactly that.
  --
  -- Out-of-range values are nulled rather than squeezed into range. A 10 on an
  -- unknown scale could mean "best" or "tenth"; clamping it to 5 would invent a
  -- judgement nobody made, and a missing value at least shows up in the Bible's
  -- own gap counters and asks to be filled in.
  insert into public.investor_field_history
    (company_id, field, old_value, new_value, source, rationale)
  select company_id, 'quality_score', quality_score::text, null, 'schema_change',
         'cleared when the field became a checked 1-5 scale — it was outside it'
  from public.investors
  where quality_score is not null and quality_score not between 1 and 5;

  update public.investors
     set quality_score = null
   where quality_score is not null and quality_score not between 1 and 5;

  -- 2. Stand the view down, keeping its exact current shape.
  select pg_get_viewdef('public.v_investor_universe'::regclass, true) into vdef;
  execute 'drop view public.v_investor_universe';

  -- 3. The columns. `using null` on the two text ones IS the clearing: there
  --    is no sane cast from "Warm — spoke to Tom" to an integer.
  execute '
    alter table public.investors
      alter column engagement_level type smallint using null::smallint,
      alter column priority         type smallint using null::smallint,
      alter column quality_score    type smallint using quality_score::smallint';

  -- 4. Put the view back exactly as it was.
  execute 'create view public.v_investor_universe as ' || vdef;
end $$;

-- The constraints and comments are safe to re-run on their own, so they sit
-- outside the guard.
do $$ begin
  alter table public.investors
    add constraint investors_quality_1_5
      check (quality_score is null or quality_score between 1 and 5);
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.investors
    add constraint investors_engagement_1_5
      check (engagement_level is null or engagement_level between 1 and 5);
exception when duplicate_object then null; end $$;

do $$ begin
  alter table public.investors
    add constraint investors_priority_1_5
      check (priority is null or priority between 1 and 5);
exception when duplicate_object then null; end $$;

comment on column public.investors.quality_score is
  'How good a fund this is, 1-5. Analyst judgement, not computed.';
comment on column public.investors.engagement_level is
  'How warm the relationship is, 1-5. Scored by hand; never a ranking signal — '
  'a fund that has not engaged is not a fund that does not fit.';
comment on column public.investors.priority is
  'Where this fund sits in the queue, 1-5. Analyst judgement.';

comment on view public.v_investor_universe is
  'One row per investor with everything the Bible, the fund page and the '
  'ranking need, hidden ones included. fund_types is a set — filters match on '
  'overlap. Read server-side only: confidential master-list data.';
