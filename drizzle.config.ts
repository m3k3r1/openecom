import { defineConfig } from 'drizzle-kit';

// `pnpm db:generate` compares the schema with the last migration in drizzle/
// and writes the difference as a new migration. It needs no database. The
// server applies the migrations when it opens the database.
export default defineConfig({
  dialect: 'sqlite',
  schema: ['./src/server/db/schema.ts', './src/server/db/auth-schema.ts'],
  out: './drizzle',
});
