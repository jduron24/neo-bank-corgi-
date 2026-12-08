import { randomBytes, scryptSync } from 'node:crypto';
import { emitKeypressEvents } from 'node:readline';
import pg from 'pg';

const email = process.argv[2]?.trim();
if (!process.env.DATABASE_URL || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error('Set DATABASE_URL and run: node scripts/reset-password.mjs owner@example.com');
}
if (!process.stdin.isTTY || !process.stdout.isTTY) {
  throw new Error('Run this command in an interactive terminal so the password can be entered privately');
}

function hiddenPrompt(label) {
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(label);
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    function finish(error) {
      process.stdin.off('keypress', keypress);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    }
    function keypress(character, key) {
      if (key?.ctrl && key.name === 'c') return finish(new Error('Password reset cancelled'));
      if (key?.name === 'return' || key?.name === 'enter') return finish();
      if (key?.name === 'backspace') { value = value.slice(0, -1); return; }
      if (character && !key?.ctrl && !key?.meta && value.length < 1024) value += character;
    }
    process.stdin.on('keypress', keypress);
  });
}

const password = await hiddenPrompt('New password (at least 12 characters): ');
const confirmation = await hiddenPrompt('Confirm new password: ');
if (password.length < 12 || password !== confirmation) throw new Error('Passwords must match and contain at least 12 characters');

const salt = randomBytes(16).toString('hex');
const hash = `scrypt:${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const result = await client.query('UPDATE users SET password_hash=$1 WHERE lower(email)=lower($2) RETURNING email,role', [hash, email]);
  if (!result.rowCount) throw new Error('No user found with that email; no password was changed');
  console.log(`Password updated for ${result.rows[0].email} (${result.rows[0].role}).`);
} finally {
  await client.end();
}
