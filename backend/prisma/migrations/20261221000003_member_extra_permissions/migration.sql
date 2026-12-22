-- Permissions given to one member alone, on top of their roles (Team > Edit > Access).
ALTER TABLE "users" ADD COLUMN "extra_permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
