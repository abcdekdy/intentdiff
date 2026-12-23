import type { BlastRadiusInfo, DiffHunk, FileDiff, RadarFinding } from './types.js';

const ASSERTION_PATTERN = /\b(expect|assert|assertEqual|assertStrictEqual|assertThrows|should|toBe|toEqual|toThrow|toMatch)\s*\(/;
const ESCAPE_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\bas\s+any\b/, label: 'as any 类型强转' },
  { regex: /:\s*any\b/, label: 'any 宽松类型' },
  { regex: /@ts-ignore|@ts-expect-error/, label: '关闭 TypeScript 报错' },
  { regex: /eslint-disable/, label: '关闭 ESLint 规则' },
  { regex: /#\s*type:\s*ignore|#\s*noqa/, label: '关闭 Python 类型/静态检查' }
];
const SENSITIVE_FILE_KEYWORDS: Array<{ keyword: RegExp; intentHint: RegExp; label: string }> = [
  { keyword: /(^|\/)(auth|middleware|permission|guard|security)[^/]*\./i, intentHint: /auth|鉴权|权限|中间件|登录|token|jwt/i, label: '鉴权/中间件文件' },
  { keyword: /(^|\/)(migration|migrations|schema\.prisma|schema\.sql)/i, intentHint: /migration|表结构|schema|数据库迁移/i, label: '数据库结构/迁移文件' },
  { keyword: /(^|\/)(package\.json|pnpm-lock|package-lock|Cargo\.toml|requirements\.txt)/i, intentHint: /依赖|package|安装|库|dependency/i, label: '项目依赖清单' },
  { keyword: /(^|\/)(\.env|config\/|settings\.)/i, intentHint: /env|环境变量|配置|config/i, label: '环境与全局配置' }
];

function collectAddedText(hunk: DiffHunk): string {
  return hunk.lines
    .filter(l => l.type === 'add')
    .map(l => l.content)
    .join('\n');
}

/**
 * Deterministic Static Analysis Radar — zero LLM involved.
 * Every finding is anchored to a verifiable hunkId and exact new line numbers.
 */
export function runStaticRadar(files: FileDiff[], intent: string): RadarFinding[] {
  const findings: RadarFinding[] = [];
  let seq = 0;

  const pushFinding = (f: Omit<RadarFinding, 'id'>) => {
    seq += 1;
    findings.push({ id: `radar_${seq}`, ...f });
  };

  const intentAsksDistributed =
    /(redis|分布式|distributed|lockservice|memcached|database|持久化|db|mysql|postgres|sqlite)/i.test(intent);

  for (const file of files) {
    // 1. Out-of-scope sensitive file touch
    for (const rule of SENSITIVE_FILE_KEYWORDS) {
      if (rule.keyword.test(file.filePath) && intent.trim() && !rule.intentHint.test(intent)) {
        const firstHunk = file.hunks[0];
        if (firstHunk) {
          const highlightNewLines = firstHunk.lines
            .filter(l => l.type === 'add' && l.newLine !== null)
            .slice(0, 4)
            .map(l => l.newLine as number);

          pushFinding({
            ruleId: 'OUT_OF_SCOPE_SENSITIVE_FILE',
            severity: 'medium',
            tag: `越界改动 · ${rule.label}`,
            title: `触碰了原始意图中未提及的${rule.label}`,
            detail: `文件 \`${file.filePath}\` 属于高敏感公共模块，但在你的原始需求描述中未提及需要修改此类文件，请确认是否为 AI 顺手越界改动。`,
            filePath: file.filePath,
            hunkId: firstHunk.id,
            highlightNewLines
          });
        }
        break;
      }
    }

    for (const hunk of file.hunks) {
      // 2. Existing test assertion tampered (deleted an assertion AND added a modified assertion in the same hunk)
      if (file.isTestFile && file.status !== 'added') {
        const delAsserts = hunk.lines.filter(l => l.type === 'del' && ASSERTION_PATTERN.test(l.content));
        const addAsserts = hunk.lines.filter(l => l.type === 'add' && ASSERTION_PATTERN.test(l.content));
        if (delAsserts.length > 0 && addAsserts.length > 0) {
          pushFinding({
            ruleId: 'TEST_ASSERTION_TAMPERED',
            severity: 'high',
            tag: '篡改旧单测断言',
            title: '修改了原有测试用例的预期断言',
            detail: `检测到 \`${file.filePath}\` 删除了 ${delAsserts.length} 行原有断言并替换为新断言（例如 \`${delAsserts[0].content.trim()}\` → \`${addAsserts[0].content.trim()}\`）。这是 AI 迁就错误实现让测试“假通过”的典型行为。`,
            filePath: file.filePath,
            hunkId: hunk.id,
            highlightNewLines: addAsserts.map(l => l.newLine).filter((n): n is number => n !== null)
          });
        }
      }

      // 3. Silent catch / swallowed exception
      const lines = hunk.lines;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.type !== 'add') continue;
        const isCatchStart = /\bcatch\s*(\([^)]*\))?\s*\{|\bexcept\b.*:/.test(line.content);
        if (!isCatchStart) continue;

        // Inspect next up to 6 lines inside the catch block
        const blockLines = [line];
        for (let j = i + 1; j < Math.min(lines.length, i + 7); j++) {
          const next = lines[j];
          if (next.type === 'del') continue;
          blockLines.push(next);
          if (/^\s*\}/.test(next.content)) break;
        }

        const blockText = blockLines.map(l => l.content).join('\n');
        const rethrows = /\b(throw|raise)\b/.test(blockText);
        const logsError = /\b(logger\.error|console\.error|log\.error|captureException|reportError)\b/.test(blockText);
        const returnsSuccessLike = /\breturn\b/.test(blockText);
        const isEmptyBody = /catch\s*(\([^)]*\))?\s*\{\s*(\/\/.*)?\s*\}/.test(blockText) || /\bpass\b/.test(blockText);

        if (!rethrows && (isEmptyBody || (!logsError && returnsSuccessLike))) {
          const deletedThrow = lines.some(l => l.type === 'del' && /\b(throw|raise)\b/.test(l.content));
          const highlightNewLines = blockLines
            .filter(l => l.type === 'add' && l.newLine !== null)
            .map(l => l.newLine as number);

          pushFinding({
            ruleId: 'SILENT_CATCH',
            severity: deletedThrow ? 'high' : 'medium',
            tag: '可疑 catch · 静默吞错',
            title: deletedThrow ? '移除了原有异常抛出并静默吞错' : '新增 catch 块未重抛也未记录错误日志',
            detail: deletedThrow
              ? `\`${file.filePath}\` 原本在异常分支中会抛出错误，AI 将其改为吞掉异常并直接返回，可能隐藏真实故障。`
              : `\`${file.filePath}\` 新增了异常捕获块但未重新抛出或记录 error 级别日志，请确认是否会掩盖失败状态。`,
            filePath: file.filePath,
            hunkId: hunk.id,
            highlightNewLines
          });
        }
      }

      // 4. Type / Lint escapes
      const escapeLines: number[] = [];
      const escapeLabels = new Set<string>();
      for (const line of hunk.lines) {
        if (line.type !== 'add') continue;
        for (const ep of ESCAPE_PATTERNS) {
          if (ep.regex.test(line.content)) {
            escapeLabels.add(ep.label);
            if (line.newLine !== null) escapeLines.push(line.newLine);
          }
        }
      }
      if (escapeLines.length > 0) {
        pushFinding({
          ruleId: 'TYPE_OR_LINT_ESCAPE',
          severity: 'medium',
          tag: `类型/检查逃逸 (${Array.from(escapeLabels)[0]})`,
          title: `引入了 ${Array.from(escapeLabels).join('、')}`,
          detail: `在 \`${file.filePath}\` 中检测到绕过静态类型或代码规范检查的写法（共 ${escapeLines.length} 处），请确认是否为了快速消红而放宽了约束。`,
          filePath: file.filePath,
          hunkId: hunk.id,
          highlightNewLines: escapeLines
        });
      }

      // 5. Local in-memory state downgrade when intent requested Redis / distributed / persistent storage
      const addedText = collectAddedText(hunk);
      const localMapMatches = hunk.lines.filter(
        l =>
          l.type === 'add' &&
          /\bnew\s+(Map|Set)\s*(<[^>]*>)?\s*\(|=\s*\{\s*\}\s*;?\s*\/\/.*(lock|cache|store)/i.test(l.content)
      );
      if (
        localMapMatches.length > 0 &&
        (intentAsksDistributed || /(lock|mutex|cache|session|rate.?limit|idempoten)/i.test(file.filePath + ' ' + addedText))
      ) {
        const mentionsRedisInAdded = /\b(redis|redlock|lockservice|ioredis)\b/i.test(addedText);
        if (!mentionsRedisInAdded) {
          pushFinding({
            ruleId: 'LOCAL_STATE_DEGRADATION',
            severity: intentAsksDistributed ? 'high' : 'medium',
            tag: '架构降级 · 进程内内存状态',
            title: intentAsksDistributed
              ? '需求提及分布式/持久化组件，但代码使用了本地内存 Map/Set'
              : '检测到进程内内存 Map/Set 用于锁或缓存状态',
            detail: intentAsksDistributed
              ? `你的意图提到了 Redis/分布式或持久化方案，但 \`${file.filePath}\` 使用了本地进程内存集合且未引用 Redis/LockService，多实例部署下会完全失效。`
              : `\`${file.filePath}\` 引入了进程内 Map/Set 存储状态，多节点部署或进程重启后状态将不同步。`,
            filePath: file.filePath,
            hunkId: hunk.id,
            highlightNewLines: localMapMatches.map(l => l.newLine).filter((n): n is number => n !== null)
          });
        }
      }
    }
  }

  return findings;
}

export function buildBlastRadiusSummary(
  filePath: string,
  referencedByCount: number,
  sampleReferrers: string[]
): BlastRadiusInfo {
  let summary = '独立改动，未发现其他文件直接引用';
  if (referencedByCount >= 8) {
    summary = `高爆炸半径：被项目内 ${referencedByCount} 个文件直接引用（如 ${sampleReferrers.slice(0, 3).join(', ')}）`;
  } else if (referencedByCount > 0) {
    summary = `被 ${referencedByCount} 个文件引用（${sampleReferrers.slice(0, 3).join(', ')}）`;
  }
  return {
    filePath,
    referencedByCount,
    sampleReferrers,
    summary
  };
}
