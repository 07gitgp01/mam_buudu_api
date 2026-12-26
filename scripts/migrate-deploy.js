/**
 * Applique les migrations Prisma au déploiement (Render).
 *
 * La base de production a été créée avec `prisma db push`, sans historique de
 * migrations. Au premier déploiement après l'arrivée de prisma/migrations,
 * on marque donc la baseline 0_init comme déjà appliquée (sans l'exécuter),
 * puis on applique normalement les migrations suivantes.
 *
 * - Base vide (CI, développement) : 0_init est exécutée normalement.
 * - Base existante sans historique : 0_init est marquée « appliquée ».
 * - Base déjà suivie : `prisma migrate deploy` seul.
 */
const { execSync } = require('child_process');
const { PrismaClient } = require('@prisma/client');

const BASELINE = '0_init';

async function needsBaseline() {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const [state] = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('public.users') IS NOT NULL AS "hasTables",
              to_regclass('public._prisma_migrations') IS NOT NULL AS "hasHistory"`,
    );
    if (!state.hasTables) return false;
    if (!state.hasHistory) return true;
    const [row] = await prisma.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM _prisma_migrations WHERE migration_name = $1`,
      BASELINE,
    );
    return row.n === 0;
  } finally {
    await prisma.$disconnect();
  }
}

(async () => {
  if (await needsBaseline()) {
    console.log(`Base existante sans historique de migrations : ${BASELINE} est marquée comme appliquée.`);
    execSync(`npx prisma migrate resolve --applied ${BASELINE}`, { stdio: 'inherit' });
  }
  execSync('npx prisma migrate deploy', { stdio: 'inherit' });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
