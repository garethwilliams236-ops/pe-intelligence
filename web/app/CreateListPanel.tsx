"use client";

import { useEffect, useMemo, useState } from "react";
import { ARDENT_FUND_TYPES, fundTypesLabel } from "@/lib/rank";
import { TIERS, defaultTier, rationaleFrom, tierSummary } from "@/lib/lists";

// Create an Investor List — the Ardent ICS, built rather than typed.
//
// Rank against the mandate, then curate: untick what the model got wrong, add
// the houses you know belong and it has never heard of, and set each one's
// tier. The template is organised in Tier 1 / 2 / 3 blocks with their own
// subtotals, so a tier is not decoration — the export cannot be written
// without one.
//
// Everything is in the browser until Save. A half-curated list is not a list
// and has no business in the Library.

type Result = {
  company_id: string; legal_name: string; country_code: string | null;
  fund_types: string[]; invest_geographies: string[]; check_band: string | null;
  cheque_min: number | null; cheque_max: number | null; cheque_source: string | null;
  stated: number; revealed: number | null; holdings: number;
  grade: string | null; reasons: Record<string, string>;
};

type Pick = {
  company_id: string; legal_name: string; tier: number;
  rank_position: number | null; score: number | null; rationale: string;
  from_rank: boolean;
};

function cheque(r: { cheque_source: string | null; check_band: string | null;
  cheque_min: number | null; cheque_max: number | null }) {
  if (r.cheque_source === "ardent_band" && r.check_band) return r.check_band;
  if (r.cheque_min == null && r.cheque_max == null) return "unknown";
  const m = (v: number | null) => (v == null ? "?" : `${(Number(v) / 1e6).toFixed(0)}m`);
  return `${m(r.cheque_min)}–${m(r.cheque_max)}`;
}

function grouped(raw: string): string {
  const digits = (raw || "").replace(/\D/g, "");
  return digits ? Number(digits).toLocaleString("en-GB") : "";
}

function magnitude(raw: string): string {
  const n = Number((raw || "").replace(/\D/g, ""));
  if (!n) return "";
  if (n >= 1e9) return `£${(n / 1e9).toFixed(n % 1e9 ? 2 : 0)}bn`;
  if (n >= 1e6) return `£${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}m`;
  if (n >= 1e3) return `£${(n / 1e3).toFixed(0)}k`;
  return `£${n}`;
}

export default function CreateListPanel({ onSaved }: { onSaved?: (id: string) => void }) {
  const [form, setForm] = useState({
    sector: "", country_code: "GB", expected_ev_gbp: "", business_description: "",
  });
  const [fundTypes, setFundTypes] = useState<string[]>([]);
  const [top, setTop] = useState(80);
  const [hardGeo, setHardGeo] = useState(true);
  const [hardType, setHardType] = useState(true);
  const [hardSector, setHardSector] = useState(false);
  const [hardSize, setHardSize] = useState(false);

  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [picks, setPicks] = useState<Record<string, Pick>>({});

  const [listName, setListName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  // Adding a house the ranking missed. Bain, Blackstone, Cinven and CVC are
  // not in the book at all today, so a curated list that cannot take a name
  // the model never scored would be wrong by construction.
  const [book, setBook] = useState<any[]>([]);
  const [hunt, setHunt] = useState("");
  useEffect(() => {
    fetch("/api/investors").then((r) => r.json()).then((d) => setBook(d.rows || []));
  }, []);

  function toggleType(key: string) {
    setFundTypes((p) => p.includes(key) ? p.filter((k) => k !== key) : [...p, key]);
  }

  const filters = useMemo(() => ({
    ...form, fund_types: fundTypes, top,
    hard_filters: [...(hardGeo ? ["geography"] : []), ...(hardType ? ["fund_type"] : []),
      ...(hardSector ? ["sector"] : []), ...(hardSize ? ["size"] : [])],
  }), [form, fundTypes, top, hardGeo, hardType, hardSector, hardSize]);

  async function run() {
    setBusy(true); setError(null); setSavedId(null);
    const res = await fetch("/api/rank", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(filters),
    });
    const out = await res.json();
    setBusy(false);
    if (out.error) return setError(out.error);
    setData(out);

    // Everything the ranking returned starts ticked, tiered by position. The
    // job on screen is taking funds OUT and promoting the ones you know —
    // starting from nothing ticked would make a 50-click chore of the
    // common case.
    const next: Record<string, Pick> = {};
    (out.results || []).forEach((r: Result, i: number) => {
      next[r.company_id] = {
        company_id: r.company_id, legal_name: r.legal_name,
        tier: defaultTier(i + 1), rank_position: i + 1, score: r.stated,
        rationale: rationaleFrom(r.reasons), from_rank: true,
      };
    });
    // Anything added by hand survives a re-run; it was a deliberate act.
    for (const p of Object.values(picks)) if (!p.from_rank) next[p.company_id] = p;
    setPicks(next);
  }

  const chosen = Object.values(picks);
  const results: Result[] = data?.results || [];

  function toggle(r: Result, i: number) {
    setPicks((p) => {
      const n = { ...p };
      if (n[r.company_id]) delete n[r.company_id];
      else n[r.company_id] = {
        company_id: r.company_id, legal_name: r.legal_name,
        tier: defaultTier(i + 1), rank_position: i + 1, score: r.stated,
        rationale: rationaleFrom(r.reasons), from_rank: true,
      };
      return n;
    });
  }

  function setTier(company_id: string, tier: number) {
    setPicks((p) => p[company_id]
      ? { ...p, [company_id]: { ...p[company_id], tier } } : p);
  }

  function addByHand(row: any) {
    setPicks((p) => ({
      ...p,
      [row.company_id]: {
        company_id: row.company_id, legal_name: row.legal_name, tier: 1,
        rank_position: null, score: null,
        rationale: "Added by hand", from_rank: false,
      },
    }));
    setHunt("");
  }

  async function save(force: boolean) {
    setSaving(true); setError(null);
    const res = await fetch("/api/lists", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: listName, filters, force,
        members: chosen.map((p) => ({
          company_id: p.company_id, tier: p.tier, rank_position: p.rank_position,
          score: p.score, rationale: p.rationale,
        })),
      }),
    });
    const out = await res.json();
    setSaving(false);
    if (out.error === "duplicate_name") {
      return setError(`A list called "${out.existing?.name}" already exists. `
        + "Rename this one, or press Save again to keep both.");
    }
    if (out.error) return setError(out.error);
    setSavedId(out.id);
    onSaved?.(out.id);
  }

  const field = { padding: "8px 10px", border: "1px solid #d6d3d1", borderRadius: 6,
    fontSize: 14, width: "100%", boxSizing: "border-box" as const, background: "#fff" };
  const label = { fontSize: 12, color: "#57534e", display: "block", marginBottom: 4 };
  const th = { textAlign: "left" as const, fontWeight: 500, fontSize: 12, color: "#78716c",
    padding: "8px 10px", borderBottom: "1px solid #e7e5e4" };
  const td = { padding: "7px 10px", borderBottom: "1px solid #f5f5f4", fontSize: 13.5,
    verticalAlign: "top" as const };

  const hits = hunt.trim().length > 1
    ? book.filter((b) => b.legal_name.toLowerCase().includes(hunt.trim().toLowerCase())
        && !picks[b.company_id]).slice(0, 6)
    : [];

  return (
    <div>
      <p style={{ color: "#78716c", fontSize: 14, margin: "0 0 18px", maxWidth: 820 }}>
        Rank the book against a mandate, then curate it down to the list you would
        actually send. Tick and untick, promote and demote between tiers, add the
        houses the model has never heard of. Saving puts it in the Library; nothing
        is saved until you do.
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12,
        maxWidth: 820, marginBottom: 12 }}>
        <div>
          <label style={label}>Sector</label>
          <input style={field} value={form.sector}
            onChange={(e) => setForm({ ...form, sector: e.target.value })}
            placeholder="Retail technology" />
        </div>
        <div>
          <label style={label}>Country</label>
          <input style={field} value={form.country_code} maxLength={2}
            onChange={(e) => setForm({ ...form,
              country_code: e.target.value.toUpperCase() })} />
        </div>
        <div>
          <label style={label}>Size of raise</label>
          <input style={field} value={grouped(form.expected_ev_gbp)}
            onChange={(e) => setForm({ ...form,
              expected_ev_gbp: e.target.value.replace(/\D/g, "") })}
            placeholder="8,000,000" inputMode="numeric" />
          {magnitude(form.expected_ev_gbp) && (
            <div style={{ fontSize: 12, color: "#78716c", marginTop: 3 }}>
              {magnitude(form.expected_ev_gbp)}
            </div>
          )}
        </div>
        <div>
          <label style={label}>How many to rank</label>
          <input style={field} type="number" value={top} min={10} max={300}
            onChange={(e) => setTop(Number(e.target.value) || 80)} />
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <label style={label}>What the business does</label>
          <textarea style={{ ...field, minHeight: 70, fontFamily: "inherit" }}
            value={form.business_description}
            onChange={(e) => setForm({ ...form, business_description: e.target.value })}
            placeholder="Scan-and-go mobile self-checkout for grocery retailers; payments, computer vision, in-store shopper app" />
        </div>
      </div>

      <div style={{ marginBottom: 10, maxWidth: 820 }}>
        <label style={label}>Fund type</label>
        <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
          {ARDENT_FUND_TYPES.map(([v, l]) => {
            const on = fundTypes.includes(v);
            return (
              <button key={v} type="button" onClick={() => toggleType(v)} style={{
                padding: "5px 10px", borderRadius: 999, fontSize: 12.5, cursor: "pointer",
                border: "1px solid " + (on ? "#1c1917" : "#e7e5e4"),
                background: on ? "#1c1917" : "#fff", color: on ? "#fff" : "#44403c" }}>
                {l}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center",
        fontSize: 12.5, color: "#44403c", marginBottom: 14 }}>
        <span style={{ color: "#78716c" }}>Exclude outright on:</span>
        {([["geography", hardGeo, setHardGeo], ["fund type", hardType, setHardType],
           ["sector", hardSector, setHardSector], ["cheque size", hardSize, setHardSize]] as const)
          .map(([name, on, set]) => (
            <label key={name} style={{ display: "flex", gap: 5, alignItems: "center",
              cursor: "pointer" }}>
              <input type="checkbox" checked={on as boolean}
                onChange={(e) => (set as any)(e.target.checked)} />
              {name}
            </label>
          ))}
        <button onClick={run} disabled={busy} style={{ marginLeft: "auto",
          padding: "8px 16px", borderRadius: 6, border: "none", fontSize: 13.5,
          background: busy ? "#a8a29e" : "#1c1917", color: "#fff", cursor: "pointer" }}>
          {busy ? "Ranking…" : data ? "Rank again" : "Rank the book"}
        </button>
      </div>

      {error && (
        <div style={{ padding: "9px 11px", borderRadius: 7, background: "#fef2f2",
          color: "#b91c1c", fontSize: 13, marginBottom: 12 }}>{error}</div>
      )}

      {data && (
        <>
          <div style={{ position: "sticky", top: 0, zIndex: 10, background: "#fafaf9",
            padding: "10px 0", borderBottom: "1px solid #e7e5e4", marginBottom: 6,
            display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 14 }}>{chosen.length} on the list</strong>
            <span style={{ fontSize: 12.5, color: "#78716c" }}>
              {tierSummary(chosen)}
            </span>
            <span style={{ fontSize: 12.5, color: "#a8a29e" }}>
              {data.qualified} qualified of {data.considered} considered
            </span>
            <input value={listName} onChange={(e) => setListName(e.target.value)}
              placeholder="B Online Series B List - 2026"
              style={{ ...field, width: 300, marginLeft: "auto" }} />
            <button onClick={() => save(!!error)}
              disabled={saving || !listName.trim() || !chosen.length}
              style={{ padding: "8px 16px", borderRadius: 6, border: "none",
                fontSize: 13.5, cursor: "pointer",
                background: listName.trim() && chosen.length ? "#1c1917" : "#e7e5e4",
                color: listName.trim() && chosen.length ? "#fff" : "#a8a29e" }}>
              {saving ? "Saving…" : "Save to Library"}
            </button>
          </div>

          {savedId && (
            <div style={{ padding: "9px 11px", borderRadius: 7, background: "#f0fdf4",
              color: "#15803d", fontSize: 13, marginBottom: 12 }}>
              Saved. It is in the Library now — open it there to export the ICS.
            </div>
          )}

          <div style={{ marginBottom: 14, maxWidth: 420 }}>
            <label style={label}>Add a fund the ranking missed</label>
            <input style={field} value={hunt} onChange={(e) => setHunt(e.target.value)}
              placeholder="Type a name…" />
            {hits.map((h) => (
              <button key={h.company_id} onClick={() => addByHand(h)} style={{
                display: "block", width: "100%", textAlign: "left", marginTop: 4,
                padding: "6px 9px", borderRadius: 6, fontSize: 13, cursor: "pointer",
                border: "1px solid #e7e5e4", background: "#fff" }}>
                {h.legal_name}
                <span style={{ color: "#a8a29e", marginLeft: 6, fontSize: 11.5 }}>
                  {fundTypesLabel(h.fund_types) || "unclassified"}
                </span>
              </button>
            ))}
          </div>

          {chosen.filter((p) => !p.from_rank).length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ ...label, fontWeight: 600 }}>Added by hand</div>
              {chosen.filter((p) => !p.from_rank).map((p) => (
                <div key={p.company_id} style={{ display: "flex", alignItems: "center",
                  gap: 8, padding: "5px 0", fontSize: 13.5 }}>
                  <span>{p.legal_name}</span>
                  <select value={p.tier}
                    onChange={(e) => setTier(p.company_id, Number(e.target.value))}
                    style={{ ...field, width: 90, padding: "3px 6px", fontSize: 12.5 }}>
                    {TIERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <button onClick={() => setPicks((prev) => {
                    const n = { ...prev }; delete n[p.company_id]; return n;
                  })} style={{ border: "none", background: "none", cursor: "pointer",
                    color: "#a8a29e" }}>×</button>
                </div>
              ))}
            </div>
          )}

          <div style={{ overflowX: "auto", border: "1px solid #e7e5e4",
            borderRadius: 10, background: "#fff" }}>
            <table style={{ borderCollapse: "collapse", width: "100%" }}>
              <thead>
                <tr>
                  <th style={{ ...th, width: 34 }}></th>
                  <th style={{ ...th, width: 40 }}>#</th>
                  <th style={th}>Investor</th>
                  <th style={{ ...th, width: 100 }}>Tier</th>
                  <th style={th}>Fund type</th>
                  <th style={th}>Cheque</th>
                  <th style={th}>Fit</th>
                  <th style={th}>Why</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => {
                  const on = !!picks[r.company_id];
                  return (
                    <tr key={r.company_id} style={{
                      background: on ? "#fff" : "#fafaf9",
                      opacity: on ? 1 : 0.55 }}>
                      <td style={td}>
                        <input type="checkbox" checked={on}
                          onChange={() => toggle(r, i)} />
                      </td>
                      <td style={{ ...td, color: "#a8a29e" }}>{i + 1}</td>
                      <td style={td}>
                        <a href={`/investor/${r.company_id}`} target="_blank"
                          rel="noreferrer" style={{ color: "#1c1917" }}>
                          {r.legal_name}
                        </a>
                      </td>
                      <td style={td}>
                        {on ? (
                          <select value={picks[r.company_id].tier}
                            onChange={(e) =>
                              setTier(r.company_id, Number(e.target.value))}
                            style={{ padding: "3px 6px", fontSize: 12.5,
                              border: "1px solid #d6d3d1", borderRadius: 5,
                              background: "#fff" }}>
                            {TIERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                          </select>
                        ) : <span style={{ color: "#d6d3d1" }}>—</span>}
                      </td>
                      <td style={{ ...td, fontSize: 12.5 }}>
                        {fundTypesLabel(r.fund_types)
                          || <span style={{ color: "#b45309" }}>—</span>}
                      </td>
                      <td style={{ ...td, fontSize: 12.5 }}>{cheque(r)}</td>
                      <td style={{ ...td, fontSize: 12.5 }}>
                        {(r.stated * 100).toFixed(0)}%
                        {r.revealed != null && (
                          <span style={{ color: "#a8a29e" }}>
                            {" "}· {(r.revealed * 100).toFixed(0)}% ev
                          </span>
                        )}
                      </td>
                      <td style={{ ...td, fontSize: 11.5, color: "#78716c",
                        maxWidth: 360 }}>
                        {rationaleFrom(r.reasons) || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
