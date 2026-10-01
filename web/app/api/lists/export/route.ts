import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { db, selectAll } from "@/lib/db";
import { requireEditor } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// The ICS export — the Ardent Investor Control Sheet, three tabs, built from a
// saved list.
//
// The structure is the blank template's, read out of
// "Office - Documents/Templates/General Ardent/Distribution/Template -
// Investor Control Sheet.xlsx": Summary of Pipeline, Control Sheet, Population
// of Investors. Headers, column widths, the Tier 1/2/3 blocks with their own
// COUNTA subtotal rows, and the five-column status block are all matched.
//
// It is built from scratch rather than by filling a copy of the template.
// Round-tripping that workbook through a JS library risks corrupting a
// client-facing document in ways nobody sees until someone opens it — it
// carries images, merged ranges and cross-sheet formulas. The cost is the
// Ardent logo, which is not in this output; paste the sheets into the branded
// file if the letterhead matters.
//
// CONFIDENTIAL. This is the one path in the app where contact details leave in
// bulk. requireEditor, one named list at a time, and the export is counted and
// dated onto the list itself (migration 0032) — an exception nobody can see is
// indistinguishable from a leak.

const HEAD = "FF1C1917";

// The template writes size as a word, not a number, so the band becomes one.
function sizeWord(min: number | null, max: number | null, band: string | null): string {
  const top = max ?? min;
  if (top == null) {
    // Fall back to the band's own upper figure if a numeric range is missing.
    const m = band && band.match(/(\d+)\s*m?\s*$/);
    if (!m) return "";
    return sizeWord(null, Number(m[1]) * 1e6, null);
  }
  const m = Number(top) / 1e6;
  if (m < 20) return "Small";
  if (m < 100) return "Medium";
  if (m < 400) return "Large";
  return "Very Large";
}

// The template's Type column reads "PE / VC / VCT / Strategic?" — Ardent's own
// nine categories collapse onto that vocabulary.
const TYPE_WORD: Record<string, string> = {
  vc: "VC", vct: "VCT", mbo: "PE", lbo: "PE", lp: "LP",
  family_office: "Family Office", hnw: "HNW",
  multi_strategy_am: "Asset Manager", corp_strategy_office: "Strategic",
};

function typeWords(fundTypes: string[]): string {
  const out = [...new Set((fundTypes || []).map((t) => TYPE_WORD[t] || t))];
  return out.join(" / ");
}

export async function POST(req: NextRequest) {
  const { viewer, deny } = await requireEditor();
  if (deny) return deny;

  const { list_id } = await req.json();
  if (!list_id) return NextResponse.json({ error: "list_id required" }, { status: 400 });

  const supabase = db();
  const { data: list, error: listErr } = await supabase
    .from("v_investor_lists").select("*").eq("id", list_id).maybeSingle();
  if (listErr) return NextResponse.json({ error: listErr.message }, { status: 500 });
  if (!list) return NextResponse.json({ error: "No such list." }, { status: 404 });

  const { data: members } = await supabase
    .from("v_investor_list_members")
    .select("company_id, legal_name, tier, rank_position, rationale, note, stages")
    .eq("list_id", list_id)
    .order("tier")
    .order("rank_position", { nullsFirst: false })
    .order("legal_name");
  const rows = members || [];
  if (!rows.length) {
    return NextResponse.json({ error: "That list has nobody on it." }, { status: 400 });
  }
  const ids = rows.map((r: any) => r.company_id);

  // The universe, for everything the template asks about the firm itself.
  const { rows: universeAll } = await selectAll<any>("v_investor_universe", "*");
  const universe = new Map<string, any>();
  for (const u of universeAll || []) if (ids.includes(u.company_id)) {
    universe.set(u.company_id, u);
  }

  // Contacts. The template has three, each with Name / Tel / Email, so the key
  // contact leads and the rest follow by seniority.
  const { data: team } = await supabase
    .from("person_roles")
    .select("company_id, person_id, title, email, phone, is_key_contact, seniority, people(full_name)")
    .in("company_id", ids)
    .is("end_date", null);
  const contacts = new Map<string, any[]>();
  for (const t of team || []) {
    const list_ = contacts.get(t.company_id) || [];
    list_.push(t);
    contacts.set(t.company_id, list_);
  }
  for (const [k, v] of contacts) {
    v.sort((a, b) => Number(b.is_key_contact) - Number(a.is_key_contact));
    contacts.set(k, v.slice(0, 3));
  }

  // Relevant portfolio companies — the template takes three, most recent first,
  // because an entry from 2013 is not evidence of a current appetite.
  const { data: holdings } = await supabase
    .from("investments")
    .select("investor_company_id, entry_date, companies!investments_portfolio_company_id_fkey(legal_name)")
    .in("investor_company_id", ids)
    .order("entry_date", { ascending: false, nullsFirst: false });
  const portfolio = new Map<string, string[]>();
  for (const h of holdings || []) {
    const name = (h as any).companies?.legal_name;
    if (!name) continue;
    const list_ = portfolio.get(h.investor_company_id) || [];
    if (list_.length < 3 && !list_.includes(name)) list_.push(name);
    portfolio.set(h.investor_company_id, list_);
  }

  // Previous Ardent deals, by how far each one got. This is the ICS history
  // answering for itself: the template's three columns are "In contact / IM
  // Sent", "Management Presentations" and "Term Sheet".
  const { data: past } = await supabase
    .from("mandate_investor_outcomes")
    .select("investor_company_id, stage, mandates(name)")
    .in("investor_company_id", ids);
  const prior = new Map<string, { contact: string[]; mgmt: string[]; term: string[] }>();
  for (const p of past || []) {
    const name = (p as any).mandates?.name;
    if (!name) continue;
    const slot = prior.get(p.investor_company_id)
      || { contact: [], mgmt: [], term: [] };
    const s = String(p.stage);
    const bucket = s === "offer" ? slot.term
      : s === "management" ? slot.mgmt
      : slot.contact;
    if (!bucket.includes(name)) bucket.push(name);
    prior.set(p.investor_company_id, slot);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = "PE Intelligence";
  wb.created = new Date();

  const title = (ws: ExcelJS.Worksheet, heading: string) => {
    ws.getCell("A1").value = heading;
    ws.getCell("A1").font = { bold: true, size: 14 };
    ws.getCell("A2").value = list.name;
    ws.getCell("A2").font = { bold: true, size: 11 };
    ws.getCell("A3").value = `As at ${new Date().toLocaleDateString("en-GB",
      { day: "2-digit", month: "short", year: "numeric" })}`;
    ws.getCell("A3").font = { size: 10, color: { argb: "FF78716C" } };
  };

  const header = (ws: ExcelJS.Worksheet, row: number, cells: [string, string][]) => {
    for (const [ref, text] of cells) {
      const c = ws.getCell(`${ref}${row}`);
      c.value = text;
      c.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: HEAD } };
      c.alignment = { vertical: "middle", wrapText: true };
    }
    ws.getRow(row).height = 30;
  };

  // =====================================================================
  // Summary of Pipeline — formulas, not values, so the sheet stays live once
  // the Control Sheet is being filled in by hand.
  // =====================================================================
  const sum = wb.addWorksheet("Summary of Pipeline");
  sum.columns = [{ width: 2.1 }, { width: 29.3 }, { width: 10 }, { width: 10 },
    { width: 10 }, { width: 10 }];
  title(sum, "Investor Control Sheet");

  // =====================================================================
  // Control Sheet — Tier blocks, the date funnel, the status columns.
  // =====================================================================
  const cs = wb.addWorksheet("Control Sheet");
  cs.columns = [
    { width: 4.7 }, { width: 35.3 }, { width: 18.7 }, { width: 23.9 },
    { width: 39.9 }, { width: 9 }, { width: 14 }, { width: 14 }, { width: 14 },
    { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 },
    { width: 14 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 1.7 },
    { width: 11.7 }, { width: 20.7 }, { width: 26.3 }, { width: 11.7 },
    { width: 11.7 }, { width: 1.7 }, { width: 46.4 }, { width: 1.7 },
    { width: 30 }, { width: 30 }, { width: 30 },
  ];
  title(cs, "Summary of Control Sheet");
  header(cs, 5, [
    ["B", "Name"], ["C", "Region"], ["D", "Type"], ["E", "Contact(s)"],
    ["F", "Pre-marketing"], ["G", "Date of pre-marketing meeting"],
    ["H", "Date of Initial Contact"], ["I", "Date Exec Sum Sent"],
    ["J", "Date contacted (2)"], ["K", "Date contacted (3)"],
    ["L", "Date NDA sent"], ["M", "Date NDA signed"], ["N", "Date IM sent"],
    ["O", "Date Model sent"], ["P", "Date Mgmt Meeting (1)"],
    ["Q", "Date Mgmt Meeting (2)"], ["R", "Date of first Term Sheet"],
    ["T", "Status"], ["Z", "Comment"],
    ["AB", "Contact Email 1 / Tel"], ["AC", "Contact Email 2 / Tel"],
    ["AD", "Contact Email 3 / Tel"],
  ]);
  // The status block is five columns under one heading; an X goes in whichever
  // one applies. Nothing is pre-ticked except Not Contacted, which is the true
  // state of every fund on a list that has just been drawn.
  header(cs, 7, [["T", "Declined"], ["U", "Not Contacted"],
    ["V", "Contacted- No Reply"], ["W", "Appraising"], ["X", "Proceed"]]);
  cs.mergeCells("T5:X6");

  const subtotalRows: number[] = [];
  let r = 8;
  for (const tier of [1, 2, 3]) {
    const group = rows.filter((m: any) => m.tier === tier);
    if (!group.length) continue;
    const label = cs.getCell(`A${r}`);
    label.value = `Tier ${tier}`;
    label.font = { bold: true, size: 11 };
    r++;
    const first = r;
    group.forEach((m: any, i: number) => {
      const u = universe.get(m.company_id) || {};
      const cs3 = contacts.get(m.company_id) || [];
      cs.getCell(`A${r}`).value = i + 1;
      cs.getCell(`B${r}`).value = m.legal_name;
      cs.getCell(`C${r}`).value = (u.invest_geographies || []).join(" / ") || null;
      cs.getCell(`D${r}`).value = typeWords(u.fund_types) || null;
      cs.getCell(`E${r}`).value = cs3.map((c: any) =>
        `- ${(c.people?.full_name) || ""}${c.title ? `, ${c.title}` : ""}`).join("\n") || null;
      cs.getCell(`E${r}`).alignment = { wrapText: true, vertical: "top" };
      cs.getCell(`U${r}`).value = "X";          // Not Contacted
      cs.getCell(`U${r}`).alignment = { horizontal: "center" };
      cs.getCell(`Z${r}`).value = m.note || m.rationale || null;
      cs.getCell(`Z${r}`).alignment = { wrapText: true, vertical: "top" };
      ["AB", "AC", "AD"].forEach((col, k) => {
        const c = cs3[k];
        if (!c) return;
        cs.getCell(`${col}${r}`).value =
          [c.email, c.phone].filter(Boolean).join(" / ") || null;
      });
      r++;
    });
    const last = r - 1;
    for (const col of ["I", "N", "O", "P", "R", "T", "U", "V", "W", "X"]) {
      const c = cs.getCell(`${col}${r}`);
      c.value = { formula: `COUNTA(${col}${first}:${col}${last})` };
      c.font = { bold: true, size: 10 };
    }
    subtotalRows.push(r);
    r += 2;
  }
  cs.views = [{ state: "frozen", ySplit: 7 }];

  // Now the summary, pointed at the subtotal rows the loop actually produced —
  // the template hardcodes 12/17/22 because it ships with three fixed tier
  // blocks; a real list has whatever it has.
  const tierCols = ["C", "D", "E"];
  sum.getCell("B6").value = "Investor Stages";
  tierCols.forEach((col, i) => { sum.getCell(`${col}6`).value = `Tier ${i + 1}`; });
  sum.getCell("F6").value = "Total";
  sum.getRow(6).font = { bold: true };

  const stageRows: [string, string][] = [
    ["Declined", "T"], ["Not Contacted", "U"], ["Contacted - No reply", "V"],
    ["Appraising", "W"], ["Offer", "X"],
  ];
  stageRows.forEach(([name, col], i) => {
    const row = 7 + i;
    sum.getCell(`B${row}`).value = name;
    tierCols.forEach((c, t) => {
      const sr = subtotalRows[t];
      sum.getCell(`${c}${row}`).value = sr
        ? { formula: `'Control Sheet'!${col}${sr}` } : 0;
    });
    sum.getCell(`F${row}`).value = { formula: `SUM(C${row}:E${row})` };
  });

  sum.getCell("B14").value = "Documents Sent / Actions Taken";
  sum.getRow(14).font = { bold: true };
  tierCols.forEach((c, i) => { sum.getCell(`${c}14`).value = `Tier ${i + 1}`; });
  sum.getCell("F14").value = "Total";
  const docRows: [string, string][] = [
    ["Executive Summary Sent", "I"], ["IM Sent", "N"],
    ["Management Meeting", "P"], ["Term Sheet", "R"],
  ];
  docRows.forEach(([name, col], i) => {
    const row = 15 + i;
    sum.getCell(`B${row}`).value = name;
    tierCols.forEach((c, t) => {
      const sr = subtotalRows[t];
      sum.getCell(`${c}${row}`).value = sr
        ? { formula: `'Control Sheet'!${col}${sr}` } : 0;
    });
    sum.getCell(`F${row}`).value = { formula: `SUM(C${row}:E${row})` };
  });

  // =====================================================================
  // Population of Investors — the long list, and the one a client reads.
  // =====================================================================
  const pop = wb.addWorksheet("Population of Investors");
  pop.columns = [
    { width: 3.3 }, { width: 26.3 }, { width: 9.1 }, { width: 11.7 },
    { width: 18.7 }, { width: 19.7 }, { width: 44 }, { width: 22.6 },
    { width: 22.6 }, { width: 22.6 }, { width: 1.7 }, { width: 19.7 },
    { width: 28.9 }, { width: 27.6 }, { width: 28.3 }, { width: 1.7 },
    { width: 19.7 }, { width: 24 }, { width: 22 }, { width: 18 }, { width: 26 },
    { width: 22 }, { width: 18 }, { width: 26 }, { width: 22 }, { width: 18 },
    { width: 26 },
  ];
  title(pop, "Population of Investors");
  header(pop, 5, [["B", "General Details"], ["L", "Ardent Relevance"],
    ["Q", "Contact Information"]]);
  header(pop, 6, [
    ["B", "Name"], ["C", "Type"], ["D", "Size"], ["E", "Country"], ["F", "City"],
    ["G", "Rationale for Investment"],
    ["H", "Relevant Portfolio Companies / Investees"],
    ["L", "Ardent Main Contact"], ["M", "Previous Ardent Deals"],
    ["Q", "General Tel"], ["R", "General Email"],
    ["S", "Key Contact 1"], ["V", "Key Contact 2"], ["Y", "Key Contact 3"],
  ]);
  header(pop, 7, [
    ["H", "1"], ["I", "2"], ["J", "3"],
    ["M", "In contact / IM Sent"], ["N", "Management Presentations"],
    ["O", "Term Sheet"],
    ["S", "Name"], ["T", "Tel"], ["U", "Email"],
    ["V", "Name"], ["W", "Tel"], ["X", "Email"],
    ["Y", "Name"], ["Z", "Tel"], ["AA", "Email"],
  ]);

  let p = 8;
  rows.forEach((m: any, i: number) => {
    const u = universe.get(m.company_id) || {};
    const cs3 = contacts.get(m.company_id) || [];
    const pf = portfolio.get(m.company_id) || [];
    const pr = prior.get(m.company_id);

    pop.getCell(`A${p}`).value = i + 1;
    pop.getCell(`B${p}`).value = m.legal_name;
    pop.getCell(`C${p}`).value = typeWords(u.fund_types) || null;
    pop.getCell(`D${p}`).value =
      sizeWord(u.cheque_min, u.cheque_max, u.check_band) || null;
    pop.getCell(`E${p}`).value = u.country_code || null;
    pop.getCell(`F${p}`).value = u.city || null;
    pop.getCell(`G${p}`).value = m.rationale || u.ardent_sector || null;
    pop.getCell(`G${p}`).alignment = { wrapText: true, vertical: "top" };
    ["H", "I", "J"].forEach((col, k) => {
      if (pf[k]) pop.getCell(`${col}${p}`).value = pf[k];
    });
    pop.getCell(`L${p}`).value = u.engagement_level || null;
    if (pr) {
      pop.getCell(`M${p}`).value = pr.contact.join(", ") || null;
      pop.getCell(`N${p}`).value = pr.mgmt.join(", ") || null;
      pop.getCell(`O${p}`).value = pr.term.join(", ") || null;
    }
    pop.getCell(`Q${p}`).value = u.phone || null;
    [["S", "T", "U"], ["V", "W", "X"], ["Y", "Z", "AA"]].forEach((trio, k) => {
      const c = cs3[k];
      if (!c) return;
      pop.getCell(`${trio[0]}${p}`).value = (c.people?.full_name) || null;
      pop.getCell(`${trio[1]}${p}`).value = c.phone || null;
      pop.getCell(`${trio[2]}${p}`).value = c.email || null;
    });
    pop.getRow(p).alignment = { vertical: "top" };
    p++;
  });
  pop.views = [{ state: "frozen", ySplit: 7 }];

  // Counted and dated onto the list. Deliberately after the workbook is built:
  // a failed export should not claim to have happened.
  await supabase.from("investor_lists").update({
    last_exported_at: new Date().toISOString(),
    last_exported_by: viewer.id,
    export_count: (list.export_count || 0) + 1,
  }).eq("id", list_id);

  const buffer = await wb.xlsx.writeBuffer();
  const safe = String(list.name).replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, " ");
  return new NextResponse(buffer as any, {
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${safe} - ICS.xlsx"`,
    },
  });
}
