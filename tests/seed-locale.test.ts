import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { ControlPlaneDb } from '../server/db.js';
import {
  buildSeedJobs,
  DEFAULT_SEED_LOCALE,
  resolveSeedLocale,
  SEED_JOB_IDS,
  SEED_LOCALES,
  SEED_TEXT,
  type SeedLocale,
} from '../server/seedCatalog.js';
import { getScriptTemplates } from '../src/components/jobs/jobTemplates.js';

async function seedDatabase(locale: string | undefined): Promise<ControlPlaneDb> {
  const previous = process.env.CRONFORGE_SEED_LOCALE;
  if (locale === undefined) delete process.env.CRONFORGE_SEED_LOCALE;
  else process.env.CRONFORGE_SEED_LOCALE = locale;
  try {
    return await ControlPlaneDb.create({ memory: true, masterKey: crypto.randomBytes(32).toString('hex') });
  } finally {
    if (previous === undefined) delete process.env.CRONFORGE_SEED_LOCALE;
    else process.env.CRONFORGE_SEED_LOCALE = previous;
  }
}

async function jobNames(db: ControlPlaneDb): Promise<Map<string, string>> {
  const rows = await db.repos.jobs.listAllJobs();
  return new Map(rows.map((r) => [r.id, r.name]));
}

describe('Seed locale (CRONFORGE_SEED_LOCALE)', () => {
  it('resolves the locale: Italian by default, case-insensitive, fails on unknown values', () => {
    assert.equal(DEFAULT_SEED_LOCALE, 'it');
    assert.equal(resolveSeedLocale(undefined), 'it');
    assert.equal(resolveSeedLocale(''), 'it');
    assert.equal(resolveSeedLocale(' EN '), 'en');
    assert.throws(() => resolveSeedLocale('fr'), /Invalid CRONFORGE_SEED_LOCALE "fr"/);
  });

  it('seeds the demo catalog in the configured language', async () => {
    const itDb = await seedDatabase(undefined);
    const enDb = await seedDatabase('en');
    try {
      const italian = await jobNames(itDb);
      const english = await jobNames(enDb);
      assert.equal(italian.get(SEED_JOB_IDS.erpBatchSync), SEED_TEXT.it.jobs.erpBatchSync.name);
      assert.equal(english.get(SEED_JOB_IDS.erpBatchSync), SEED_TEXT.en.jobs.erpBatchSync.name);

      const dlqItems = await enDb.repos.jobs.listDlq(false);
      const dlq = dlqItems.find((item) => item.id === 'dlq_seed_01');
      assert.ok(dlq);
      assert.equal(dlq.errorSummary, SEED_TEXT.en.seedRuns.apiSyncFailure);
    } finally {
      await itDb.close();
      await enDb.close();
    }
  });

  it('keeps one job definition: only texts change between locales', () => {
    const [it, en] = SEED_LOCALES.map((l) => buildSeedJobs(l));
    assert.equal(it.length, Object.keys(SEED_JOB_IDS).length);
    const structure = (jobs: ReturnType<typeof buildSeedJobs>) =>
      jobs.map((j) => [j.id, j.runtime, j.status, j.cronExpression, j.timezone, j.holidayCalendar, j.secretKeys, j.allowedMountIds]);
    assert.deepEqual(structure(en), structure(it));
    for (let i = 0; i < it.length; i += 1) {
      assert.notEqual(en[i].name, it[i].name, `job ${it[i].id} must have its own English name`);
      assert.notEqual(en[i].slug, it[i].slug, `job ${it[i].id} must have its own English slug`);
    }
  });

  for (const locale of SEED_LOCALES as readonly SeedLocale[]) {
    it(`produces syntactically valid bash and Node scripts (${locale})`, () => {
      // A quote inside a translated message would break the generated script, not the TypeScript.
      for (const job of buildSeedJobs(locale)) {
        const checker =
          job.runtime === 'bash' ? ['bash', ['-n']] : job.runtime === 'node' ? [process.execPath, ['--input-type=module', '--check']] : null;
        if (!checker) continue;
        const check = spawnSync(checker[0] as string, checker[1] as string[], { input: job.scriptBody, encoding: 'utf8' });
        assert.equal(check.status, 0, `${locale}/${job.slug}: ${check.stderr}`);
      }
    });
  }

  it('offers the job templates in both UI languages with the same structure', () => {
    const it = getScriptTemplates('it');
    const en = getScriptTemplates('en');
    assert.deepEqual(
      en.map((t) => [t.id, t.runtime, t.cron, t.requiredSecrets]),
      it.map((t) => [t.id, t.runtime, t.cron, t.requiredSecrets])
    );
    for (let i = 0; i < it.length; i += 1) {
      assert.ok(en[i].label.length > 0 && en[i].label !== it[i].label, `template ${it[i].id} needs an English label`);
    }
    for (const t of en.filter((x) => x.runtime === 'bash')) {
      const check = spawnSync('bash', ['-n'], { input: t.body, encoding: 'utf8' });
      assert.equal(check.status, 0, `en/${t.id}: ${check.stderr}`);
    }
  });
});
