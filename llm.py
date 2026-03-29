import json
import os
import re

from dotenv import load_dotenv
from groq import Groq

load_dotenv()

# Modèle Groq — llama-3.3-70b-versatile = meilleur qualité, gratuit
MODEL = "llama-3.3-70b-versatile"

_client = None


def get_client() -> Groq:
    global _client
    if _client is None:
        api_key = os.environ.get("GROQ_API_KEY")
        if not api_key:
            raise RuntimeError("GROQ_API_KEY manquante. Vérifiez votre fichier .env")
        _client = Groq(api_key=api_key)
    return _client


def _chat(prompt: str, temperature: float = 0.2, json_mode: bool = True) -> str:
    kwargs = dict(
        model=MODEL,
        messages=[{"role": "user", "content": prompt}],
        temperature=temperature,
    )
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    return get_client().chat.completions.create(**kwargs).choices[0].message.content


def _parse_json(text: str) -> dict:
    text = re.sub(r"```(?:json)?\s*", "", text).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1:
        raise ValueError("Aucun JSON trouvé dans la réponse du modèle.")
    return json.loads(text[start:end + 1])


# ── Analyse individuelle ───────────────────────────────────────────────────────

def analyze_source(text: str, filename: str) -> dict:
    excerpt = text[:12000]

    prompt = f"""Tu es un assistant académique expert en analyse de littérature scientifique.
Analyse ce document et génère une fiche de lecture structurée.

Fichier : {filename}

Texte :
{excerpt}

Réponds UNIQUEMENT avec ce JSON :
{{
  "titre": "titre complet du document",
  "auteurs": ["Nom, P.", "Nom2, P."],
  "annee": "2024",
  "problematique": "la question centrale posée par les auteurs",
  "methodologie": "approche méthodologique utilisée",
  "idees_principales": ["idée 1", "idée 2", "idée 3"],
  "concepts_cles": ["concept 1", "concept 2"],
  "resultats": "résultats principaux obtenus",
  "conclusions": "conclusions et apports du document",
  "citations": ["citation textuelle importante 1", "citation 2"],
  "limites": "limites et biais identifiés",
  "apa": "Auteur, P. (année). Titre. Revue, volume(numéro), pages."
}}"""

    return _parse_json(_chat(prompt, temperature=0.2))


# ── Évaluation de pertinence ───────────────────────────────────────────────────

def evaluate_relevance(fiche: dict, sujet: str, plan: str = "") -> dict:
    plan_section = f"\nPlan du mémoire :\n{plan.strip()}\n" if plan and plan.strip() else ""

    if plan and plan.strip():
        plan_instruction = (
            '"parties_concernees": ["intitulé de la partie 1", "intitulé de la partie 2"],'
            '\n  "pourquoi_ces_parties": "explication du lien entre la source et ces parties du plan",'
            '\n  "exemple_utilisation": "Exemple concret de phrase ou de paragraphe utilisant cette source dans le mémoire",'
        )
    else:
        plan_instruction = (
            '"parties_concernees": [],'
            '\n  "pourquoi_ces_parties": "",'
            '\n  "exemple_utilisation": "",'
        )

    prompt = f"""Tu es un assistant académique. Évalue si cette source est pertinente pour un mémoire.

Sujet du mémoire : {sujet}
{plan_section}
Source analysée :
- Titre : {fiche.get("titre", "")}
- Auteurs : {", ".join(fiche.get("auteurs", []))}
- Problématique : {fiche.get("problematique", "")}
- Idées principales : {", ".join(fiche.get("idees_principales", []))}
- Résultats : {fiche.get("resultats", "")}
- Conclusions : {fiche.get("conclusions", "")}

Réponds UNIQUEMENT avec ce JSON :
{{
  "pertinente": true,
  "score": 4,
  "justification": "Explication claire pourquoi cette source est (ou non) pertinente pour ce mémoire",
  {plan_instruction}
  "mots_cles_communs": ["mot1", "mot2"]
}}

score : entier de 1 (pas du tout pertinent) à 5 (très pertinent)."""

    return _parse_json(_chat(prompt, temperature=0.2))


# ── Synthèse transversale ──────────────────────────────────────────────────────

def synthesize_sources(fiches: list) -> dict:
    fiches_text = "\n\n---\n\n".join(
        f"Source {i + 1} ({f.get('auteurs', ['?'])[0] if f.get('auteurs') else '?'}, {f.get('annee', '?')}) :\n"
        + f"Problématique : {f.get('problematique', '')}\n"
        + f"Idées : {', '.join(f.get('idees_principales', []))}\n"
        + f"Résultats : {f.get('resultats', '')}\n"
        + f"Limites : {f.get('limites', '')}"
        for i, f in enumerate(fiches)
    )

    prompt = f"""Tu es un assistant académique. Compare ces sources et génère une analyse transversale.

{fiches_text}

Réponds UNIQUEMENT avec ce JSON :
{{
  "convergences": ["point commun 1", "point commun 2"],
  "divergences": ["divergence 1", "divergence 2"],
  "debats": ["débat académique identifié 1"],
  "themes": {{"Thème A": ["Source 1", "Source 2"], "Thème B": ["Source 1"]}},
  "synthese": "Paragraphe de synthèse rédigé en français académique, intégrant les sources."
}}"""

    return _parse_json(_chat(prompt, temperature=0.3))


# ── Rédaction d'une partie ─────────────────────────────────────────────────────

def write_section(section: str, sujet: str, plan: str, fiches: list) -> str:
    sources_text = ""
    if fiches:
        sources_text = "\n\nSources disponibles pour cette partie :\n" + "\n\n".join(
            f"- {f.get('auteurs', ['?'])[0] if f.get('auteurs') else '?'} ({f.get('annee', '?')}) : "
            f"{f.get('idees_principales', [''])[0] if f.get('idees_principales') else ''} "
            f"| Résultats : {f.get('resultats', '')} "
            f"| APA : {f.get('apa', '')}"
            for f in fiches
        )

    prompt = f"""Tu es un assistant à la rédaction académique en français.
Tu dois rédiger un exemple complet et détaillé de la partie suivante d'un mémoire.

Sujet du mémoire : {sujet}

Plan complet :
{plan}

Partie à rédiger : {section}
{sources_text}

Rédige un exemple académique de cette partie. Respecte ces consignes :
- Utilise un style académique formel en français
- Intègre les sources avec des citations (Auteur, année) entre parenthèses
- Structure le texte avec une introduction de la partie, les développements, et une transition
- Sois précis et argumenté
- Ne mets pas de titre, commence directement le texte

Rédige uniquement le texte, sans commentaires."""

    return _chat(prompt, temperature=0.6, json_mode=False).strip()


# ── Rédaction d'un paragraphe depuis une fiche ────────────────────────────────

def write_paragraph(fiche: dict) -> str:
    prompt = f"""Tu es un assistant à la rédaction académique.
À partir de cette fiche de lecture, rédige un paragraphe académique en français.
Le paragraphe doit intégrer les idées principales avec des citations entre guillemets et la référence APA.

Fiche :
- Auteurs : {', '.join(fiche.get('auteurs', []))}
- Année : {fiche.get('annee', '')}
- Problématique : {fiche.get('problematique', '')}
- Idées principales : {', '.join(fiche.get('idees_principales', []))}
- Résultats : {fiche.get('resultats', '')}
- Citations : {' | '.join(fiche.get('citations', []))}
- APA : {fiche.get('apa', '')}

Rédige uniquement le paragraphe, sans titre ni commentaire."""

    return _chat(prompt, temperature=0.5, json_mode=False).strip()
