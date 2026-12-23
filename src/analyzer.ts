import { DEMO_AI_SUMMARY, DEMO_BLAST_RADIUS, DEMO_INTENT, DEMO_UNIFIED_DIFF } from './demo.js';
import { composeStories } from './composer.js';
import { countFileReferences, getGitRepoInfo, isGitRepo, parseUnifiedDiff, readGitDiff } from './git.js';
import { buildBlastRadiusSummary, runStaticRadar } from './radar.js';
import type { AnalyzeRequest, BlastRadiusInfo, ReviewPayload } from './types.js';

export async function analyzeReview(req: AnalyzeRequest): Promise<ReviewPayload> {
  const isDemo = req.mode === 'demo';
  let rawDiff = '';
  let rangeLabel = 'Demo PR #142';
  let repoName = 'order-service (演示仓库)';
  let branch = 'feat/refund-lock';
  let intent = req.intent ?? '';
  let aiSummary = req.aiSummary ?? '';
  const blastMap = new Map<string, BlastRadiusInfo>();

  if (isDemo) {
    rawDiff = DEMO_UNIFIED_DIFF;
    if (!intent.trim()) intent = DEMO_INTENT;
    if (!aiSummary.trim()) aiSummary = DEMO_AI_SUMMARY;
  } else {
    const validRepo = await isGitRepo(req.repoPath);
    if (!validRepo) {
      throw new Error(`目录不是有效的 Git 仓库：${req.repoPath}（你可以切换到“演示模式”立即体验）`);
    }
    const info = await getGitRepoInfo(req.repoPath);
    repoName = info.repoName;
    branch = info.branch;
    if (!aiSummary.trim() && info.lastCommitSubject) {
      aiSummary = `最近提交摘要：${info.lastCommitSubject}`;
    }
    const diffRes = await readGitDiff(req.repoPath, req.range || 'working');
    rawDiff = diffRes.rawDiff;
    rangeLabel = diffRes.rangeLabel;
  }

  const files = parseUnifiedDiff(rawDiff);
  const findings = runStaticRadar(files, intent);

  // Compute Blast Radius per modified file
  if (isDemo) {
    for (const f of files) {
      const refInfo = DEMO_BLAST_RADIUS[f.filePath] || { count: 0, sampleFiles: [] };
      blastMap.set(f.filePath, buildBlastRadiusSummary(f.filePath, refInfo.count, refInfo.sampleFiles));
    }
  } else {
    await Promise.all(
      files.map(async f => {
        const refInfo = await countFileReferences(req.repoPath, f.filePath);
        blastMap.set(f.filePath, buildBlastRadiusSummary(f.filePath, refInfo.count, refInfo.sampleFiles));
      })
    );
  }

  const composed = await composeStories({
    files,
    findings,
    blastMap,
    intent,
    aiSummary,
    llm: req.llm
  });

  const totalAdditions = files.reduce((s, f) => s + f.additions, 0);
  const totalDeletions = files.reduce((s, f) => s + f.deletions, 0);
  const totalHunks = files.reduce((s, f) => s + f.hunks.length, 0);

  return {
    meta: {
      mode: req.mode,
      repoName,
      repoPath: req.repoPath,
      rangeLabel,
      branch,
      generatedAt: new Date().toISOString(),
      engine: composed.engine,
      llmModel: composed.llmModel,
      llmFallbackReason: composed.llmFallbackReason,
      totalFiles: files.length,
      totalAdditions,
      totalDeletions,
      totalHunks
    },
    intent,
    aiSummary,
    radarFindings: findings,
    chapters: composed.chapters
  };
}
