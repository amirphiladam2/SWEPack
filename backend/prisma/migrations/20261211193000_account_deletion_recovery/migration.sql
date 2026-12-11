CREATE TYPE "AccountDeletionRecoveryStatus" AS ENUM ('STARTED', 'FIREBASE_DELETED', 'COMPLETED');

CREATE TABLE "AccountDeletionRecovery" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "firebaseUid" TEXT,
    "email" TEXT,
    "userRole" "UserRole" NOT NULL DEFAULT 'USER',
    "status" "AccountDeletionRecoveryStatus" NOT NULL DEFAULT 'STARTED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lockUntil" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDeletionRecovery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccountDeletionRecovery_tokenHash_key"
    ON "AccountDeletionRecovery"("tokenHash");

CREATE UNIQUE INDEX "AccountDeletionRecovery_userId_key"
    ON "AccountDeletionRecovery"("userId");

CREATE INDEX "AccountDeletionRecovery_status_expiresAt_idx"
    ON "AccountDeletionRecovery"("status", "expiresAt");

CREATE INDEX "AccountDeletionRecovery_userRole_status_lockUntil_expiresAt_idx"
    ON "AccountDeletionRecovery"("userRole", "status", "lockUntil", "expiresAt");
