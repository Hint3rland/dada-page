/**
 * Why a change the person asked for still waits for their yes. Core gives the reason (core/src/small-change.ts);
 * these are its words: shown in grey on the card, next to the page's name, and told to the agent.
 */
export const WHY_ASK: Record<string, [en: string, fr: string]> = {
  whole: ["almost everything changes", "presque tout change"],
  places: ["several places change", "plusieurs endroits changent"],
  removed: ["a part goes away", "une partie disparaît"],
  text: ["a lot of text changes", "beaucoup de texte change"],
  look: ["the layout changes", "la mise en page change"],
  code: ["the page's code changes", "le code de la page change"],
  theme: ["the theme changes", "le thème change"],
  slide_removed: ["a slide goes away", "une slide disparaît"],
  slide_added: ["a slide is added", "une slide s'ajoute"],
  slide_order: ["the order of the slides changes", "l'ordre des slides change"],
  public: ["the link is public", "le lien est public"],
  guests: ["a client or a guest has access", "un client ou un invité y a accès"],
  moved: ["someone changed it meanwhile", "quelqu'un l'a changé entre-temps"],
  waiting: ["another change is already waiting", "un autre changement attend déjà"],
  everything: ["here, everything needs a yes", "ici, tout passe par une confirmation"],
};
