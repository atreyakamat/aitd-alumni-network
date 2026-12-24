/**
 * The demo seed against a real PostgreSQL database: it fills an empty system with a believable review queue, alumni list,
 * administrators of every level and notification settings, can be run again without duplicating anything, and refuses to
 * put known passwords into a production database.
 */
import bcrypt from 'bcryptjs';
import { DEMO_EMAIL_DOMAIN, DEMO_ENROLLMENT_PREFIX, seedDemoData } from '../../prisma/demo-data';
import { prisma } from './helpers';

const DEV = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
const ownRows = { email: { endsWith: `@${DEMO_EMAIL_DOMAIN}` } };

const cleanUp = async () => {
  await prisma.user.deleteMany({ where: ownRows });
  await prisma.alumniRecord.deleteMany({ where: { enrollmentNumber: { startsWith: DEMO_ENROLLMENT_PREFIX } } });
};

beforeAll(cleanUp);
afterAll(async () => {
  await cleanUp();
  await prisma.$disconnect();
});

describe('seedDemoData', () => {
  it('creates the review queue, the alumni list, every administrator level and notification settings', async () => {
    const summary = await seedDemoData(prisma, { env: DEV });

    const byStatus = async (status: 'PENDING' | 'APPROVED' | 'REJECTED') =>
      prisma.user.count({ where: { ...ownRows, approvalStatus: status } });
    expect(await byStatus('PENDING')).toBe(summary.pending);
    expect(summary.pending).toBeGreaterThanOrEqual(4);
    expect(await byStatus('REJECTED')).toBe(summary.rejected);
    expect(summary.rejected).toBeGreaterThanOrEqual(1);
    expect(await byStatus('APPROVED')).toBeGreaterThanOrEqual(summary.members);

    const roles = await prisma.user.findMany({ where: { ...ownRows, userRole: { not: 'MEMBER' } }, select: { userRole: true } });
    expect(new Set(roles.map((r) => r.userRole))).toEqual(new Set(['CHAPTER_ADMIN', 'ADMIN', 'SUPER_ADMIN']));

    // The queue has something waiting a long time (the "overdue" figure) and something fresh
    const oldest = await prisma.user.findFirst({ where: { ...ownRows, approvalStatus: 'PENDING' }, orderBy: { createdAt: 'asc' } });
    const newest = await prisma.user.findFirst({ where: { ...ownRows, approvalStatus: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    expect(Date.now() - oldest!.createdAt.getTime()).toBeGreaterThan(14 * 86_400_000);
    expect(Date.now() - newest!.createdAt.getTime()).toBeLessThan(3 * 86_400_000);

    expect(await prisma.alumniRecord.count({ where: { enrollmentNumber: { startsWith: DEMO_ENROLLMENT_PREFIX } } })).toBe(summary.alumniRecords);
    expect(summary.alumniRecords).toBeGreaterThanOrEqual(20);

    const prefs = await prisma.notificationPreference.count({ where: { user: ownRows } });
    expect(prefs).toBe(summary.notificationPreferences);
    expect(prefs).toBeGreaterThan(0);
  });

  it('puts a registration on the list (exact), one probably on it, and one nowhere, so every match state can be tried', async () => {
    const pending = await prisma.user.findMany({ where: { ...ownRows, approvalStatus: 'PENDING' }, select: { enrollmentNumber: true, fullName: true } });
    const numbers = new Set((await prisma.alumniRecord.findMany({ select: { enrollmentNumber: true } })).map((r) => r.enrollmentNumber));
    const withNumberOnList = pending.filter((p) => p.enrollmentNumber && numbers.has(p.enrollmentNumber));
    const withoutNumber = pending.filter((p) => !p.enrollmentNumber);
    const withUnlistedNumber = pending.filter((p) => p.enrollmentNumber && !numbers.has(p.enrollmentNumber));
    expect(withNumberOnList.length).toBeGreaterThanOrEqual(1);
    expect(withoutNumber.length).toBeGreaterThanOrEqual(1); // probable match by name and batch only
    expect(withUnlistedNumber.length).toBeGreaterThanOrEqual(1);
  });

  it('is safe to run again: nothing is duplicated and the figures stay the same', async () => {
    const before = {
      users: await prisma.user.count({ where: ownRows }),
      records: await prisma.alumniRecord.count({ where: { enrollmentNumber: { startsWith: DEMO_ENROLLMENT_PREFIX } } }),
      prefs: await prisma.notificationPreference.count({ where: { user: ownRows } }),
    };
    await seedDemoData(prisma, { env: DEV });
    expect({
      users: await prisma.user.count({ where: ownRows }),
      records: await prisma.alumniRecord.count({ where: { enrollmentNumber: { startsWith: DEMO_ENROLLMENT_PREFIX } } }),
      prefs: await prisma.notificationPreference.count({ where: { user: ownRows } }),
    }).toEqual(before);
  });

  it('stores only password hashes, and the demo password signs in to a seeded member', async () => {
    const user = await prisma.user.findFirst({ where: { ...ownRows, userRole: 'MEMBER', approvalStatus: 'APPROVED' } });
    expect(user!.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(await bcrypt.compare('Demo@12345', user!.passwordHash!)).toBe(true);
  });

  it('uses the password given in DEMO_SEED_PASSWORD instead of the built-in one', async () => {
    await seedDemoData(prisma, { env: { ...DEV, DEMO_SEED_PASSWORD: 'Another#Demo-Pass9' } });
    const user = await prisma.user.findFirst({ where: { ...ownRows, userRole: 'MEMBER', approvalStatus: 'APPROVED' } });
    expect(await bcrypt.compare('Another#Demo-Pass9', user!.passwordHash!)).toBe(true);
    await seedDemoData(prisma, { env: DEV });
  });

  describe('production', () => {
    const PROD = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

    it('refuses without an explicit password, so no well-known password reaches a real database', async () => {
      await expect(seedDemoData(prisma, { env: PROD })).rejects.toThrow(/DEMO_SEED_PASSWORD/);
    });

    it('refuses a short or placeholder password', async () => {
      await expect(seedDemoData(prisma, { env: { ...PROD, DEMO_SEED_PASSWORD: 'short' } })).rejects.toThrow(/DEMO_SEED_PASSWORD/);
      await expect(seedDemoData(prisma, { env: { ...PROD, DEMO_SEED_PASSWORD: 'changeme-changeme' } })).rejects.toThrow(/DEMO_SEED_PASSWORD/);
    });

    it('accepts a strong password (staging)', async () => {
      await expect(seedDemoData(prisma, { env: { ...PROD, DEMO_SEED_PASSWORD: 'Staging#Only-Pass-2026x' } })).resolves.toBeDefined();
      await seedDemoData(prisma, { env: DEV });
    });
  });
});
