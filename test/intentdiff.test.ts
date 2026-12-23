import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_INTENT, DEMO_UNIFIED_DIFF } from '../src/demo.js';
import { parseUnifiedDiff } from '../src/git.js';
import { buildBlastRadiusSummary, runStaticRadar } from '../src/radar.js';
import { composeOfflineStories, groundLLMChapters } from '../src/composer.js';
import { startReviewServer } from '../src/server.js';

test('parseUnifiedDiff extracts files, hunks, and exact line numbers from unified diff', () => {
  const files = parseUnifiedDiff(DEMO_UNIFIED_DIFF);
  assert.equal(files.length, 5);
  assert.equal(files[0].filePath, 'src/services/refundLock.ts');
  assert.equal(files[0].status, 'added');
  assert.equal(files[0].hunks.length, 1);
  assert.equal(files[0].hunks[0].id, 'hunk_1');

  const testFile = files.find(f => f.filePath === 'tests/refund.spec.ts');
  assert.ok(testFile);
  assert.equal(testFile.isTestFile, true);
  assert.equal(testFile.deletions, 1);
  assert.equal(testFile.additions, 2);
});

test('runStaticRadar deterministically catches all 5 AI shortcuts in demo diff', () => {
  const files = parseUnifiedDiff(DEMO_UNIFIED_DIFF);
  const findings = runStaticRadar(files, DEMO_INTENT);
  const ruleIds = new Set(findings.map(f => f.ruleId));

  assert.ok(ruleIds.has('LOCAL_STATE_DEGRADATION'), 'should catch local Map instead of Redis');
  assert.ok(ruleIds.has('SILENT_CATCH'), 'should catch swallowed gateway exception');
  assert.ok(ruleIds.has('OUT_OF_SCOPE_SENSITIVE_FILE'), 'should catch unrequested auth middleware touch');
  assert.ok(ruleIds.has('TYPE_OR_LINT_ESCAPE'), 'should catch `as any` escape in auth middleware');
  assert.ok(ruleIds.has('TEST_ASSERTION_TAMPERED'), 'should catch altered existing unit test assertion');
});

test('composeOfflineStories orders high-risk chapters before aligned chapters', () => {
  const files = parseUnifiedDiff(DEMO_UNIFIED_DIFF);
  const findings = runStaticRadar(files, DEMO_INTENT);
  const blastMap = new Map(files.map(f => [f.filePath, buildBlastRadiusSummary(f.filePath, 2, ['a.ts', 'b.ts'])]));

  const chapters = composeOfflineStories({
    files,
    findings,
    blastMap,
    intent: DEMO_INTENT,
    aiSummary: 'demo'
  });

  assert.ok(chapters.length >= 4);
  assert.equal(chapters[0].risk, 'high');
  assert.equal(chapters[chapters.length - 1].risk, 'ok');
  assert.ok(chapters.every(c => c.slices.length > 0));
});

test('groundLLMChapters rejects fabricated hunkIds, preserves radar risk floor, and rescues omitted hunks', () => {
  const files = parseUnifiedDiff(DEMO_UNIFIED_DIFF);
  const findings = runStaticRadar(files, DEMO_INTENT);

  const fakeLLMResponse = {
    chapters: [
      {
        shortName: '本地锁检查',
        title: 'LLM 试图把高危项标为 ok 并编造一个不存在的 hunk',
        risk: 'ok',
        hunkRefs: [
          { hunkId: 'hunk_1', highlightNewLines: [] },
          { hunkId: 'hunk_999_fabricated', highlightNewLines: [1] }
        ]
      }
    ]
  };

  const grounded = groundLLMChapters(fakeLLMResponse, files, findings);
  // First chapter should have its risk upgraded to 'high' due to deterministic radar on hunk_1
  const lockChapter = grounded.find(c => c.slices.some(s => s.hunkId === 'hunk_1'));
  assert.ok(lockChapter);
  assert.equal(lockChapter.risk, 'high');
  assert.equal(
    lockChapter.slices.some(s => s.hunkId === 'hunk_999_fabricated'),
    false,
    'fabricated hunkId must be dropped'
  );
  // Remaining real hunks omitted by LLM must be rescued automatically
  const omittedChapter = grounded.find(c => c.id === 'llm_chap_omitted');
  assert.ok(omittedChapter, 'omitted real hunks should be rescued into a safety chapter');
  assert.equal(omittedChapter.slices.length, 4);
});

test('startReviewServer serves Variant C web UI and review JSON APIs', async () => {
  const running = await startReviewServer({
    initialRequest: {
      mode: 'demo',
      repoPath: process.cwd()
    },
    port: 4891
  });

  try {
    const htmlRes = await fetch(`${running.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('IntentDiff'));

    const apiRes = await fetch(`${running.url}/api/review`);
    assert.equal(apiRes.status, 200);
    const data = (await apiRes.json()) as { review: { chapters: unknown[]; radarFindings: unknown[] } };
    assert.ok(data.review.chapters.length >= 4);
    assert.ok(data.review.radarFindings.length >= 5);

    const reRes = await fetch(`${running.url}/api/reanalyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'demo',
        intent: '仅使用 Redis 锁，不准修改旧单测'
      })
    });
    assert.equal(reRes.status, 200);
    const reData = (await reRes.json()) as { review: { intent: string } };
    assert.equal(reData.review.intent, '仅使用 Redis 锁，不准修改旧单测');
  } finally {
    await running.close();
  }
});
