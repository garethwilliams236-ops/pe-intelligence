"use client";

import { useEffect, useState } from "react";
import InvestorGrid from "./InvestorGrid";
import RankPanel from "./RankPanel";
import UpdatesPanel from "./UpdatesPanel";
import AddFundPanel from "./AddFundPanel";
import CreateListPanel from "./CreateListPanel";
import LibraryPanel from "./LibraryPanel";

// The Bible is the record; Updates is what a robot proposes adding to it and is
// the only way anything automated gets in; Rank is the record being used. Create
// Investor List and the Library are the OUTPUT — the ICS a client actually
// receives — and they come last in the bar because they are worth nothing until
// the book underneath them is right.
const TABS: [string, string][] = [
  ["investors", "Investor Bible"],
  ["updates", "Updates"],
  ["add", "Add a fund"],
  ["rank", "Rank a mandate"],
  ["create", "Create Investor List"],
  ["library", "Library"],
];

export default function Page() {
  const [tab, setTab] = useState("investors");
  // Saving a list hands its id to the Library so the tab opens on what you
  // just made rather than on a wall of forty.
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  const [viewer, setViewer] = useState<any>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    fetch("/api/me")
      .then((r) => r.json())
      .then((d) => { setViewer(d.viewer); setChecked(true); });
  }, []);

  // A valid Supabase session with no ACTIVE profile is the awkward case: the
  // middleware waves it through because a user exists, then every API call
  // refuses it. Rendering the app and letting each panel fail is how you get
  // "Not signed in" on a screen belonging to someone who plainly is. Say what
  // has actually happened, and — crucially — offer the way out, because the
  // sign-out control normally lives in a header this person never reaches.
  if (checked && !viewer) {
    return (
      <main style={{ maxWidth: 460, margin: "14vh auto", padding: "0 24px" }}>
        <h1 style={{ fontSize: 20, fontWeight: 600, margin: "0 0 8px" }}>
          This account has no access
        </h1>
        <p style={{ color: "#57534e", fontSize: 14, lineHeight: 1.5 }}>
          You are signed in, but the account is not active for PE Intelligence.
          Accounts outside Ardent are created inactive and have to be turned on
          by an administrator.
        </p>
        <p style={{ color: "#57534e", fontSize: 14, lineHeight: 1.5 }}>
          If you have an Ardent address, sign out and use that one.
        </p>
        <form action="/auth/signout" method="post">
          <button type="submit" style={{ marginTop: 6, padding: "9px 18px",
            borderRadius: 6, border: "none", background: "#1c1917", color: "#fff",
            fontSize: 14, cursor: "pointer" }}>
            Sign out
          </button>
        </form>
      </main>
    );
  }

  return (
    <main style={{ maxWidth: 1800, margin: "0 auto", padding: "28px 24px 80px" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 14 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0 }}>PE Intelligence</h1>
        {viewer && (
          <span style={{ marginLeft: "auto", fontSize: 12.5, color: "#a8a29e" }}>
            {viewer.email}
            {/* A viewer can read the Bible and not change it, and ought to know
                that before they try and get a 403. */}
            {viewer.role === "viewer" && " · read only"}
            <form action="/auth/signout" method="post" style={{ display: "inline" }}>
              <button type="submit" style={{ marginLeft: 10, border: "none",
                background: "none", color: "#78716c", fontSize: 12.5,
                cursor: "pointer", padding: 0 }}>
                sign out
              </button>
            </form>
          </span>
        )}
      </div>

      <div style={{ display: "flex", gap: 4, borderBottom: "1px solid #e7e5e4",
        marginBottom: 20 }}>
        {TABS.map(([key, name]) => (
          <button key={key} onClick={() => setTab(key)} style={{
            padding: "9px 16px", fontSize: 14, cursor: "pointer", background: "none",
            border: "none", borderBottom: "2px solid " + (tab === key ? "#1c1917" : "transparent"),
            color: tab === key ? "#1c1917" : "#78716c",
            fontWeight: tab === key ? 600 : 400, marginBottom: -1 }}>
            {name}
          </button>
        ))}
      </div>

      {tab === "investors" ? <InvestorGrid />
        : tab === "updates" ? <UpdatesPanel />
        : tab === "add" ? <AddFundPanel />
        : tab === "rank" ? <RankPanel />
        : tab === "create"
          ? <CreateListPanel onSaved={(id) => { setJumpTo(id); }} />
        : <LibraryPanel jumpTo={jumpTo} />}
    </main>
  );
}
