"""Kelola glosarium per judul (SQLite).

Contoh:
    python scripts/glossary.py add "Solo Leveling" "성진우" "Sung Jin-woo" --note "tokoh utama"
    python scripts/glossary.py list "Solo Leveling"
    python scripts/glossary.py remove "Solo Leveling" "성진우"
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlmodel import Session  # noqa: E402

from app.db import get_engine  # noqa: E402
from app.services.glossary import delete_entry, find_title, get_or_create_title, list_entries, upsert_entry  # noqa: E402


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("add", help="Tambah/ubah istilah")
    add.add_argument("title")
    add.add_argument("source")
    add.add_argument("target")
    add.add_argument("--note", default=None)
    ls = sub.add_parser("list", help="Tampilkan glosarium judul")
    ls.add_argument("title")
    rm = sub.add_parser("remove", help="Hapus istilah")
    rm.add_argument("title")
    rm.add_argument("source")
    args = p.parse_args()

    with Session(get_engine()) as session:
        if args.cmd == "add":
            title = get_or_create_title(session, args.title)
            entry = upsert_entry(session, title, args.source, args.target, args.note)
            print(f"OK: {entry.source} → {entry.target}")
        elif args.cmd == "list":
            title = find_title(session, args.title)
            if title is None:
                sys.exit(f"Judul belum ada: {args.title}")
            for e in list_entries(session, title):
                print(f"{e.source}\t→ {e.target}" + (f"\t({e.note})" if e.note else ""))
        elif args.cmd == "remove":
            title = find_title(session, args.title)
            if title is None or not delete_entry(session, title, args.source):
                sys.exit("Istilah tidak ditemukan")
            print("Dihapus")


if __name__ == "__main__":
    main()
