# Release: the go / no-go list

One page that says what must be true before the first real members are let in, who proves it, and how. A release is **go** only when
every row of sections 1 to 3 is ticked. Sections 4 and 5 are the deploy and the first hour.

## 1. Proven by the code (anybody can run it, no server needed)

| Gate | How | Expected |
|---|---|---|
| Every automated check | `npm run verify -- --all` ([TESTING.md](TESTING.md#run-everything-with-one-command)) with the app running and the demo data seeded | `ALL CHECKS PASSED`, nothing skipped except what you chose to skip |
| Production build | `npm run build` with the web app stopped | exits 0 |
| Dependencies | the `audit` check above (production dependencies, with the reviewed allowlist in `scripts/security/audit-allowlist.json`) | no unlisted critical or high advisory |
| Start-up guard on the real settings | `npm run preflight -w server -- --env-file ../.env` against the production `.env` and database | no errors ([PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md)) |

## 2. Proven on a Docker machine (this PC never runs Docker)

| Gate | How | Expected |
|---|---|---|
| The real stack, Kafka, mail, the break-it drills, the backup restore | GitHub CI (`docker-verify.yml`, starts on a pull request into `main`) or `npm run docker:verify` on `atreya-2` ([DOCKER_TEST_GUIDE.md](DOCKER_TEST_GUIDE.md)) | every gate PASS, evidence bundle kept |
| Browser tests and accessibility | GitHub CI (`e2e.yml`) | green |
| Image, secret and configuration scans | GitHub CI (`security.yml`), then the rest of [SECURITY_AUDIT_PLAN.md](SECURITY_AUDIT_PLAN.md) on the Docker machine | no open critical or high finding |
| Kafka topic retention (R3-11) | `kafka-configs --describe` on both topics shows `retention.ms=604800000` | as stated |

## 3. Decisions and settings only the owner can make

| Gate | Why it is not automatic |
|---|---|
| **Rotate the database password** that was committed earlier (it is still in git history), then run the first secret scan | The old value must stop working; nobody else can change it ([GITHUB_SETUP.md](GITHUB_SETUP.md)) |
| **Branch protection** on `main` with the CI checks required, Dependabot and secret scanning on | GitHub settings of the repository owner ([GITHUB_SETUP.md](GITHUB_SETUP.md)) |
| **Production `.env`** with new secrets, https origins, a working mail server, `REQUIRE_ADMIN_2FA` and `REQUIRE_EMAIL_VERIFICATION` left on | Secrets never live in the repository ([PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md)) |
| **A real administrator signs in with the e-mailed code once** before launch | Proves the mail server works for the one account that must never be locked out |
| **Backups scheduled, one restored** to a scratch database | A backup nobody restored is a hope ([DOCKER.md](DOCKER.md)) |
| **Monitoring**: `METRICS_TOKEN` set, alerts on database down, dead letters, overdue registrations | [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md), "Monitoring" |
| **Privacy notice, terms and the contact address** read by the college | They are the college's promises, not the code's |
| **Demo data absent**: no `@demo.aiem.test` or `@aiem.test` accounts, no `DEMO-` alumni records | The preflight fails on them |

## 4. Deploy

1. Rehearse on staging first ([STAGING.md](STAGING.md)). Same commit, same way.
2. Tag the release (`v1.0.0`) on the commit that passed sections 1 to 3, and deploy that tag.
3. Run the post-deploy checks against the real address: `npm run verify:deploy -w server -- --web https://<your address>` (read-only).
4. Sign in as the first administrator, open **Admin > System status**: everything green, notification backlog 0.

## 5. The first hour and the first week

* Watch `GET /metrics` (or the System status page): 5xx rate, `aiem_notification_dead_letters` must stay 0, `aiem_registrations_overdue` must stay 0.
* Approve the first registrations yourself and check that the applicant's e-mail arrives and the new member can sign in.
* Keep the previous image tag and the last verified dump at hand. Rolling back is in [STAGING.md](STAGING.md#4-rolling-back).
* Next week: run `npm run verify -- --all` again after the first Dependabot updates, and read the dead-letter list (`npm run dlq -w server -- list`).

## Scores, and what moves them

| | Today | Moves to 9 when |
|---|---|---|
| Working | 8.5 | section 2 is green (the Docker stack, Kafka and the drills have run for real) |
| Security | 8.5 | section 2 is green and the owner rows of section 3 are done (password rotated, protection on, mail-based 2FA proven) |
| Launch readiness | not yet scored | every row above is ticked |
