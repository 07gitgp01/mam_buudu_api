-- CreateTable
CREATE TABLE "rappels_abonnement" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "date_fin" TIMESTAMP(3) NOT NULL,
    "palier" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rappels_abonnement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rappels_abonnement_subscription_id_date_fin_palier_key" ON "rappels_abonnement"("subscription_id", "date_fin", "palier");

-- AddForeignKey
ALTER TABLE "rappels_abonnement" ADD CONSTRAINT "rappels_abonnement_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

