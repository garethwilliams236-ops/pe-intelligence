// Is this fund already in the book under another name?
//
// The Bible carries Carlyle three times, Bridgepoint three times and Advent
// three times. Every one started as somebody adding a fund that was already
// there under a different spelling, and the guard that let it happen was an
// exact-name check — the same guard the new_fund accept path started with.
//
// Four tests, strongest evidence first. None of them is a verdict: BGF and BGF
// Ventures really were two vehicles, so the job here is to put the candidates
// in front of a person, not to decide.

export type Named = { company_id: string; legal_name: string };

export type Candidate = {
  company_id: string;
  legal_name: string;
  test: "exact" | "leading" | "initials" | "similar";
  note: string;
};

// Mirrors public.normalise_name closely enough for surfacing candidates. The
// authoritative check still happens in the database on accept; this is for
// showing a reviewer what to look at.
export function normalise(name: string): string {
  return (name || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Words a firm drops from its own acronym. NOT the generic industry words —
// BGF is Business Growth FUND and SEP is Scottish Equity PARTNERS, so stripping
// "fund" and "partners" would miss the exact cases this is for.
const LEAD_WORDS = new Set(["the"]);
const SUFFIXES = new Set(["limited", "ltd", "llp", "plc", "inc", "group"]);

/** Every acronym a firm might plausibly be known by. A set, because the
 *  convention varies: The Hut Group really is THG, The Carlyle Group is just
 *  Carlyle. Offer both rather than guessing which rule a firm follows. */
export function initials(name: string): Set<string> {
  const words = normalise(name).split(" ").filter(Boolean);
  if (words.length < 2) return new Set();
  const acro = (ws: string[]) => ws.map((w) => w[0]).join("");
  const out = new Set<string>([acro(words)]);
  if (LEAD_WORDS.has(words[0])) out.add(acro(words.slice(1)));
  if (SUFFIXES.has(words[words.length - 1])) {
    out.add(acro(words.slice(0, -1)));
    if (LEAD_WORDS.has(words[0])) out.add(acro(words.slice(1, -1)));
  }
  return new Set([...out].filter((a) => a.length >= 2));
}

export function isAcronymOf(short: string, long: string): boolean {
  const s = normalise(short).replace(/ /g, "");
  // Below two letters it collides with everything; above six nobody is using
  // it as an acronym.
  if (s.length < 2 || s.length > 6) return false;
  return initials(long).has(s);
}

/** One name is the leading run of words of the other: "BGF" / "BGF Ventures". */
export function leading(a: string, b: string): boolean {
  const ta = normalise(a).split(" ").filter(Boolean);
  const tb = normalise(b).split(" ").filter(Boolean);
  if (!ta.length || !tb.length || ta.join(" ") === tb.join(" ")) return false;
  const [short, long] = ta.length < tb.length ? [ta, tb] : [tb, ta];
  return short.every((w, i) => long[i] === w);
}

// Dice coefficient on character bigrams. Used only above a HIGH threshold:
// "Activa Capital" is a trigram neighbour of 217 other funds because almost
// every house in the book is "<something> Capital", so anything loose enough
// to catch "Andreesen"/"Andreessen" also catches "468 Capital"/"SL Capital".
// 0.80 keeps the typos and drops the noise.
function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = s.replace(/ /g, "");
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}

export function similarity(a: string, b: string): number {
  const A = bigrams(normalise(a));
  const B = bigrams(normalise(b));
  let shared = 0, total = 0;
  for (const [, n] of A) total += n;
  for (const [, n] of B) total += n;
  for (const [g, n] of A) shared += Math.min(n, B.get(g) || 0);
  return total ? (2 * shared) / total : 0;
}

export const SIMILAR_THRESHOLD = 0.8;

/** Everything in `book` that might be the same firm as `name`, best first. */
export function findCandidates(name: string, book: Named[]): Candidate[] {
  const want = normalise(name);
  const out: Candidate[] = [];
  const seen = new Set<string>();

  const add = (b: Named, test: Candidate["test"], note: string) => {
    const key = `${b.company_id}:${test}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ company_id: b.company_id, legal_name: b.legal_name, test, note });
  };

  for (const b of book) {
    const theirs = normalise(b.legal_name);
    if (!theirs) continue;
    if (theirs === want) {
      add(b, "exact", "already in the book under this name");
    } else if (leading(want, theirs)) {
      add(b, "leading", "one name leads the other");
    } else if (isAcronymOf(name, b.legal_name)) {
      add(b, "initials", `${name} is the initials of this`);
    } else if (isAcronymOf(b.legal_name, name)) {
      add(b, "initials", `${b.legal_name} is the initials of this`);
    } else {
      const sim = similarity(name, b.legal_name);
      if (sim >= SIMILAR_THRESHOLD) {
        add(b, "similar", `${Math.round(sim * 100)}% the same spelling`);
      }
    }
  }

  const rank = { exact: 0, initials: 1, leading: 2, similar: 3 };
  out.sort((x, y) => rank[x.test] - rank[y.test]
    || x.legal_name.localeCompare(y.legal_name));
  return out.slice(0, 6);
}
