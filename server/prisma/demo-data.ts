import type { PrismaClient, UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { normalizeName } from '../src/utils/alumniNormalize';

/**
 * Demo data for trying the whole product in minutes: a review queue (fresh, waiting and overdue registrations, one rejected),
 * the college alumni list (so every match state shows), members, one administrator of every level and a few notification
 * settings. Run it with `npm run db:seed:demo -w server`; the base data (tiers, chapters, the first administrator) comes
 * from `npm run db:seed -w server`.
 *
 * Safe to run again: everything is keyed by e-mail address or enrolment number, so a second run changes nothing. Every row
 * belongs to the reserved domain below or to the `DEMO-` enrolment prefix, so it can be found and removed again.
 * Production: refused unless DEMO_SEED_PASSWORD (12+ characters, not a placeholder) is given, so a well-known password
 * can never reach a real database by accident.
 */
export const DEMO_EMAIL_DOMAIN = 'demo.aiem.test';
export const DEMO_ENROLLMENT_PREFIX = 'DEMO-';
const BUILT_IN_DEV_PASSWORD = 'Demo@12345';
const DAY = 86_400_000;

export interface DemoSummary {
  members: number;
  admins: number;
  pending: number;
  rejected: number;
  alumniRecords: number;
  notificationPreferences: number;
  /** Where to sign in: role -> e-mail address. The password is the one printed by the CLI, never stored here. */
  accounts: Record<string, string>;
}

const PLACEHOLDER = /change[-_ ]?me|your[-_ ]|example|placeholder|^default|todo|xxxx|password/i;

export const demoPassword = (env: NodeJS.ProcessEnv): string => {
  const given = (env.DEMO_SEED_PASSWORD ?? '').trim();
  if (env.NODE_ENV === 'production') {
    if (given.length < 12 || PLACEHOLDER.test(given)) {
      throw new Error('Refusing to seed demo data into production: set DEMO_SEED_PASSWORD (12+ characters, not a placeholder).');
    }
    return given;
  }
  return given || BUILT_IN_DEV_PASSWORD;
};

const email = (local: string) => `${local}@${DEMO_EMAIL_DOMAIN}`;

const FIRST = ['Aarav', 'Diya', 'Rohan', 'Sneha', 'Vikram', 'Ananya', 'Aditya', 'Kavya', 'Nikhil', 'Pooja', 'Siddharth', 'Neha'];
const LAST = ['Naik', 'Fernandes', 'Gaonkar', 'Kamat', 'Prabhu', 'Dessai', 'Borkar', 'Shirodkar', 'Volvoikar', 'Sawant', 'Parab', 'Rane'];
const DEPARTMENTS = ['Computer Engineering', 'Electronics', 'Mechanical', 'Civil', 'Information Technology'];

/** Twenty-four people on the college's list, spread over 2012-2023; two are the "probable" and "exact" matches of applicants. */
const alumniList = () => {
  const rows = Array.from({ length: 24 }, (_, i) => ({
    fullName: `${FIRST[i % FIRST.length]} ${LAST[(i * 5 + 3) % LAST.length]}`,
    batchYear: 2012 + (i % 12),
    department: DEPARTMENTS[i % DEPARTMENTS.length],
    enrollmentNumber: `${DEMO_ENROLLMENT_PREFIX}${2012 + (i % 12)}-${String(i + 1).padStart(3, '0')}`,
  }));
  rows.push({ fullName: 'Riya Naik', batchYear: 2016, department: 'Computer Engineering', enrollmentNumber: `${DEMO_ENROLLMENT_PREFIX}2016-501` });
  rows.push({ fullName: 'Karan Desai', batchYear: 2018, department: 'Electronics', enrollmentNumber: `${DEMO_ENROLLMENT_PREFIX}2018-502` });
  return rows;
};

interface Person {
  local: string;
  fullName: string;
  role: UserRole;
  batchYear: number;
  department: string;
  designation: string;
  city: string;
}

const ADMINS: Person[] = [
  { local: 'chapter.admin', fullName: 'Demo Chapter Admin', role: 'CHAPTER_ADMIN', batchYear: 2010, department: 'Computer Engineering', designation: 'Chapter coordinator', city: 'Panaji' },
  { local: 'admin', fullName: 'Demo Administrator', role: 'ADMIN', batchYear: 2008, department: 'Electronics', designation: 'Alumni office', city: 'Panaji' },
  { local: 'super.admin', fullName: 'Demo Super Administrator', role: 'SUPER_ADMIN', batchYear: 2005, department: 'Mechanical', designation: 'Registrar', city: 'Panaji' },
];

const MEMBERS: Person[] = Array.from({ length: 8 }, (_, i) => ({
  local: `member${i + 1}`,
  fullName: `${FIRST[(i * 3) % FIRST.length]} ${LAST[(i * 7 + 1) % LAST.length]}`,
  role: 'MEMBER' as UserRole,
  batchYear: 2014 + i,
  department: DEPARTMENTS[i % DEPARTMENTS.length],
  designation: ['Software Engineer', 'Site Engineer', 'Product Manager', 'Design Engineer', 'Data Analyst', 'Entrepreneur', 'Lecturer', 'Consultant'][i],
  city: ['Panaji', 'Mumbai', 'Pune', 'Bengaluru', 'Hyderabad', 'Margao', 'Delhi', 'Chennai'][i],
}));

interface Applicant {
  local: string;
  fullName: string;
  batchYear: number;
  department: string;
  enrollmentNumber: string | null;
  note: string;
  waitingDays: number;
}

/** One of each state the review queue knows: exact match (fresh), probable match (waiting), no match (waiting), no match and overdue. */
const PENDING: Applicant[] = [
  { local: 'applicant.exact', fullName: 'Riya Naik', batchYear: 2016, department: 'Computer Engineering', enrollmentNumber: `${DEMO_ENROLLMENT_PREFIX}2016-501`, note: 'Batch of 2016, final-year project on a campus bus tracker.', waitingDays: 1 },
  { local: 'applicant.probable', fullName: 'Karan Desai', batchYear: 2018, department: 'Electronics', enrollmentNumber: null, note: 'No enrolment number to hand; my batch mate Aarav can vouch for me.', waitingDays: 4 },
  { local: 'applicant.unlisted', fullName: 'Imran Shaikh', batchYear: 2019, department: 'Civil', enrollmentNumber: `${DEMO_ENROLLMENT_PREFIX}9999-001`, note: 'Transferred in the second year, so the number may differ.', waitingDays: 9 },
  { local: 'applicant.overdue', fullName: 'Meera Kulkarni', batchYear: 2014, department: 'Mechanical', enrollmentNumber: null, note: 'Left before graduating; would like to stay in touch with the college.', waitingDays: 21 },
];

export async function seedDemoData(prisma: PrismaClient, options: { env?: NodeJS.ProcessEnv } = {}): Promise<DemoSummary> {
  const env = options.env ?? process.env;
  const passwordHash = await bcrypt.hash(demoPassword(env), 12);
  const now = Date.now();
  const accounts: Record<string, string> = {};

  // The college's alumni list
  for (const row of alumniList()) {
    await prisma.alumniRecord.upsert({
      where: { enrollmentNumber: row.enrollmentNumber },
      update: { fullName: row.fullName, nameKey: normalizeName(row.fullName), batchYear: row.batchYear, department: row.department },
      create: { ...row, nameKey: normalizeName(row.fullName) },
    });
  }

  // Administrators of every level and approved members
  const approved = async (person: Person) => {
    const data = {
      passwordHash,
      fullName: person.fullName,
      batchYear: person.batchYear,
      department: person.department,
      degree: 'B.E.',
      roleType: 'ALUMNI' as const,
      userRole: person.role,
      isVerified: true,
      isActive: true,
      approvalStatus: 'APPROVED' as const,
      approvalReviewedAt: new Date(now - 30 * DAY),
      emailVerifiedAt: new Date(now - 30 * DAY),
      currentDesignation: person.designation,
      city: person.city,
      profileCompleteness: 60,
    };
    return prisma.user.upsert({ where: { email: email(person.local) }, update: data, create: { email: email(person.local), ...data } });
  };
  for (const admin of ADMINS) {
    await approved(admin);
    accounts[admin.role] = email(admin.local);
  }
  const members = [];
  for (const member of MEMBERS) members.push(await approved(member));
  accounts.MEMBER = email(MEMBERS[0].local);

  // The review queue
  const waiting = async (applicant: Applicant) => {
    const created = new Date(now - applicant.waitingDays * DAY);
    const data = {
      passwordHash,
      fullName: applicant.fullName,
      batchYear: applicant.batchYear,
      department: applicant.department,
      degree: 'B.E.',
      roleType: 'ALUMNI' as const,
      isVerified: false,
      approvalStatus: 'PENDING' as const,
      emailVerifiedAt: created,
      enrollmentNumber: applicant.enrollmentNumber,
      verificationNote: applicant.note,
      createdAt: created,
    };
    await prisma.user.upsert({ where: { email: email(applicant.local) }, update: data, create: { email: email(applicant.local), ...data } });
  };
  for (const applicant of PENDING) await waiting(applicant);
  accounts.PENDING = email(PENDING[0].local);

  const rejectedAt = new Date(now - 6 * DAY);
  const rejected = {
    passwordHash,
    fullName: 'Tarun Mehta',
    batchYear: 2021,
    department: 'Information Technology',
    degree: 'B.E.',
    roleType: 'ALUMNI' as const,
    isVerified: false,
    approvalStatus: 'REJECTED' as const,
    approvalReviewedAt: rejectedAt,
    approvalNote: 'We could not find you on the 2021 list. Please reply with your enrolment number and register again.',
    emailVerifiedAt: new Date(now - 7 * DAY),
    createdAt: new Date(now - 7 * DAY),
  };
  await prisma.user.upsert({ where: { email: email('applicant.rejected') }, update: rejected, create: { email: email('applicant.rejected'), ...rejected } });

  // A few notification settings, so the settings screen shows more than the defaults
  const preferences: Array<[number, 'MESSAGES' | 'ANNOUNCEMENTS' | 'POSTS_AND_COMMENTS' | 'EVENTS', boolean, boolean]> = [
    [0, 'MESSAGES', true, false],
    [0, 'ANNOUNCEMENTS', false, true],
    [1, 'POSTS_AND_COMMENTS', false, true],
    [2, 'EVENTS', true, false],
  ];
  for (const [index, category, inApp, mail] of preferences) {
    const userId = members[index].id;
    await prisma.notificationPreference.upsert({
      where: { userId_category: { userId, category } },
      update: { inApp, email: mail },
      create: { userId, category, inApp, email: mail },
    });
  }

  return {
    members: MEMBERS.length,
    admins: ADMINS.length,
    pending: PENDING.length,
    rejected: 1,
    alumniRecords: alumniList().length,
    notificationPreferences: preferences.length,
    accounts,
  };
}
