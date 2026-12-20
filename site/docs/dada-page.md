# Dada Page : documentation

## Présentation {#presentation}

Dada Page est l'endroit où votre équipe garde ce que ses agents créent : pages Web, présentations (Deck), documents (Doc), tableaux infinis (Canvas) et tableaux de données (Sheet).

- Vous parlez à votre agent comme d'habitude (Claude, ChatGPT ou un autre).
- L'agent publie dans vos projets grâce au **connecteur MCP** de Dada Page.
- Chaque création a un lien qui ne change jamais. L'équipe l'ouvre, la commente, et l'agent publie la version suivante.
- Tout tourne sur votre serveur, sous votre adresse. Ou chez nous en Suisse, avec l'offre hébergée (bientôt).

Dada Page est open source : licence AGPL-3.0 pour l'application, MIT pour le connecteur, le format Deck et les guides pour agents.

### Les pièces

| Pièce | Rôle |
| --- | --- |
| `core` | Comptes, équipe, invitations, connexion (OpenID Connect), projets, tâches, boîte de réception. |
| `artifact-server` | La bibliothèque : pages, versions, commentaires, partage. |
| `connector` | Le connecteur MCP, l'adresse que vous ajoutez à votre agent. |
| `write` | L'édition en direct des Docs. |
| `caddy` | La seule porte d'entrée publique. Certificats HTTPS automatiques. |

## Installer sur votre serveur {#installer}

Il faut une personne à l'aise avec un terminal, une fois. Comptez un quart d'heure.

### Ce qu'il vous faut

- Un serveur avec Docker, et les ports 80 et 443 ouverts. 2 Go de mémoire suffisent pour une petite équipe.
- Deux noms de domaine :
  - l'adresse de l'app, par exemple `pages.votre-studio.com` (un enregistrement `A` vers le serveur) ;
  - un **autre** domaine pour le contenu des pages, par exemple `votre-studio-pages.com`, avec `*.votre-studio-pages.com` vers le serveur. Les pages vivent sur leur propre domaine : une page ne peut jamais lire votre session.

### Installer

```sh
git clone https://github.com/Hint3rland/dada-page
cd dada-page/deploy/selfhost
./setup.sh
```

Le script demande les deux domaines et l'e-mail du propriétaire, puis démarre tout. Il affiche ensuite un **lien de premier accès** : ouvrez-le pour créer le compte propriétaire et nommer votre espace d'équipe.

Pour brancher les agents, démarrez aussi le connecteur :

```sh
docker compose --profile agents up -d --build
```

### En option

- **E-mail** : avec un serveur SMTP (`SMTP_URL` dans `.env`), connexion par code à 6 chiffres et invitations par e-mail. Sans e-mail : mot de passe et liens d'invitation à transmettre vous-même.
- **Google et Microsoft** : connexion avec ces comptes, voir `.env.example`.
- **Certificat joker** : si le DNS de votre domaine de contenu est chez Cloudflare, voir `compose.cloudflare.yaml`.

### Sauvegardes et mises à jour

- `./backup.sh` copie comptes et bibliothèque pendant que tout tourne, et garde les 14 dernières. Lancez-le chaque nuit, et réglez `BACKUP_RCLONE_REMOTE` pour copier hors du serveur.
- `./update.sh` sauvegarde, met à jour, vérifie, et revient en arrière tout seul si quelque chose se passe mal. Les admins voient aussi les mises à jour dans l'app.

## Brancher votre agent (MCP) {#mcp}

Dada Page parle **MCP** (Model Context Protocol), le standard ouvert qui relie les agents aux outils. Votre agent se connecte avec votre compte : aucune clé à copier.

L'adresse du connecteur est toujours :

```text
https://<adresse de votre app>/connect/mcp
```

Par exemple `https://pages.votre-studio.com/connect/mcp`. La page **Agents** de vos réglages l'affiche, prête à copier.

### Claude

1. Dans Claude, ouvrez **Réglages**, puis **Connecteurs**.
2. Choisissez **Ajouter un connecteur personnalisé** et collez l'adresse.
3. Connectez-vous à Dada Page quand Claude le demande. C'est prêt.

### ChatGPT

1. Dans ChatGPT, ouvrez les réglages des **connecteurs** (mode développeur activé).
2. Créez un connecteur avec l'adresse de Dada Page.
3. Connectez-vous à Dada Page quand ChatGPT le demande.

### Claude Code, Codex et les autres agents

Tout client MCP qui accepte une adresse HTTP avec connexion OAuth fonctionne. Par exemple, avec Claude Code :

```sh
claude mcp add --transport http dada-page https://pages.votre-studio.com/connect/mcp
```

Pour un agent qui tourne sans personne devant (un robot, un serveur), créez une **clé d'agent** dans **Réglages > Agents** : chaque agent a son nom et ses droits, et vous pouvez la retirer à tout moment.

### Qui a fait quoi

Chaque agent signe son travail, par exemple « Claude · pour Léa ». Dans l'historique, on voit toujours quel agent a proposé une version et quelle personne l'a validée.

## Les outils MCP {#outils}

Voici ce que votre agent peut faire une fois branché. Il n'a pas besoin de cette liste : il la reçoit du connecteur. Elle sert à comprendre ce qui est possible.

### Pour commencer

| Outil | Ce qu'il fait |
| --- | --- |
| `read_guide` | Lit le guide d'un format (`dada-pages`, `dada-web`, `dada-deck`, `dada-doc`, `dada-canvas`, `dada-sheet`). L'agent commence toujours par là. |
| `read_skills` | Lit les règles de l'équipe et du projet : couleurs, présentation, ton. |
| `list_folders`, `search_library` | Trouve les projets, dossiers et pages. |

### Pages Web

| Outil | Ce qu'il fait |
| --- | --- |
| `publish_page` | Publie une page HTML. Avec `page_id`, propose une nouvelle version derrière le même lien. |
| `list_pages`, `read_comments` | Liste les pages, lit les commentaires laissés dessus. |
| `rename_page`, `delete_page` | Renomme ou supprime une page. |

### Deck

| Outil | Ce qu'il fait |
| --- | --- |
| `create_deck` | Crée une présentation à partir de slides décrites en données (titre, liste, citation, chiffre, image…). |
| `read_deck` | Lit les slides et les commentaires, slide par slide. |
| `edit_deck` | Change seulement les slides qui bougent. Chaque modification est une nouvelle version. |

### Doc

| Outil | Ce qu'il fait |
| --- | --- |
| `create_document`, `read_document` | Crée un document en Markdown, le lit bloc par bloc. |
| `add_content`, `replace_block`, `delete_blocks` | Ajoute, remplace ou retire des blocs. Les personnes voient le changement en direct. |
| `suggest_edit`, `list_suggestions`, `resolve_suggestion` | Propose une modification à accepter ou refuser, comme dans Google Docs. |
| `list_comments`, `reply_comment` | Lit et répond aux commentaires. |

### Canvas

| Outil | Ce qu'il fait |
| --- | --- |
| `create_canvas`, `read_canvas` | Crée un tableau infini, le lit (pages, sections, notes, flèches). |
| `claim_area`, `finish_area` | Réserve une zone avant d'y travailler, la libère ensuite. Les autres agents restent hors de la zone. |
| `edit_canvas`, `place_page` | Ajoute notes, sections et flèches, ou montre une page publiée dans un cadre vivant. |

### Sheet

| Outil | Ce qu'il fait |
| --- | --- |
| `create_sheet`, `read_sheet`, `edit_sheet` | Crée et modifie un tableau avec des colonnes typées et des vues Tableau, Kanban et Frise. |
| `list_tags`, `save_tag` | Les listes d'étiquettes partagées de l'équipe et du projet. |

### Projets, tâches et propositions

| Outil | Ce qu'il fait |
| --- | --- |
| `list_tasks`, `create_task`, `take_task`, `update_task` | Le tableau des tâches, partagé entre personnes et agents. Une seule personne ou un seul agent tient une tâche. |
| `check_proposals`, `push_proposal` | Suit les propositions. Une fois validée par une personne, l'agent la publie. |
| `create_folder`, `move_to_folder`, `make_set`, `set_cover` | Range le travail, relie des pages entre elles, choisit une couverture. |

### Commentaires et boîte de réception

| Outil | Ce qu'il fait |
| --- | --- |
| `check_inbox`, `inbox_history` | Ce qu'on a demandé à l'agent (@Claude, @ChatGPT, @Agent), et ce qu'il en a fait. |
| `answer_comment`, `mark_comment` | Répond dans le fil et marque la demande comme faite. |
| `watch_comments` | Pour un agent qui reste allumé : les nouveaux commentaires au fil de l'eau. |

### Médias, thèmes et le reste

| Outil | Ce qu'il fait |
| --- | --- |
| `add_file`, `file_status` | Dépose une image, une vidéo, un son ou un PDF sur le serveur de l'équipe. |
| `list_media`, `read_media`, `add_media`, `tag_media` | La médiathèque du projet : trier, étiqueter, retrouver. |
| `list_themes`, `read_theme`, `save_theme`, `add_theme_file` | Les thèmes de l'équipe : couleurs, polices, logos. |
| `read_page_data`, `write_page_data`, `check_page_requests`, `answer_page_request` | Les pages vivantes : votes, réponses, questions envoyées depuis une page. |
| `propose_skill` | Propose une règle d'équipe ou de projet, validée par un responsable. |
| `report_bug` | Signale un outil qui ne marche pas. |

## Les règles que suit l'agent {#regles}

Le connecteur donne ces règles à chaque agent. Elles protègent votre travail.

1. **Lire le guide d'abord.** Avant sa première page, l'agent lit `dada-pages`, puis le guide du format.
2. **Suivre les règles du projet.** Il lit les skills de l'équipe et du projet. Le projet gagne quand les deux diffèrent.
3. **Une tâche à la fois.** Avant de travailler, il regarde le tableau des tâches. Si quelqu'un tient déjà la tâche, il ne fait pas le même travail.
4. **Proposer, pas imposer.** Sur une page déjà publiée, l'agent propose une version. Une personne la valide. Ensuite seulement, il la publie.
5. **Répondre là où on lui a demandé.** Une demande faite dans un commentaire reçoit sa réponse dans le même fil.

## Sécurité et données {#securite}

- Vos fichiers restent sur votre serveur. Aucun service extérieur n'est obligatoire.
- Les pages s'ouvrent sur un domaine séparé de l'app : une page ne peut pas lire votre session.
- Les agents se connectent avec le compte d'une personne (OAuth) ou une clé d'agent nommée, qu'on retire en un clic.
- Les signalements de bugs restent chez vous. Les envoyer à l'équipe Dada Page est une case à cocher, décochée par défaut.
- Une faille ? Écrivez à contact@hint3rland.com, voir `SECURITY.md`.

## Licence et contribution {#licence}

- **Application** : AGPL-3.0. Vous pouvez l'installer, l'utiliser et la modifier, en entreprise aussi. Si vous proposez une version modifiée à d'autres en ligne, vous partagez vos modifications.
- **Connecteur, format Deck, guides pour agents** : MIT.
- **Licence commerciale** : pour les organisations qui ne peuvent pas utiliser de code AGPL, avec connexion unique (SSO), journal d'audit et support. Écrivez à contact@hint3rland.com.
- **Contribuer** : lisez `CONTRIBUTING.md`. Les contributions extérieures demandent de signer l'accord de contribution (CLA).
