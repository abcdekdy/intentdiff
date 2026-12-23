import path from 'node:path';
import type {
  BlastRadiusInfo,
  DiffHunk,
  FileDiff,
  LLMConfig,
  RadarFinding,
  RiskLevel,
  StoryChapter,
  StoryHunkSlice
} from './types.js';

const RISK_ORDER: Record<RiskLevel, number> = {
  high: 0,
  medium: 1,
  low: 2,
  ok: 3
};

function formatLineRange(hunk: DiffHunk): string {
  const start = hunk.newStart;
  const end = Math.max(start, hunk.newStart + Math.max(hunk.newCount, 1) - 1);
  return `L${start}-L${end}`;
}

function buildHunkMap(files: FileDiff[]): Map<string, DiffHunk> {
  const map = new Map<string, DiffHunk>();
  for (const file of files) {
    for (const hunk of file.hunks) {
      map.set(hunk.id, hunk);
    }
  }
  return map;
}

function makeSlice(hunk: DiffHunk, highlightNewLines: number[]): StoryHunkSlice {
  const uniqueHighlights = Array.from(new Set(highlightNewLines)).sort((a, b) => a - b);
  return {
    hunkId: hunk.id,
    filePath: hunk.filePath,
    lineRange: formatLineRange(hunk),
    highlightNewLines: uniqueHighlights,
    lines: hunk.lines
  };
}

function riskLabelFor(risk: RiskLevel, findings: RadarFinding[]): string {
  if (risk === 'high') {
    if (findings.some(f => f.ruleId === 'TEST_ASSERTION_TAMPERED')) return '违反约束 · 改单测';
    if (findings.some(f => f.ruleId === 'LOCAL_STATE_DEGRADATION')) return '高风险架构偏差';
    return '高风险偏差';
  }
  if (risk === 'medium') return '中风险隐式假设';
  if (risk === 'low') return '低风险待确认';
  return '静态检查通过';
}

function shortFileLabel(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'));
  return base.replace(/\.[^.]+$/, '') || base;
}

function pickRelatedIntentClause(intent: string, filePath: string, findings: RadarFinding[]): string {
  const trimmed = intent.trim();
  if (!trimmed) {
    return '（未提供原始意图 — 建议在右上角补充你的原始 Prompt，以启用更精准的意图比对）';
  }
  const clauses = trimmed
    .split(/[；;。\n]|①|②|③|④|⑤/)
    .map(s => s.trim())
    .filter(s => s.length >= 4);

  if (clauses.length === 0) return trimmed;

  const keywords: string[] = [];
  if (findings.some(f => f.ruleId === 'LOCAL_STATE_DEGRADATION')) keywords.push('redis', '锁', 'lock', '分布式', '并发');
  if (findings.some(f => f.ruleId === 'TEST_ASSERTION_TAMPERED')) keywords.push('单测', '测试', '断言', 'test');
  if (findings.some(f => f.ruleId === 'OUT_OF_SCOPE_SENSITIVE_FILE')) keywords.push('不要', '不要改', 'auth', '表结构');
  if (/controller|route|handler/i.test(filePath)) keywords.push('30', '幂等', 'idempotency', '400', '接口');
  if (/service/i.test(filePath)) keywords.push('退款', '幂等', '锁', '网关', '异常');

  for (const clause of clauses) {
    const lower = clause.toLowerCase();
    if (keywords.some(k => lower.includes(k))) {
      return clause;
    }
  }
  return clauses[0];
}

/**
 * Deterministic Zero-Key Story Composer.
 * Works 100% offline with no API key: clusters real Git hunks into risk-ordered Story Chapters.
 */
export function composeOfflineStories(params: {
  files: FileDiff[];
  findings: RadarFinding[];
  blastMap: Map<string, BlastRadiusInfo>;
  intent: string;
  aiSummary: string;
}): StoryChapter[] {
  const { files, findings, blastMap, intent, aiSummary } = params;

  if (files.length === 0) {
    return [];
  }

  const findingsByFile = new Map<string, RadarFinding[]>();
  for (const f of findings) {
    const arr = findingsByFile.get(f.filePath) || [];
    arr.push(f);
    findingsByFile.set(f.filePath, arr);
  }

  const chapters: StoryChapter[] = [];
  const cleanFiles: FileDiff[] = [];

  for (const file of files) {
    const fileFindings = findingsByFile.get(file.filePath) || [];
    if (fileFindings.length === 0) {
      cleanFiles.push(file);
      continue;
    }

    const hasHigh = fileFindings.some(f => f.severity === 'high');
    const hasMed = fileFindings.some(f => f.severity === 'medium');
    const risk: RiskLevel = hasHigh ? 'high' : hasMed ? 'medium' : 'low';
    const primary = fileFindings.find(f => f.severity === 'high') || fileFindings[0];

    const blast = blastMap.get(file.filePath);
    const blastList: string[] = [];
    if (blast) blastList.push(blast.summary);
    if (primary.ruleId === 'LOCAL_STATE_DEGRADATION') {
      blastList.push('多实例部署下锁/状态不同步，重启即丢失');
    } else if (primary.ruleId === 'SILENT_CATCH') {
      blastList.push('上游调用方与监控告警将无法感知真实故障');
    } else if (primary.ruleId === 'TEST_ASSERTION_TAMPERED') {
      blastList.push('原有回归测试防护失效，可能掩盖行为退化');
    }

    const slices = file.hunks.map(h => {
      const hl = fileFindings
        .filter(f => f.hunkId === h.id)
        .flatMap(f => f.highlightNewLines);
      return makeSlice(h, hl);
    });

    const shortMap: Record<string, string> = {
      LOCAL_STATE_DEGRADATION: '架构降级 · 本地状态',
      SILENT_CATCH: '异常静默吞错',
      TEST_ASSERTION_TAMPERED: '篡改旧单测断言',
      OUT_OF_SCOPE_SENSITIVE_FILE: '越界改公共模块',
      TYPE_OR_LINT_ESCAPE: '放宽类型/检查约束'
    };

    chapters.push({
      id: `chap_${chapters.length + 1}_${shortFileLabel(file.filePath)}`,
      shortName: shortMap[primary.ruleId] || shortFileLabel(file.filePath),
      title: `${shortFileLabel(file.filePath)}：${primary.title}`,
      risk,
      riskLabel: riskLabelFor(risk, fileFindings),
      radarTags: Array.from(new Set(fileFindings.map(f => f.tag))),
      files: [file.filePath],
      aiClaim:
        aiSummary.trim() ||
        `修改了 ${file.filePath}（+${file.additions} / -${file.deletions} 行），未提供 AI 自述总结。`,
      staticTruth: fileFindings.map(f => f.detail).join(' '),
      expectedIntent: pickRelatedIntentClause(intent, file.filePath, fileFindings),
      actualBehavior: `${primary.title}（${file.filePath}，+${file.additions}/-${file.deletions}）`,
      blastRadius: blastList.length > 0 ? blastList : ['局限于当前模块'],
      slices
    });
  }

  // Group clean files into 1-2 digestible chapters so review stays concise
  if (cleanFiles.length > 0) {
    const cleanSlices = cleanFiles.flatMap(f => f.hunks.map(h => makeSlice(h, [])));
    const totalAdd = cleanFiles.reduce((s, f) => s + f.additions, 0);
    const totalDel = cleanFiles.reduce((s, f) => s + f.deletions, 0);
    const blastList = cleanFiles
      .map(f => {
        const b = blastMap.get(f.filePath);
        return b && b.referencedByCount > 0 ? `${f.filePath}: ${b.summary}` : null;
      })
      .filter((x): x is string => Boolean(x));

    const fileNames = cleanFiles.map(f => f.filePath);
    const title =
      cleanFiles.length === 1
        ? `${shortFileLabel(cleanFiles[0].filePath)}：常规业务实现（未触发静态告警）`
        : `其余 ${cleanFiles.length} 个文件的常规改动（未触发静态告警）`;

    chapters.push({
      id: `chap_${chapters.length + 1}_aligned`,
      shortName: cleanFiles.length === 1 ? shortFileLabel(cleanFiles[0].filePath) : `常规实现 (${cleanFiles.length}文件)`,
      title,
      risk: 'ok',
      riskLabel: '静态检查通过',
      radarTags: [],
      files: fileNames,
      aiClaim: aiSummary.trim() || `完成其余 ${cleanFiles.length} 个文件实现（+${totalAdd} / -${totalDel} 行）。`,
      staticTruth: `静态雷达扫描了 ${cleanFiles.length} 个文件（+${totalAdd} / -${totalDel} 行），未检测到吞错、篡改旧单测、类型逃逸或敏感模块越界改动。建议快速扫一眼边界条件即可通过。`,
      expectedIntent: pickRelatedIntentClause(intent, fileNames[0], []),
      actualBehavior: `修改 ${fileNames.join(', ')}（+${totalAdd}/-${totalDel}）`,
      blastRadius: blastList.length > 0 ? blastList : ['无高风险跨模块波及'],
      slices: cleanSlices
    });
  }

  chapters.sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk]);
  return chapters;
}

interface RawLLMChapter {
  shortName?: string;
  title?: string;
  risk?: RiskLevel;
  riskLabel?: string;
  aiClaim?: string;
  staticTruth?: string;
  expectedIntent?: string;
  actualBehavior?: string;
  blastRadius?: string[];
  hunkRefs?: Array<{
    hunkId?: string;
    highlightNewLines?: number[];
  }>;
}

function buildLLMSystemPrompt(): string {
  return [
    'You are IntentDiff, a skeptical senior staff engineer reviewing AI-generated code changes for INTENT DRIFT and sneaky shortcuts.',
    'Your job is to group the provided Git diff hunks into 2 to 6 logical Story Chapters ordered from HIGHEST risk/drift to LOWEST.',
    'CRITICAL GROUNDING RULES:',
    '1. NEVER invent or fabricate code or hunkIds. Only reference exact `hunkId` strings provided in the input.',
    '2. NEVER dismiss or hide any deterministic `radarFindings` — every radar finding MUST appear prominently in a chapter with risk "high" or "medium".',
    '3. Keep every chapter crisp, concrete, and written in concise Simplified Chinese.',
    '4. Output STRICT JSON matching this exact shape (no markdown wrapper if possible):',
    '{',
    '  "chapters": [',
    '    {',
    '      "shortName": "4-8字短标题",',
    '      "title": "一句话指出核心变化或意图偏差",',
    '      "risk": "high" | "medium" | "low" | "ok",',
    '      "riskLabel": "例如：高风险偏差 / 隐式假设 / 已按意图对齐",',
    '      "aiClaim": "AI在总结或表象上声称做了什么",',
    '      "staticTruth": "结合静态雷达与真实diff揭示代码实际做了什么、是否偏离原始意图",',
    '      "expectedIntent": "对应的用户原始意图或合理工程预期",',
    '      "actualBehavior": "精炼描述问题，供返工Prompt使用",',
    '      "blastRadius": ["波及范围1", "波及范围2"],',
    '      "hunkRefs": [{ "hunkId": "hunk_1", "highlightNewLines": [2, 5] }]',
    '    }',
    '  ]',
    '}'
  ].join('\n');
}

function buildLLMUserPayload(params: {
  files: FileDiff[];
  findings: RadarFinding[];
  blastMap: Map<string, BlastRadiusInfo>;
  intent: string;
  aiSummary: string;
}): string {
  // Trim very large diffs safely so we stay well inside token limits
  const serializedHunks = params.files.flatMap(file =>
    file.hunks.map(hunk => ({
      hunkId: hunk.id,
      filePath: file.filePath,
      status: file.status,
      isTestFile: file.isTestFile,
      blastRadius: params.blastMap.get(file.filePath)?.summary || '',
      lines: hunk.lines.slice(0, 60).map(l => ({
        t: l.type,
        ln: l.newLine ?? l.oldLine,
        c: l.content
      }))
    }))
  );

  return JSON.stringify(
    {
      userOriginalIntent: params.intent || '(未提供，请重点审计隐式假设、越界改动与风险点)',
      aiClaimedSummary: params.aiSummary || '(未提供)',
      deterministicRadarFindings: params.findings,
      diffHunks: serializedHunks.slice(0, 40)
    },
    null,
    2
  );
}

function extractJsonObject(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('LLM 响应中未找到有效 JSON 对象');
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function callLLMProvider(config: LLMConfig, systemPrompt: string, userPayload: string): Promise<{ text: string; modelUsed: string }> {
  const apiKey = (config.apiKey || '').trim();
  if (!apiKey) {
    throw new Error('未配置 API Key');
  }

  if (config.provider === 'gemini') {
    const model = config.model?.trim() || 'gemini-2.5-flash';
    const baseUrl = (config.baseUrl?.trim() || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPayload }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      })
    });
    if (!res.ok) {
      throw new Error(`Gemini API 错误 (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return { text, modelUsed: model };
  }

  if (config.provider === 'anthropic') {
    const model = config.model?.trim() || 'claude-3-5-sonnet-latest';
    const baseUrl = (config.baseUrl?.trim() || 'https://api.anthropic.com/v1').replace(/\/$/, '');
    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        temperature: 0.2,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPayload }]
      })
    });
    if (!res.ok) {
      throw new Error(`Anthropic API 错误 (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    const text = data.content?.[0]?.text || '';
    return { text, modelUsed: model };
  }

  // Default: OpenAI-compatible (OpenAI, DeepSeek, OpenRouter, Ollama, Qwen, etc.)
  const model = config.model?.trim() || 'gpt-4o-mini';
  const baseUrl = (config.baseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPayload }
      ]
    })
  });
  if (!res.ok) {
    throw new Error(`OpenAI-compatible API 错误 (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content || '';
  return { text, modelUsed: model };
}

/**
 * Validates and grounds raw LLM chapters against real Git DiffHunks + RadarFindings.
 * Any hallucinated hunkId is dropped; deterministic radar highlights are always preserved.
 */
export function groundLLMChapters(
  raw: unknown,
  files: FileDiff[],
  findings: RadarFinding[]
): StoryChapter[] {
  const hunkMap = buildHunkMap(files);
  const parsed = raw as { chapters?: RawLLMChapter[] };
  if (!parsed || !Array.isArray(parsed.chapters) || parsed.chapters.length === 0) {
    throw new Error('LLM 返回的 chapters 为空');
  }

  const findingsByHunk = new Map<string, RadarFinding[]>();
  for (const f of findings) {
    const arr = findingsByHunk.get(f.hunkId) || [];
    arr.push(f);
    findingsByHunk.set(f.hunkId, arr);
  }

  const usedHunks = new Set<string>();
  const chapters: StoryChapter[] = [];

  for (let i = 0; i < parsed.chapters.length; i++) {
    const c = parsed.chapters[i];
    const refs = Array.isArray(c.hunkRefs) ? c.hunkRefs : [];
    const slices: StoryHunkSlice[] = [];
    const matchedRadar: RadarFinding[] = [];
    const fileSet = new Set<string>();

    for (const ref of refs) {
      if (!ref?.hunkId) continue;
      const realHunk = hunkMap.get(ref.hunkId);
      if (!realHunk) continue; // Drop hallucinated hunkId!
      usedHunks.add(realHunk.id);
      fileSet.add(realHunk.filePath);

      const radarForHunk = findingsByHunk.get(realHunk.id) || [];
      matchedRadar.push(...radarForHunk);
      const validHighlights = [
        ...(Array.isArray(ref.highlightNewLines) ? ref.highlightNewLines.filter(n => typeof n === 'number') : []),
        ...radarForHunk.flatMap(r => r.highlightNewLines)
      ];
      slices.push(makeSlice(realHunk, validHighlights));
    }

    if (slices.length === 0) continue;

    // Enforce floor risk if deterministic high-severity radar fired inside this chapter
    let risk: RiskLevel =
      c.risk === 'high' || c.risk === 'medium' || c.risk === 'low' || c.risk === 'ok' ? c.risk : 'low';
    if (matchedRadar.some(r => r.severity === 'high')) risk = 'high';
    else if (matchedRadar.some(r => r.severity === 'medium') && risk === 'ok') risk = 'medium';

    chapters.push({
      id: `llm_chap_${i + 1}`,
      shortName: (c.shortName || `章节 ${i + 1}`).slice(0, 18),
      title: c.title || `改动章节 ${i + 1}`,
      risk,
      riskLabel: c.riskLabel || riskLabelFor(risk, matchedRadar),
      radarTags: Array.from(new Set(matchedRadar.map(r => r.tag))),
      files: Array.from(fileSet),
      aiClaim: c.aiClaim || '未提供 AI 自述摘要。',
      staticTruth: c.staticTruth || matchedRadar.map(r => r.detail).join(' ') || '请核对下方真实代码切片。',
      expectedIntent: c.expectedIntent || '符合需求描述与项目规范。',
      actualBehavior: c.actualBehavior || c.title || '存在需要确认的行为改动。',
      blastRadius: Array.isArray(c.blastRadius) && c.blastRadius.length > 0 ? c.blastRadius : ['见关联文件列表'],
      slices
    });
  }

  // Ensure no real hunk was silently omitted by the LLM
  const omitted = Array.from(hunkMap.values()).filter(h => !usedHunks.has(h.id));
  if (omitted.length > 0) {
    const omittedFiles = Array.from(new Set(omitted.map(h => h.filePath)));
    const omittedRadar = omitted.flatMap(h => findingsByHunk.get(h.id) || []);
    chapters.push({
      id: `llm_chap_omitted`,
      shortName: `未归类补充 (${omitted.length})`,
      title: `LLM 编排时遗漏的 ${omitted.length} 处真实 Diff（已由确定性引擎兜底补齐）`,
      risk: omittedRadar.some(r => r.severity === 'high') ? 'high' : 'low',
      riskLabel: '兜底补齐 · 防遗漏',
      radarTags: Array.from(new Set(omittedRadar.map(r => r.tag))),
      files: omittedFiles,
      aiClaim: 'LLM 在总结章节时未覆盖这部分改动。',
      staticTruth: '确定性校验发现上述真实 diff 未被 LLM 归类，系统自动补充展示以防止遗漏隐蔽改动。',
      expectedIntent: '确认这些未被归类的改动是否符合预期。',
      actualBehavior: `涉及 ${omittedFiles.join(', ')}`,
      blastRadius: ['请检查是否存在顺手改动'],
      slices: omitted.map(h => makeSlice(h, (findingsByHunk.get(h.id) || []).flatMap(r => r.highlightNewLines)))
    });
  }

  if (chapters.length === 0) {
    throw new Error('LLM 返回的所有 hunkId 均无效');
  }

  chapters.sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk]);
  return chapters;
}

export async function composeStories(params: {
  files: FileDiff[];
  findings: RadarFinding[];
  blastMap: Map<string, BlastRadiusInfo>;
  intent: string;
  aiSummary: string;
  llm?: LLMConfig;
}): Promise<{
  chapters: StoryChapter[];
  engine: 'static-heuristic' | 'static-plus-llm';
  llmModel?: string;
  llmFallbackReason?: string;
}> {
  if (params.files.length === 0) {
    return { chapters: [], engine: 'static-heuristic' };
  }

  if (params.llm && params.llm.provider !== 'none' && params.llm.apiKey?.trim()) {
    try {
      const systemPrompt = buildLLMSystemPrompt();
      const userPayload = buildLLMUserPayload(params);
      const { text, modelUsed } = await callLLMProvider(params.llm, systemPrompt, userPayload);
      const json = extractJsonObject(text);
      const chapters = groundLLMChapters(json, params.files, params.findings);
      return {
        chapters,
        engine: 'static-plus-llm',
        llmModel: `${params.llm.provider}/${modelUsed}`
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        chapters: composeOfflineStories(params),
        engine: 'static-heuristic',
        llmFallbackReason: `LLM 调用失败，已自动降级为确定性静态引擎：${reason}`
      };
    }
  }

  return {
    chapters: composeOfflineStories(params),
    engine: 'static-heuristic'
  };
}
