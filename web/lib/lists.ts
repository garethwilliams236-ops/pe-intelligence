// Shared vocabulary for the Library and the curation screen.

export const TIERS: [number, string][] = [
  [1, "Tier 1"],
  [2, "Tier 2"],
  [3, "Tier 3"],
];

// The template's own defaults, from the blank ICS: Tier 1 is the first wave,
// Tier 2 the reserves, Tier 3 everyone else worth keeping on the sheet. These
// are a starting point the analyst drags from, not a rule.
export const TIER_DEFAULT_CUTS = { tier1: 20, tier2: 35 };

export function defaultTier(rankPosition: number): number {
  if (rankPosition <= TIER_DEFAULT_CUTS.tier1) return 1;
  if (rankPosition <= TIER_DEFAULT_CUTS.tier2) return 2;
  return 3;
}

export const SIGNAL_LABEL: Record<string, string> = {
  sector_fit: "Sector", size_fit: "Cheque", deal_type_fit: "Fund type",
  geography_fit: "Geography", thesis_similarity: "Portfolio",
  recent_activity: "Activity",
};

// The ranker's reasons, flattened into the sentence that becomes the template's
// "Rationale for Investment" column. A client reads this, so it is prose rather
// than a score dump — and it is snapshotted into the list at save time, because
// the ranker will move and a list that went out has to keep saying what it said.
export function rationaleFrom(reasons: Record<string, string> | null | undefined): string {
  if (!reasons) return "";
  return Object.entries(reasons)
    .map(([k, v]) => `${SIGNAL_LABEL[k] || k}: ${v}`)
    .join("; ");
}

export type ListRow = {
  id: string;
  name: string;
  description: string | null;
  origin: "analyst" | "ics";
  mandate_id: string | null;
  filters: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  created_by_email: string | null;
  client_name: string | null;
  mandate_code: string | null;
  member_count: number;
};

export type ListMember = {
  company_id: string;
  legal_name: string;
  note: string | null;
  added_at: string;
  tier: number;
  rank_position: number | null;
  score: number | null;
  rationale: string | null;
  stages: string[];
};

export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-GB",
    { day: "numeric", month: "short", year: "numeric" });
}

// "T1 20 · T2 15 · T3 13" — the line that tells you whether the curation is
// finished, since the template's Summary of Pipeline counts by tier.
export function tierSummary(members: { tier: number }[]): string {
  const c = [1, 2, 3].map((t) => members.filter((m) => m.tier === t).length);
  return c.map((n, i) => `T${i + 1} ${n}`).join(" · ");
}
