// Sets a new password for an account from the command line, for an install
// with no mail server. Run it in the folder the server runs in, with the
// server's settings in the environment or in .env. In a checkout:
//
//   tsx scripts/reset-password.ts <email> <new password>
//
// In a production install, which has the built file and no tsx:
//
//   node dist/server/reset-password.js <email> <new password>
//
// Like a reset by email, it signs the account out everywhere, revokes the
// agent tokens of its workspace and removes the workspace's Slack address.

import { existsSync } from 'node:fs';
import { createAuth, PasswordResetError, resetPassword } from '../src/server/auth/auth';
import { openDatabase } from '../src/server/db/client';
import { loadEnv } from '../src/server/env';
import { commandLine } from './command-line';

const [email, newPassword, ...rest] = process.argv.slice(2);
if (!email || !newPassword || rest.length > 0) {
  console.error(`Usage: ${commandLine('reset-password')} <email> <new password>`);
  console.error('Put the password in quotes when it has a space in it.');
  process.exit(1);
}

// `pnpm dev` and `pnpm start` read .env from the folder they run in, and so
// does this. A setting that is already in the environment wins.
if (existsSync('.env')) process.loadEnvFile('.env');

const env = loadEnv();
const database = openDatabase(env.DATA_DIR);
try {
  const auth = createAuth({ env, db: database.db, sendMail: undefined });
  await resetPassword({ auth, db: database.db }, email, newPassword);
  console.log(
    `The password of ${email} is changed. The account is signed out everywhere, ` +
      'its agent tokens are revoked and its Slack address is removed.',
  );
} catch (error) {
  if (!(error instanceof PasswordResetError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  database.close();
}
