import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireEditor, requireUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

// The Library.
//
// GET            -> every list, newest first
// GET ?id=<uuid> -> one list and its members
// POST           -> create a list from a curated selection
// PATCH          -> rename, archive, or change membership and tiers
//
// A list whose origin is 'ics' came from a Distribution folder and is a record
// of what happened. The database refuses to let its membership be edited (see
// migration 0031's trigger); these routes refuse earlier, with a better
// sentence, because an API that lets you press the button and then fails is
// worse than one that does not offer it.

const MEMBER_COLS =
  "company_id, legal_name, note, added_at, tier, rank_position, score, rationale, stages";

export async function GET(req: NextRequest) {
  const { deny } = await requireUser();
  if (deny) return deny;
  const supabase = db();
  const id = req.nextUrl.searchParams.get("id");

  if (id) {
    const { data: list, error } = await supabase
      .from("v_investor_lists").select("*").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!list) return NextResponse.json({ error: "No such list." }, { status: 404 });

    const { data: members } = await supabase
      .from("v_investor_list_members")
      .select(MEMBER_COLS)
      .eq("list_id", id)
      .order("tier")
      .order("rank_position", { nullsFirst: false })
      .order("legal_name");
    return NextResponse.json({ list, members: members || [] });
  }

  const { data, error } = await supabase
    .from("v_investor_lists")
    .select("*")
    .is("archived_at", null)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ rows: data || [] });
}

type Incoming = {
  company_id: string;
  tier?: number;
  rank_position?: number | null;
  score?: number | null;
  rationale?: string | null;
  note?: string | null;
};

function cleanTier(t: unknown): number {
  const n = Number(t);
  return n === 2 || n === 3 ? n : 1;
}

export async function POST(req: NextRequest) {
  const { viewer, deny } = await requireEditor();
  if (deny) return deny;

  const body = await req.json();
  const name = String(body?.name || "").trim();
  if (!name) return NextResponse.json({ error: "A name is required." }, { status: 400 });
  const members: Incoming[] = Array.isArray(body?.members) ? body.members : [];
  if (!members.length) {
    return NextResponse.json(
      { error: "A list with nobody on it is not a list." }, { status: 400 });
  }

  const supabase = db();

  // The name is the handle — "B Online Series B List - 2026" is how this gets
  // found again in two years, so a second list by that name is refused rather
  // than quietly created beside the first.
  const { data: clash } = await supabase
    .from("investor_lists").select("id, name")
    .ilike("name", name).is("archived_at", null).maybeSingle();
  if (clash && !body.force) {
    return NextResponse.json(
      { error: "duplicate_name", existing: clash }, { status: 409 });
  }

  const { data: list, error } = await supabase
    .from("investor_lists")
    .insert({
      name,
      description: body.description || null,
      filters: body.filters || {},
      mandate_id: body.mandate_id || null,
      origin: "analyst",
      created_by: viewer.id,
    })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Deduped on company_id before insert: the curation screen can add the same
  // fund from the ranking and again by hand, and the primary key would reject
  // the whole batch rather than the duplicate.
  const seen = new Set<string>();
  const rows = members
    .filter((m) => m.company_id && !seen.has(m.company_id) && seen.add(m.company_id))
    .map((m) => ({
      list_id: list.id,
      company_id: m.company_id,
      tier: cleanTier(m.tier),
      rank_position: m.rank_position ?? null,
      score: m.score ?? null,
      rationale: m.rationale || null,
      note: m.note || null,
      added_by: viewer.id,
    }));

  const { error: memErr } = await supabase.from("investor_list_members").insert(rows);
  if (memErr) {
    // A list with no members is invisible in the Library's own terms and would
    // just sit there, so the whole thing goes rather than half of it.
    await supabase.from("investor_lists").delete().eq("id", list.id);
    return NextResponse.json({ error: memErr.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, id: list.id, members: rows.length });
}

export async function PATCH(req: NextRequest) {
  const { viewer, deny } = await requireEditor();
  if (deny) return deny;

  const body = await req.json();
  const id = String(body?.id || "").trim();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const supabase = db();
  const { data: list } = await supabase
    .from("investor_lists").select("id, origin, name").eq("id", id).maybeSingle();
  if (!list) return NextResponse.json({ error: "No such list." }, { status: 404 });

  const touchesMembers = body.add || body.remove || body.set_tier;
  if (list.origin === "ics" && touchesMembers) {
    return NextResponse.json({
      error: "That list came from a Distribution folder and is a record of what "
        + "happened. Duplicate it to build on it.",
    }, { status: 409 });
  }

  // The list itself — renaming and archiving are allowed on a historical list,
  // because a wrong NAME is our mistake, not a rewriting of what happened.
  const update: Record<string, unknown> = {};
  if (typeof body.name === "string" && body.name.trim()) update.name = body.name.trim();
  if (typeof body.description === "string") update.description = body.description || null;
  if (body.archive === true) update.archived_at = new Date().toISOString();
  if (body.archive === false) update.archived_at = null;
  if (Object.keys(update).length) {
    const { error } = await supabase.from("investor_lists").update(update).eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (Array.isArray(body.add) && body.add.length) {
    const { data: already } = await supabase
      .from("investor_list_members").select("company_id").eq("list_id", id);
    const have = new Set((already || []).map((a: any) => a.company_id));
    const rows = (body.add as Incoming[])
      .filter((m) => m.company_id && !have.has(m.company_id))
      .map((m) => ({
        list_id: id,
        company_id: m.company_id,
        tier: cleanTier(m.tier),
        rank_position: m.rank_position ?? null,
        score: m.score ?? null,
        rationale: m.rationale || null,
        note: m.note || null,
        added_by: viewer.id,
      }));
    if (rows.length) {
      const { error } = await supabase.from("investor_list_members").insert(rows);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }

  if (Array.isArray(body.remove) && body.remove.length) {
    const { error } = await supabase
      .from("investor_list_members").delete()
      .eq("list_id", id).in("company_id", body.remove);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (Array.isArray(body.set_tier)) {
    for (const t of body.set_tier) {
      if (!t?.company_id) continue;
      const { error } = await supabase
        .from("investor_list_members")
        .update({ tier: cleanTier(t.tier) })
        .eq("list_id", id).eq("company_id", t.company_id);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }

  return NextResponse.json({ ok: true });
}
