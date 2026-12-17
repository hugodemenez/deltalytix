ALTER TABLE "public"."OAuthAccessToken"
  ADD COLUMN IF NOT EXISTS "previousRefreshTokenHash" TEXT,
  ADD COLUMN IF NOT EXISTS "rotatedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "OAuthAccessToken_previousRefreshTokenHash_key"
  ON "public"."OAuthAccessToken"("previousRefreshTokenHash");
