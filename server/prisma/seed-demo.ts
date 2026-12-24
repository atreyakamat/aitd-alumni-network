import { PrismaClient } from '@prisma/client';
import { seedDemoData, demoPassword, DEMO_EMAIL_DOMAIN } from './demo-data';

/** `npm run db:seed:demo -w server` (see demo-data.ts for what it creates and why production refuses without a password). */
const prisma = new PrismaClient();

async function main() {
  const password = demoPassword(process.env); // throws in production without a strong DEMO_SEED_PASSWORD
  const summary = await seedDemoData(prisma);
  const builtIn = !process.env.DEMO_SEED_PASSWORD?.trim();

  console.log('Demo data is in place (running it again changes nothing).');
  console.log(`  ${summary.members} members, ${summary.admins} administrators (one per level), ${summary.alumniRecords} people on the alumni list`);
  console.log(`  ${summary.pending} registrations waiting (one fresh, one overdue), ${summary.rejected} rejected, ${summary.notificationPreferences} notification settings`);
  console.log('Sign in as:');
  for (const [role, address] of Object.entries(summary.accounts)) console.log(`  ${role.padEnd(14)} ${address}`);
  console.log(builtIn ? `Password for all of them: ${password}` : 'Password for all of them: the value of DEMO_SEED_PASSWORD.');
  console.log(`Remove them again by deleting the users at @${DEMO_EMAIL_DOMAIN} and the alumni records starting DEMO-.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
