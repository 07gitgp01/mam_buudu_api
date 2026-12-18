# Migrations Prisma

Le dossier `prisma/migrations/` est versionné. Il contient l'historique des
changements de la base, et Render l'applique à chaque déploiement avec
`prisma migrate deploy`.

`0_init` est la **baseline** : elle décrit la base telle qu'elle existe déjà
en production (créée auparavant avec `prisma db push`). Elle ne doit **jamais
être exécutée** sur la base de production, seulement marquée comme appliquée.

## Mise en place sur la production (une seule fois, AVANT de merger)

À faire depuis un poste avec le dépôt cloné et `npm install` fait.
Utiliser l'URL **directe** (port 5432, sans `pgbouncer=true`), celle de
`DIRECT_URL` dans Render.

PowerShell (Windows) :

```powershell
$env:DATABASE_URL = "postgresql://...:5432/postgres?sslmode=require"   # valeur de DIRECT_URL
$env:DIRECT_URL   = $env:DATABASE_URL
```

Bash :

```bash
export DATABASE_URL="postgresql://...:5432/postgres?sslmode=require"   # valeur de DIRECT_URL
export DIRECT_URL="$DATABASE_URL"
```

1. **Vérifier que la base correspond au schéma**

   ```
   npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma
   ```

   (en PowerShell : `--from-url $env:DATABASE_URL`)

   Le résultat attendu est `No difference detected.`
   S'il y a des différences, ne pas continuer : la base de prod n'est pas
   alignée sur le code. Les signaler avant d'aller plus loin.

2. **Marquer la baseline comme déjà appliquée**

   ```
   npx prisma migrate resolve --applied 0_init
   ```

   Cette commande ne modifie aucune table : elle crée la table
   `_prisma_migrations` et y inscrit `0_init`.

3. **Contrôler**

   ```
   npx prisma migrate status
   ```

   Attendu : `Database schema is up to date!`

4. **Merger la PR.** Render lance `prisma migrate deploy`, qui n'a rien à
   appliquer.

Si la PR est mergée sans l'étape 2, le build Render échoue sur
`migrate deploy` (les tables existent déjà). Render garde alors la version
précédente en ligne : il suffit de faire l'étape 2 puis de relancer le
déploiement (Manual Deploy > Deploy latest commit).

## Modifier le schéma ensuite

1. Modifier `prisma/schema.prisma`.
2. En local, sur une base de développement (jamais la prod) :
   `npx prisma migrate dev --name description_courte`
3. Commiter `schema.prisma` **et** le nouveau dossier de `prisma/migrations/`.
4. Au merge, Render applique la migration en production.

Ne plus utiliser `prisma db push` sur la production. La CI échoue si
`schema.prisma` change sans migration correspondante.
