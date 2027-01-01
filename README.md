"# mam_buudu_api" 

## Tests

- `npm test` : tests unitaires (sans base).
- `npm run test:integration` : tests d'intégration de l'API (auth, rôles, isolation entre familles, arbre) sur une **vraie base PostgreSQL jetable** :

```bash
createdb mambuudu_test
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/mambuudu_test
npx prisma db push --skip-generate
npm run test:integration
```

Ne jamais pointer `DATABASE_URL` vers la base de production : les tests créent puis suppriment des familles.

## Rappel avant la fin d'un abonnement

`src/cron/abonnements.ts` prévient les admins d'une famille 7 jours puis 1 jour avant la fin de leur abonnement : notification dans l'application, push et e-mail. Chaque rappel part une seule fois par échéance (table `rappels_abonnement`).

- **Désactivé par défaut.** Rien n'est envoyé tant que `RAPPEL_ABONNEMENT_ACTIF` ne vaut pas `true` ; le journal indique seulement combien de rappels seraient partis.
- L'offre gratuite de Render endort le serveur : la vérification tourne donc à chaque démarrage et chaque jour à 9 h, et `.github/workflows/reveil-quotidien.yml` réveille le serveur chaque matin. GitHub suspend ce réveil après 60 jours sans activité sur le dépôt ; il se réactive dans l'onglet Actions.
