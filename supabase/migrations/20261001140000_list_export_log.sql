-- =====================================================================
-- pe-intelligence :: 0032 record that a list was exported
-- =====================================================================
-- The ICS export is the one place in this app where named individuals' work
-- emails and phone numbers leave in bulk. Every other screen is built to
-- prevent exactly that: v_investor_team exposes has_email rather than the
-- address, /api/contact hands over one address for one person at one fund, and
-- the audit trail records an address change as "(set)" rather than the value.
--
-- An ICS for Ardent's own mandate is the legitimate exception. But an exception
-- nobody can see is indistinguishable from a leak, so each export is counted
-- and dated against the list it came from. Two columns, not a table: the
-- question is "has this list gone out, and when", and that has one answer.

alter table public.investor_lists
  add column if not exists last_exported_at timestamptz,
  add column if not exists last_exported_by uuid references public.profiles(id)
                                            on delete set null,
  add column if not exists export_count     integer not null default 0;

comment on column public.investor_lists.export_count is
  'How many times this list has been exported to Excel. The export carries '
  'contact details in bulk — the one sanctioned bulk path — so it is counted.';

-- The Library index carries it, so the screen can say "sent 22 Sep" without a
-- second read. Dropped and restated because the new columns go mid-list.
drop view if exists public.v_investor_lists;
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
  l.last_exported_at,
  l.export_count,
  p.email  as created_by_email,
  pe.email as last_exported_by_email,
  cl.name  as client_name,
  md.code  as mandate_code,
  (select count(*) from public.v_investor_list_members v where v.list_id = l.id)
    as member_count
from public.investor_lists l
left join public.profiles p  on p.id  = l.created_by
left join public.profiles pe on pe.id = l.last_exported_by
left join public.mandates md on md.id = l.mandate_id
left join public.clients cl on cl.id = md.client_id;

comment on view public.v_investor_lists is
  'The Library index: one row per list with its size and its export history, '
  'so the screen is one read.';
