"""Before accepting 192 new funds, find the ones that are already in the book
under another name — and the ones that are each other.

The Bible already carries Carlyle three times, Bridgepoint three times (one of
them an unrelated Canadian house) and Advent three times. Every one of those
started as somebody adding a fund that was already there under a different
spelling. Accepting 192 harvested names behind an exact-name guard would do it
again, at scale.

Four tests, weakest evidence last:

  exact       normalised names are identical
  leading     one name is the leading part of the other — "BGF Ventures"
              against "BGF". The rule the rest of this project matches on.
  initials    the short name's letters are the initials of the long one —
              "BGF" against "Business Growth Fund". This is the one no
              similarity measure catches, and it is the one Gareth asked about.
  similar     trigram similarity above a threshold, for typos: "NorthZone"
              against "Northzone", "Reed Elsvier" against "Reed Elsevier".

It WRITES NOTHING. A cluster is not a verdict: BGF and BGF Ventures were really
two vehicles, so "these look related" is where the machine stops and a person
starts.

    python3 scripts/ics_dupes.py
    python3 scripts/ics_dupes.py --csv /tmp/ics-dupes.csv
"""

from __future__ import annotations

import argparse
import csv
import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from crawler import db                                   # noqa: E402

# Words a firm drops from its own acronym. NOT the generic industry words —
# BGF is Business Growth FUND and SEP is Scottish Equity PARTNERS, so stripping
# "fund" and "partners" is what made the first version of this miss the exact
# case it was written for.
LEAD_WORDS = {"the"}
SUFFIXES = {"limited", "ltd", "llp", "plc", "inc", "group"}


def initials(name: str) -> set[str]:
    """Every acronym a firm might plausibly be known by.

    A set, not a string, because the convention varies: The Hut Group really is
    THG, while The Carlyle Group is just Carlyle. Rather than guess which rule
    a given firm follows, offer both and let a match on either count.
    """
    words = [w for w in re.split(r"[^a-z0-9]+", name.lower()) if w]
    if len(words) < 2:
        return set()
    out: set[str] = set()

    def acro(ws: list[str]) -> str:
        return "".join(w[0] for w in ws)

    out.add(acro(words))
    if words[0] in LEAD_WORDS:
        out.add(acro(words[1:]))
    if words[-1] in SUFFIXES:
        out.add(acro(words[:-1]))
        if words[0] in LEAD_WORDS:
            out.add(acro(words[1:-1]))
    return {a for a in out if len(a) >= 2}


def is_acronym_of(short: str, long: str) -> bool:
    s = re.sub(r"[^a-z0-9]", "", short.lower())
    # Two letters is the floor and six the ceiling: below two it collides with
    # everything, above six nobody is using it as an acronym.
    if len(s) < 2 or len(s) > 6:
        return False
    return s in initials(long)


def leading(a: str, b: str) -> bool:
    """One normalised name is the leading run of words of the other."""
    ta, tb = a.split(), b.split()
    if not ta or not tb or ta == tb:
        return False
    short, long_ = (ta, tb) if len(ta) < len(tb) else (tb, ta)
    return long_[: len(short)] == short


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    ap.add_argument("--similarity", type=float, default=0.55)
    args = ap.parse_args()

    with db.connect() as conn:
        pending = db.all_rows(conn, """
            select id, proposed_name as name,
                   public.normalise_name(proposed_name) as norm,
                   evidence_snippet
            from public.investor_update_proposals
            where status = 'pending' and field = 'new_fund'
            order by confidence desc, proposed_name
        """)
        if not pending:
            print("  no pending new_fund proposals — nothing to check")
            return 0
        print(f"  {len(pending)} proposed funds to check\n")

        book = db.all_rows(conn, """
            select c.id, c.legal_name as name,
                   public.normalise_name(c.legal_name) as norm
            from public.investors i join public.companies c on c.id = i.company_id
            union
            select c.id, a.alias as name, public.normalise_name(a.alias) as norm
            from public.company_aliases a
            join public.companies c on c.id = a.company_id
            join public.investors i on i.company_id = c.id
        """)
        print(f"  against {len(book)} names already in the book "
              f"(legal names and aliases)\n")

        findings: list[dict] = []
        for p in pending:
            hits: list[tuple[str, str, str]] = []   # (test, their name, note)

            for b in book:
                if p["norm"] == b["norm"]:
                    hits.append(("exact", b["name"], "already in the book"))
                elif leading(p["norm"], b["norm"]):
                    hits.append(("leading", b["name"], "one name leads the other"))
                elif is_acronym_of(p["name"], b["name"]):
                    hits.append(("initials", b["name"], f"{p['name']} = initials"))
                elif is_acronym_of(b["name"], p["name"]):
                    hits.append(("initials", b["name"], f"{b['name']} = initials"))

            # Typos and spacing, left to Postgres so the threshold is tuneable.
            if not hits:
                near = db.all_rows(conn, """
                    select c.legal_name as name,
                           similarity(public.normalise_name(c.legal_name),
                                      public.normalise_name(%s)) as sim
                    from public.investors i join public.companies c on c.id = i.company_id
                    where public.normalise_name(c.legal_name) %% public.normalise_name(%s)
                    order by sim desc limit 3
                """, (p["name"], p["name"]))
                for n in near:
                    if float(n["sim"]) >= args.similarity:
                        hits.append(("similar", n["name"], f"{float(n['sim']):.2f}"))

            # And against each OTHER. BGF and BGF Ventures are both in this
            # batch; accepting both without looking is how a pair is born.
            for q in pending:
                if q["id"] == p["id"]:
                    continue
                if leading(p["norm"], q["norm"]):
                    hits.append(("leading (in batch)", q["name"], "both proposed"))
                elif is_acronym_of(p["name"], q["name"]):
                    hits.append(("initials (in batch)", q["name"], "both proposed"))

            if hits:
                findings.append({"name": p["name"], "hits": hits})

        clean = len(pending) - len(findings)
        print(f"  {clean} look clean — no relation to anything in the book "
              f"or to each other")
        print(f"  {len(findings)} need a decision\n")

        order = {"exact": 0, "leading": 1, "initials": 2,
                 "leading (in batch)": 3, "initials (in batch)": 4, "similar": 5}
        findings.sort(key=lambda f: min(order.get(h[0], 9) for h in f["hits"]))

        for f in findings:
            print(f"  {f['name']}")
            for test, other, note in f["hits"][:4]:
                print(f"       {test:20s} {other}  ({note})")
            print()

        if args.csv:
            with open(args.csv, "w", newline="", encoding="utf-8") as fh:
                w = csv.writer(fh)
                w.writerow(["proposed", "test", "matches", "note"])
                for f in findings:
                    for test, other, note in f["hits"]:
                        w.writerow([f["name"], test, other, note])
            print(f"  wrote {args.csv}")

        print("\n  Nothing was written to the database.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
