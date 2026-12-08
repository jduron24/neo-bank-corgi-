import { randomBytes, scryptSync } from 'node:crypto';
import pg from 'pg';

const { DATABASE_URL, OWNER_EMAIL, OWNER_PASSWORD, OWNER_NAME, BUSINESS_NAME, OPERATIONS_EMAIL, OPERATIONS_PASSWORD, OPERATIONS_NAME } = process.env;
if (!DATABASE_URL || !OWNER_EMAIL || !OWNER_PASSWORD || !BUSINESS_NAME || !OPERATIONS_EMAIL || !OPERATIONS_PASSWORD) {
  throw new Error('Set DATABASE_URL, BUSINESS_NAME, OWNER_EMAIL, OWNER_PASSWORD, OPERATIONS_EMAIL, and OPERATIONS_PASSWORD');
}
function hash(password) {
  if (password.length < 12) throw new Error('Passwords must be at least 12 characters');
  const salt = randomBytes(16).toString('hex');
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  if (OWNER_EMAIL.toLowerCase() === OPERATIONS_EMAIL.toLowerCase()) throw new Error('Owner and operations emails must differ');
  const existing = await client.query('SELECT email FROM users WHERE lower(email) IN (lower($1),lower($2))', [OWNER_EMAIL, OPERATIONS_EMAIL]);
  if (existing.rowCount) throw new Error('One or both users already exist; no records were changed');
  const business = await client.query('INSERT INTO businesses(name) VALUES($1) RETURNING id', [BUSINESS_NAME]);
  await client.query("INSERT INTO users(business_id,name,email,password_hash,role) VALUES($1,$2,$3,$4,'OWNER')", [business.rows[0].id, OWNER_NAME || 'Business Owner', OWNER_EMAIL, hash(OWNER_PASSWORD)]);
  await client.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'OPERATIONS')", [OPERATIONS_NAME || 'Operations Reviewer', OPERATIONS_EMAIL, hash(OPERATIONS_PASSWORD)]);
  await client.query('COMMIT');
  console.log(`Provisioned business ${business.rows[0].id} and two users`);
} catch (error) { await client.query('ROLLBACK'); throw error; }
finally { await client.end(); }
