# Their own style

A science fiction project, a brand with strong codes: this kit does not fit, and that is normal. It is there to begin with. The aim is that the next page starts from **their** kit.

## 1. Make this page in their style

Say the style in five decisions before you write any CSS:

1. **Colours**: background, text, one accent, and what each one is for.
2. **Type**: which voice, how big, how tight.
3. **Shape**: corners, lines, cuts, shadows.
4. **Density**: air, or full.
5. **One signature**: the detail people will remember. One, not five.

Starting points, to push further with what the person shows or says:

| They say | Colours | Type | Shape | Density |
| --- | --- | --- | --- | --- |
| Cyberpunk, science fiction | Near black, two electric colours | Monospace or wide, capitals | Cut corners, thin lines, a grid behind | Full, like an instrument |
| Maximalist | Four or more, saturated, side by side | Huge, several weights, may overlap | Mixed, layers, stickers | Very full |
| Brutalist | White, black, one raw colour | One plain font, very big | No radius, thick lines, no shadow | Tight |
| Editorial, magazine | Paper and ink, one quiet accent | A serif with character, big contrast of sizes | No boxes, thin lines | Air, uneven columns |
| Soft, calm | Pale, close to each other | Round, medium weight | Large radius, soft shadows | Much air |

- Look at what they give you: an image, a site, a film. Take its colours, its type, its rhythm. Do not copy a logo or a drawing that is not theirs.
- Keep what makes the page work, unless they said otherwise: widths, contrast, sizes to touch, keyboard.
- In the code: give the `--theme-…` variables their values in the page's own CSS, and use them everywhere. Your values win over the theme. For a page that will stay alone (one event), add `<meta name="dada-theme" content="none">`, so that the brand never touches it.
- Two directions are possible and you cannot choose: make the one you believe in, describe the other in one sentence.

## 2. Turn it into their kit

When they like it, or when more pages will follow. Decide yourself what is worth keeping, and tell them in one sentence.

1. **Colours and fonts: a theme.** `save_theme`, with a few lines of `guidance`. It is a draft until an admin approves it and chooses it for the project. Until then, the values stay in the page (`:root { --theme-bg: #0b0b14; --theme-accent: #00f0ff; … }`).
2. **Templates: a document "Modèles"** in the project (`create_document`). Copy `blocks.html`, change it to their style, add the blocks they need, drop the others:

   ````markdown
   Le style en cinq choix : couleurs, typographie, formes, densité, signature.

   ## Base
   ```html
   <style> … all the shared styles … </style>
   ```

   ## Bouton
   Pour l'action principale. Une fois par zone.
   ```html
   <button class="btn primary">…</button>
   ```
   ````

   The next agent reads it with `read_document` and starts from it.
3. **Rules: the skill.** `propose_skill` on the project, with 3 to 8 lines and the link to "Modèles". A lead confirms it.

One project's style stays in that project. Put it at the team's level only when the person says it is the company's.

## 3. Keep learning

- A correction that will come back becomes a rule. Write it for all similar cases, not for one button: "Les titres restent sur une ligne", not "Raccourcir le titre de la page Casting".
- Add the reason, in their words: "Pas d'ombres : le film est tourné à plat." If they did not give one, propose yours and ask. Do not invent it.
- What they change themselves in your page is a correction too.
- Update "Modèles" when a block gets better. Send the rules together, in one proposal per session.
- When a rule and a new request disagree, follow the request, then propose to change the rule.
- Do not come back to this kit for what they have already decided.
