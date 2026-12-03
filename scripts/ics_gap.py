"""What the ICS loader has been throwing away.

`ics_load` records an outcome only where the investor name resolves against the
master list, because `mandate_investor_outcomes.investor_company_id` references
`investors`. That constraint is right — an outcome against an investor we cannot
identify is not usable evidence — but it means every unmatched name has been read
and discarded on every run since WP6.

Those names are the most interesting thing in the corpus. Bain, Blackstone,
Cinven and CVC are absent from the Bible, and the roadmap says no large-cap
mandate produces a credible list until they are in. An analyst wrote them onto a
control sheet by hand; they have been sitting in these spreadsheets all along.

This script WRITES NOTHING. It parses every ICS file across both client trees,
resolves each name the way the rest of the project does, and reports what does
not match — ordered by how many separate mandates carry it, because a name on
twelve sheets is a real house and a name on one is probably a typo.

    python3 scripts/ics_gap.py                # the summary and the top names
    python3 scripts/ics_gap.py --all          # every unmatched name
    python3 scripts/ics_gap.py --csv out.csv  # for review in Excel
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import db                                      # noqa: E402
from scripts.ics_parse import best_parse, discover          # noqa: E402


def resolve(conn, name: str) -> str | None:
    """Exact normalised name, then a single leading-token candidate.

    The same rule as the control-sheet loader and promotion, and for the same
    reason: a trigram neighbour of "Activa Capital" is 217 other funds, because
    almost every house in the book is "<something> Capital". Ambiguity returns
    nothing rather than writing to the wrong fund.
    """
    exact = db.all_rows(
        conn,
        """
        select i.company_id
        from public.investors i join public.companies c on c.id = i.company_id
        where public.normalise_name(c.legal_name) = public.normalise_name(%s)
        """,
        (name,),
    )
    if len(exact) == 1:
        return exact[0]["company_id"]
    if exact:
        return None

    want = db.scalar(conn, "select public.normalise_name(%s)", (name,)) or ""
    tokens = want.split()
    if not tokens:
        return None
    rows = db.all_rows(
        conn,
        """
        select i.company_id, public.normalise_name(c.legal_name) as norm
        from public.investors i join public.companies c on c.id = i.company_id
        where split_part(public.normalise_name(c.legal_name), ' ', 1) = %s
        """,
        (tokens[0],),
    )
    leads = [r for r in rows if r["norm"].split()[: len(tokens)] == tokens]
    return leads[0]["company_id"] if len(leads) == 1 else None


# Names that are not investors. Control sheets carry section headers, totals and
# notes-to-self in the name column, and counting those as missing funds would
# bury the real ones.
NOISE = {
    "", "total", "totals", "name", "investor", "investors", "tbc", "tbd", "n/a",
    "na", "none", "other", "others", "notes", "comments", "status", "tier 1",
    "tier 2", "tier 3", "tier1", "tier2", "tier3", "new", "sum", "count",
}


def is_noise(name: str) -> bool:
    low = name.strip().lower()
    if low in NOISE:
        return True
    if len(low) < 3:
        return True
    # A cell that is only digits, punctuation or a date is a stray, not a firm.
    if not any(ch.isalpha() for ch in low):
        return True
    return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--all", action="store_true", help="every unmatched name")
    ap.add_argument("--csv", help="write the unmatched names to a CSV")
    args = ap.parse_args()

    print("  scanning both client trees for Distribution sheets…", flush=True)
    candidates = discover()
    print(f"  {len(candidates)} client folders with a Distribution sheet\n")

    matched_names: Counter[str] = Counter()
    unmatched_mandates: defaultdict[str, set[str]] = defaultdict(set)
    unmatched_types: defaultdict[str, Counter[str]] = defaultdict(Counter)
    files_ok = files_bad = 0
    rows_total = 0

    with db.connect() as conn:
        cache: dict[str, str | None] = {}
        total = len(candidates)
        for n, (client, paths) in enumerate(sorted(candidates.items()), 1):
            print(f"  [{n}/{total}] {client} ({len(paths)} candidate"
                  f"{'' if len(paths)==1 else 's'})…", flush=True)
            parsed, _tried = best_parse(paths)
            if parsed.get("error") or not parsed.get("rows"):
                files_bad += 1
                print(f"  -- {client}: {parsed.get('error', 'no rows')}")
                continue
            files_ok += 1
            for row in parsed["rows"]:
                name = row["name"]
                if is_noise(name):
                    continue
                rows_total += 1
                if name not in cache:
                    cache[name] = resolve(conn, name)
                if cache[name]:
                    matched_names[name] += 1
                else:
                    unmatched_mandates[name].add(client)
                    if row.get("type"):
                        unmatched_types[name][row["type"]] += 1

    print(f"\n  files parsed            {files_ok}  (failed: {files_bad})")
    print(f"  investor rows read      {rows_total}")
    print(f"  distinct names matched  {len(matched_names)}")
    print(f"  distinct names MISSING  {len(unmatched_mandates)}")

    ranked = sorted(unmatched_mandates.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    multi = [(n, cs) for n, cs in ranked if len(cs) > 1]
    print(f"  — of which on >1 mandate {len(multi)}  <- these are real houses\n")

    show = ranked if args.all else ranked[:40]
    for name, clients in show:
        types = unmatched_types.get(name)
        kind = f"  [{types.most_common(1)[0][0]}]" if types else ""
        print(f"  {len(clients):3d}  {name}{kind}")
    if not args.all and len(ranked) > len(show):
        print(f"\n  … {len(ranked) - len(show)} more. Add --all.")

    # The four the roadmap says block large-cap mandates, checked by name.
    print()
    for want in ("Bain", "Blackstone", "Cinven", "CVC"):
        hits = [n for n in unmatched_mandates if want.lower() in n.lower()]
        if hits:
            print(f"  {want}: found in the sheets as "
                  + ", ".join(f"{h} ({len(unmatched_mandates[h])})" for h in hits[:4]))
        else:
            print(f"  {want}: not in the sheets under that name")

    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["name", "mandates", "clients", "type_seen"])
            for name, clients in ranked:
                types = unmatched_types.get(name)
                w.writerow([name, len(clients), "; ".join(sorted(clients)),
                            types.most_common(1)[0][0] if types else ""])
        print(f"\n  wrote {args.csv}")

    print("\n  Nothing was written to the database.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
