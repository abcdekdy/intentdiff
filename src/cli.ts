#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { isGitRepo } from './git.js';
import { startReviewServer } from './server.js';
import type { AnalyzeRequest, LLMConfig } from './types.js';

interface ParsedArgs {
  help: boolean;
  demo: boolean;
  noOpen: boolean;
  repoPath: string;
  range: string;
  intent: string;
  aiSummary: string;
  port: number;
  provider?: LLMConfig['provider'];
  model?: string;
  baseUrl?: string;
}

function printHelp(): void {
  console.log(`
IntentDiff (v0.1.0) — 可视化 AI 代码故事线速审工具

用法:
  intentdiff [选项]
  idiff [选项]

常用选项:
  --demo                 使用内置 PR #142 真实统一 Diff 演示（零配置立即体验）
  --repo <路径>          指定要审查的 Git 仓库目录（默认当前目录）
  --range <范围>         Diff 范围: working | staged | HEAD~1..HEAD | main...HEAD
  --intent <文本>        你的原始 Prompt / 需求意图
  --intent-file <文件>   从文件读取原始需求/设计文档
  --ai-summary <文本>    AI 在总结里声称自己做了什么（用于对比实测）
  --port <端口>          本地 Web 端口（默认 4321，占用时自动顺延）
  --no-open              启动后不自动打开浏览器

可选 BYOK LLM 增强（不配置也可 100% 离线使用静态引擎）:
  --provider <类型>      openai | gemini | anthropic | none
  --model <模型名>       例如 gpt-4o-mini / deepseek-chat / gemini-2.5-flash
  --base-url <地址>      兼容 OpenAI 协议的自定义地址（如 DeepSeek / Ollama）
  环境变量自动识别:       OPENAI_API_KEY / DEEPSEEK_API_KEY / GEMINI_API_KEY / ANTHROPIC_API_KEY

示例:
  intentdiff --demo
  intentdiff --intent "给订单退款加 Redis 分布式锁，不要改动旧单测"
  intentdiff --range HEAD~1..HEAD --intent-file ./PRD.md
`);
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    help: false,
    demo: false,
    noOpen: false,
    repoPath: process.cwd(),
    range: 'working',
    intent: '',
    aiSummary: '',
    port: 4321
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const next = () => argv[++i] || '';

    if (token === '-h' || token === '--help') args.help = true;
    else if (token === '--demo') args.demo = true;
    else if (token === '--no-open') args.noOpen = true;
    else if (token === '--staged') args.range = 'staged';
    else if (token === '--repo') args.repoPath = path.resolve(next());
    else if (token === '--range') args.range = next();
    else if (token === '--intent') args.intent = next();
    else if (token === '--intent-file') {
      const p = path.resolve(next());
      args.intent = fs.readFileSync(p, 'utf-8');
    } else if (token === '--ai-summary') args.aiSummary = next();
    else if (token === '--port') {
      const parsed = Number(next());
      if (!Number.isNaN(parsed) && parsed > 0) args.port = parsed;
    } else if (token === '--provider') {
      const p = next().toLowerCase();
      if (p === 'openai' || p === 'gemini' || p === 'anthropic' || p === 'none') {
        args.provider = p;
      }
    } else if (token === '--model') args.model = next();
    else if (token === '--base-url') args.baseUrl = next();
  }

  return args;
}

function detectLLMConfig(args: ParsedArgs): LLMConfig {
  if (args.provider === 'none') return { provider: 'none' };

  if (args.provider === 'gemini' || (!args.provider && process.env.GEMINI_API_KEY)) {
    return {
      provider: 'gemini',
      apiKey: process.env.GEMINI_API_KEY || '',
      model: args.model || process.env.INTENTDIFF_MODEL || 'gemini-2.5-flash',
      baseUrl: args.baseUrl
    };
  }

  if (args.provider === 'anthropic' || (!args.provider && process.env.ANTHROPIC_API_KEY)) {
    return {
      provider: 'anthropic',
      apiKey: process.env.ANTHROPIC_API_KEY || '',
      model: args.model || process.env.INTENTDIFF_MODEL || 'claude-3-5-sonnet-latest',
      baseUrl: args.baseUrl
    };
  }

  if (!args.provider && process.env.DEEPSEEK_API_KEY) {
    return {
      provider: 'openai',
      apiKey: process.env.DEEPSEEK_API_KEY,
      baseUrl: args.baseUrl || 'https://api.deepseek.com/v1',
      model: args.model || process.env.INTENTDIFF_MODEL || 'deepseek-chat'
    };
  }

  if (args.provider === 'openai' || process.env.OPENAI_API_KEY) {
    return {
      provider: 'openai',
      apiKey: process.env.OPENAI_API_KEY || '',
      baseUrl: args.baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      model: args.model || process.env.INTENTDIFF_MODEL || 'gpt-4o-mini'
    };
  }

  return { provider: 'none' };
}

function openBrowser(url: string): void {
  if (process.platform === 'win32') {
    execFile('cmd', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    process.exit(0);
  }

  let mode: 'git' | 'demo' = args.demo ? 'demo' : 'git';
  if (mode === 'git') {
    const valid = await isGitRepo(args.repoPath);
    if (!valid) {
      console.log(`⚠️  当前目录不是 Git 仓库 (${args.repoPath})，已自动以 --demo 演示模式启动。`);
      mode = 'demo';
    }
  }

  const llm = detectLLMConfig(args);
  const initialRequest: AnalyzeRequest = {
    mode,
    repoPath: args.repoPath,
    range: args.range,
    intent: args.intent,
    aiSummary: args.aiSummary,
    llm
  };

  const running = await startReviewServer({
    initialRequest,
    port: args.port
  });

  console.log('');
  console.log(`  IntentDiff 已启动 → ${running.url}`);
  console.log(`  模式: ${mode === 'demo' ? '内置演示 PR #142' : `本地 Git 仓库 (${args.repoPath})`}`);
  console.log(`  引擎: ${llm.provider !== 'none' && llm.apiKey ? `静态雷达 + LLM (${llm.provider}/${llm.model})` : '确定性静态引擎 (离线零配置，可在网页右上角选配 LLM)'}`);
  console.log('  按 Ctrl+C 退出服务');
  console.log('');

  if (!args.noOpen) {
    openBrowser(running.url);
  }
}

main().catch(err => {
  console.error('❌ 启动 IntentDiff 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
