import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isCustomTermsResponse, isJob } from '../../src/shared/payloadGuards.js';
import type { CustomTermsResponse, JobStatus } from '../../src/shared/types.js';
import { waitForJob } from '../helpers/downloadJobs.js';
import { createFakeYtDlp } from '../helpers/fakeYtDlp.js';
import { readJson, required } from '../helpers/narrow.js';
import {
  createDeepSeekStubServer,
  createTestApp,
  deepSeekCompletion,
  type DeepSeekStubReply,
  type DeepSeekStubServer,
  type TestAppHarness,
} from '../helpers/testEnv.js';
import { extractOutputBase, extractTargetCues, makeSourceVideo } from '../helpers/translationJobs.js';

describe('Pre-analyzed Terms written by a translation Job', () => {
  const harnesses: TestAppHarness[] = [];
  const stubs: DeepSeekStubServer[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0).reverse()) {
      await harness.cleanup();
    }
    for (const stub of stubs.splice(0).reverse()) {
      await stub.close();
    }
  });

  async function runJob(
    translate: Parameters<typeof createDeepSeekStubServer>[0],
    expectedStatus: JobStatus,
  ): Promise<CustomTermsResponse> {
    const preAnalysis = (): DeepSeekStubReply =>
      deepSeekCompletion(
        JSON.stringify({
          summary: '英伟达发布会',
          terms: [
            { source: 'Jensen Huang', target: '黄仁勋', note: '英伟达 CEO' },
            { source: 'cuda', target: '', note: '' },
          ],
        }),
      );
    const stub = await createDeepSeekStubServer(translate, { preAnalysis });
    stubs.push(stub);
    const fakeYtDlp = createFakeYtDlp({
      async download(call) {
        const outputBase = extractOutputBase(call.argv);
        await fs.writeFile(`${outputBase}.mp4`, 'video-bytes', 'utf8');
        await fs.writeFile(
          `${outputBase}.en.srt`,
          '1\n00:00:01,000 --> 00:00:03,000\nJensen Huang talks about CUDA.\n',
          'utf8',
        );
        return { exitCode: 0, stdout: 'ok', stderr: '' };
      },
    });
    const harness = await createTestApp({ fakeYtDlp });
    harnesses.push(harness);
    const termsFile = path.join(harness.dataDir, 'custom-terms.json');
    await fs.writeFile(
      termsFile,
      JSON.stringify({
        version: 1,
        entries: [{ id: 'manual-1', source: 'CUDA', target: '', note: '', origin: 'manual' }],
      }),
    );
    await harness.restart();
    await fetch(`${harness.baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deepseek: { apiKey: 'sk-valid', baseUrl: stub.baseUrl } }),
    });

    const job = await readJson(
      await fetch(`${harness.baseUrl}/api/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video: makeSourceVideo({ videoId: 'gtcKeynote1', title: 'GTC Keynote' }),
          qualityHeight: 720,
          subtitleTrack: {
            id: 'manual:en',
            languageCode: 'en',
            languageName: '英语 (en)',
            origin: 'manual',
            isChinese: false,
          },
        }),
      }),
      isJob,
    );
    await waitForJob(harness.baseUrl, job.id, (current) => current.status === expectedStatus);
    const table: unknown = JSON.parse(await fs.readFile(termsFile, 'utf8'));
    return required(isCustomTermsResponse(table) ? table : null, 'Custom Terms file');
  }

  function expectPreAnalyzedTermAppended(table: CustomTermsResponse): void {
    expect(table.entries).toHaveLength(2);
    expect(table.entries[0]).toEqual({ id: 'manual-1', source: 'CUDA', target: '', note: '', origin: 'manual' });
    expect(table.entries[1]).toMatchObject({
      source: 'Jensen Huang',
      target: '黄仁勋',
      note: '英伟达 CEO',
      origin: 'preAnalysis',
      originVideoTitle: 'GTC Keynote',
    });
  }

  it('appends new terms from Pre-analysis to the Custom Terms file with the source video, skipping duplicates', async () => {
    const table = await runJob(
      (req) =>
        deepSeekCompletion(
          JSON.stringify({
            translations: extractTargetCues(req.bodyJson).map((cue) => ({ index: cue.index, text: '黄仁勋谈 CUDA。' })),
          }),
        ),
      'completed',
    );
    expect(table.version).toBe(2);
    expectPreAnalyzedTermAppended(table);
  });

  it('keeps the Pre-analyzed Terms when the translation fails after Pre-analysis', async () => {
    const table = await runJob(
      () => ({ status: 401, body: { error: { message: 'Invalid key' } } }),
      'translation_failed',
    );
    expect(table.version).toBe(2);
    expectPreAnalyzedTermAppended(table);
  });
});
