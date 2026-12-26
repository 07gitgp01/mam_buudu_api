# Migrations Prisma

Le dossier `prisma/migrations/` est versionné. Il contient l'historique des
changements de la base, et Render l'applique à chaque déploiement avec
`prisma migrate deploy`.

`0_init` est la **baseline** : elle décrit la base telle qu'elle existe déjà
en production (créée auparavant avec `prisma db push`). Elle ne doit **jamais
être exécutée** sur la base de production, seulement marquée comme appliquée.

## Mise en place sur la production (automatique)

Au déploiement, `npm run prisma:migrate:deploy` lance `scripts/migrate-deploy.js` :
si la base contient déjà les tables mais aucun historique de migrations, le
script marque `0_init` comme appliquée (`prisma migrate resolve --applied 0_init`)
puis applique les migrations suivantes. Aucune commande manuelle n'est
nécessaire.

Pour vérifier à la main qu'une base correspond au schéma (URL directe, port 5432) :

```
npx prisma migrate diff --from-url "$DIRECT_URL" --to-schema-datamodel prisma/schema.prisma
```

Le résultat attendu est `No difference detected.`

## Modifier le schéma ensuite

1. Modifier `prisma/schema.prisma`.
2. En local, sur une base de développement (jamais la prod) :
   `npx prisma migrate dev --name description_courte`
3. Commiter `schema.prisma` **et** le nouveau dossier de `prisma/migrations/`.
4. Au merge, Render applique la migration en production.

Ne plus utiliser `prisma db push` sur la production. La CI échoue si
`schema.prisma` change sans migration correspondante.
