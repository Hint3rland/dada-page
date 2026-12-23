// The small check that keeps Réglages du projet > Stockage up to date on its own.
import { tr } from "./lang/index.ts";
// An agent installs it on a Mac (or Linux machine) once. Every minute it looks which of the
// project's disks and folders are there, and tells Dada Page. It never reads, moves or copies a file.

/** Served at /id/storage/check.sh. Settings live in ~/.dada/check.conf (written by the agent, mode 600). */
export const CHECK_SCRIPT = String.raw`#!/bin/sh
# Dada Page: says which of a project's disks and folders this machine sees right now.
# It only tests that each path exists. It never reads, moves or copies a file.
# Settings: ~/.dada/check.conf, with lines like these:
#   url=https://dada.example.com
#   key=...                    (the agent's permanent key, from its page in Réglages > Agents)
#   machine=macbook-camille    (a stable id)
#   name=MacBook de Camille
#   place=Projet|id-du-lieu|/Volumes/Rushs A
conf="$DADA_CHECK_CONF"
[ -n "$conf" ] || conf="$HOME/.dada/check.conf"
[ -r "$conf" ] || { echo "dada-check: no $conf" >&2; exit 1; }
val() { sed -n "s/^$1=//p" "$conf" | head -n 1; }
esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
url=$(val url); key=$(val key); machine=$(val machine); name=$(val name)
[ -n "$url" ] && [ -n "$key" ] && [ -n "$machine" ] || { echo "dada-check: url, key and machine are needed" >&2; exit 1; }
places=""
while IFS='|' read -r project id path; do
  [ -n "$project" ] && [ -n "$id" ] || continue
  if [ -n "$path" ] && [ -e "$path" ]; then online=true; else online=false; fi
  [ -n "$places" ] && places="$places,"
  places="$places{\"project\":\"$(esc "$project")\",\"id\":\"$(esc "$id")\",\"online\":$online}"
done <<LIST
$(sed -n 's/^place=//p' "$conf")
LIST
body="{\"machine\":{\"id\":\"$(esc "$machine")\",\"name\":\"$(esc "$name")\",\"app\":\"dada-check\"},\"places\":[$places]}"
curl -sS -m 20 -X POST "$url/id/api/setup/report" -H "authorization: Key $key" -H "content-type: application/json" --data-binary "$body" > /dev/null
`;

/** What the agent is asked to do, copied from the Stockage tab. */
export function setupAsk(project: string, publicUrl: string): string {
  return tr`Dans le projet « ${project} » sur Dada Page, mets en place le suivi du stockage.
1. Déclare où sont ses fichiers avec l'outil report_setup : chaque disque, dossier, NAS ou Drive (nom, chemin, ce qu'il contient, s'il est joignable maintenant), et pour chacun où est sa copie (backup, ou "" s'il n'en a pas). Marque le lieu principal avec default.
2. Si tu as un terminal sur cet ordinateur, installe la vérification automatique, pour que l'état reste à jour sans toi :
- télécharge ${publicUrl}/id/storage/check.sh dans ~/.dada/check.sh et rends-le exécutable. Lis-le : il teste seulement que chaque chemin existe, il ne lit, ne déplace et ne copie aucun fichier ;
- écris ~/.dada/check.conf (droits 600) : url=${publicUrl}, key= ta clé permanente (si tu n'en as pas, demande à la personne d'en créer une sur ta page, Réglages > Agents, et de te la donner), machine= un id stable de cet ordinateur, name= son nom lisible, et une ligne place=${project}|id du lieu|chemin pour chaque lieu de l'étape 1 qui est sur cet ordinateur ;
- lance-le une fois et vérifie avec read_setup que les lieux sont à jour ;
- fais-le tourner toutes les minutes : sur Mac un LaunchAgent (~/Library/LaunchAgents/com.dada.check.plist, StartInterval 60, RunAtLoad), sur Linux une ligne crontab.
Dis à la personne en une phrase ce que tu as installé et comment l'enlever.`;
}

/** Copied by "Vérifier maintenant": the agent looks right away and reports. */
export function checkAsk(project: string): string {
  return tr`Dans le projet « ${project} » sur Dada Page, vérifie maintenant le stockage : lis read_setup, regarde depuis cet ordinateur quels disques et dossiers du projet sont branchés (sans rien ouvrir, déplacer ni copier), puis envoie l'état avec report_setup (online true ou false pour chacun). Si ~/.dada/check.sh est installé, lance-le simplement. Dis-moi ensuite en une phrase ce qui est joignable et ce qui ne l'est pas.`;
}
