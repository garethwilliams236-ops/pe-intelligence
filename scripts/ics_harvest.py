"""Propose the funds Ardent's own control sheets name and the Bible does not hold.

Reads the CSV `ics_gap` wrote rather than re-parsing 54 client folders — the
parse takes minutes over the OneDrive bridge and the answer does not change
between runs. Re-run `ics_gap` first if the sheets have moved on.

Nothing is written to an investor record. Each name becomes ONE pending
proposal with field 'new_fund', which Gareth accepts, amends or rejects in the
Updates tab like any scraped change. Accepting creates the company and the
investor row; rejecting records that the name was not a fund, which is how the
next harvest learns to leave section headers alone.

    python3 scripts/ics_harvest.py                      # dry run, says what it would do
    python3 scripts/ics_harvest.py --apply              # writes the proposals
    python3 scripts/ics_harvest.py --min-mandates 3 --apply
"""

from __future__ import annotations

import argparse
import csv
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import db                                   # noqa: E402

DEFAULT_CSV = "/tmp/ics-missing.csv"

# The sheets' own Type words, mapped onto Ardent's nine categories — and ONLY
# where the mapping is unambiguous.
#
# "PE" is deliberately absent. It could be mbo or lbo and the roadmap is
# explicit that a wrong fund type is worse than a missing one: it puts the wrong
# houses at the top of a client-facing list. "Financial", "UK", "Investor" and
# "Syndicate" say nothing about strategy at all. Those arrive unclassified and
# show up in the Bible's "no fund type" counter, which is the honest place for
# them.
TYPE_HINT = {
    "vc": "vc",
    "vct": "vct",
    "eis/vct": "vct",
    "lp": "lp",
    "hnw": "hnw",
    "family office": "family_office",
    "strategic": "corp_strategy_office",
    "corp vc": "corp_strategy_office",
    "corporate vc": "corp_strategy_office",
    "corporate": "corp_strategy_office",
    "trade": "corp_strategy_office",
}


def hint_for(raw: str) -> str:
    return TYPE_HINT.get((raw or "").strip().lower(), "")


def confidence_for(mandates: int) -> float:
    """More sheets, more certainty. Two analysts writing the same name on two
    different client engagements is a different quality of evidence from one
    cell on one spreadsheet — and a scrape sits at 0.5, so the floor here is
    deliberately above it."""
    return round(min(0.95, 0.65 + 0.05 * mandates), 3)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", default=DEFAULT_CSV)
    ap.add_argument("--min-mandates", type=int, default=2)
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    if not os.path.exists(args.csv):
        print(f"  {args.csv} not found — run scripts/ics_gap.py --csv {args.csv} first")
        return 1

    rows = []
    with open(args.csv, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            n = int(row.get("mandates") or 0)
            if n < args.min_mandates:
                continue
            rows.append({
                "name": (row.get("name") or "").strip(),
                "mandates": n,
                "clients": (row.get("clients") or "").strip(),
                "type": (row.get("type_seen") or "").strip(),
            })
    rows.sort(key=lambda r: (-r["mandates"], r["name"].lower()))
    print(f"  {len(rows)} names on {args.min_mandates}+ mandates\n")

    with db.connect() as conn:
        # Two things can have changed since the CSV was written: a name may now
        # be in the book, and a name may already be sitting in the queue.
        existing = {
            r["norm"] for r in db.all_rows(conn, """
                select public.normalise_name(c.legal_name) as norm
                from public.investors i join public.companies c on c.id = i.company_id
            """)
        }
        pending = {
            (r["n"] or "").strip().lower() for r in db.all_rows(conn, """
                select proposed_name as n from public.investor_update_proposals
                where status = 'pending' and company_id is null
            """)
        }
        reviewed = {
            (r["n"] or "").strip().lower() for r in db.all_rows(conn, """
                select proposed_name as n from public.investor_update_proposals
                where status <> 'pending' and company_id is null
            """)
        }

        fresh, skipped = [], {"in the book": 0, "already queued": 0, "already reviewed": 0}
        for r in rows:
            norm = db.scalar(conn, "select public.normalise_name(%s)", (r["name"],)) or ""
            low = r["name"].lower()
            if norm in existing:
                skipped["in the book"] += 1
            elif low in pending:
                skipped["already queued"] += 1
            elif low in reviewed:
                # Rejected once is an answer. Re-proposing it every harvest
                # would make the queue un-clearable.
                skipped["already reviewed"] += 1
            else:
                fresh.append(r)

        for reason, n in skipped.items():
            if n:
                print(f"  skipped {n:4d}  {reason}")
        print(f"\n  {len(fresh)} to propose")
        typed = sum(1 for r in fresh if hint_for(r["type"]))
        print(f"  {typed} of them with a fund type we can map, "
              f"{len(fresh) - typed} arriving unclassified\n")

        for r in fresh[:15]:
            h = hint_for(r["type"])
            print(f"  {r['mandates']:3d}  {r['name']:42s} "
                  f"{h or '(unclassified)'}  conf {confidence_for(r['mandates'])}")
        if len(fresh) > 15:
            print(f"  … {len(fresh) - 15} more")

        if not args.apply:
            print("\n  dry run — nothing written. Add --apply.")
            return 0
        if not fresh:
            print("\n  nothing to do.")
            return 0

        run = db.one(conn, """
            insert into public.investor_update_runs (trigger, notes)
            values ('manual', 'ics_harvest: names from Ardent control sheets')
            returning id
        """)
        for r in fresh:
            # The client names go in the evidence, because a reviewer judging
            # "is this a real fund" wants to know which engagements it came
            # from. They do NOT travel into investor_field_history on accept —
            # see the API — because the client linkage is the confidential part.
            db.execute(conn, """
                insert into public.investor_update_proposals
                  (run_id, field, proposed_name, proposed_value, confidence,
                   evidence_snippet)
                values (%s, 'new_fund', %s, %s, %s, %s)
            """, (run["id"], r["name"], f"{r['name']}|{hint_for(r['type'])}",
                  confidence_for(r["mandates"]),
                  f"On {r['mandates']} Ardent control sheets"
                  + (f', typed "{r["type"]}"' if r["type"] else "")
                  + f" — {r['clients'][:300]}"))
        db.execute(conn, """
            update public.investor_update_runs
               set finished_at = now(), attempted = %s, proposed = %s
             where id = %s
        """, (len(rows), len(fresh), run["id"]))
        conn.commit()
        print(f"\n  {len(fresh)} proposals written. Review them in the Updates tab.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
