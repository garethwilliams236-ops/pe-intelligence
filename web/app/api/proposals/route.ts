import { NextRequest, NextResponse } from "next/server";
import { db, selectAll } from "@/lib/db";
import { requireEditor, requireUser } from "@/lib/auth";
import { findCandidates, isAcronymOf, Named, normalise } from "@/lib/names";

export const dynamic = "force-dynamic";

// Which table a field lives on. fund_types is the only proposable field that
// hangs off the investor rather than the company, and getting this wrong writes
// silently to nothing, so it is stated once here rather than inferred.
const ON_INVESTOR = new Set(["fund_types", "ardent_sector", "check_band",
  "engagement_level", "priority", "key_investments"]);

// Array columns cannot take the proposal's text value as-is. Proposals store a
// comma-separated list because the table holds one text column for every field;
// this is where it becomes a Postgres array again.
const ARRAY_FIELDS = new Set(["fund_types", "invest_geographies"]);

function forColumn(field: string, value: string | null): unknown {
  if (!ARRAY_FIELDS.has(field)) return value === "" ? null : value;
  return (value || "").split(",").map((v) => v.trim()).filter(Boolean);
}

export async function GET(req: NextRequest) {
  const { deny } = await requireUser();
  if (deny) return deny;
  const supabase = db();

  // ?company_id= narrows to one fund, for the Refresh now button on its own
  // page. Same rows, same shape, so the review UI does not care which it got.
  const only = req.nextUrl.searchParams.get("company_id");

  let q = supabase
    .from("v_pending_proposals")
    .select("*")
    // Most confident first: the near-certain ones clear in a keystroke and the
    // guesses are what deserve the thinking.
    .order("confidence", { ascending: false })
    .order("legal_name")
    .limit(1000);
  if (only) q = q.eq("company_id", only);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // A new_fund proposal is the one kind a reviewer cannot judge from the row
  // alone: "is BGF already in here under another name" needs the book beside
  // it. The book is fetched ONCE and matched in memory — 1,300 names against
  // 192 proposals is milliseconds, and the alternative is a query per row.
  const rows = await withCandidates(supabase, data || []);

  if (only) return NextResponse.json({ rows });

  const { data: runs } = await supabase
    .from("investor_update_runs")
    .select("*").order("started_at", { ascending: false }).limit(5);

  const { count: reviewed } = await supabase
    .from("investor_update_proposals")
    .select("id", { count: "exact", head: true })
    .neq("status", "pending");

  return NextResponse.json({ rows, runs: runs || [], reviewed: reviewed ?? 0 });
}

async function withCandidates(supabase: any, rows: any[]): Promise<any[]> {
  if (!rows.some((r) => r.field === "new_fund")) return rows;

  const { rows: funds } = await selectAll<any>(
    "v_investor_universe", "company_id, legal_name");
  const book: Named[] = (funds || []).map((f: any) => ({
    company_id: f.company_id, legal_name: f.legal_name,
  }));

  // Aliases count as names the book already answers to — that is the whole
  // point of recording one. Restricted to companies that are investors, since
  // the table also holds portfolio companies.
  const investorIds = new Set(book.map((b) => b.company_id));
  const { data: aliases } = await supabase
    .from("company_aliases").select("company_id, alias");
  for (const a of aliases || []) {
    if (investorIds.has(a.company_id)) {
      book.push({ company_id: a.company_id, legal_name: a.alias });
    }
  }

  return rows.map((r) => r.field === "new_fund"
    ? { ...r, candidates: findCandidates(r.proposed_name || r.legal_name, book) }
    : r);
}

// PATCH -> accept, amend or reject one proposal.
//
// Accepting writes through the SAME audited path an analyst edit takes, stamped
// source 'scrape_accepted' — so a field changed by the robot and a field changed
// by hand are equally answerable six months later, and neither is silent.
// Rejecting writes nothing to the record but is still recorded: a source that is
// repeatedly wrong about a field is worth knowing about.
export async function PATCH(req: NextRequest) {
  const { viewer, deny } = await requireEditor();
  if (deny) return deny;
  const { id, action, value, note } = await req.json();
  if (!id || !["accept", "amend", "reject", "alias"].includes(action)) {
    return NextResponse.json({ error: "id and a valid action required" }, { status: 400 });
  }
  const supabase = db();

  const { data: p, error: readErr } = await supabase
    .from("investor_update_proposals").select("*").eq("id", id).single();
  if (readErr) return NextResponse.json({ error: readErr.message }, { status: 500 });
  if (p.status !== "pending") {
    return NextResponse.json({ error: "already reviewed" }, { status: 409 });
  }

  // Accepting a set-valued proposal ADDS to what is there. The scraper reads one
  // thing off a homepage and proposes it; a fund already marked LBO that turns
  // out to also be a growth investor should end up as both, not silently lose
  // the classification an analyst made. Amend replaces, because an amend is the
  // analyst stating the whole set deliberately.
  const finalValue = action === "amend"
    ? (value ?? "")
    : ARRAY_FIELDS.has(p.field)
      ? [...new Set([
          ...String(p.current_value || "").split(",").map((v: string) => v.trim()),
          ...String(p.proposed_value || "").split(",").map((v: string) => v.trim()),
        ])].filter(Boolean).join(",")
      : p.proposed_value;

  // "This is another name for a fund I already have." Neither accept nor
  // reject fits it: accepting creates the duplicate, rejecting throws away the
  // knowledge that the two are the same. Recording an alias keeps it, and the
  // name resolver then matches it everywhere — so the next harvest will not
  // re-propose it, and ics_load starts resolving outcomes it currently drops.
  if (action === "alias") {
    if (p.field !== "new_fund") {
      return NextResponse.json(
        { error: "Only a proposed fund can be an alias of another." }, { status: 400 });
    }
    const targetId = String(value || "").trim();
    const aliasName = (p.proposed_name || "").trim();
    if (!targetId || !aliasName) {
      return NextResponse.json({ error: "Pick a fund to alias it to." }, { status: 400 });
    }
    const { data: target } = await supabase
      .from("companies").select("id, legal_name").eq("id", targetId).maybeSingle();
    if (!target) {
      return NextResponse.json({ error: "No such fund." }, { status: 404 });
    }

    // Already recorded is success, not an error — two reviewers reaching the
    // same conclusion should not produce a failure.
    const { data: have } = await supabase
      .from("company_aliases").select("id, alias").eq("company_id", targetId);
    const already = (have || []).some(
      (a: any) => normalise(a.alias) === normalise(aliasName));

    if (!already) {
      const { error: aliasErr } = await supabase.from("company_aliases").insert({
        company_id: targetId,
        alias: aliasName,
        // "BGF" for Business Growth Fund is an abbreviation; "Sillicon Valley
        // Bank" for Silicon Valley Bank is a trading name at worst. The
        // distinction is cosmetic but the column exists, so fill it honestly.
        alias_type: isAcronymOf(aliasName, target.legal_name) ? "abbreviation" : "trading",
      });
      if (aliasErr) {
        return NextResponse.json({ error: aliasErr.message }, { status: 500 });
      }
      await supabase.from("investor_field_history").insert([{
        company_id: targetId, field: "alias",
        old_value: null, new_value: aliasName,
        source: "ics_harvest",
        rationale: note || `also named on Ardent control sheets as "${aliasName}"`,
        changed_by: viewer.id,
      }]);
    }

    const { error: updErr2 } = await supabase
      .from("investor_update_proposals")
      .update({
        status: "amended",
        final_value: `alias of ${target.legal_name}`,
        reviewed_at: new Date().toISOString(),
        reviewed_by: viewer.id,
        note: note || null,
      })
      .eq("id", id);
    if (updErr2) return NextResponse.json({ error: updErr2.message }, { status: 500 });
    return NextResponse.json({ ok: true, action, alias_of: target.legal_name });
  }

  // Accepting a new_fund proposal CREATES the fund. It is the only action in
  // this app that adds an investor without someone typing it into the Add a
  // fund form, which is why it goes through the same review as a scrape.
  //
  // The name is deliberately all it creates. Region, cheque band and sector are
  // on the sheets too, but a fund arriving with six half-known fields is worse
  // than one arriving with a name and an honest gap — the Bible's own counters
  // then say what is missing instead of hiding it behind plausible values.
  if (action !== "reject" && p.field === "new_fund") {
    const [rawName, hint] = String(finalValue || "").split("|");
    const name = (rawName || p.proposed_name || "").trim();
    if (!name) {
      return NextResponse.json({ error: "That proposal has no name." }, { status: 400 });
    }

    // The harvest ran against a snapshot. Somebody may have added this fund by
    // hand in the meantime, and creating it twice is the exact failure the
    // Bible already carries three times over for Carlyle.
    const { data: clash } = await supabase
      .from("companies").select("id, legal_name").ilike("legal_name", name).maybeSingle();
    if (clash) {
      return NextResponse.json({
        error: `"${clash.legal_name}" is already in the Bible. Reject this one.`,
      }, { status: 409 });
    }

    // And against the ALIASES, because recording "BGF" against Business Growth
    // Fund is only worth doing if it then stops BGF being created separately.
    const { data: aliasClash } = await supabase
      .from("company_aliases")
      .select("company_id, alias, companies(legal_name)")
      .ilike("alias", name).maybeSingle();
    if (aliasClash) {
      return NextResponse.json({
        error: `"${name}" is already recorded as another name for `
          + `"${(aliasClash as any).companies?.legal_name || "a fund in the Bible"}". `
          + "Reject this one.",
      }, { status: 409 });
    }

    const { data: company, error: coErr } = await supabase
      .from("companies")
      .insert({ legal_name: name, company_types: ["sponsor"], confidence: 0.8 })
      .select("id").single();
    if (coErr) return NextResponse.json({ error: coErr.message }, { status: 500 });

    const { error: invErr } = await supabase.from("investors").insert({
      company_id: company.id,
      fund_types: hint ? [hint] : [],
      last_audited: new Date().toISOString().slice(0, 10),
    });
    if (invErr) {
      await supabase.from("companies").delete().eq("id", company.id);
      return NextResponse.json({ error: invErr.message }, { status: 500 });
    }

    // The rationale says HOW MANY sheets, never WHICH CLIENTS. The evidence on
    // the proposal names them so a reviewer can judge, but the client linkage
    // is the confidential half of an ICS and it does not belong in a fund's
    // permanent history.
    const sheets = String(p.evidence_snippet || "").match(/On (\d+) Ardent control sheets/);
    await supabase.from("investor_field_history").insert([{
      company_id: company.id, field: "created",
      old_value: null, new_value: name,
      source: "ics_harvest",
      rationale: note || (sheets
        ? `named on ${sheets[1]} Ardent control sheets`
        : "accepted from an Ardent control sheet"),
      changed_by: viewer.id,
    }]);
  } else if (action !== "reject" && p.field === "contact") {
    const [rawName, email] = String(finalValue).split("|");
    const name = (rawName || "").trim() || (email || "").split("@")[0];
    const { data: person } = await supabase
      .from("people").insert({ full_name: name, confidence: 0.6 })
      .select("id").single();
    if (person) {
      const { data: taken } = await supabase
        .from("person_roles").select("id")
        .eq("company_id", p.company_id).eq("is_key_contact", true).maybeSingle();
      await supabase.from("person_roles").insert({
        person_id: person.id,
        company_id: p.company_id,
        seniority: "other",
        email: (email || "").trim() || null,
        is_key_contact: !taken,
      });
    }
    await supabase.from("investor_field_history").insert([{
      company_id: p.company_id, field: "contact",
      old_value: null, new_value: finalValue,
      source: "scrape_accepted",
      rationale: note || `accepted from ${p.evidence_url || "site"}`,
      changed_by: viewer.id,
    }]);
  } else if (action !== "reject") {
    const table = ON_INVESTOR.has(p.field) ? "investors" : "companies";
    const key = table === "investors" ? "company_id" : "id";
    const write = forColumn(p.field, finalValue);

    await supabase.from("investor_field_history").insert([{
      company_id: p.company_id,
      field: p.field,
      old_value: p.current_value,
      new_value: write,
      source: "scrape_accepted",
      rationale: note || (action === "amend"
        ? `amended from proposed "${p.proposed_value}"`
        : `accepted from ${p.evidence_url || "site"}`),
      changed_by: viewer.id,
    }]);

    const { error: writeErr } = await supabase
      .from(table).update({ [p.field]: write }).eq(key, p.company_id);
    if (writeErr) return NextResponse.json({ error: writeErr.message }, { status: 500 });
  }

  const { error: updErr } = await supabase
    .from("investor_update_proposals")
    .update({
      status: action === "accept" ? "accepted" : action === "amend" ? "amended" : "rejected",
      final_value: action === "reject" ? null : finalValue,
      reviewed_at: new Date().toISOString(),
      reviewed_by: viewer.id,
      note: note || null,
    })
    .eq("id", id);
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

  return NextResponse.json({ ok: true, action, field: p.field });
}
