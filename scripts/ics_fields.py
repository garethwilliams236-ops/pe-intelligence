"""What ELSE is on the control sheets that the Bible could use.

The harvest took names only. The sheets also carry Region, Type, Contact(s) and
three Contact Email/Tel columns on the Control Sheet, and Size, Country, City,
Rationale for Investment, portfolio companies and three Key Contacts on the
Population of Investors tab — all judgements an analyst made by hand, per
client, and all currently read and discarded.

The ~139 funds just accepted from the harvest arrived with a name and nothing
else. They score zero against most of the ranking's weight set, so they cannot
reach the top of any list however well they fit. This is where the missing
fields are.

But the template is not the corpus. `ics_parse`'s own docstring warns that
"columns past ~Q are client-specific", and 11 of 54 files do not even yield a
header row. So before writing a field harvester, count what is actually
THERE — which headers appear, in how many files.

It WRITES NOTHING and opens no database connection.

    python3 scripts/ics_fields.py
    python3 scripts/ics_fields.py --csv /tmp/ics-fields.csv
"""

from __future__ import annotations

import argparse
import csv
import os
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import openpyxl                                          # noqa: E402
from scripts.ics_parse import _clean, best_parse, discover, find_header  # noqa: E402

# Headers worth harvesting, grouped by the Bible column they would feed. Matched
# loosely because the same field is spelled differently across clients.
# ORDER MATTERS: first match wins, so the more specific spelling goes first.
# "Contact Email 1 / Tel" would otherwise land in `contact` simply because it
# starts with the word.
#
# `country_code` and `invest_geographies` are deliberately separate. The
# Control Sheet's "Region" is where the fund INVESTS — the ICS's own
# classification for the mandate. The Population tab's "Country" and "City" are
# where the firm SITS. Conflating them is the exact mistake the roadmap records:
# ranking on HQ country excluded Blackstone from a UK mandate because it is in
# New York.
WANTED = {
    "contact_email": ["contact email", "e-mail", "email"],
    "invest_geographies": ["region", "geography", "invests in"],
    "country_code": ["country", "domicile"],
    "city": ["city", "town", "office location"],
    "fund_types": ["type", "investor type", "fund type"],
    "contact": ["contact", "contacts", "key contact"],
    "cheque": ["size", "ticket", "cheque", "investment size"],
    "rationale": ["rationale", "comment", "comments"],
}


def bucket_for(header: str) -> str | None:
    h = header.strip().lower()
    for field, spellings in WANTED.items():
        if any(h == s or h.startswith(s) for s in spellings):
            return field
    return None


def population_tab(wb):
    """The Population of Investors tab, if this workbook has one. It is the
    richer of the two — it is the tab a client reads — and `control_sheets`
    deliberately never returns it."""
    for s in wb.sheetnames:
        if "population" in s.lower():
            return s
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv")
    args = ap.parse_args()

    candidates = discover()
    total = len(candidates)
    print(f"  scanning {total} client folders\n", flush=True)

    cs_headers: Counter[str] = Counter()
    pop_headers: Counter[str] = Counter()
    by_field: defaultdict[str, set[str]] = defaultdict(set)
    pop_files = 0
    parsed_ok = 0

    for n, (client, paths) in enumerate(sorted(candidates.items()), 1):
        print(f"  [{n}/{total}] {client}…", flush=True)
        parsed, _ = best_parse(paths)
        if parsed.get("error") or not parsed.get("columns"):
            continue
        parsed_ok += 1
        for h in parsed["columns"]:
            cs_headers[h] += 1
            f = bucket_for(h)
            if f:
                by_field[f].add(client)

        # And the Population tab, read directly — nothing in the project does.
        try:
            wb = openpyxl.load_workbook(parsed["path"], read_only=True, data_only=True)
        except Exception:
            continue
        tab = population_tab(wb)
        if not tab:
            continue
        pop_files += 1
        ws = wb[tab]
        found = find_header(ws)
        rows = ws.iter_rows(min_row=1, max_row=12, max_col=30, values_only=True)
        for row in rows:
            for c in row:
                h = _clean(c).lower()
                if h and len(h) < 46:
                    pop_headers[h] += 1
                    f = bucket_for(h)
                    if f:
                        by_field[f].add(client)

    print(f"\n  {parsed_ok} control sheets parsed, "
          f"{pop_files} of them with a Population of Investors tab\n")

    print("  WHAT THE BIBLE COULD TAKE — by how many clients' sheets carry it")
    for field in WANTED:
        clients = by_field.get(field, set())
        print(f"    {field:20s} {len(clients):3d} files")
    print()

    print("  Control Sheet headers, most common first:")
    for h, n in cs_headers.most_common(30):
        mark = "<-" if bucket_for(h) else "  "
        print(f"    {n:3d} {mark} {h}")

    if pop_headers:
        print("\n  Population of Investors headers:")
        for h, n in pop_headers.most_common(25):
            mark = "<-" if bucket_for(h) else "  "
            print(f"    {n:3d} {mark} {h}")

    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["tab", "header", "files", "maps_to"])
            for h, n in cs_headers.most_common():
                w.writerow(["control sheet", h, n, bucket_for(h) or ""])
            for h, n in pop_headers.most_common():
                w.writerow(["population", h, n, bucket_for(h) or ""])
        print(f"\n  wrote {args.csv}")

    print("\n  Nothing was written, and no database was touched.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
