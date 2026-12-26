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
