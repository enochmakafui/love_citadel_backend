// Fills a fresh database with what the church needs on day one: the eight
// initial departments (PRD 4.1.3, 5.5), the default finance categories, and
// optionally the first System Admin. Safe to run again: it never duplicates
// or overwrites anything.
import { FinanceEntryKind, StaffRole } from '../src/generated/prisma/enums.js';
import { createDatabase } from '../src/lib/database.js';
import { hashPassword } from '../src/lib/password.js';
import {
  buildPasswordSetupLink,
  generatePasswordSetupToken,
  hashPasswordSetupToken,
  PASSWORD_SETUP_LIFETIME_MILLISECONDS,
} from '../src/modules/auth/password-setup.js';

const INITIAL_DEPARTMENTS = [
  { name: 'Choir', description: 'Leads praise and worship in song.' },
  { name: 'Ushering', description: 'Welcomes and seats worshippers.' },
  { name: 'Media', description: 'Sound, screens, photos and livestreams.' },
  { name: 'Prayer', description: 'Prays for the church and the nation.' },
  { name: 'Children’s Ministry', description: 'Teaches children God’s Word.' },
  { name: 'Evangelism', description: 'Shares the gospel in the community.' },
  { name: 'Transport', description: 'Helps people get to church.' },
  { name: 'Protocol', description: 'Looks after guests and ministers.' },
];

// The church can rename or add to these; they are a starting point.
const INITIAL_FINANCE_CATEGORIES = [
  { kind: FinanceEntryKind.INCOME, name: 'Tithes' },
  { kind: FinanceEntryKind.INCOME, name: 'Offerings' },
  { kind: FinanceEntryKind.INCOME, name: 'Donations' },
  { kind: FinanceEntryKind.INCOME, name: 'Pledges' },
  { kind: FinanceEntryKind.EXPENSE, name: 'Utilities' },
  { kind: FinanceEntryKind.EXPENSE, name: 'Rent' },
  { kind: FinanceEntryKind.EXPENSE, name: 'Welfare' },
  { kind: FinanceEntryKind.EXPENSE, name: 'Events' },
  { kind: FinanceEntryKind.EXPENSE, name: 'Maintenance' },
];

function readSetting(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

const databaseUrl = readSetting('DATABASE_URL');
if (databaseUrl === undefined) {
  throw new Error('DATABASE_URL is not set');
}
const database = createDatabase(databaseUrl);

async function seed(): Promise<void> {
  for (const department of INITIAL_DEPARTMENTS) {
    await database.department.upsert({
      where: { name: department.name },
      create: department,
      update: {},
    });
  }
  for (const category of INITIAL_FINANCE_CATEGORIES) {
    await database.financeCategory.upsert({
      where: { kind_name: category },
      create: category,
      update: {},
    });
  }
  process.stdout.write(
    `Departments: ${String(INITIAL_DEPARTMENTS.length)}, finance categories: ${String(INITIAL_FINANCE_CATEGORIES.length)}\n`,
  );

  const adminEmail = readSetting('SEED_ADMIN_EMAIL')?.toLowerCase();
  const adminFullName = readSetting('SEED_ADMIN_FULL_NAME');
  if (adminEmail === undefined || adminFullName === undefined) {
    process.stdout.write('No SEED_ADMIN_EMAIL / SEED_ADMIN_FULL_NAME: no admin created.\n');
    return;
  }
  const existingAdmin = await database.user.findUnique({ where: { email: adminEmail } });
  if (existingAdmin !== null) {
    process.stdout.write(`${adminEmail} already has an account; left unchanged.\n`);
    return;
  }

  const adminPassword = readSetting('SEED_ADMIN_PASSWORD');
  if (adminPassword !== undefined && process.env['NODE_ENV'] === 'production') {
    throw new Error('SEED_ADMIN_PASSWORD is for local development only');
  }
  const admin = await database.user.create({
    data: {
      email: adminEmail,
      fullName: adminFullName,
      role: StaffRole.SYSTEM_ADMIN,
      passwordHash: adminPassword === undefined ? null : await hashPassword(adminPassword),
    },
  });
  if (adminPassword !== undefined) {
    process.stdout.write(`System Admin ${adminEmail} created with SEED_ADMIN_PASSWORD.\n`);
    return;
  }

  const token = generatePasswordSetupToken();
  await database.passwordSetupToken.create({
    data: {
      userId: admin.id,
      tokenHash: hashPasswordSetupToken(token),
      expiresAt: new Date(Date.now() + PASSWORD_SETUP_LIFETIME_MILLISECONDS),
    },
  });
  const frontendUrl = readSetting('FRONTEND_URL') ?? 'http://localhost:5173';
  process.stdout.write(
    `System Admin ${adminEmail} created. Set the password here (valid 3 days):\n${buildPasswordSetupLink(frontendUrl, token)}\n`,
  );
}

await seed().finally(() => database.$disconnect());
