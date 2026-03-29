import sqlite3

DB_PATH = "aide_memoire.db"


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS sources (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            filename    TEXT    NOT NULL,
            filepath    TEXT,
            title       TEXT,
            text        TEXT,
            fiche       TEXT,
            apa         TEXT,
            relevance   TEXT,
            created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS context (
            key   TEXT PRIMARY KEY,
            value TEXT
        );
    """)
    # Migration si la colonne relevance n'existe pas encore
    try:
        conn.execute("ALTER TABLE sources ADD COLUMN relevance TEXT")
        conn.commit()
    except Exception:
        pass
    conn.commit()
    conn.close()


def get_context() -> dict:
    conn = get_db()
    rows = conn.execute("SELECT key, value FROM context").fetchall()
    conn.close()
    return {r["key"]: r["value"] for r in rows}


def save_context(sujet: str, plan: str) -> None:
    conn = get_db()
    conn.execute("INSERT OR REPLACE INTO context VALUES ('sujet', ?)", (sujet,))
    conn.execute("INSERT OR REPLACE INTO context VALUES ('plan', ?)", (plan,))
    conn.commit()
    conn.close()
