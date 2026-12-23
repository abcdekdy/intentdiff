// IntentDiff V0.1 Frontend — Variant C (Guided Story Review Feed)

const state = {
  review: null,
  config: null,
  chapterIndex: 0,
  decisions: {}, // chapterId -> { status: 'pending' | 'approve' | 'reject', note: string }
  expandedHunks: {}, // hunkId -> boolean
  drawerMode: 'git'
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制返工 Prompt 到剪贴板');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('已复制返工 Prompt 到剪贴板');
  }
}

function ensureDecisions(chapters) {
  const next = {};
  for (const ch of chapters) {
    next[ch.id] = state.decisions[ch.id] || { status: 'pending', note: '' };
  }
  state.decisions = next;
}

function getDecisionBadge(chapterId) {
  const st = state.decisions[chapterId]?.status || 'pending';
  if (st === 'approve') return '<span class="pill pill-ok">✓ 通过</span>';
  if (st === 'reject') return '<span class="pill pill-high">✕ 打回</span>';
  return '<span class="pill pill-neutral">待审</span>';
}

function getRiskPill(chapter) {
  return `<span class="pill pill-${escapeHtml(chapter.risk)}">${escapeHtml(chapter.riskLabel)}</span>`;
}

function buildReworkPrompt() {
  if (!state.review || state.review.chapters.length === 0) {
    return '// 当前没有可审查的代码改动。';
  }
  const chapters = state.review.chapters;
  const rejected = chapters.filter(c => state.decisions[c.id]?.status === 'reject');
  const notedOnly = chapters.filter(
    c => state.decisions[c.id]?.status !== 'reject' && (state.decisions[c.id]?.note || '').trim()
  );

  if (rejected.length === 0 && notedOnly.length === 0) {
    return '// 还没有标记「偏差打回」的章节。\n// 逐章按 R 打回（或 A 通过）并填一句修改意见，这里会实时合成发给 AI 的结构化返工指令。';
  }

  const meta = state.review.meta;
  const lines = [
    `请针对仓库 \`${meta.repoName}\`（${meta.rangeLabel}）的代码改动进行以下修正，保持其余已认可部分不变：`,
    ''
  ];

  rejected.forEach((ch, idx) => {
    const dec = state.decisions[ch.id];
    const fileLoc = ch.slices.map(s => `${s.filePath} (${s.lineRange})`).join(', ');
    lines.push(`${idx + 1}. [${fileLoc}] ${ch.shortName}`);
    lines.push(`   - 问题：${ch.actualBehavior}`);
    lines.push(`   - 修正要求：${(dec?.note || '').trim() || ch.expectedIntent}`);
  });

  if (notedOnly.length > 0) {
    lines.push('');
    lines.push('补充说明：');
    notedOnly.forEach(ch => {
      lines.push(`- [${ch.files.join(', ')}] ${state.decisions[ch.id].note.trim()}`);
    });
  }

  lines.push('');
  lines.push('修正完成后请重新运行测试，切勿修改原有单测断言来迁就错误实现。');
  return lines.join('\n');
}

function renderSlice(slice) {
  const hlSet = new Set(slice.highlightNewLines || []);
  const isLong = slice.lines.length > 26;
  const expanded = Boolean(state.expandedHunks[slice.hunkId]);
  const visibleLines = isLong && !expanded ? slice.lines.slice(0, 22) : slice.lines;

  const linesHtml = visibleLines
    .map(line => {
      const isHighlight = line.type === 'add' && line.newLine !== null && hlSet.has(line.newLine);
      const cls = isHighlight ? 'highlight' : line.type;
      const sign = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
      const ln = line.newLine ?? line.oldLine ?? '';
      const marker = isHighlight ? '  // ⚠️ 静态雷达高亮' : '';
      return `
        <div class="diff-line ${cls}">
          <span class="diff-ln">${escapeHtml(ln)}</span>
          <span class="diff-sign">${sign}</span>
          <span>${escapeHtml(line.content)}${escapeHtml(marker)}</span>
        </div>
      `;
    })
    .join('');

  const expandBtn = isLong
    ? `<button class="btn btn-secondary" data-toggle-hunk="${escapeHtml(slice.hunkId)}" style="padding:2px 8px; font-size:11.5px;">
        ${expanded ? '收起切片' : `展开完整 Hunk（共 ${slice.lines.length} 行）`}
      </button>`
    : '';

  return `
    <div class="diff-box">
      <div class="diff-header">
        <span>${escapeHtml(slice.filePath)}</span>
        <div style="display:flex; align-items:center; gap:8px;">
          <span>${escapeHtml(slice.lineRange)} · ${escapeHtml(slice.hunkId)}</span>
          ${expandBtn}
        </div>
      </div>
      <div class="diff-lines">${linesHtml}</div>
    </div>
  `;
}

function updateTopBar() {
  const { review } = state;
  if (!review) return;
  const m = review.meta;

  document.getElementById('repo-meta').innerHTML = `
    <span class="repo-name">${escapeHtml(m.repoName)}</span>
    <span class="branch-tag">${escapeHtml(m.branch)}</span>
    <span class="range-tag">${escapeHtml(m.rangeLabel)}</span>
    <span class="diff-stats">
      <span class="stat-add">+${m.totalAdditions}</span>
      <span class="stat-del">-${m.totalDeletions}</span>
      <span style="color:var(--text-muted);">· ${m.totalFiles} 文件</span>
    </span>
  `;

  const engineEl = document.getElementById('engine-badge');
  engineEl.textContent =
    m.engine === 'static-plus-llm'
      ? `静态雷达 + LLM (${m.llmModel || 'BYOK'})`
      : '确定性静态引擎 (离线)';

  const vals = Object.values(state.decisions);
  const rejected = vals.filter(d => d.status === 'reject').length;
  const approved = vals.filter(d => d.status === 'approve').length;
  const pending = vals.length - rejected - approved;
  document.getElementById('progress-pill').innerHTML = `
    <span class="dot dot-danger"></span><span>打回 ${rejected}</span>
    <span class="dot dot-ok" style="margin-left:3px;"></span><span>通过 ${approved}</span>
    <span class="dot dot-warn" style="margin-left:3px;"></span><span>待审 ${pending}</span>
  `;
}

function renderMain() {
  updateTopBar();
  const root = document.getElementById('main-shell');
  const review = state.review;
  if (!review) return;

  const fallbackHtml = review.meta.llmFallbackReason
    ? `<div class="notice-banner">⚠️ ${escapeHtml(review.meta.llmFallbackReason)}</div>`
    : '';

  const intentHtml = `
    <div class="intent-bar">
      <div style="min-width:0;">
        <div class="intent-bar-kicker">你的原始意图 (Source of Truth)</div>
        <div class="intent-bar-text">${
          review.intent.trim()
            ? escapeHtml(review.intent)
            : '尚未填写原始意图 — 点击右侧按钮贴入你给 AI 的 Prompt，可让意图偏差检测更精准。'
        }</div>
      </div>
      <button class="btn btn-secondary" id="edit-intent-inline" style="flex-shrink:0; font-size:12px; padding:4px 10px;">
        编辑意图
      </button>
    </div>
  `;

  if (review.chapters.length === 0) {
    root.innerHTML = `
      ${fallbackHtml}
      ${intentHtml}
      <div class="empty-card">
        <h2 style="font-size:18px; margin-bottom:8px;">当前范围没有检测到 Git Diff 改动</h2>
        <p style="color:var(--text-secondary); margin-bottom:18px;">
          你的工作区目前是干净的。你可以在右上角「⚙️ 数据源 / LLM」里选择历史提交范围（例如 <code>HEAD~1..HEAD</code>），或者一键切换到内置演示 PR #142 体验完整故事线审查。
        </p>
        <div style="display:flex; justify-content:center; gap:10px;">
          <button class="btn btn-primary" id="switch-to-demo-empty">体验内置演示 PR #142</button>
          <button class="btn btn-secondary" id="open-settings-empty">选择其他提交范围</button>
        </div>
      </div>
    `;
    bindMainEvents();
    return;
  }

  const idx = Math.max(0, Math.min(state.chapterIndex, review.chapters.length - 1));
  state.chapterIndex = idx;
  const chapter = review.chapters[idx];
  const dec = state.decisions[chapter.id] || { status: 'pending', note: '' };
  const doneCount = Object.values(state.decisions).filter(d => d.status !== 'pending').length;

  const stepperHtml = review.chapters
    .map(
      (ch, i) => `
      <button class="step-btn ${i === idx ? 'active' : ''}" data-chapter-idx="${i}">
        <div class="step-top">
          <span>第 ${i + 1} 章</span>
          ${getDecisionBadge(ch.id)}
        </div>
        <div class="step-title">${escapeHtml(ch.shortName)}</div>
      </button>
    `
    )
    .join('');

  root.innerHTML = `
    ${fallbackHtml}
    ${intentHtml}

    <div class="hero-row">
      <div>
        <div class="hero-kicker">故事线引导速审 · 共 ${review.chapters.length} 章（按风险降序排列）</div>
        <h1 class="hero-title">已完成 ${doneCount} / ${review.chapters.length} 章拍板</h1>
      </div>
      <div class="shortcut-hints">
        <span><span class="kbd">K</span>/<span class="kbd">J</span> 切章</span>
        <span><span class="kbd">A</span> 通过</span>
        <span><span class="kbd">R</span> 打回</span>
        <span><span class="kbd">C</span> 复制返工指令</span>
      </div>
    </div>

    <div class="stepper">${stepperHtml}</div>

    <article class="story-card">
      <div class="card-hero">
        <div class="card-tags">
          <div class="card-tag-left">
            <span class="pill pill-neutral">第 ${idx + 1} / ${review.chapters.length} 章</span>
            ${getRiskPill(chapter)}
            ${chapter.radarTags.map(t => `<span class="pill pill-purple">⚡ ${escapeHtml(t)}</span>`).join('')}
          </div>
          <span class="card-files">${escapeHtml(chapter.files.join(' · '))}</span>
        </div>
        <h2 class="card-title">${escapeHtml(chapter.title)}</h2>
        <div class="blast-strip">
          <strong>爆炸半径：</strong>
          <span>${escapeHtml(chapter.blastRadius.join('；'))}</span>
        </div>
      </div>

      <div class="contrast-grid">
        <div class="contrast-col">
          <div class="contrast-kicker">AI 声称 / 提交摘要</div>
          <div class="contrast-body muted">${escapeHtml(chapter.aiClaim)}</div>
        </div>
        <div class="contrast-col">
          <div class="contrast-kicker ${chapter.risk === 'ok' ? 'truth-ok' : 'truth-risk'}">确定性静态分析 + 意图实测</div>
          <div class="contrast-body">${escapeHtml(chapter.staticTruth)}</div>
        </div>
      </div>

      <div class="card-body">
        ${chapter.slices.map(renderSlice).join('')}
        <textarea
          class="note-box"
          id="chapter-note-input"
          data-chapter-id="${escapeHtml(chapter.id)}"
          placeholder="如果这一章偏离了你的原本想法，写一句你想怎么改（实时汇总到下方返工 Prompt）..."
        >${escapeHtml(dec.note)}</textarea>
      </div>

      <div class="card-footer">
        <div style="display:flex; gap:8px;">
          <button class="btn btn-secondary" data-chapter-idx="${Math.max(0, idx - 1)}" ${idx === 0 ? 'disabled' : ''}>← 上一章 (K)</button>
          <button class="btn btn-secondary" data-chapter-idx="${Math.min(review.chapters.length - 1, idx + 1)}" ${idx === review.chapters.length - 1 ? 'disabled' : ''}>下一章 (J) →</button>
        </div>
        <div style="display:flex; gap:8px;">
          <button class="btn btn-ok ${dec.status === 'approve' ? 'active' : ''}" data-decide="approve">✓ 认可本章 (A)</button>
          <button class="btn btn-danger ${dec.status === 'reject' ? 'active' : ''}" data-decide="reject">✕ 偏差打回 (R)</button>
        </div>
      </div>
    </article>

    <section class="prompt-panel">
      <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px;">
        <strong>实时汇总：给 AI 的结构化返工指令</strong>
        <button class="btn btn-primary" id="inline-copy-prompt" style="padding:5px 11px; font-size:12.5px;">一键复制 Prompt (C)</button>
      </div>
      <div class="prompt-output" id="inline-prompt-text">${escapeHtml(buildReworkPrompt())}</div>
    </section>
  `;

  bindMainEvents();
}

function decideCurrent(status) {
  const ch = state.review?.chapters[state.chapterIndex];
  if (!ch) return;
  const prev = state.decisions[ch.id] || { status: 'pending', note: '' };
  prev.status = prev.status === status ? 'pending' : status;
  state.decisions[ch.id] = prev;

  // Auto-advance when deciding if not at the last chapter
  if (prev.status !== 'pending' && state.chapterIndex < state.review.chapters.length - 1) {
    state.chapterIndex += 1;
  }
  renderMain();
}

function bindMainEvents() {
  document.querySelectorAll('[data-chapter-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = Number(btn.getAttribute('data-chapter-idx'));
      if (!Number.isNaN(next)) {
        state.chapterIndex = next;
        renderMain();
      }
    });
  });

  document.querySelectorAll('[data-decide]').forEach(btn => {
    btn.addEventListener('click', () => {
      decideCurrent(btn.getAttribute('data-decide'));
    });
  });

  document.querySelectorAll('[data-toggle-hunk]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-toggle-hunk');
      state.expandedHunks[id] = !state.expandedHunks[id];
      renderMain();
    });
  });

  const noteInput = document.getElementById('chapter-note-input');
  if (noteInput) {
    noteInput.addEventListener('input', e => {
      const cid = noteInput.getAttribute('data-chapter-id');
      if (!state.decisions[cid]) state.decisions[cid] = { status: 'pending', note: '' };
      state.decisions[cid].note = e.target.value;
      const promptEl = document.getElementById('inline-prompt-text');
      if (promptEl) promptEl.textContent = buildReworkPrompt();
      updateTopBar();
    });
  }

  const inlineCopy = document.getElementById('inline-copy-prompt');
  if (inlineCopy) inlineCopy.addEventListener('click', () => copyText(buildReworkPrompt()));

  const editIntentInline = document.getElementById('edit-intent-inline');
  if (editIntentInline) editIntentInline.addEventListener('click', openSettingsDrawer);

  const openSettingsEmpty = document.getElementById('open-settings-empty');
  if (openSettingsEmpty) openSettingsEmpty.addEventListener('click', openSettingsDrawer);

  const switchDemoEmpty = document.getElementById('switch-to-demo-empty');
  if (switchDemoEmpty) {
    switchDemoEmpty.addEventListener('click', () => {
      runReanalyze({ mode: 'demo' });
    });
  }
}

/* ---------- Settings Drawer Logic ---------- */
const drawer = document.getElementById('settings-drawer');
const providerSelect = document.getElementById('select-provider');
const llmFields = document.getElementById('llm-fields');
const gitFields = document.getElementById('git-fields');

function syncDrawerVisibility() {
  gitFields.style.display = state.drawerMode === 'git' ? 'block' : 'none';
  document.querySelectorAll('#mode-seg .seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-mode') === state.drawerMode);
  });
  llmFields.style.display = providerSelect.value === 'none' ? 'none' : 'block';
}

async function loadGitRefs(repoPath, selectedRange) {
  try {
    const res = await fetch(`/api/refs?repoPath=${encodeURIComponent(repoPath)}`);
    const data = await res.json();
    const select = document.getElementById('select-range');
    if (data.isGitRepo && Array.isArray(data.refs) && data.refs.length > 0) {
      select.innerHTML = data.refs
        .map(r => `<option value="${escapeHtml(r.value)}">${escapeHtml(r.label)}</option>`)
        .join('');
      if (selectedRange && data.refs.some(r => r.value === selectedRange)) {
        select.value = selectedRange;
      }
    }
  } catch {
    // ignore
  }
}

function openSettingsDrawer() {
  if (state.config && state.review) {
    state.drawerMode = state.config.mode;
    document.getElementById('input-repo-path').value = state.config.repoPath || '';
    document.getElementById('input-intent').value = state.review.intent || '';
    document.getElementById('input-ai-summary').value = state.review.aiSummary || '';
    providerSelect.value = state.config.llmProvider || 'none';
    document.getElementById('input-base-url').value = state.config.llmBaseUrl || '';
    document.getElementById('input-model').value = state.config.llmModel || '';
    document.getElementById('input-api-key').value = '';
    syncDrawerVisibility();
    if (state.config.repoPath) {
      loadGitRefs(state.config.repoPath, state.config.range);
    }
  }
  drawer.classList.add('open');
}

function closeSettingsDrawer() {
  drawer.classList.remove('open');
}

async function runReanalyze(overrideBody) {
  const btn = document.getElementById('run-reanalyze-btn');
  btn.disabled = true;
  btn.textContent = '正在分析 Diff 与静态雷达...';
  try {
    const payload = overrideBody || {
      mode: state.drawerMode,
      repoPath: document.getElementById('input-repo-path').value.trim(),
      range: document.getElementById('select-range').value,
      intent: document.getElementById('input-intent').value,
      aiSummary: document.getElementById('input-ai-summary').value,
      llm: {
        provider: providerSelect.value,
        baseUrl: document.getElementById('input-base-url').value.trim(),
        model: document.getElementById('input-model').value.trim(),
        apiKey: document.getElementById('input-api-key').value.trim()
      }
    };

    const res = await fetch('/api/reanalyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '分析失败');
    }
    state.review = data.review;
    state.config = data.config;
    state.chapterIndex = 0;
    state.decisions = {};
    ensureDecisions(state.review.chapters);
    closeSettingsDrawer();
    renderMain();
    showToast(`分析完成：共生成 ${state.review.chapters.length} 个故事章节`);
  } catch (err) {
    showToast(`❌ ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '重新分析并生成故事线卡片';
  }
}

/* ---------- Wire Global Events ---------- */
document.getElementById('open-settings-btn').addEventListener('click', openSettingsDrawer);
document.getElementById('close-settings-btn').addEventListener('click', closeSettingsDrawer);
drawer.addEventListener('click', e => {
  if (e.target === drawer) closeSettingsDrawer();
});

document.querySelectorAll('#mode-seg .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.drawerMode = btn.getAttribute('data-mode');
    syncDrawerVisibility();
  });
});

providerSelect.addEventListener('change', syncDrawerVisibility);
document.getElementById('run-reanalyze-btn').addEventListener('click', () => runReanalyze());

// Prompt Modal
const modal = document.getElementById('prompt-modal');
document.getElementById('open-prompt-btn').addEventListener('click', () => {
  document.getElementById('modal-prompt-text').textContent = buildReworkPrompt();
  modal.classList.add('open');
});
document.getElementById('close-prompt-btn').addEventListener('click', () => modal.classList.remove('open'));
modal.addEventListener('click', e => {
  if (e.target === modal) modal.classList.remove('open');
});
document.getElementById('copy-modal-prompt-btn').addEventListener('click', () => copyText(buildReworkPrompt()));

// Keyboard shortcuts (ignore when typing in input/textarea/select)
document.addEventListener('keydown', e => {
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.activeElement?.isContentEditable) {
    return;
  }
  if (drawer.classList.contains('open') || modal.classList.contains('open')) {
    if (e.key === 'Escape') {
      closeSettingsDrawer();
      modal.classList.remove('open');
    }
    return;
  }
  const chapters = state.review?.chapters || [];
  if (chapters.length === 0) return;

  if (e.key === 'j' || e.key === 'J' || e.key === 'ArrowRight') {
    e.preventDefault();
    state.chapterIndex = Math.min(chapters.length - 1, state.chapterIndex + 1);
    renderMain();
  } else if (e.key === 'k' || e.key === 'K' || e.key === 'ArrowLeft') {
    e.preventDefault();
    state.chapterIndex = Math.max(0, state.chapterIndex - 1);
    renderMain();
  } else if (e.key === 'a' || e.key === 'A') {
    e.preventDefault();
    decideCurrent('approve');
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    decideCurrent('reject');
  } else if (e.key === 'c' || e.key === 'C') {
    e.preventDefault();
    copyText(buildReworkPrompt());
  }
});

// Initial Bootstrap
async function bootstrap() {
  const res = await fetch('/api/review');
  const data = await res.json();
  state.review = data.review;
  state.config = data.config;
  ensureDecisions(state.review.chapters);
  renderMain();
}

bootstrap().catch(err => {
  document.getElementById('main-shell').innerHTML = `
    <div class="empty-card">
      <h2>加载失败</h2>
      <p style="color:var(--text-secondary); margin-top:8px;">${escapeHtml(err.message)}</p>
    </div>
  `;
});
