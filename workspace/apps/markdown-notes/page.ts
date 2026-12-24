/** 单文件页面：笔记列表 + 新建表单 + 渲染后的预览。 */
export function page(title = 'Markdown Notes'): string {
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
       background:#0e1116;color:#e6edf3}
  header{padding:14px 22px;border-bottom:1px solid #21262d;display:flex;align-items:center;gap:10px}
  header h1{margin:0;font-size:16px;font-weight:600}
  header .tag{font:12px/1.4 ui-monospace,Menlo,monospace;color:#58a6ff;background:#161b22;
              border:1px solid #30363d;border-radius:999px;padding:2px 10px}
  main{display:grid;grid-template-columns:260px minmax(0,1fr) minmax(0,1fr);gap:18px;
       padding:18px 22px;align-items:start}
  @media (max-width:1000px){main{grid-template-columns:1fr}}
  .card{background:#161b22;border:1px solid #21262d;border-radius:10px;padding:14px}
  h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#8b949e;margin:0 0 10px}
  #notes{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
  #notes li{display:flex;gap:8px;align-items:center;background:#0d1117;border:1px solid #21262d;
            border-radius:8px;padding:8px 10px}
  #notes li.active{border-color:#1f6feb;background:#101a2b}
  #notes button.link{flex:1;text-align:left;background:none;border:0;color:#e6edf3;cursor:pointer;
                     font:inherit;padding:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #notes button.del{background:none;border:0;color:#6e7681;cursor:pointer;font-size:13px}
  #notes button.del:hover{color:#f85149}
  input,textarea,button{font:inherit}
  input,textarea{width:100%;background:#0e1116;color:#e6edf3;border:1px solid #30363d;
                 border-radius:8px;padding:9px 11px}
  textarea{min-height:200px;resize:vertical;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}
  input:focus,textarea:focus{outline:none;border-color:#1f6feb}
  #save{margin-top:10px;width:100%;background:#1f6feb;color:#fff;border:0;border-radius:8px;
        padding:9px 14px;font-weight:600;cursor:pointer}
  #save:disabled{opacity:.5;cursor:not-allowed}
  #preview{overflow-wrap:anywhere}
  #preview h1,#preview h2,#preview h3{margin:0 0 .5em}
  #preview h1{font-size:20px;border-bottom:1px solid #21262d;padding-bottom:6px}
  #preview :first-child{margin-top:0}
  #preview pre{background:#0d1117;border:1px solid #21262d;border-radius:8px;padding:10px;overflow:auto}
  #preview code{font:13px/1.5 ui-monospace,Menlo,monospace;background:#0d1117;padding:1px 4px;border-radius:4px}
  #preview pre code{background:none;padding:0}
  #preview blockquote{margin:0 0 1em;padding:2px 12px;border-left:3px solid #30363d;color:#8b949e}
  #preview table{border-collapse:collapse}
  #preview td,#preview th{border:1px solid #30363d;padding:5px 9px}
  .muted{color:#6e7681;font-size:13px}
  .err{color:#f85149}
</style>
</head>
<body>
<header><h1>Markdown Notes</h1><span class="tag" id="tag">marked 12.0.2</span></header>
<main>
  <section class="card">
    <h2>笔记</h2>
    <ul id="notes"></ul>
    <p class="muted" id="empty">还没有笔记。</p>
  </section>
  <section class="card">
    <h2>新建 / 编辑</h2>
    <form id="form">
      <input id="title" placeholder="标题（可选）">
      <textarea id="markdown" placeholder="# Hello **world**"></textarea>
      <button id="save" type="submit">保存并渲染</button>
    </form>
    <p class="muted" id="status"></p>
  </section>
  <section class="card">
    <h2>预览</h2>
    <div id="preview" class="muted">选择或保存一条笔记后在此显示渲染结果。</div>
  </section>
</main>
<script>
const listEl = document.getElementById('notes');
const emptyEl = document.getElementById('empty');
const previewEl = document.getElementById('preview');
const formEl = document.getElementById('form');
const titleEl = document.getElementById('title');
const mdEl = document.getElementById('markdown');
const saveEl = document.getElementById('save');
const statusEl = document.getElementById('status');

let activeId = null;

function showPreview(html, ttl){
  previewEl.classList.remove('muted');
  previewEl.innerHTML = html || '<p class="muted">（空笔记）</p>';
  document.title = (ttl || 'Markdown Notes');
}

function setStatus(text, isErr){
  statusEl.textContent = text || '';
  statusEl.className = isErr ? 'err' : 'muted';
}

async function loadList(){
  const r = await fetch('/api/notes');
  if (!r.ok) { setStatus('列表加载失败 HTTP ' + r.status, true); return; }
  const data = await r.json();
  const notes = data.notes || [];
  listEl.innerHTML = '';
  emptyEl.style.display = notes.length ? 'none' : '';
  for (const n of notes) {
    const li = document.createElement('li');
    if (n.id === activeId) li.className = 'active';
    const b = document.createElement('button');
    b.className = 'link';
    b.textContent = n.title;
    b.addEventListener('click', () => openNote(n.id));
    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '删除';
    del.addEventListener('click', () => deleteNote(n.id));
    li.appendChild(b); li.appendChild(del);
    listEl.appendChild(li);
  }
}

async function openNote(id){
  const r = await fetch('/api/notes/' + encodeURIComponent(id));
  if (!r.ok) { setStatus('打开失败 HTTP ' + r.status, true); return; }
  const data = await r.json();
  activeId = id;
  titleEl.value = data.note.title;
  mdEl.value = data.note.markdown;
  showPreview(data.html, data.note.title);
  setStatus('已打开：' + data.note.title);
  loadList();
}

async function deleteNote(id){
  const r = await fetch('/api/notes/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!r.ok) { setStatus('删除失败 HTTP ' + r.status, true); return; }
  if (activeId === id) { activeId = null; previewEl.innerHTML = '<span class="muted">已删除。</span>'; }
  setStatus('已删除。');
  loadList();
}

formEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const markdown = mdEl.value;
  if (!markdown.trim()) { setStatus('请先写点内容。', true); return; }
  if (saveEl.disabled) return;
  saveEl.disabled = true;
  try {
    const r = await fetch('/api/notes', {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({ title: titleEl.value, markdown }),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()));
    const data = await r.json();
    activeId = data.note.id;
    showPreview(data.html, data.note.title);
    setStatus('已保存：' + data.note.title);
    await loadList();
  } catch (err) {
    setStatus('保存失败：' + (err && err.message ? err.message : err), true);
  } finally {
    saveEl.disabled = false;
  }
});

loadList();
</script>
</body>
</html>`;
}
