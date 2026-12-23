import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { DiffHunk, DiffLine, FileDiff, GitRefOption } from './types.js';

const execFileAsync = promisify(execFile);

const TEST_FILE_PATTERN =
  /(^|\/)(__tests__|tests?|spec)\/|(\.(test|spec)\.[a-z0-9]+$|_test\.(go|py|rs|ts|js)$|test_[^/]+\.py$)/i;

export function isTestFilePath(filePath: string): boolean {
  return TEST_FILE_PATTERN.test(filePath.replace(/\\/g, '/'));
}

/**
 * Parses a standard Git unified diff into structured FileDiff[] with stable hunk IDs.
 * Every hunkId is verifiable against the exact line numbers from git diff.
 */
export function parseUnifiedDiff(rawDiff: string): FileDiff[] {
  const files: FileDiff[] = [];
  if (!rawDiff || !rawDiff.trim()) return files;

  const lines = rawDiff.replace(/\r\n/g, '\n').split('\n');
  let currentFile: FileDiff | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLineNum = 0;
  let newLineNum = 0;
  let hunkCounter = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const oldPath = match ? match[1] : 'unknown';
      const newPath = match ? match[2] : 'unknown';
      currentFile = {
        oldPath,
        newPath,
        filePath: newPath,
        status: 'modified',
        additions: 0,
        deletions: 0,
        isTestFile: isTestFilePath(newPath),
        hunks: []
      };
      files.push(currentFile);
      currentHunk = null;
      continue;
    }

    if (!currentFile) continue;

    if (line.startsWith('new file mode ')) {
      currentFile.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode ')) {
      currentFile.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from ')) {
      currentFile.status = 'renamed';
      currentFile.oldPath = line.slice('rename from '.length).trim();
      continue;
    }
    if (line.startsWith('rename to ')) {
      currentFile.newPath = line.slice('rename to '.length).trim();
      currentFile.filePath = currentFile.newPath;
      currentFile.isTestFile = isTestFilePath(currentFile.filePath);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ')) {
      continue;
    }

    if (line.startsWith('@@ ')) {
      const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
      if (!hunkMatch) continue;
      hunkCounter += 1;
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      oldLineNum = oldStart;
      newLineNum = newStart;

      currentHunk = {
        id: `hunk_${hunkCounter}`,
        filePath: currentFile.filePath,
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        additions: 0,
        deletions: 0,
        lines: []
      };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('\\ No newline at end of file')) {
      continue;
    }

    if (line.startsWith('+')) {
      const entry: DiffLine = {
        type: 'add',
        oldLine: null,
        newLine: newLineNum++,
        content: line.slice(1)
      };
      currentHunk.lines.push(entry);
      currentHunk.additions += 1;
      currentFile.additions += 1;
    } else if (line.startsWith('-')) {
      const entry: DiffLine = {
        type: 'del',
        oldLine: oldLineNum++,
        newLine: null,
        content: line.slice(1)
      };
      currentHunk.lines.push(entry);
      currentHunk.deletions += 1;
      currentFile.deletions += 1;
    } else if (line.startsWith(' ') || line === '') {
      // Ignore trailing empty split element after final newline
      if (line === '' && i === lines.length - 1) continue;
      const entry: DiffLine = {
        type: 'ctx',
        oldLine: oldLineNum++,
        newLine: newLineNum++,
        content: line.startsWith(' ') ? line.slice(1) : ''
      };
      currentHunk.lines.push(entry);
    }
  }

  return files;
}

async function runGit(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoPath,
    maxBuffer: 25 * 1024 * 1024,
    windowsHide: true
  });
  return stdout;
}

export async function isGitRepo(repoPath: string): Promise<boolean> {
  try {
    const out = await runGit(repoPath, ['rev-parse', '--is-inside-work-tree']);
    return out.trim() === 'true';
  } catch {
    return false;
  }
}

export async function getGitRepoInfo(repoPath: string): Promise<{
  repoName: string;
  branch: string;
  lastCommitSubject: string;
  refs: GitRefOption[];
}> {
  let root = repoPath;
  try {
    root = (await runGit(repoPath, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    // fallback to provided path
  }
  const repoName = path.basename(root) || 'repository';

  let branch = 'HEAD';
  try {
    branch = (await runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
  } catch {
    branch = 'unborn';
  }

  let lastCommitSubject = '';
  const refs: GitRefOption[] = [
    { value: 'working', label: '未提交改动 (Working Tree + Staged)' },
    { value: 'staged', label: '暂存区改动 (git diff --cached)' }
  ];

  try {
    const logOut = await runGit(repoPath, ['log', '-n', '6', '--pretty=format:%h%x09%s']);
    const commits = logOut
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean);
    if (commits.length > 0) {
      const [, firstSubject] = commits[0].split('\t');
      lastCommitSubject = firstSubject || '';
      refs.push({
        value: 'HEAD~1..HEAD',
        label: `最近一次提交 (${commits[0].replace('\t', ' · ')})`
      });
    }
    if (commits.length >= 2) {
      for (let i = 1; i < Math.min(commits.length, 5); i++) {
        const [hash, subject] = commits[i].split('\t');
        refs.push({
          value: `${hash}..HEAD`,
          label: `自 ${hash} 以来 (${subject || ''})`
        });
      }
    }
  } catch {
    // repo may have no commits yet
  }

  return { repoName, branch, lastCommitSubject, refs };
}

export async function readGitDiff(
  repoPath: string,
  range = 'working'
): Promise<{ rawDiff: string; rangeLabel: string }> {
  if (range === 'staged') {
    const rawDiff = await runGit(repoPath, ['diff', '--cached', '--no-color', '-U3']);
    return { rawDiff, rangeLabel: 'Staged (--cached)' };
  }

  if (range === 'working' || !range) {
    // Try diffing against HEAD so both staged and unstaged changes are captured together.
    try {
      const rawDiff = await runGit(repoPath, ['diff', 'HEAD', '--no-color', '-U3']);
      if (rawDiff.trim()) {
        return { rawDiff, rangeLabel: 'Working Tree vs HEAD' };
      }
      // Fallback: if working tree is clean, check last commit automatically if it exists
      const fallback = await runGit(repoPath, ['diff', 'HEAD~1..HEAD', '--no-color', '-U3']);
      if (fallback.trim()) {
        return { rawDiff: fallback, rangeLabel: '工作区干净 · 自动展示最近提交 (HEAD~1..HEAD)' };
      }
      return { rawDiff: '', rangeLabel: 'Working Tree vs HEAD' };
    } catch {
      const rawDiff = await runGit(repoPath, ['diff', '--no-color', '-U3']);
      return { rawDiff, rangeLabel: 'Working Tree' };
    }
  }

  const rawDiff = await runGit(repoPath, ['diff', range, '--no-color', '-U3']);
  return { rawDiff, rangeLabel: range };
}

export async function countFileReferences(
  repoPath: string,
  filePath: string
): Promise<{ count: number; sampleFiles: string[] }> {
  const normalized = filePath.replace(/\\/g, '/');
  const baseName = path.posix.basename(normalized).replace(/\.[^.]+$/, '');
  if (!baseName || baseName === 'index' || baseName.length < 3) {
    return { count: 0, sampleFiles: [] };
  }

  try {
    const out = await runGit(repoPath, ['grep', '-l', '-F', baseName]);
    const matches = out
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
      .filter(f => f !== normalized);
    return {
      count: matches.length,
      sampleFiles: matches.slice(0, 5)
    };
  } catch {
    return { count: 0, sampleFiles: [] };
  }
}
