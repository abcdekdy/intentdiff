import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeReview } from './analyzer.js';
import { getGitRepoInfo, isGitRepo } from './git.js';
import type { AnalyzeRequest, LLMConfig, ReviewPayload } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Works from both dist/src/server.js and src/server.ts
const WEB_DIR = path.resolve(__dirname, __dirname.endsWith(path.join('dist', 'src')) ? '../../web' : '../web');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error('请求体过大');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf-8').trim();
  return (text ? JSON.parse(text) : {}) as T;
}

export interface StartServerOptions {
  initialRequest: AnalyzeRequest;
  port: number;
}

export interface RunningServer {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function startReviewServer(options: StartServerOptions): Promise<RunningServer> {
  let currentRequest: AnalyzeRequest = { ...options.initialRequest };
  let currentPayload: ReviewPayload = await analyzeReview(currentRequest);

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      if (pathname === '/api/health' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, mode: currentPayload.meta.mode });
        return;
      }

      if (pathname === '/api/review' && req.method === 'GET') {
        sendJson(res, 200, {
          review: currentPayload,
          config: {
            mode: currentRequest.mode,
            repoPath: currentRequest.repoPath,
            range: currentRequest.range || 'working',
            llmProvider: currentRequest.llm?.provider || 'none',
            llmBaseUrl: currentRequest.llm?.baseUrl || '',
            llmModel: currentRequest.llm?.model || '',
            hasApiKey: Boolean(currentRequest.llm?.apiKey?.trim())
          }
        });
        return;
      }

      if (pathname === '/api/refs' && req.method === 'GET') {
        const repoPath = urlObj.searchParams.get('repoPath') || currentRequest.repoPath;
        const valid = await isGitRepo(repoPath);
        if (!valid) {
          sendJson(res, 200, { isGitRepo: false, refs: [] });
          return;
        }
        const info = await getGitRepoInfo(repoPath);
        sendJson(res, 200, {
          isGitRepo: true,
          repoName: info.repoName,
          branch: info.branch,
          refs: info.refs
        });
        return;
      }

      if (pathname === '/api/reanalyze' && req.method === 'POST') {
        const body = await readJsonBody<{
          mode?: 'git' | 'demo';
          repoPath?: string;
          range?: string;
          intent?: string;
          aiSummary?: string;
          llm?: LLMConfig;
        }>(req);

        const nextLLM: LLMConfig = {
          provider: body.llm?.provider ?? currentRequest.llm?.provider ?? 'none',
          baseUrl: body.llm?.baseUrl ?? currentRequest.llm?.baseUrl,
          model: body.llm?.model ?? currentRequest.llm?.model,
          apiKey:
            body.llm?.apiKey !== undefined && body.llm.apiKey.trim() !== ''
              ? body.llm.apiKey.trim()
              : currentRequest.llm?.apiKey
        };

        const nextRequest: AnalyzeRequest = {
          mode: body.mode || currentRequest.mode,
          repoPath: body.repoPath?.trim() || currentRequest.repoPath,
          range: body.range ?? currentRequest.range,
          intent: body.intent !== undefined ? body.intent : currentRequest.intent,
          aiSummary: body.aiSummary !== undefined ? body.aiSummary : currentRequest.aiSummary,
          llm: nextLLM
        };

        const nextPayload = await analyzeReview(nextRequest);
        currentRequest = nextRequest;
        currentPayload = nextPayload;
        sendJson(res, 200, {
          review: currentPayload,
          config: {
            mode: currentRequest.mode,
            repoPath: currentRequest.repoPath,
            range: currentRequest.range || 'working',
            llmProvider: currentRequest.llm?.provider || 'none',
            llmBaseUrl: currentRequest.llm?.baseUrl || '',
            llmModel: currentRequest.llm?.model || '',
            hasApiKey: Boolean(currentRequest.llm?.apiKey?.trim())
          }
        });
        return;
      }

      // Static files from web/
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, safeRel);
      if (!fullPath.startsWith(WEB_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const content = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(content);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      sendJson(res, 500, { error: message });
    }
  });

  // Try requested port, or increment up to +20 if busy
  let boundPort = options.port;
  await new Promise<void>((resolve, reject) => {
    const tryListen = (port: number, attemptsLeft: number) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
          tryListen(port + 1, attemptsLeft - 1);
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : port;
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    tryListen(options.port, 20);
  });

  const url = `http://127.0.0.1:${boundPort}`;
  return {
    server,
    port: boundPort,
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      })
  };
}
