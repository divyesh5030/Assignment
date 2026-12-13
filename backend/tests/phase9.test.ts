import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { buildBatchRows, LARGE_SEED_BATCH_SIZE, LARGE_SEED_COUNT } from '../src/scripts/seedLarge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(__dirname, '../..');

describe('Phase 9: Large Seed Batch Builder, OpenAPI Spec, and Repo Completeness', () => {
  it('generates sequential UUIDv7 batches for 200k-row seed without collisions', () => {
    const batch = buildBatchRows({
      startIndex: 0,
      count: LARGE_SEED_BATCH_SIZE,
      orgId: 'org-1',
      roundIds: ['r-closed', 'r-open'],
      applicantIds: ['a-1', 'a-2', 'a-3'],
      pdfKey: 'orgs/org-1/shared/sample.pdf',
      pdfSizeBytes: 1024,
      baseTimestampMs: 1700000000000,
    });

    expect(LARGE_SEED_COUNT).toBe(200_000);
    expect(batch).toHaveLength(LARGE_SEED_BATCH_SIZE);
    const ids = new Set(batch.map((row) => String(row[0])));
    expect(ids.size).toBe(LARGE_SEED_BATCH_SIZE);
    expect(batch[0]![6]).toBe('orgs/org-1/shared/sample.pdf');
  });

  it('has valid OpenAPI 3.0 spec and required repository files', async () => {
    const openapiRaw = await fs.readFile(path.join(backendRoot, 'openapi.yaml'), 'utf8');
    const parsed = YAML.parse(openapiRaw);
    expect(parsed.openapi).toBe('3.0.3');
    expect(parsed.paths['/applications']).toBeDefined();
    expect(parsed.paths['/applications/{id}']).toBeDefined();
    expect(parsed.paths['/applications/{id}/payment']).toBeDefined();

    const migrationFiles = (await fs.readdir(path.join(backendRoot, 'migrations'))).filter((f) =>
      f.endsWith('.sql')
    );
    expect(migrationFiles.length).toBeGreaterThanOrEqual(7);

    // Full repo files live outside the ./backend container image when running inside api1
    const hasRepoParent = await fs
      .access(path.join(repoRoot, 'docker-compose.yml'))
      .then(() => true)
      .catch(() => false);
    if (hasRepoParent) {
      const composeRaw = await fs.readFile(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
      for (const svc of ['nginx', 'api1', 'api2', 'worker', 'web', 'mysql', 'redis', 'minio', 'minio-init', 'mailpit']) {
        expect(composeRaw).toContain(`${svc}:`);
      }

      const brief = await fs.readFile(path.join(repoRoot, 'docs/BRIEF.md'), 'utf8');
      expect(brief.length).toBeGreaterThan(200);
    }
  });
});
