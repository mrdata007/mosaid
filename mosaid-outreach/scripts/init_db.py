"""Creates or updates the tables.  python -m scripts.init_db"""
import psycopg

from common.config import ROOT, require


def main() -> None:
    with psycopg.connect(require("DATABASE_URL"), autocommit=True) as conn:
        conn.execute((ROOT / "db" / "schema.sql").read_text(encoding="utf-8"))
        tables = conn.execute(
            "select string_agg(tablename, ', ' order by tablename) from pg_tables where schemaname = 'public'"
        ).fetchone()[0]
    print(f"Database ready. Tables: {tables}")


if __name__ == "__main__":
    main()
