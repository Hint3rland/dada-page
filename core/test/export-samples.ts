/** A document and a deck used by the export tests (and to look at the files by hand). */

export const SAMPLE_DOC = `# Note d'intention

Un film court sur **la nuit** et *ceux qui la traversent*. Voir [le dossier](https://example.com/dossier).

## Équipe

- Réalisation : Léa
- Image : Nora
  - Steadicam le jeudi
- [x] Repérages faits
- [ ] Autorisations

1. Écrire
2. Tourner
3. Monter

> Le plan final reste ouvert.

| Lieu | Jour | Budget |
| --- | --- | ---: |
| Quai de Seine | 20/12 | 1 200 € |
| Gare du Nord | 21/12 | 800 € |

\`\`\`
INT. NUIT — QUAI
\`\`\`

<script>alert(1)</script>
`;

export const SAMPLE_DECK = {
  title: "Nuit Blanche",
  theme: "dada",
  lang: "fr",
  slides: [
    { id: "ouverture", layout: "title", kicker: "Tournage", title: "Nuit Blanche", subtitle: "Un film court, **trois nuits**.", notes: "Commencer par le lieu." },
    { id: "plan", layout: "bullets", title: "Le plan", bullets: ["Repérer les **quais**", "Tourner *trois nuits*", "Monter en janvier"] },
    { id: "trois", layout: "columns", title: "En trois temps", columns: [{ heading: "Avant", body: "Repérages" }, { heading: "Pendant", body: "Tournage" }, { heading: "Après", body: "Montage" }] },
    { id: "chiffre", layout: "stat", value: "3", label: "nuits de tournage" },
    { id: "cit", layout: "quote", quote: "La nuit, tout est plus vrai.", author: "Léa" },
    { id: "libre", layout: "html", title: "Libre", html: "<div><h3>Calendrier</h3><p>20, 21 et 22 décembre</p></div>" },
  ],
};
