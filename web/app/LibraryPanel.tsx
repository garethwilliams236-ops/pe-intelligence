"use client";

import { useCallback, useEffect, useState } from "react";
import { ListMember, ListRow, TIERS, tierSummary, when } from "@/lib/lists";

// The Library. Every Investor List, historical and new in one place.
//
// Thirty-nine of these were loaded from the Distribution folders and have
// never had a screen — they are marked `from the archive` and their membership
// cannot be edited, because they are a record of who was actually approached
// rather than a working document. Renaming one IS allowed: a wrong name is
// Ardent's own filing mistake, not a rewriting of what happened.

export default function LibraryPanel({ jumpTo }: { jumpTo?: string | null }) {
  const [rows, setRows] = useState<ListRow[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(jumpTo || null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch("/api/lists").then((r) => r.json()).then((d) => {
      if (d.error) return setError(d.error);
      setRows(d.rows || []);
    });
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (jumpTo) setOpenId(jumpTo); }, [jumpTo]);

  if (error) return <p style={{ color: "#b91c1c" }}>{error}</p>;
  if (!rows) return <p style={{ color: "#78716c", fontSize: 14 }}>Loading the Library…</p>;

  const mine = rows.filter((r) => r.origin === "analyst");
  const archive = rows.filter((r) => r.origin === "ics");

  return (
    <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <p style={{ color: "#78716c", fontSize: 14, margin: "0 0 18px", maxWidth: 800 }}>
          Every Investor List. The ones from the archive were loaded from the
          Distribution folders — a record of who was actually approached on
          {" "}{archive.length} past mandates. Build a new one from
          {" "}<em>Create Investor List</em>.
        </p>

        <Section title="Built here" rows={mine} openId={openId} onOpen={setOpenId}
          empty="Nothing yet. Create Investor List makes the first one." />
        <Section title={`From the archive (${archive.length})`} rows={archive}
          openId={openId} onOpen={setOpenId} empty="None loaded." />
      </div>

      {openId && (
        <ListDetail id={openId} onClose={() => setOpenId(null)} onChanged={load} />
      )}
    </div>
  );
}

function Section({ title, rows, openId, onOpen, empty }: {
  title: string; rows: ListRow[]; openId: string | null;
  onOpen: (id: string) => void; empty: string;
}) {
  return (
    <div style={{ marginBottom: 22 }}>
      <div style={{ fontSize: 12, color: "#78716c", marginBottom: 6 }}>{title}</div>
      {!rows.length && (
        <div style={{ fontSize: 13, color: "#a8a29e" }}>{empty}</div>
      )}
      {rows.map((r) => (
        <button key={r.id} onClick={() => onOpen(r.id)} style={{
          display: "block", width: "100%", textAlign: "left", marginBottom: 6,
          padding: "10px 12px", borderRadius: 8, cursor: "pointer", background: "#fff",
          border: "1px solid " + (openId === r.id ? "#1c1917" : "#e7e5e4") }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
            <strong style={{ fontSize: 14 }}>{r.name}</strong>
            <span style={{ fontSize: 12, color: "#a8a29e" }}>
              {r.member_count} fund{r.member_count === 1 ? "" : "s"}
            </span>
            <span style={{ marginLeft: "auto", fontSize: 12, color: "#a8a29e" }}>
              {when(r.created_at)}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: "#a8a29e", marginTop: 2 }}>
            {[r.client_name, r.mandate_code, r.created_by_email].filter(Boolean).join(" · ")
              || (r.origin === "ics" ? "from the archive" : "built here")}
          </div>
        </button>
      ))}
    </div>
  );
}

function ListDetail({ id, onClose, onChanged }:
  { id: string; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<any>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/api/lists?id=${id}`).then((r) => r.json()).then((d) => {
      setData(d);
      setName(d.list?.name || "");
    });
  }, [id]);
  useEffect(() => { load(); }, [load]);

  async function patch(body: Record<string, unknown>) {
    setBusy(true); setError(null);
    const res = await fetch("/api/lists", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, ...body }),
    });
    const out = await res.json();
    setBusy(false);
    if (out.error) return setError(out.error);
    load(); onChanged();
  }

  // The export is a POST returning a file, not a link, because it is an
  // authorised server-side action that writes an audit row — a GET you could
  // paste into a browser bar would be a bulk contact dump with a URL.
  async function exportIcs() {
    setExporting(true); setError(null);
    const res = await fetch("/api/lists/export", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ list_id: id }),
    });
    setExporting(false);
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      return setError(out.error || "The export failed.");
    }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = (res.headers.get("content-disposition") || "")
      .match(/filename="([^"]+)"/)?.[1] || "ICS.xlsx";
    a.click();
    URL.revokeObjectURL(a.href);
    load(); onChanged();
  }

  const box = { width: 560, flexShrink: 0, background: "#fff",
    border: "1px solid #e7e5e4", borderRadius: 10, padding: 16,
    position: "sticky" as const, top: 16, maxHeight: "86vh", overflow: "auto" };
  const field = { padding: "7px 9px", border: "1px solid #d6d3d1", borderRadius: 6,
    fontSize: 13.5, width: "100%", boxSizing: "border-box" as const, background: "#fff" };
  const small = { padding: "5px 10px", borderRadius: 6, fontSize: 12.5,
    cursor: "pointer", border: "1px solid #e7e5e4", background: "#fff", color: "#44403c" };

  if (!data) return <div style={box}>Loading…</div>;
  if (data.error) return <div style={box}><p style={{ color: "#b91c1c" }}>{data.error}</p></div>;

  const list: ListRow = data.list;
  const members: ListMember[] = data.members || [];
  const historical = list.origin === "ics";

  return (
    <div style={box}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 8 }}>
        <strong style={{ fontSize: 16 }}>{list.name}</strong>
        <button onClick={onClose} style={{ marginLeft: "auto", border: "none",
          background: "none", cursor: "pointer", color: "#a8a29e", fontSize: 18 }}>×</button>
      </div>

      <div style={{ fontSize: 12, color: "#a8a29e", marginBottom: 12 }}>
        {members.length} fund{members.length === 1 ? "" : "s"} · {tierSummary(members)}
        {" · "}{when(list.created_at)}
        {list.created_by_email ? ` · ${list.created_by_email}` : ""}
      </div>

      {historical && (
        <div style={{ padding: "8px 10px", borderRadius: 7, background: "#fffbeb",
          border: "1px solid #fde68a", color: "#92400e", fontSize: 12.5,
          marginBottom: 12 }}>
          From the archive. Its membership is a record of who was approached and
          cannot be changed — the name can.
        </div>
      )}

      <button onClick={exportIcs} disabled={exporting || !members.length}
        style={{ width: "100%", padding: "9px 0", borderRadius: 6, border: "none",
          fontSize: 13.5, cursor: "pointer", marginBottom: 10,
          background: members.length ? "#1c1917" : "#e7e5e4",
          color: members.length ? "#fff" : "#a8a29e" }}>
        {exporting ? "Building the workbook…" : "Export ICS (Excel)"}
      </button>
      <div style={{ fontSize: 11.5, color: "#a8a29e", marginBottom: 14 }}>
        Three tabs, matching the Ardent template. Carries contact details in
        bulk, so every export is counted against the list.
        {(list as any).export_count > 0 && (
          <> Sent {(list as any).export_count} time
            {(list as any).export_count === 1 ? "" : "s"}
            {(list as any).last_exported_at
              ? `, last on ${when((list as any).last_exported_at)}` : ""}.</>
        )}
      </div>

      <div style={{ display: "flex", gap: 6, marginBottom: 14 }}>
        <input style={field} value={name} onChange={(e) => setName(e.target.value)} />
        <button style={small} disabled={busy || name === list.name}
          onClick={() => patch({ name })}>Rename</button>
        <button style={small} disabled={busy}
          onClick={() => patch({ archive: true })}>Archive</button>
      </div>

      {error && (
        <div style={{ fontSize: 12.5, color: "#b91c1c", marginBottom: 10 }}>{error}</div>
      )}

      {Object.keys(list.filters || {}).length > 0 && (
        <details style={{ marginBottom: 12 }}>
          <summary style={{ fontSize: 12, color: "#78716c", cursor: "pointer" }}>
            How it was drawn
          </summary>
          <pre style={{ fontSize: 11, color: "#57534e", background: "#fafaf9",
            padding: 8, borderRadius: 6, overflowX: "auto", marginTop: 6 }}>
            {JSON.stringify(list.filters, null, 1)}
          </pre>
        </details>
      )}

      {[1, 2, 3].map((tier) => {
        const group = members.filter((m) => m.tier === tier);
        if (!group.length) return null;
        return (
          <div key={tier} style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: "#78716c", marginBottom: 4 }}>
              {TIERS.find(([t]) => t === tier)?.[1]} — {group.length}
            </div>
            {group.map((m) => (
              <div key={m.company_id} style={{ padding: "6px 0",
                borderTop: "1px solid #f5f5f4" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                  <a href={`/investor/${m.company_id}`} target="_blank" rel="noreferrer"
                    style={{ fontSize: 13.5, color: "#1c1917" }}>
                    {m.legal_name}
                  </a>
                  {m.rank_position && (
                    <span style={{ fontSize: 11, color: "#a8a29e" }}>
                      #{m.rank_position}
                    </span>
                  )}
                  {!historical && (
                    <>
                      <select value={m.tier} disabled={busy}
                        onChange={(e) => patch({ set_tier: [{ company_id: m.company_id,
                          tier: Number(e.target.value) }] })}
                        style={{ marginLeft: "auto", padding: "2px 5px", fontSize: 11.5,
                          border: "1px solid #e7e5e4", borderRadius: 4,
                          background: "#fff" }}>
                        {TIERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                      <button disabled={busy}
                        onClick={() => patch({ remove: [m.company_id] })}
                        style={{ border: "none", background: "none", cursor: "pointer",
                          color: "#a8a29e" }}>×</button>
                    </>
                  )}
                </div>
                {m.stages?.length > 0 && (
                  <div style={{ fontSize: 11, color: "#78716c" }}>
                    got as far as: {m.stages.join(", ")}
                  </div>
                )}
                {m.rationale && (
                  <div style={{ fontSize: 11, color: "#a8a29e" }}>{m.rationale}</div>
                )}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
