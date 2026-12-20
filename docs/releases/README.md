# Releases

A release is a Git tag `vMAJOR.MINOR.PATCH` on `main`. Pushing the tag runs `.github/workflows/release.yml`:

1. it builds the images for amd64 and arm64 and pushes them to `ghcr.io/hint3rland/dada-pages-<name>`, tagged
   with the version and `latest`: `core`, `connector`, `library` (artifact-server with the Dada Page interface),
   `caddy-cloudflare`, and `write` once Dada Write is in the repository;
2. it creates the GitHub release, with this folder's `<tag>.md` as notes (generated from the merged PRs if the
   file is missing).

Self-hosted installs see the release in their admin page (core reads `releases/latest` from GitHub) and update
with `deploy/selfhost/update.sh`.

## Making a release

```sh
# 1. write the notes people will read in their admin page: docs/releases/v1.2.0.md
# 2. merge to main, then:
git tag v1.2.0 && git push origin v1.2.0
```

## Notes

Short, in plain words, for the people who run the install (they read them in French in the admin page).
Headings, bullet lists, **bold**, `code` and https links are shown; nothing else.

```md
## Nouveau
- Les projets se rangent en dossiers.

## Corrigé
- Le lien d'invitation ne s'ouvrait pas sur téléphone.

## À savoir
- Rien à faire de votre côté.
```

Say it under "À savoir" when an update needs something by hand, or changes data in a way an older version
cannot read (then going back needs the backup).

## Before the repository is public

The images and the releases API are private while the repository is private. A server then needs
`docker login ghcr.io` (a GitHub token with `read:packages`) to pull, and core cannot see new releases. Once
the repository is public, make each `dada-pages-*` package public once (GitHub → Packages → Settings).
