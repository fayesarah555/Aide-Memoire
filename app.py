import json
import os
import uuid

from flask import Flask, jsonify, render_template, request

from db import get_db, get_context, init_db, save_context
from llm import analyze_source, evaluate_relevance, synthesize_sources, write_paragraph, write_section
from pdf_reader import extract_text

app = Flask(__name__)
app.config["UPLOAD_FOLDER"] = "uploads"
app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024  # 50 Mo

os.makedirs(app.config["UPLOAD_FOLDER"], exist_ok=True)
init_db()


# ── Pages ─────────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


# ── Contexte du mémoire ───────────────────────────────────────────────────────

@app.route("/api/context", methods=["GET"])
def get_context_route():
    return jsonify(get_context())


@app.route("/api/context", methods=["POST"])
def save_context_route():
    data = request.get_json(silent=True) or {}
    sujet = data.get("sujet", "").strip()
    plan = data.get("plan", "").strip()
    if not sujet:
        return jsonify({"error": "Le sujet du mémoire est requis."}), 400
    save_context(sujet, plan)
    return jsonify({"ok": True})


# ── Sources ───────────────────────────────────────────────────────────────────

@app.route("/api/sources", methods=["GET"])
def list_sources():
    db = get_db()
    rows = db.execute(
        "SELECT id, filename, title, apa, fiche, relevance, created_at FROM sources ORDER BY created_at DESC"
    ).fetchall()
    db.close()
    result = []
    for r in rows:
        d = dict(r)
        d["analysed"] = bool(d.pop("fiche", None))
        rel = d.pop("relevance", None)
        if rel:
            rel_data = json.loads(rel)
            d["score"] = rel_data.get("score")
            d["pertinente"] = rel_data.get("pertinente")
        else:
            d["score"] = None
            d["pertinente"] = None
        result.append(d)
    return jsonify(result)


@app.route("/api/upload", methods=["POST"])
def upload():
    if "file" not in request.files:
        return jsonify({"error": "Aucun fichier reçu."}), 400

    file = request.files["file"]
    if not file.filename.lower().endswith(".pdf"):
        return jsonify({"error": "Seuls les fichiers PDF sont acceptés."}), 400

    safe_name = f"{uuid.uuid4()}_{file.filename}"
    filepath = os.path.join(app.config["UPLOAD_FOLDER"], safe_name)
    file.save(filepath)

    try:
        text = extract_text(filepath)
    except Exception as exc:
        os.remove(filepath)
        return jsonify({"error": f"Impossible de lire le PDF : {exc}"}), 500

    db = get_db()
    cur = db.execute(
        "INSERT INTO sources (filename, filepath, text) VALUES (?, ?, ?)",
        (file.filename, filepath, text),
    )
    db.commit()
    source_id = cur.lastrowid
    db.close()

    return jsonify({"id": source_id, "filename": file.filename})


@app.route("/api/sources/<int:sid>", methods=["GET"])
def get_source(sid):
    db = get_db()
    row = db.execute("SELECT * FROM sources WHERE id = ?", (sid,)).fetchone()
    db.close()
    if not row:
        return jsonify({"error": "Source introuvable."}), 404
    result = dict(row)
    result.pop("text", None)
    result.pop("filepath", None)
    if result.get("fiche"):
        result["fiche"] = json.loads(result["fiche"])
    if result.get("relevance"):
        result["relevance"] = json.loads(result["relevance"])
    return jsonify(result)


@app.route("/api/sources/<int:sid>", methods=["DELETE"])
def delete_source(sid):
    db = get_db()
    row = db.execute("SELECT filepath FROM sources WHERE id = ?", (sid,)).fetchone()
    if row and row["filepath"] and os.path.exists(row["filepath"]):
        os.remove(row["filepath"])
    db.execute("DELETE FROM sources WHERE id = ?", (sid,))
    db.commit()
    db.close()
    return jsonify({"ok": True})


# ── Analyse individuelle ───────────────────────────────────────────────────────

@app.route("/api/sources/<int:sid>/analyze", methods=["POST"])
def analyze(sid):
    db = get_db()
    row = db.execute("SELECT text, filename FROM sources WHERE id = ?", (sid,)).fetchone()
    if not row:
        db.close()
        return jsonify({"error": "Source introuvable."}), 404

    try:
        fiche = analyze_source(row["text"], row["filename"])
    except Exception as exc:
        db.close()
        return jsonify({"error": f"Erreur lors de l'analyse : {exc}"}), 500

    # Évaluation de pertinence automatique si un contexte est défini
    relevance = None
    ctx = get_context()
    if ctx.get("sujet"):
        try:
            relevance = evaluate_relevance(fiche, ctx["sujet"], ctx.get("plan", ""))
        except Exception:
            pass  # La pertinence est optionnelle, on ne bloque pas

    db.execute(
        "UPDATE sources SET fiche = ?, title = ?, apa = ?, relevance = ? WHERE id = ?",
        (
            json.dumps(fiche, ensure_ascii=False),
            fiche.get("titre", ""),
            fiche.get("apa", ""),
            json.dumps(relevance, ensure_ascii=False) if relevance else None,
            sid,
        ),
    )
    db.commit()
    db.close()
    return jsonify({"fiche": fiche, "relevance": relevance})


# ── Rédaction d'un paragraphe ─────────────────────────────────────────────────

@app.route("/api/sources/<int:sid>/write", methods=["POST"])
def write(sid):
    db = get_db()
    row = db.execute("SELECT fiche FROM sources WHERE id = ?", (sid,)).fetchone()
    db.close()
    if not row or not row["fiche"]:
        return jsonify({"error": "Fiche introuvable – analysez d'abord cette source."}), 404

    fiche = json.loads(row["fiche"])
    try:
        paragraph = write_paragraph(fiche)
    except Exception as exc:
        return jsonify({"error": f"Erreur lors de la rédaction : {exc}"}), 500

    return jsonify({"paragraph": paragraph})


# ── Aide à la rédaction d'une partie ─────────────────────────────────────────

@app.route("/api/write-section", methods=["POST"])
def write_section_route():
    data = request.get_json(silent=True) or {}
    section = data.get("section", "").strip()
    source_ids = data.get("source_ids", [])
    if not section:
        return jsonify({"error": "Titre de la partie requis."}), 400

    ctx = get_context()
    if not ctx.get("sujet"):
        return jsonify({"error": "Définissez d'abord le sujet du mémoire dans le contexte."}), 400

    fiches = []
    if source_ids:
        placeholders = ",".join(["?" for _ in source_ids])
        db = get_db()
        rows = db.execute(
            f"SELECT fiche FROM sources WHERE id IN ({placeholders}) AND fiche IS NOT NULL",
            source_ids,
        ).fetchall()
        db.close()
        fiches = [json.loads(r["fiche"]) for r in rows]

    try:
        text = write_section(section, ctx["sujet"], ctx.get("plan", ""), fiches)
    except Exception as exc:
        return jsonify({"error": f"Erreur lors de la rédaction : {exc}"}), 500

    return jsonify({"text": text})


# ── Synthèse transversale ─────────────────────────────────────────────────────

@app.route("/api/synthesis", methods=["POST"])
def synthesis():
    data = request.get_json(silent=True) or {}
    ids = data.get("ids", [])
    if len(ids) < 2:
        return jsonify({"error": "Sélectionnez au moins 2 sources."}), 400

    placeholders = ",".join(["?" for _ in ids])
    db = get_db()
    rows = db.execute(
        f"SELECT fiche FROM sources WHERE id IN ({placeholders}) AND fiche IS NOT NULL",
        ids,
    ).fetchall()
    db.close()

    if len(rows) < 2:
        return jsonify({"error": "Au moins 2 sources doivent être analysées."}), 400

    fiches = [json.loads(r["fiche"]) for r in rows]
    try:
        result = synthesize_sources(fiches)
    except Exception as exc:
        return jsonify({"error": f"Erreur lors de la synthèse : {exc}"}), 500

    return jsonify(result)


# ── Démarrage ─────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)
