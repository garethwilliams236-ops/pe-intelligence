-- =====================================================================
-- pe-intelligence :: 0035 last contacted, in the Bible
-- =====================================================================
-- `companies.last_interaction_at` has existed since 0029 and is kept correct
-- by the interaction log's own triggers — bumped on insert, recomputed from
-- source when a date is edited or a link removed. Nothing has ever read it
-- outside a fund's own page, because v_investor_universe predates it.
--
-- Screening 1,400 funds means asking "when did we last speak to these people"
-- constantly, and the answer was one click away per fund.
--
-- The view is amended by text surgery on its own captured definition rather
-- than by restating ninety lines from a migration file. It has been redefined
-- five times across 0017, 0019, 0021, 0022 and 0026; a restatement pins it to
-- whichever of those I happened to copy. The surgery has ONE anchor, and the
-- column count is asserted afterwards so a missed anchor fails loudly instead
-- of quietly rebuilding a smaller view.

do $$
declare
  vdef   text;
  before int;
  after  int;
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'v_investor_universe'
       and column_name = 'last_interaction_at')
  then
    raise notice 'Already applied: v_investor_universe carries last_interaction_at.';
    return;
  end if;

  select count(*) into before from information_schema.columns
   where table_name = 'v_investor_universe';

  select pg_get_viewdef('public.v_investor_universe'::regclass, true) into vdef;

  -- The last column of the select list, immediately before the FROM. If this
  -- anchor is ever not there the replace is a no-op, the column count will not
  -- have gone up, and the assertion below stops the migration.
  vdef := replace(
    vdef,
    E'    activity.latest_year\n   FROM investors i',
    E'    activity.latest_year,\n    c.last_interaction_at\n   FROM investors i');

  execute 'drop view public.v_investor_universe';
  execute 'create view public.v_investor_universe as ' || vdef;

  select count(*) into after from information_schema.columns
   where table_name = 'v_investor_universe';

  if after <> before + 1 then
    raise exception
      'v_investor_universe went from % columns to % — expected % . The anchor '
      'in pg_get_viewdef has moved; fix the migration rather than the view.',
      before, after, before + 1;
  end if;
end $$;

comment on column public.companies.last_interaction_at is
  'When anyone last had a logged interaction with this firm. Maintained by the '
  'interaction log triggers in 0029 — bumped on insert and recomputed from '
  'source on edit or delete, because GREATEST cannot move a cached value down.';

comment on view public.v_investor_universe is
  'One row per investor with everything the Bible, the fund page and the '
  'ranking need, hidden ones included. fund_types is a set — filters match on '
  'overlap. Read server-side only: confidential master-list data.';
