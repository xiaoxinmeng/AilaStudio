/* Aila Studio - Developer / Local Server view (R03, X02/X03)
   Owns web/js/ref-developer.js and web/brand/ref-developer.css.
   Wraps public AS renderers; never edits the shared shell or other modules. */
(function () {
  'use strict';
  const AS = window.AS;
  const state = AS.state;
  const $ = AS.$;
  const $$ = AS.$$;
  const icon = AS.icon;
  const esc = AS.esc;

  const prevPaintLogs = AS.paintLogs;

  // The shared shell turns the old default id into 'overview'; Local Server is the real default.
  // Service top-level opens the operational Loaded Models page; a legacy persisted
  // docs 'overview' must not hide real ready/loading instances on restart.
  if (state.serverPage === 'developer-overview' || state.serverPage === 'overview' || state.ui.serverPage === 'overview') { state.serverPage = 'local'; state.ui.serverPage = 'local'; }

  const dev = {
    selectedModel: '',
    stopping: Object.create(null),
    logPaused: false,
    lastSig: '',
    asideEnter: false,
    logScroll: null,
    mcp: {
      content: '', path: '', loaded: false,
      revision: 0, dirty: false, banner: '', bannerKind: '', state: '', stateKind: '', busy: false, apiMissing: false
    }
  };
  let serverTogglePending = false, serverTogglePendingValue = null, serverPollEpoch = 0;
  let mcpSaveStarted = 0, mcpSaveQueue = Promise.resolve(), mcpSavesPending = 0;

  const devOverlayMq = window.matchMedia('(max-width:1180px)'); let devOverlayKey = null;
  const devFocusable = aside => aside ? [...aside.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')].filter(el => el.getClientRects().length && !el.closest('[inert]')) : [];
  function detachDevOverlay() { if (devOverlayKey) { document.removeEventListener('keydown', devOverlayKey, true); devOverlayKey = null; } }
  function wireDevOverlay(open) {
    detachDevOverlay(); if (!open || !devOverlayMq.matches) return;
    devOverlayKey = e => {
      const aside = $('#devAside'); if (!aside || !aside.isConnected) return;
      if ($('#modalRoot').firstElementChild) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggleAside(); return; }
      if (e.key !== 'Tab') return;
      const items = devFocusable(aside); if (!items.length) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !aside.contains(active))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (active === last || !aside.contains(active))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', devOverlayKey, true);
  }
  devOverlayMq.addEventListener('change', () => wireDevOverlay(!asideHidden() && !!$('#devAside')));

  function uiPref(key, fallback) {
    const k = 'dev' + key;
    return state.ui[k] === undefined ? fallback : state.ui[k];
  }
  /* Right-hand Developer sidebar: one preference shared by local server and docs. */
  function asideHidden() { return AS.shell && typeof AS.shell.isRightDockOpen === 'function' ? !AS.shell.isRightDockOpen() : !!uiPref('AsideHidden', false); }
  function decorateAside(markup, forceOpen) {
    dev.asideEnter = false;
    // In the shared right dock the outer shell owns open/closed/inert state.
    const hidden = forceOpen === true ? false : asideHidden();
    return markup.replace('<aside class="dev-aside', '<aside id="devAside"' + (hidden ? ' inert aria-hidden="true"' : '') + ' class="dev-aside' + (hidden ? ' is-collapsed' : ''));
  }
  function watchAsideEntry() {
    // Overlay focus trapping still follows open/closed state; opening and closing are immediate.
    wireDevOverlay(!asideHidden());
  }
  function syncAsideToggle(open) {
    const b = $('#devAsideToggle'); if (!b) return;
    b.setAttribute('aria-expanded', String(open)); b.title = open ? '收起右侧栏' : '展开右侧栏'; b.setAttribute('aria-label', b.title);
  }
  function noteDevAction() {}
  function toggleAside() {
    const openNow = !asideHidden(), nextOpen = !openNow, trigger = $('#devAsideToggle'), aside = $('#devAside');
    const hadFocus = !!(aside && aside.contains(document.activeElement)), triggerHadFocus = document.activeElement === trigger;
    if (AS.shell && typeof AS.shell.setRightDockOpen === 'function') AS.shell.setRightDockOpen(nextOpen);
    syncAsideToggle(nextOpen); watchAsideEntry();
    if (AS.shell && AS.shell.placeRightDockToggle) AS.shell.placeRightDockToggle();
    const next = $('#devAsideToggle');
    if (nextOpen) {
      if (devOverlayMq.matches) { const inside = $('#devAside') ? devFocusable($('#devAside'))[0] : null; if (inside) inside.focus({ preventScroll: true }); else if (next) next.focus({ preventScroll: true }); }
      else if (next) next.focus({ preventScroll: true });
    } else if ((hadFocus || triggerHadFocus) && next) { try { next.focus({ preventScroll: true }); } catch (_) {} }
  }
  function setUiPref(key, value) {
    state.ui['dev' + key] = value;
    AS.save();
  }

  function origin() {
    const base = (AS.server && AS.server.base_url) || '';
    if (base) return base.replace(/\/v1\/?$/, '');
    return 'http://127.0.0.1:' + (location.port || '8134');
  }
  function openaiBase() {
    return (AS.server && AS.server.base_url) || (origin() + '/v1');
  }
  function modelId() {
    const e = AS.engine || {};
    // API examples must name an instance the server can actually route to. The
    // top-level representative may be loading while another instance is ready.
    const live = serviceInstances().filter(row => row.ready);
    if (live.length) {
      if (state.activeModel && live.some(m => m.id === state.activeModel)) return state.activeModel;
      if (e.modelId && live.some(m => m.id === e.modelId)) return e.modelId;
      return live[0].id;
    }
    return 'local-model';
  }
  function serverState() {
    const s = AS.server || {};
    if (!s.ok) return { known: false, on: false, text: '连接中', cls: 'unknown' };
    const status = String(s.status || '').toLowerCase();
    if (s.enabled === false || status === 'stopped' || status === 'disabled' || status === 'error') return { known: true, on: false, text: 'Stopped', cls: 'off' };
    return { known: true, on: true, text: 'Running', cls: 'on' };
  }
  function enginePhase() {
    const e = AS.engine || {}, st = e.status || {};
    const raw = String(e.state || st.state || '').toLowerCase();
    if (e.ready) return 'ready';
    if (raw === 'loading' || raw === 'starting') return 'loading';
    if (raw === 'error' || e.error) return 'error';
    return 'idle';
  }
  function engineState() {
    const phase = enginePhase();
    if (phase === 'ready') return { text: 'Ready', cls: 'ok' };
    if (phase === 'loading') return { text: 'Loading', cls: 'warn' };
    if (phase === 'error') return { text: 'Error', cls: 'err' };
    return { text: 'Not running', cls: '' };
  }
  function managerLabel() {
    return (AS.engine && AS.engine.managed) ? '受管引擎' : '外部上游';
  }

  const METHOD_CLASS = { GET: 'get', POST: 'post', PUT: 'put', PATCH: 'patch', DELETE: 'delete', SSE: 'sse' };
  function methodBadge(m) {
    if (!m) return '';
    return '<span class="dev-method ' + (METHOD_CLASS[m] || 'other') + '">' + esc(m) + '</span>';
  }

  function fill(html) {
    return String(html == null ? '' : html)
      .replace(/\{origin\}/g, esc(origin()))
      .replace(/\{base\}/g, esc(openaiBase()))
      .replace(/\{model\}/g, esc(modelId()));
  }
  function fillRaw(text) {
    return String(text == null ? '' : text)
      .replace(/\{origin\}/g, origin())
      .replace(/\{base\}/g, openaiBase())
      .replace(/\{model\}/g, modelId());
  }
  function shellQuote(value) {
    return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'";
  }
  function curlCommand(url, method, body, flag) {
    let cmd = 'curl ' + (flag ? flag + ' ' : '');
    if (method && method !== 'GET') cmd += '-X ' + shellQuote(method) + ' ';
    cmd += shellQuote(url);
    if (body !== undefined && body !== null) {
      const text = typeof body === 'string' ? body : JSON.stringify(body);
      cmd += ' -H ' + shellQuote('Content-Type: application/json') + ' -d ' + shellQuote(text);
    }
    return cmd;
  }
  function chatCurl(base, opts) {
    const o = opts || {};
    return curlCommand((base == null ? '' : base) + '/chat/completions', null,
      { model: modelId(), messages: [{ role: 'user', content: o.prompt || '你好' }], stream: !!o.stream }, o.stream ? '-N' : '');
  }
  function endpointBase(tab) { return tab === 'openai' ? openaiBase() : origin() + '/api'; }
  function endpointBaseLabel(tab) { return tab === 'openai' ? 'OpenAI 基础地址' : 'Aila Studio 基础地址'; }
  function endpointCurl(tab, row) {
    const base = endpointBase(tab);
    if (/\/chat\/completions$/.test(row.p)) return chatCurl(base);
    if (row.m === 'POST' && row.p === '/api/chat/cancel') {
      return curlCommand(origin() + row.p, 'POST', { request_id: 'REQUEST_ID' });
    }
    if (row.m === 'GET') return curlCommand(origin() + row.p);
    return curlCommand(origin() + row.p, row.m);
  }

  /* ---------------- documentation model (real routes only) ---------------- */
  const DOCS = {};
  function doc(id, def) { DOCS[id] = def; }

  doc('overview', {
    label: 'Overview', title: '本地服务概览', group: 'REST API',
    lead: 'Aila Studio 在 {origin} 提供本地控制面：管理模型引擎、保存会话，并把对话请求桥接到兼容 OpenAI 风格的上游引擎。',
    sections: [
      { h: '服务边界', p: '只监听回环地址。浏览器同源请求可用；原生壳通过 <code>X-AILI-Token</code> 关联后端。所有 <code>/api</code> 与 <code>/v1</code> 请求都会校验 Host 与本地来源。' },
      { h: '两组接口', p: '<code>/api/*</code> 是 Aila Studio 自己的控制面与对话接口；<code>/v1/*</code> 是 OpenAI 兼容层。两者共享同一个上游引擎。' },
      { h: '当前实例', code: '服务地址        {origin}\nOpenAI 基础地址  {base}' }
    ],
    example: () => curlCommand(origin() + '/api/version'),
    note: '端口与地址来自当前运行实例，不是固定示例值。'
  });

  doc('quickstart', {
    label: 'Quickstart', title: '快速开始', group: 'REST API',
    lead: '确认本地服务正在运行，加载或连接模型，然后发送第一条对话请求。',
    sections: [
      { h: '1. 确认服务状态', p: '在 Local Server 顶部查看 <code>Status</code>；关闭时 <code>/v1</code> 请求会返回 503 <code>server_disabled</code>。' },
      { h: '2. 准备模型', p: '受管模式下可用 <code>POST /api/engine/start</code> 启动引擎；外接上游模式下模型由上游服务提供。' },
      { h: '3. 发送请求', code: chatCurl('{base}') },
      { h: '流式响应', p: '把 <code>stream</code> 设为 <code>true</code> 即返回 SSE，每行 <code>data:</code> 是一个 JSON chunk，最后是 <code>[DONE]</code>。' }
    ],
    example: () => chatCurl(openaiBase()),
    note: '示例中的模型名来自当前引擎；上游未就绪时会回退为 local-model。'
  });

  doc('stateful', {
    label: 'Stateful Chats', title: '有状态会话', group: 'REST API',
    lead: '后端用 SQLite 保存会话与消息；这些接口读写本地数据库，不是浏览器 localStorage 中的聊天记录。',
    sections: [
      { h: '接口', code: 'GET    /api/sessions\nPOST   /api/sessions                  {"title":"...","model":"..."}\nGET    /api/sessions/{id}\nPATCH  /api/sessions/{id}             {"title":"..."}\nDELETE /api/sessions/{id}\nGET    /api/sessions/{id}/messages\nPOST   /api/sessions/{id}/messages    {"messages":[...]}\nPOST   /api/sessions/{id}/stop' },
      { h: '写操作', p: 'POST / PATCH / DELETE 受本地来源校验保护；浏览器同源页面可直接调用。' },
      { h: '消息补全', p: '向 <code>/api/sessions/{id}/messages</code> POST 与对话补全相同的请求体，可把结果写入该会话。' }
    ],
    example: () => curlCommand(origin() + '/api/sessions', 'POST', { title: '测试会话' }),
    note: '会话内容属于本机数据；删除接口不可撤销。'
  });

  doc('streaming', {
    label: 'Streaming events', title: '流式事件', group: 'REST API',
    lead: 'POST /api/chat/completions 或 /v1/chat/completions 携带 stream:true 时返回 text/event-stream。',
    sections: [
      { h: '块格式', code: 'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"你"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{...}}\n\ndata: [DONE]' },
      { h: '取消', p: 'POST <code>/api/chat/cancel</code>，正文 <code>{"request_id":"..."}</code>；终止块会带 <code>"cancelled": true</code>。' },
      { h: '错误', p: '上游非 200 或中途断流时，SSE 会发送带 <code>error.code=upstream_stream_error</code> 的块与 <code>finish_reason:"error"</code>，不会静默当作正常完成。' }
    ],
    example: () => chatCurl(openaiBase(), { stream: true, prompt: '用三点说明什么是量化' }),
    note: '前端保留已收到的内容；取消或失败不会被伪造成完整答案。'
  });

  doc('chat-model', {
    label: 'Chat with a model', title: '对话补全', group: 'REST API', method: 'POST', path: '/api/chat/completions',
    lead: '与 /v1/chat/completions 使用相同的请求体，并可附带 session_id 把成功完成的回复写入本地会话。',
    sections: [
      { h: '必填', p: '<code>messages</code> 非空数组（最多 1000 条），每条角色须为 <code>system</code> / <code>user</code> / <code>assistant</code> / <code>tool</code> 且内容合法；仅携带 <code>session_id</code> 时最后一条必须为 <code>user</code>，不携带时无此后置限制。<code>model</code> 可选，缺省使用当前引擎模型。' },
      { h: '采样范围', p: 'temperature 0-2；top_p / min_p 0-1；top_k 0-200；max_tokens 1-131072；presence / frequency_penalty -2-2；repetition_penalty 0.1-3。' },
      { h: '响应', p: '非流式返回 OpenAI 风格的 <code>choices</code> 与 <code>usage</code>；流式见 Streaming events。' }
    ],
    example: () => chatCurl(origin() + '/api'),
    note: '未提供图片输入、工具调用、嵌入与 Web 搜索。'
  });

  doc('models-list', {
    label: 'List your models', title: '模型列表', group: 'REST API', method: 'GET', path: '/api/models',
    lead: '返回当前可用模型。上游可达时直接返回上游 /v1/models，否则回退到配置的本地模型。',
    sections: [
      { h: '同时可用', p: '<code>GET /v1/models</code> 返回同样的 OpenAI 风格列表。' },
      { h: '响应', code: '{"object":"list","data":[{"id":"...","object":"model"}]}' }
    ],
    example: () => curlCommand(origin() + '/api/models'),
    note: '列表来自真实引擎或配置，不写死模型名。'
  });

  doc('engine-start', {
    label: 'Load a model', title: '加载模型', group: 'REST API', method: 'POST', path: '/api/engine/start',
    lead: '启动由 Aila Studio 管理的本地引擎并加载配置的模型目录。',
    sections: [
      { h: '请求体', code: '{"wait": false}\n{"wait": true, "timeout": 900}' },
      { h: '模式限制', p: '仅受管模式可用。外接上游时返回 <code>409 engine_not_managed</code>；不会接管或重启外部进程。' }
    ],
    example: () => curlCommand(origin() + '/api/engine/start', 'POST', { wait: false }),
    note: () => (AS.engine.managed ? '当前后端为受管模式：可由本应用启动和停止引擎。' : '当前后端为外接上游模式：此接口会返回 409 engine_not_managed；界面不提供停止外部引擎的控件。')
  });

  doc('engine-stop', {
    label: 'Unload a model', title: '卸载模型', group: 'REST API', method: 'POST', path: '/api/engine/stop',
    lead: '停止由 Aila Studio 启动的受管模型实例。传入 model_id 时只卸载该实例，其他已加载实例保持不变。',
    sections: [
      { h: '请求体', code: '{"model_id": "MODEL_ID"}\n{}' },
      { h: '目标实例', p: '指定 <code>model_id</code> 时只停止对应实例；省略时停止默认代表实例。' },
      { h: '外部引擎', p: '不属于本应用的上游进程不会被结束。外接上游时调用返回 409。' }
    ],
    example: () => curlCommand(origin() + '/api/engine/stop', 'POST', { model_id: (loadedRows()[0] || (AS.lib.models || []).find(m => m.configured) || {}).id || 'MODEL_ID' }),
    note: () => (AS.engine.managed ? '当前后端为受管模式。' : '当前后端为外接上游模式：此处只读；请在上游自己的服务中操作。')
  });

  doc('engine-status', {
    label: 'Engine status', title: '引擎状态', group: 'REST API', method: 'GET', path: '/api/engine/status',
    lead: '返回引擎状态、是否受管、PID、就绪情况、健康检查与错误原因。',
    sections: [
      { h: '常见字段', code: 'status, state, ready, managed, reason, pid\nhost, port, models_url, health, health_code, uptime_seconds' },
      { h: '外接上游', p: '非受管时只读探测上游 <code>/health</code>，从不认领、重启或停止该进程。' }
    ],
    example: () => curlCommand(origin() + '/api/engine/status'),
    note: () => '当前：' + engineState().text + ' · ' + managerLabel() + '。'
  });

  doc('settings', {
    label: 'Settings', title: '模型默认设置', group: 'REST API', method: 'GET', path: '/api/settings',
    lead: '读取或更新默认采样与上下文设置；PUT 请求使用同一份字段。',
    sections: [
      { h: '字段', p: 'temperature、top_p、max_tokens、frequency_penalty、presence_penalty、context_length、top_k、repetition_penalty、min_p、cpu_threads。' },
      { h: '生效时机', p: 'context_length 与 cpu_threads 在下次受管引擎启动时生效；运行中不会热更新。' }
    ],
    example: () => curlCommand(origin() + '/api/settings', 'PUT', { context_length: 8192 }),
    note: '无效值返回 400，并保留原设置。'
  });

  doc('update', {
    label: 'Update source', title: '更新配置', group: 'REST API', method: 'GET', path: '/api/update/config',
    lead: '读取或保存 Git 更新源；检查与拉取只作用于源码工作副本。',
    sections: [
      { h: '接口', code: 'GET  /api/update/config\nPOST /api/update/config   {"repo_url":"...","branch":"main","source_dir":"..."}\nPOST /api/update/check\nPOST /api/update/apply    {"force":false}' },
      { h: '边界', p: '拉取为 fast-forward；脏工作区返回 400 <code>update_pull_failed</code> 并保留本地修改。不会替换或重启当前安装目录。' }
    ],
    example: () => curlCommand(origin() + '/api/update/config'),
    note: '未配置仓库时检查会如实提示待配置。'
  });

  doc('server-status', {
    label: 'Server status', title: '本地服务状态', group: 'Monitoring', method: 'GET', path: '/api/server/status',
    lead: '返回本地 API 的监听地址、启用状态与引擎是否受管。',
    sections: [
      { h: '响应字段', code: 'ok, enabled, status, host, port, base_url, chat_url, models_url, engine_managed' },
      { h: '开关 API', p: '<code>POST /api/server/toggle</code>，正文 <code>{"enabled":true|false}</code>。关闭后 <code>/v1</code> 与 <code>/api/chat/completions</code> 返回 503，控制面与界面仍可用。' }
    ],
    example: () => curlCommand(origin() + '/api/server/status'),
    note: () => '当前：' + serverState().text + ' · ' + esc((AS.server && AS.server.base_url) || origin()) + '。'
  });

  doc('logs', {
    label: 'Server logs', title: '服务日志', group: 'Monitoring', method: 'GET', path: '/api/server/logs',
    lead: '返回控制面最近日志；after=<id> 只取增量，latest 是最新序号。',
    sections: [
      { h: '响应', code: '{"ok":true,"logs":[{"id":1,"time":"20:30:59","level":"info","message":"..."}],"latest":2}' },
      { h: '增量读取', p: '保存上次的 latest，下次请求 <code>?after=N</code>；后端只保留最近 400 条。' }
    ],
    example: () => curlCommand(origin() + '/api/server/logs?after=0'),
    note: '此页的 Server Logs 面板使用同一数据源实时刷新。'
  });

  doc('system', {
    label: 'System info', title: '系统信息', group: 'Monitoring', method: 'GET', path: '/api/system',
    lead: '返回探测到的 CPU、GPU、内存与实时使用率。',
    sections: [
      { h: '字段', code: 'cpu_name, gpu_name, gpu_vendor, cores, memory_total, memory_available,\ncpu_usage, vram_total, arch, gpu_count, updated_at' },
      { h: '缓存', p: '硬件信息缓存约 10 秒；<code>cpu_usage</code> 每次实时采样。未知字段可能缺省，界面应显示未提供而不是猜测。' }
    ],
    example: () => curlCommand(origin() + '/api/system'),
    note: '不写死参考截图中的 CPU / GPU。'
  });

  doc('openai-overview', {
    label: 'Overview', title: 'OpenAI 兼容层', group: 'OpenAI Compatibility',
    lead: '基础地址为 {base}。它桥接当前上游引擎，并沿用 OpenAI Chat Completions 的请求与响应形状。',
    sections: [
      { h: '已提供', p: '文本消息；stream；temperature、top_p、top_k、max_tokens、repetition_penalty、presence_penalty、frequency_penalty、stop、enable_thinking、max_thinking_tokens、reasoning_effort。' },
      { h: '未提供', p: '多模态图片输入、工具 / 函数调用、JSON Schema 强制解码、嵌入、Responses API、Web 搜索。' },
      { h: '模型列表', p: '<code>GET /v1/models</code> 与 <code>GET /api/models</code> 等价。' }
    ],
    example: () => curlCommand(openaiBase() + '/models'),
    note: 'API 关闭时 /v1 请求返回 503 server_disabled。'
  });

  doc('openai-chat', {
    label: 'Chat Completions', title: '对话补全（OpenAI）', group: 'OpenAI Compatibility', method: 'POST', path: '/v1/chat/completions',
    lead: 'OpenAI Chat Completions 兼容接口；请求被校验后转发给上游引擎。',
    sections: [
      { h: '请求体', code: '{"model":"{model}","messages":[{"role":"user","content":"Hello"}],"stream":false,"temperature":0.7,"max_tokens":256}' },
      { h: '校验', p: 'messages 非空且每条角色、内容合法；携带 <code>session_id</code> 时最后一条必须为 <code>user</code>，不携带时无此后置限制。采样参数范围见对话补全文档；布尔值按非数字处理。' },
      { h: 'SSE', p: 'stream:true 时返回 <code>data: {choices:[{delta...}]}</code>，以 <code>data: [DONE]</code> 结束。' }
    ],
    example: () => chatCurl(openaiBase()),
    note: '不提供嵌入、工具调用、图片输入或 Responses API。'
  });

  doc('openai-models', {
    label: 'List Models', title: '模型列表（OpenAI）', group: 'OpenAI Compatibility', method: 'GET', path: '/v1/models',
    lead: '返回 OpenAI 风格的模型列表；内容与 /api/models 相同。',
    sections: [
      { h: '响应', code: '{"object":"list","data":[{"id":"...","object":"model","owned_by":"..."}]}' }
    ],
    example: () => curlCommand(openaiBase() + '/models'),
    note: '上游不可达时回退到配置的本地模型。'
  });

  doc('anthropic', {
    label: 'Overview', title: 'Anthropic 兼容接口', group: 'Other Compatibility',
    unavailable: '本版本未提供 Anthropic Messages 兼容端点。',
    lead: 'Aila Studio 当前只提供 Studio 原生 /api 接口与 OpenAI 兼容 /v1 接口。',
    sections: [
      { h: '实际可用的替代', p: '使用 <code>POST /v1/chat/completions</code> 或 <code>POST /api/chat/completions</code>；请求与响应均为 OpenAI Chat Completions 形状。' },
      { h: '未实现', p: '没有 <code>/v1/messages</code>，也没有 Anthropic 的 content blocks、tool_use 或 stream 事件类型。此处不展示伪造端点。' }
    ],
    note: '如果接入 Anthropic 兼容层，本页需要真实端点、请求示例与错误语义后再更新。'
  });

  doc('jev', {
    label: 'Overview', title: 'JEV 兼容接口', group: 'Other Compatibility',
    unavailable: '本版本未提供 JEV 兼容端点。',
    lead: '当前接口只有 Studio /api 与 OpenAI 兼容 /v1。',
    sections: [
      { h: '未实现', p: '没有 JEV 事件或端点映射；本页不虚构协议细节。' }
    ],
    note: '需要先有真实后端实现与协议文档，才能补全本页。'
  });

  const NAV_GROUPS = [
    { label: 'REST API', ids: ['overview', 'quickstart', 'stateful', 'streaming', 'chat-model', 'models-list', 'engine-start', 'engine-stop', 'engine-status', 'settings', 'update'] },
    { label: 'MONITORING', ids: ['server-status', 'logs', 'system'] },
    { label: 'OPENAI COMPATIBILITY', ids: ['openai-overview', 'openai-chat', 'openai-models'] },
    { label: 'ANTHROPIC COMPATIBILITY', ids: ['anthropic'] },
    { label: 'JEV COMPATIBILITY', ids: ['jev'] }
  ];

  function pageId() {
    const raw = state.serverPage || 'local';
    const legacy = { 'developer-overview': 'overview', 'streaming-events': 'streaming', 'server-logs': 'logs' };
    const id = legacy[raw] || raw;
    return (DOCS[id] || id === 'local' || id === 'mcp') ? id : 'local';
  }

/* ---------------- sidebar (Server-exclusive) ---------------- */
  function renderDevNav() {
    const sb = $('#sidebar'); if (!sb) return;
    const page = pageId();
    // Two-level navigation: Local Server marks the active manual section; the
    // current REST document is highlighted independently. The Developer Docs
    // landing row opens Overview but never steals Overview's active state.
    const localActive = page === 'local' || page === 'mcp' || !!DOCS[page];
    const docCurrent = page === 'local' ? 'overview' : (DOCS[page] ? page : '');
    let html = '<div class="devnav-head">Developer</div>' +
      '<button class="devnav-item devnav-main' + (localActive ? ' active' : '') + '" data-dev-page="local"' + (localActive ? ' aria-current="' + ((page === 'local' || page === 'mcp') ? 'page' : 'true') + '"' : '') + '>' + icon('server') + '<span>Local Server</span></button>' +
      '<button class="devnav-item devnav-main" data-dev-page="overview">' + icon('book') + '<span>Developer Docs</span></button>' +
      '<div class="devnav-rule"></div>';
    NAV_GROUPS.forEach(g => {
      html += '<div class="devnav-group">' + esc(g.label) + '</div>';
      g.ids.forEach(id => {
        const d = DOCS[id]; if (!d) return;
        html += '<button class="devnav-item' + (docCurrent === id ? ' active' : '') + '" data-dev-page="' + id + '"' + (docCurrent === id ? ' aria-current="' + (page === id ? 'page' : 'true') + '"' : '') + ' title="' + esc(d.title) + '">' +
          '<span class="devnav-label">' + esc(d.label) + '</span>' + methodBadge(d.method) + '</button>';
      });
    });
    AS.setSidebarContent('server', html);
    $$('[data-dev-page]', sb).forEach(b => b.onclick = () => goPage(b.dataset.devPage));
  }
  function goPage(id) {
    noteDevAction();
    state.serverPage = id; state.ui.serverPage = id; AS.save();
    AS.renderServer(); AS.renderSidebar();
  }

  /* ---------------- top toolbar ---------------- */
  function topbarHTML() {
    const st = serverState();
    const shownOn = serverTogglePending ? !!serverTogglePendingValue : st.on;
    // Other models can load independently. Never block the toolbar's Load Model
    // action just because one instance is still loading.
    return '<div class="dev-topbar">' +
      '<div class="dev-status-pill ' + st.cls + '">' +
        '<span id="devStatusText">Status: ' + st.text + '</span>' +
        '<label class="switch"><input type="checkbox" class="dev-server-check"' + (shownOn ? ' checked' : '') + ((serverTogglePending || !st.known) ? ' disabled' : '') + ' aria-label="启用本地 API 服务"><span></span></label>' +
      '</div>' +
      '<button class="dev-tbtn" id="devServerSettings">' + icon('settings', 'sm') + ' Server Settings</button>' +
      '<button class="dev-tbtn" id="devMcpBtn">' + icon('file', 'sm') + ' mcp.json</button>' +
      '<span class="grow"></span>' +
      '<span class="dev-reach' + (st.on ? ' on' : '') + '">' + (st.on ? 'Reachable at:' : st.known ? 'Server not running' : '正在连接…') + '</span>' +
      '<code class="dev-url" style="' + (st.on ? '' : 'display:none') + '" title="' + esc((AS.server && AS.server.base_url) || '') + '">' + esc(origin()) + '</code>' +
      '<button class="dev-icon-btn" id="devCopyUrl" style="' + (st.on ? '' : 'display:none') + '" title="复制服务地址" aria-label="复制服务地址">' + icon('copy', 'sm') + '</button>' +
      '<button class="dev-icon-btn dev-aside-toggle" id="devAsideToggle" aria-controls="devAside" aria-expanded="'+!asideHidden()+'" title="'+(!asideHidden()?'收起右侧栏':'展开右侧栏')+'" aria-label="'+(!asideHidden()?'收起右侧栏':'展开右侧栏')+'">'+icon('sidebar','sm')+'</button>' +
      '<button class="dev-tbtn primary" id="devLoadModel">' + icon('plus', 'sm') + ' Load Model</button>' +
    '</div>';
  }
  function syncServerUi() {
    const st = serverState();
    const shownOn = serverTogglePending ? !!serverTogglePendingValue : st.on;
    const txt = $('#devStatusText');
    if (txt) {
      txt.textContent = 'Status: ' + st.text;
      const pill = txt.closest('.dev-status-pill');
      if (pill) { pill.classList.remove('on', 'off', 'unknown'); pill.classList.add(st.cls); }
    }
    $$('.dev-server-check').forEach(el => { el.checked = shownOn; el.disabled = serverTogglePending || !st.known; });
    const reach = $('.dev-reach');
    if (reach) { reach.textContent = st.on ? 'Reachable at:' : st.known ? 'Server not running' : '正在连接…'; reach.classList.toggle('on', st.on); }
    const url = $('.dev-url'); if (url) { url.textContent = origin(); url.title = (AS.server && AS.server.base_url) || ''; url.style.display = st.on ? '' : 'none'; }
    const copyUrl = $('#devCopyUrl'); if (copyUrl) copyUrl.style.display = st.on ? '' : 'none';
    const api = $('#devAsideApi'); if (api) api.textContent = st.text;
  }
  async function setServerEnabled(enabled) {
    if (serverTogglePending) { syncServerUi(); return; }
    const want = !!enabled;
    serverTogglePending = true; serverTogglePendingValue = want; serverPollEpoch++;
    syncServerUi();
    try {
      const r = await AS.api('/api/server/toggle', { method: 'POST', body: { enabled: want } });
      AS.server = r; state.prefs.localServer = want; AS.saveNow();
      serverTogglePending = false; serverTogglePendingValue = null;
      syncServerUi();
      AS.toast(want ? '本地 API 已启用' : '本地 API 已关闭：/v1 请求将返回 503', want ? 'ok' : 'warn', 2600);
      AS.refreshLogs();
    } catch (e) {
      serverTogglePending = false; serverTogglePendingValue = null;
      syncServerUi();
      AS.toast('切换失败：' + e.message, 'error');
    }
  }
  function openMcp() {
    noteDevAction();
    state.serverPage = 'mcp'; state.ui.serverPage = 'mcp'; AS.save();
    AS.renderServer(); AS.renderSidebar();
  }
  function closeMcp() {
    noteDevAction();
    if (dev.mcp.dirty) AS.toast('mcp.json 草稿保留在内存中，可重新打开', 'info', 2600);
    state.serverPage = 'local'; state.ui.serverPage = 'local'; AS.save();
    AS.renderServer(); AS.renderSidebar();
  }
  function unloadedLanguageModels() {
    const live = Object.create(null); serviceInstances().forEach(row => { live[row.id] = 1; });
    return ((AS.lib && AS.lib.models) || []).filter(m => m && m.id && m.type === 'LLM' && !m.role && !live[m.id]);
  }
  async function openServiceLoadPicker(anchor) {
    noteDevAction();
    if (!(AS.lib && AS.lib.loaded) && typeof AS.fetchLibrary === 'function') { try { await AS.fetchLibrary(); } catch (_) {} }
    if (!AS.openLoadModal) { AS.toast('加载模型弹窗未就绪', 'warn'); return; }
    const active = serviceInstances(), candidates = unloadedLanguageModels();
    // Preserve the configured model as the first-run default. Once anything is
    // resident or loading, choose an unloaded language model instead of reopening
    // the already-live model's dialog.
    if (!active.length) { AS.openLoadModal(candidates.find(m => m.configured) || candidates[0]); return; }
    if (!candidates.length) { AS.closeMenus(); AS.toast('没有其他待加载的语言模型；可在 Loaded Models 中逐个卸载已加载实例。', 'info', 3600); return; }
    if (candidates.length === 1) { AS.openLoadModal(candidates[0]); return; }
    const r = anchor.getBoundingClientRect();
    const items = [{ title: '选择要加载的模型' }].concat(candidates.map(m => ({
      icon: 'cube', label: m.name || m.id, sub: libModelSizeLabel(m),
      onClick: function () { AS.openLoadModal(m); }
    })));
    AS.openMenu(items, Math.max(8, Math.min(r.right - 320, innerWidth - 336)), r.bottom + 6, { minWidth: 320, flip: true });
  }
  function libModelSizeLabel(m) {
    const n = Number(m && m.size_bytes) || 0; return n > 0 ? devModelBytes(n) : '';
  }
  function bindCommon(root) {
    const at = $('#devAsideToggle', root); if (at) at.onclick = toggleAside;
    $$('.dev-server-check', root).forEach(el => el.onchange = () => { noteDevAction(); setServerEnabled(el.checked); });
    const ss = $('#devServerSettings', root); if (ss) ss.onclick = () => { noteDevAction(); openServerSettings(); };
    const mb = $('#devMcpBtn', root); if (mb) mb.onclick = openMcp;
    const cu = $('#devCopyUrl', root); if (cu) cu.onclick = () => { noteDevAction(); AS.copy(origin(), '已复制服务地址'); };
    const lm = $('#devLoadModel', root);
    if (lm) lm.onclick = () => { openServiceLoadPicker(lm); };
  }

  /* ---------------- local server page ---------------- */
  function libFor(id) {
    return (AS.lib.models || []).find(m => m.id === id || m.name === id) || null;
  }
  // Every managed instance has its own lifecycle. /api/engine/status is a
  // top-level representative for compatibility; it is not the list of models.
  function serviceInstances() {
    const e = AS.engine || {}, raw = Array.isArray(e.instances) ? e.instances : [];
    const out = [], seen = Object.create(null);
    function add(src, managedDefault) {
      if (!src) return;
      const id = String(src.model_id || src.id || src.model_name || src.model || '').trim();
      if (!id || seen[id]) return;
      // One pure projection owns phase semantics for every page.
      const v = AS.modelRuntime.view(id, { instances: [src], managed: e.managed !== false && managedDefault !== false, models: e.models || [] });
      if (v.absent) return;
      const lib = libFor(id), meta = (e.models || []).find(m => m.id === id) || {};
      seen[id] = 1;
      out.push({
        id, state: v.phase, ready: v.ready, loading: v.loading, stopping: v.stopping, error: v.error,
        progress: v.progress.hasValue ? v.progress.percent : null, progressView: v.progress,
        stopKind: v.stopKind, managed: e.managed !== false && src.managed !== false,
        owned_by: src.owned_by || meta.owned_by || '', configured: src.configured != null ? !!src.configured : !!meta.configured,
        type: src.type || meta.type || '', kind: modelKind({ id: id, type: src.type || meta.type || '' }, lib),
        sizeBytes: lib && Number(lib.size_bytes) > 0 ? Number(lib.size_bytes) : 0, pid: src.pid || null, port: src.port || null,
        detail: src.reason || src.error || src.message || '', errorReason: v.errorReason
      });
    }
    if (raw.length) { raw.forEach(src => add(src, e.managed !== false)); return out; }
    // Read-only unmanaged upstream compatibility. Never project this onto a managed unloaded model.
    if (e.ready) {
      const models = Array.isArray(e.models) && e.models.length ? e.models : (e.modelId ? [{ id: e.modelId, owned_by: 'local' }] : []);
      models.forEach(m => add({ id: m.id, model_id: m.id, state: 'ready', ready: true, owned_by: m.owned_by, configured: m.configured, managed: e.managed === true }, false));
    } else if (['loading', 'stopping', 'error'].includes(enginePhase())) {
      const st = e.status || {};
      add(Object.assign({}, st, { model_id: st.model_id || e.modelId, state: enginePhase(), managed: false }), false);
    }
    return out;
  }
  function loadedRows() {
    // Only ready instances are configurable models. Configured-but-unloaded
    // library entries are never pre-populated, and loading/error rows stay in
    // the lifecycle list above until they actually become ready.
    return serviceInstances().filter(row => row.ready);
  }
  function devModelBytes(n) {
    n = Number(n) || 0; if (n <= 0) return '—'; if (n < 1024) return Math.round(n) + ' B';
    const u = ['KB', 'MB', 'GB', 'TB']; let at = -1; do { n /= 1024; at++; } while (n >= 1024 && at < u.length - 1);
    return n.toFixed(2) + ' ' + u[at];
  }
  function modelKind(row, lib) {
    const type = (lib && lib.type) || row.type || 'LLM';
    return type === 'Embedding' ? 'embd' : type === 'Drafter' ? 'draft' : 'llm';
  }
  function devStopButton(row) {
    const pending = !!dev.stopping[row.id], external = !row.managed;
    const busy = row.stopping || pending;
    let label, title, glyph;
    if (row.stopping) {
      label = row.stopKind === 'cancel' ? 'Cancelling…' : row.stopKind === 'cleanup' ? 'Cleaning…' : 'Unloading…';
      title = '已接受停止 ' + row.id + '，正在等待自有进程树退出并释放端口'; glyph = 'refresh';
    } else if (pending) {
      label = 'Submitting…'; title = '正在提交对这一实例的停止请求'; glyph = 'refresh';
    } else if (row.loading) {
      label = 'Cancel'; title = '只取消 ' + row.id + ' 的加载并释放其资源'; glyph = 'x';
    } else if (row.error) {
      label = row.errorReason === 'cleanup_failed' ? 'Retry cleanup' : 'Remove';
      title = row.errorReason === 'cleanup_failed' ? '只重试清理 ' + row.id + ' 的失败实例' : '移除失败的 ' + row.id + ' 实例并确认资源退出'; glyph = 'trash';
    } else {
      label = 'Eject'; title = '只卸载 ' + row.id + ' 并释放它的资源，其他模型保持加载'; glyph = 'upload';
    }
    return '<button type="button" class="btn dev-eject' + (busy ? ' is-busy' : '') + (row.loading ? ' dev-cancel-load' : '') + (row.stopping ? ' dev-stopping-action' : '') + '" data-dev-unload="' + esc(row.id) + '" data-dev-stop-state="' + row.state + '" title="' + esc(title) + '" aria-label="' + esc(label + ' ' + row.id) + '"' + (external || busy ? ' disabled' : '') + (busy ? ' aria-busy="true"' : '') + '>' + icon(glyph, 'sm') + '<span>' + esc(label) + '</span></button>';
  }
  function modelRowHTML(row) {
    const sel = dev.selectedModel === row.id, managed = !!row.managed, kind = row.kind || 'llm';
    const size = row.sizeBytes > 0 ? devModelBytes(row.sizeBytes) : '';
    return '<div class="dev-model dev-model-ready' + (sel ? ' selected' : '') + (!managed ? ' is-external' : '') + '" data-dev-model="' + esc(row.id) + '" title="' + esc(row.id) + '">' +
      '<div class="dev-model-top"><span class="dev-ready-pill"><span class="dev-ready-led"></span>READY</span><span class="dev-model-chev">' + icon('chevronright', 'sm') + '</span></div>' +
      '<div class="dev-model-bottom"><div class="dev-model-idwrap"><button type="button" class="dev-model-select" data-dev-model-select="' + esc(row.id) + '" aria-pressed="' + (sel ? 'true' : 'false') + '"><span class="dev-model-idbox"><span class="dev-kind-chip">' + esc(kind) + '</span><code class="dev-model-name">' + esc(row.id) + '</code></span></button><button type="button" class="dev-model-copy" data-dev-copy-model="' + esc(row.id) + '" title="复制模型标识符" aria-label="复制 ' + esc(row.id) + '">' + icon('copy', 'sm') + '</button></div>' +
        '<div class="dev-model-actions">' + (size ? '<span class="dev-model-size"><span>Size</span><b>' + esc(size) + '</b></span>' : '') +
          devStopButton(row) + (!managed ? '<span class="dev-lock" title="由外部上游服务管理" aria-hidden="true">' + icon('lock', 'sm') + '</span>' : '') +
        '</div></div></div>';
  }
  function devProgressValue(e) { return AS.modelRuntime.progressView(e && e.progress).percent; }
  function devSizeHTML(row) {
    return row.sizeBytes > 0 ? '<span class="dev-model-size"><span>Size</span><b>' + esc(devModelBytes(row.sizeBytes)) + '</b></span>' : '';
  }
  function loadingModelHTML(row) {
    const id = String(row.id || '').trim();
    const pv = row.progressView || AS.modelRuntime.progressView(row.progress && row.progress.kind ? row.progress : null);
    const bar = pv.hasValue
      ? '<div class="dev-load-progress" role="progressbar" aria-label="加载 ' + esc(id || '模型') + '" aria-valuemin="' + pv.ariaMin + '" aria-valuemax="' + pv.ariaMax + '" aria-valuenow="' + pv.ariaNow + '" aria-valuetext="' + esc(pv.ariaText) + '"><i style="width:' + pv.percent + '%"></i></div>'
      : '';
    return '<div class="dev-model dev-model-loading" role="status" aria-live="polite" data-dev-loading-model="' + esc(id) + '" data-dev-model-state="loading" data-progress-kind="' + esc(pv.kind) + '" title="' + esc(id) + (row.port ? ' · port ' + esc(row.port) : '') + '">' +
      '<div class="dev-model-top"><span class="dev-loading-label">LOADING · ' + esc(pv.label) + '</span><span class="dev-loading-spin" aria-hidden="true">' + icon('refresh') + '</span><span class="dev-model-chev">' + icon('chevronright', 'sm') + '</span></div>' +
      (id ? '<div class="dev-model-bottom"><span class="dev-model-idbox"><span class="dev-kind-chip">' + esc(row.kind || 'llm') + '</span><code class="dev-model-name">' + esc(id) + '</code></span><div class="dev-model-actions">' + devSizeHTML(row) + devStopButton(row) + '</div></div>' : '') + bar + '</div>';
  }
  function stoppingModelHTML(row) {
    const id = String(row.id || '').trim();
    const label = row.stopKind === 'cancel' ? 'CANCELLING' : row.stopKind === 'cleanup' ? 'CLEANING' : 'UNLOADING';
    return '<div class="dev-model dev-model-loading dev-model-stopping" role="status" aria-live="polite" data-dev-stopping-model="' + esc(id) + '" data-dev-model-state="stopping" data-dev-stop-kind="' + esc(row.stopKind || '') + '" title="' + esc(id) + (row.port ? ' · port ' + esc(row.port) : '') + '">' +
      '<div class="dev-model-top"><span class="dev-stopping-label">' + label + '</span><span class="dev-model-chev">' + icon('chevronright', 'sm') + '</span></div>' +
      '<div class="dev-model-bottom"><span class="dev-model-idbox"><span class="dev-kind-chip">' + esc(row.kind || 'llm') + '</span><code class="dev-model-name">' + esc(id) + '</code></span><div class="dev-model-actions">' + devSizeHTML(row) + devStopButton(row) + '</div></div></div>';
  }
  function errorModelHTML(row) {
    const id = String(row.id || '').trim(), detail = row.detail || '模型实例未能就绪，请查看服务日志后重试。';
    return '<div class="dev-model dev-model-ready dev-model-error" role="alert" data-dev-model-error="' + esc(id) + '" data-dev-model-state="error" title="' + esc(detail) + '">' +
      '<div class="dev-model-top"><span class="dev-ready-pill dev-error-pill">ERROR</span><span class="dev-model-chev">' + icon('chevronright', 'sm') + '</span></div>' +
      '<div class="dev-model-bottom"><span class="dev-model-idbox"><span class="dev-kind-chip">' + esc(row.kind || 'llm') + '</span><code class="dev-model-name">' + esc(id) + '</code></span><div class="dev-model-actions">' + devSizeHTML(row) + devStopButton(row) + '</div></div></div>';
  }
  function emptyLoadedHTML() {
    return '<div class="dev-loaded-empty"><p class="dev-empty-main">从其他应用或代码中使用 Aila Studio。</p><p class="dev-empty-sub">按 <kbd>Ctrl</kbd> + <kbd>L</kbd> 加载模型</p></div>';
  }
  function loadedSection() {
    const e = AS.engine || {};
    const rows = serviceInstances();
    const anyLoading = rows.some(row => row.loading);
    const anyStopping = rows.some(row => row.stopping);
    const loading = enginePhase() === 'loading';
    const errored = enginePhase() === 'error';
    const detecting = !e.ready && !loading && !errored && !e.status && e.state === 'unknown' && !rows.length;
    let state = rows.some(row => row.ready) ? 'loaded' : anyLoading ? 'loading' : anyStopping ? 'stopping' : rows.length ? 'error' : e.ready ? 'ready-empty' : loading ? 'loading' : errored ? 'error' : detecting ? 'detecting' : 'empty';
    let extra = '';
    if (rows.length && AS.lib.loaded && !(AS.lib.models || []).length) extra = '<p class="dev-fine">本地模型目录扫描到 0 个条目；以上模型由已连接的上游服务提供。</p>';
    else if (!e.managed && e.ready) extra = '<p class="dev-fine">外接上游：模型由上游服务管理，Aila Studio 只读桥接，不会停止它。</p>';
    let content;
    if (rows.length) content = '<div class="dev-loaded-list">' + rows.map(row => row.ready ? modelRowHTML(row) : row.loading ? loadingModelHTML(row) : row.stopping ? stoppingModelHTML(row) : errorModelHTML(row)).join('') + '</div>';
    else if (errored) content = '<div class="dev-loaded-empty dev-loaded-state" role="alert"><p class="dev-empty-main">模型未能加载</p><p class="dev-empty-sub">' + esc(e.error || (e.status && e.status.message) || '引擎启动失败，请查看服务日志。') + '</p><button class="btn outline sm" data-dev-action="refresh-engine">重新检查</button></div>';
    else if (detecting) content = '<div class="dev-loaded-empty dev-loaded-state" role="status"><p class="dev-empty-main">正在读取引擎状态…</p></div>';
    else if (e.ready) content = '<div class="dev-loaded-empty dev-loaded-state" role="status"><p class="dev-empty-main">引擎已就绪，尚未报告已加载模型。</p><p class="dev-empty-sub">模型加载完成后会自动显示在这里。</p></div>';
    else content = emptyLoadedHTML();
    return '<div class="dev-sec" data-dev-loaded-state="' + state + '"><h2 class="dev-h2">Loaded Models</h2>' + content + extra + '</div>';
  }

  const ENDPOINTS = {
    studio: [
      { m: 'GET', p: '/api/models', d: '列出当前可用模型' },
      { m: 'POST', p: '/api/chat/completions', d: '对话补全，支持 SSE 流式' },
      { m: 'POST', p: '/api/chat/cancel', d: '取消正在生成的请求' },
      { m: 'GET', p: '/api/engine/status', d: '引擎状态与就绪信息' },
      { m: 'GET', p: '/api/server/status', d: '本地服务地址与启用状态' },
      { m: 'GET', p: '/api/server/logs', d: '控制面日志（支持 after 增量）' }
    ],
    openai: [
      { m: 'GET', p: '/v1/models', d: 'OpenAI 风格模型列表' },
      { m: 'POST', p: '/v1/chat/completions', d: 'OpenAI 兼容对话补全' }
    ],
    anthropic: []
  };
  function endpointTab() {
    const t = state.ui.serverTab;
    if (t === 'openai') return 'openai';
    if (t === 'anthropic') return 'anthropic';
    return 'studio';
  }
  function endpointsCard() {
    const tab = endpointTab();
    const collapsed = !!uiPref('EndpointsCollapsed', false);
    const rows = ENDPOINTS[tab] || [];
    const head = '<div class="dev-ep-head"><h3>支持的端点</h3><span class="grow"></span>' +
      (rows.length ? '<code class="dev-ep-base" title="' + endpointBaseLabel(tab) + '">' + esc(endpointBase(tab)) + '</code>' +
      '<button class="dev-icon-btn" id="devCopyBase" title="复制基础地址" aria-label="复制' + endpointBaseLabel(tab) + '">' + icon('copy', 'sm') + '</button>' : '') +
      '<button class="dev-icon-btn" id="devEpChevron" title="' + (collapsed ? '展开' : '收起') + '" aria-label="' + (collapsed ? '展开' : '收起') + '">' + icon(collapsed ? 'chevrondown' : 'chevronup', 'sm') + '</button></div>';
    const tabs = '<div class="dev-ep-tabs" role="tablist">' +
      [['studio', 'Aila Studio API'], ['openai', 'OpenAI-compatible'], ['anthropic', 'Anthropic-compatible']].map(pair =>
        '<button class="dev-ep-tab' + (tab === pair[0] ? ' active' : '') + '" data-dev-tab="' + pair[0] + '" role="tab" aria-selected="' + (tab === pair[0]) + '">' + pair[1] + '</button>').join('') + '</div>';
    const body = collapsed ? '' : '<div class="dev-ep-body">' +
      (rows.length ? rows.map(r => '<button class="dev-ep-row" data-dev-endpoint="' + esc(r.p) + '">' + methodBadge(r.m) + '<code class="dev-ep-path">' + esc(r.p) + '</code><span class="dev-ep-desc">' + esc(r.d) + '</span><span class="dev-info" title="' + esc(r.d) + '">' + icon('info', 'sm') + '</span></button>').join('') :
        '<div class="dev-ep-empty">' + icon('info', 'sm') + '<span>本版本未提供 Anthropic Messages 兼容端点。可改用 <code>/v1/chat/completions</code>。</span></div>') +
      (rows.length ? '<div class="dev-ep-example"><div class="dev-code-head"><span>请求示例</span><button class="dev-code-copy" data-dev-copy-example="' + tab + '">' + icon('copy', 'sm') + ' 复制</button></div><pre class="dev-code">' + esc(tab === 'studio' ? chatCurl(origin() + '/api') : chatCurl(openaiBase())) + '</pre></div>' : '') +
    '</div>';
    return '<div class="dev-endpoints">' + head + tabs + body + '</div>';
  }

  function logsSection() {
    const collapsed = !!uiPref('LogsCollapsed', false);
    const filter = uiPref('LogFilter', 'all');
    return '<div class="dev-logs">' +
      '<div class="dev-logs-head"><h3>Server Logs</h3>' + (filter !== 'all' ? '<span class="dev-log-filter">仅警告与错误</span>' : '') + '<span class="grow"></span>' +
        '<button class="dev-icon-btn" id="devLogMenu" title="日志选项" aria-label="日志选项">' + icon('more', 'sm') + '</button>' +
        '<button class="dev-icon-btn" id="devLogClear" title="清空当前视图" aria-label="清空当前视图">' + icon('trash', 'sm') + '</button>' +
        '<button class="dev-icon-btn" id="devLogCopy" title="复制日志" aria-label="复制日志">' + icon('copy', 'sm') + '</button>' +
        '<button class="dev-icon-btn" id="devLogChevron" title="' + (collapsed ? '展开' : '收起') + '" aria-label="' + (collapsed ? '展开' : '收起') + '">' + icon(collapsed ? 'chevrondown' : 'chevronup', 'sm') + '</button>' +
      '</div>' +
      (collapsed ? '' : '<div class="dev-logs-body" id="devLogsBody"></div>') +
    '</div>';
  }
  function filteredLogs() {
    const logs = AS.logs || [];
    return uiPref('LogFilter', 'all') === 'issues' ? logs.filter(l => /warn|error/i.test(l.level || '')) : logs;
  }
  function colorizeMessage(message) {
    let out = esc(message || '');
    out = out.replace(/\b(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g, '<span class="dev-log-method">$1</span>');
    out = out.replace(/(https?:\/\/[^\s<]+)/g, '<span class="dev-log-url">$1</span>');
    return out;
  }
  function logLine(l) {
    const lvl = String(l.level || 'info').toLowerCase();
    const cls = lvl === 'error' ? 'err' : lvl === 'warn' ? 'warn' : 'info';
    return '<div class="dev-log-line ' + cls + '"><span class="dev-log-time">' + esc(l.time || '') + '</span><span class="dev-log-level">[' + esc(lvl.toUpperCase()) + ']</span><span class="dev-log-msg">' + colorizeMessage(l.message) + '</span></div>';
  }
  function paintDevLogs() {
    const body = $('#devLogsBody'); if (!body) return;
    if (dev.logPaused && body.dataset.painted) return;
    const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 48;
    const logs = filteredLogs();
    body.innerHTML = logs.length ? logs.map(logLine).join('') : '<div class="dev-log-empty">' + ((AS.logs && AS.logs.length) ? '当前过滤条件下没有日志。' : '暂无日志。加载模型、启用 API 或请求接口后会显示在这里。') + '</div>';
    if (nearBottom || !body.dataset.painted) body.scrollTop = body.scrollHeight;
    body.dataset.painted = '1';
  }

  function inspectedModel(row) {
    const lib = libFor(row.id) || {};
    return Object.assign({}, row, lib, { id: row.id, name: lib.name || row.name || row.id, type: lib.type || row.type || 'LLM', owned_by: row.owned_by, loaded: true });
  }
  function modelAside() {
    const row = loadedRows().find(r => r.id === dev.selectedModel);
    if (!row) return localAside();
    const m = inspectedModel(row), MP = AS.modelPanel;
    if (!MP) return localAside();
    const tab = MP.tabFor('dev', m);
    return '<aside class="dev-aside dev-aside-model"><div class="mi-surface">' + MP.head(m) + MP.tabsHTML('dev', m, tab) + MP.pane('dev', m, tab) + '</div></aside>';
  }
  function localAside() {
    const st = serverState();
    const e = AS.engine || {};
    const libTotal = (AS.lib.models || []).reduce((n, m) => n + (m.size_bytes || 0), 0);
    return '<aside class="dev-aside">' +
      '<div class="dev-aside-empty">' + icon('sliders') + '<span>选择一个模型进行配置</span></div>' +
      '<div class="dev-aside-block"><h4>服务配置</h4>' +
        '<div class="dev-kv"><span class="k">地址</span><span class="v">' + esc(origin()) + '</span></div>' +
        '<div class="dev-kv"><span class="k">本地 API</span><span class="v" id="devAsideApi">' + st.text + '</span></div>' +
        '<div class="dev-kv"><span class="k">引擎</span><span class="v">' + engineState().text + '</span></div>' +
        '<div class="dev-kv"><span class="k">管理模式</span><span class="v">' + managerLabel() + '</span></div>' +
        '<div class="dev-kv"><span class="k">上游</span><span class="v path">' + esc(((e.status || {}).models_url) || ((e.config || {}).engine_url) || '未提供') + '</span></div>' +
        '<div class="dev-kv"><span class="k">本地模型</span><span class="v">' + (AS.lib.loaded ? ((AS.lib.models || []).length + ' 个 · ' + AS.bytes(libTotal)) : '未扫描') + '</span></div>' +
      '</div>' +
      '<div class="dev-aside-block"><h4>快速操作</h4><div class="dev-aside-actions"><button class="btn outline sm" data-dev-action="settings">Server Settings</button><button class="btn outline sm" data-dev-action="logs">查看日志</button></div></div>' +
    '</aside>';
  }
  async function stopModel(id) {
    if (!id) return false;
    const row = serviceInstances().find(r => r.id === id);
    if (!row) { AS.toast('模型 ' + id + ' 已不在运行', 'info', 2800); try { await AS.refreshEngine(true); } catch (_) {} return false; }
    if (!row.managed) { AS.toast('外部上游引擎由其自身服务管理；卸载只对受管引擎生效', 'warn', 3600); return false; }
    if (row.stopping || dev.stopping[id]) return false;
    if (row.ready) {
      if (!await AS.confirm('卸载模型 ' + id, '只停止由 Aila Studio 启动的“' + id + '”实例并释放它的端口/资源；其他已加载模型会继续保持加载。', '卸载')) return false;
      if (dev.stopping[id]) return false;
    }
    // pendingCommands is interaction-level only: anti-double-click until the backend ACK.
    dev.stopping[id] = true;
    if (state.view === 'server') AS.renderServer();
    let success = false;
    try {
      const result = await AS.api('/api/engine/stop', { method: 'POST', body: { model_id: id } });
      if (result && result.ok === false && result.state !== 'stopping') throw new Error(result.message || '停止请求未被接受');
      success = true;
      AS.toast(row.loading ? '正在取消加载 ' + id + '…' : row.error ? '正在清理失败实例 ' + id + '…' : '正在卸载 ' + id + '…', 'info', 2600);
    } catch (e) {
      AS.toast((row.loading ? '取消请求提交失败：' : '卸载请求提交失败：') + ((e && e.message) || e), 'error', 4800);
    } finally {
      delete dev.stopping[id];
      try { await AS.refreshEngine(true); } catch (_) {}
      if (state.view === 'server') AS.renderServer();
      AS.refreshLogs();
    }
    return success;
  }
  function unloadModel(id) { return stopModel(id); }
  function modelAction(act) {
    const id = dev.selectedModel; if (!id) return;
    if (act === 'copy') { AS.copy(id, '已复制模型 ID'); return; }
    if (act === 'unload') { stopModel(id); return; }
    if (act === 'use') { state.activeModel = id; AS.saveNow(); AS.toast('当前对话模型：' + id, 'ok', 1800); if (AS.refreshEngine) AS.refreshEngine(true); }
  }
  function openLogMenu(anchor) {
    noteDevAction();
    const r = anchor.getBoundingClientRect();
    const filter = uiPref('LogFilter', 'all');
    AS.openMenu([
      { title: '日志过滤' },
      { label: '全部日志', selected: filter === 'all', onClick: () => { setUiPref('LogFilter', 'all'); AS.renderServer(); } },
      { label: '仅警告与错误', selected: filter === 'issues', onClick: () => { setUiPref('LogFilter', 'issues'); AS.renderServer(); } },
      '-',
      { label: dev.logPaused ? '恢复实时刷新' : '暂停实时刷新', icon: dev.logPaused ? 'play' : 'stop', onClick: () => { dev.logPaused = !dev.logPaused; AS.renderServer(); } },
      { label: '复制当前日志', icon: 'copy', onClick: () => { const b = $('#devLogCopy'); if (b) b.click(); } }
    ], r.right - 190, r.bottom + 4, { minWidth: 190, flip: true });
  }
  function bindLogs(root) {
    const menu = $('#devLogMenu', root); if (menu) menu.onclick = () => openLogMenu(menu);
    const clr = $('#devLogClear', root);
    if (clr) clr.onclick = () => { noteDevAction(); AS.logs = []; const body = $('#devLogsBody'); if (body) delete body.dataset.painted; paintDevLogs(); AS.toast('已清空当前日志视图；后端日志仍保留', 'ok', 2200); };
    const cp = $('#devLogCopy', root);
    if (cp) cp.onclick = () => {
      noteDevAction();
      const text = filteredLogs().map(l => '[' + (l.time || '') + '] ' + String(l.level || 'info').toUpperCase() + ' ' + l.message).join('\n');
      if (!text) { AS.toast('没有可复制的日志', 'info'); return; } AS.copy(text, '已复制日志');
    };
    const ch = $('#devLogChevron', root);
    if (ch) ch.onclick = () => { noteDevAction(); setUiPref('LogsCollapsed', !uiPref('LogsCollapsed', false)); AS.renderServer(); };
  }
  function bindLocal(root) {
    $$('[data-dev-model-select]', root).forEach(btn => btn.onclick = () => { noteDevAction(); dev.selectedModel = btn.dataset.devModelSelect; AS.renderServer(); });
    $$('[data-dev-unload]', root).forEach(b => b.onclick = e => { e.stopPropagation(); if (b.disabled) return; noteDevAction(); stopModel(b.dataset.devUnload); });
    $$('[data-dev-copy-model]', root).forEach(b => b.onclick = e => { e.stopPropagation(); noteDevAction(); AS.copy(b.dataset.devCopyModel, '已复制模型标识符'); });
    $$('[data-dev-model-action]', root).forEach(b => b.onclick = () => { noteDevAction(); modelAction(b.dataset.devModelAction); });    const aside = document.querySelector('#devAside.dev-aside-model'); const selectedRow = loadedRows().find(r => r.id === dev.selectedModel);
    if (aside && selectedRow && AS.modelPanel) AS.modelPanel.bind(aside, {
      scope: 'dev', model: inspectedModel(selectedRow), before: noteDevAction, rerender: () => AS.renderServer(),
      onAction: (act, model) => {
        if (act === 'load') { if (AS.openLoadModal) AS.openLoadModal(model); }
        else if (act === 'unload') modelAction('unload');
        else if (act === 'openchat' || act === 'use') { modelAction('use'); AS.showView('chat'); }
      }
    });
    $$('[data-dev-action]', root).forEach(b => b.onclick = () => {
      noteDevAction();
      const act = b.dataset.devAction;
      if (act === 'settings') openServerSettings();
      else if (act === 'refresh-engine') { if (AS.refreshEngine) AS.refreshEngine(true); }
      else { const lg = $('.dev-logs'); if (lg) lg.scrollIntoView({ block: 'start' }); }
    });
    $$('[data-dev-tab]', root).forEach(b => b.onclick = () => { noteDevAction(); state.ui.serverTab = b.dataset.devTab; AS.save(); AS.renderServer(); });
    const ec = $('#devEpChevron', root);
    if (ec) ec.onclick = () => { noteDevAction(); setUiPref('EndpointsCollapsed', !uiPref('EndpointsCollapsed', false)); AS.renderServer(); };
    const cb = $('#devCopyBase', root); if (cb) cb.onclick = () => { noteDevAction(); const tab = endpointTab(); AS.copy(endpointBase(tab), '已复制 ' + endpointBaseLabel(tab)); };
    $$('[data-dev-endpoint]', root).forEach(b => b.onclick = () => {
      noteDevAction();
      const p = b.dataset.devEndpoint, tab = endpointTab();
      const row = (ENDPOINTS[tab] || []).find(r => r.p === p); if (!row) return;
      AS.copy(endpointCurl(tab, row), '已复制 ' + p + ' 调用示例');
    });
    $$('[data-dev-copy-example]', root).forEach(b => b.onclick = () => {
      noteDevAction();
      const tab = b.dataset.devCopyExample;
      AS.copy(chatCurl(endpointBase(tab)), '已复制请求示例');
    });
    bindLogs(root);
  }
  function renderLocal(main) {
    const loadedNow = loadedRows();
    if (dev.selectedModel && !loadedNow.some(r => r.id === dev.selectedModel)) dev.selectedModel = '';
    // Like the other right sidebars, open on real content: prefer the first
    // runtime model with local metadata, and fall back to the first loaded row.
    if (!dev.selectedModel && loadedNow.length) { const pick = loadedNow.find(r => { const l = libFor(r.id); return l && l.type !== 'Drafter'; }) || loadedNow[0]; dev.selectedModel = pick.id; }
    const lb = $('#devLogsBody'); if (lb) dev.logScroll = lb.scrollTop;
    const asideMarkup = dev.selectedModel ? modelAside() : localAside();
    let inlineAside = '';
    if (AS.shell && typeof AS.shell.setRightDockContent === 'function') AS.shell.setRightDockContent('server', decorateAside(asideMarkup, true));
    else inlineAside = decorateAside(asideMarkup);
    main.innerHTML = '<div class="dev-view">'+ topbarHTML() + '<div class="dev-body"><section class="dev-main">' + loadedSection() + endpointsCard() + logsSection() + '</section>' + inlineAside + '</div></div>';
    bindCommon(main); bindLocal(main); paintDevLogs(); watchAsideEntry();
    const nb = $('#devLogsBody'); if (nb && dev.logScroll != null) nb.scrollTop = dev.logScroll;
  }

/* ---------------- documentation page ---------------- */
  function docHTML(d) {
    const ex = d.example ? d.example() : '';
    const sections = (d.sections || []).map(s => '<div class="dev-doc-sec">' +
      (s.h ? '<h3>' + esc(s.h) + '</h3>' : '') +
      (s.p ? '<p>' + fill(s.p) + '</p>' : '') +
      (s.code ? '<pre class="dev-code">' + esc(fillRaw(typeof s.code === 'function' ? s.code() : s.code)) + '</pre>' : '') +
    '</div>').join('');
    const note = d.note ? fill(typeof d.note === 'function' ? d.note() : d.note) : '';
    return '<div class="dev-crumb">Developer<span>/</span>' + esc(d.group || 'Docs') + '<span>/</span>' + esc(d.label) + '</div>' +
      '<h1>' + esc(d.title) + '</h1>' +
      (d.method ? '<div class="dev-doc-endpoint">' + methodBadge(d.method) + '<code>' + esc(d.path) + '</code><button class="dev-icon-btn" id="devCopyDocPath" title="复制路径" aria-label="复制路径">' + icon('copy', 'sm') + '</button></div>' : '') +
      '<p class="dev-doc-lead">' + fill(d.lead || '') + '</p>' +
      (d.unavailable ? '<div class="dev-doc-unavailable">' + icon('info') + '<span>' + esc(d.unavailable) + '</span></div>' : '') +
      sections +
      (ex ? '<div class="dev-code-card"><div class="dev-code-head"><span>请求示例</span><button class="dev-code-copy" id="devCopyDocExample">' + icon('copy', 'sm') + ' 复制</button></div><pre class="dev-code">' + esc(ex) + '</pre></div>' : '') +
      (note ? '<div class="dev-note">' + icon('info', 'sm') + '<span>' + note + '</span></div>' : '');
  }
  function docAside(d, id) {
    const group = NAV_GROUPS.find(g => g.ids.indexOf(id) >= 0);
    const related = group ? group.ids.filter(x => x !== id).slice(0, 5) : [];
    return '<aside class="dev-aside dev-aside-doc">' +
      '<div class="dev-aside-block"><h4>端点详情</h4>' +
        '<div class="dev-kv"><span class="k">方法</span><span class="v">' + esc(d.method || '文档') + '</span></div>' +
        '<div class="dev-kv"><span class="k">路径</span><span class="v path">' + esc(d.path || '-') + '</span></div>' +
        '<div class="dev-kv"><span class="k">服务地址</span><span class="v path">' + esc(origin()) + '</span></div>' +
        '<div class="dev-kv"><span class="k">OpenAI 基础</span><span class="v path">' + esc(openaiBase()) + '</span></div>' +
        '<div class="dev-kv"><span class="k">认证</span><span class="v">回环 · 同源</span></div>' +
        '<div class="dev-kv"><span class="k">状态</span><span class="v">' + (d.unavailable ? '未提供' : '可用') + '</span></div>' +
      '</div>' +
      (related.length ? '<div class="dev-aside-block"><h4>相关文档</h4>' + related.map(x => '<button class="dev-aside-link" data-dev-related="' + x + '">' + methodBadge(DOCS[x].method) + '<span>' + esc(DOCS[x].label) + '</span></button>').join('') + '</div>' : '') +
    '</aside>';
  }
  function renderDoc(main, id) {
    const d = DOCS[id];
    let inlineAside = '';
    if (AS.shell && typeof AS.shell.setRightDockContent === 'function') AS.shell.setRightDockContent('server', decorateAside(docAside(d, id), true));
    else inlineAside = decorateAside(docAside(d, id));
    main.innerHTML = '<div class="dev-view">' + topbarHTML() + '<div class="dev-body"><section class="dev-main dev-doc">' + docHTML(d) + '</section>' + inlineAside + '</div></div>';
    bindCommon(main);
    const cp = $('#devCopyDocPath', main); if (cp) cp.onclick = () => AS.copy(d.path || origin(), '已复制');
    const ce = $('#devCopyDocExample', main); if (ce) ce.onclick = () => AS.copy(d.example ? d.example() : '', '已复制请求示例');
    $$('[data-dev-related]', $('#rightSidebar') || document).forEach(b => b.onclick = () => goPage(b.dataset.devRelated));
    paintDevLogs(); watchAsideEntry();
  }

  /* ---------------- mcp.json editor (X02/X03) ---------------- */
  function mcpLineCount() { return String(dev.mcp.content || '').split('\n').length; }
  function highlightJsonLine(line) {
    let out = '', last = 0, m;
    const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}\[\],:])/g;
    while ((m = re.exec(line))) {
      if (m.index > last) out += esc(line.slice(last, m.index));
      if (m[1]) {
        out += '<span class="' + (m[2] ? 'mcp-key' : 'mcp-str') + '">' + esc(m[1]) + '</span>';
        if (m[2]) out += '<span class="mcp-punct">' + esc(m[2]) + '</span>';
      } else if (m[3]) out += '<span class="mcp-bool">' + esc(m[3]) + '</span>';
      else if (m[4]) out += '<span class="mcp-num">' + esc(m[4]) + '</span>';
      else if (m[5]) out += '<span class="mcp-punct">' + esc(m[5]) + '</span>';
      last = re.lastIndex;
    }
    out += esc(line.slice(last));
    return out || '&nbsp;';
  }
  function renderHighlight() {
    const lines = String(dev.mcp.content || '').split('\n');
    return lines.map(line => {
      const indent = (line.match(/^ */) || [''])[0].length;
      const depth = Math.max(0, indent >> 1);
      return '<div class="dev-mcp-line"><span class="dev-mcp-guides" style="width:' + (depth * 2) + 'ch"></span><span class="dev-mcp-tokens">' + highlightJsonLine(line) + '</span></div>';
    }).join('');
  }
  function renderGutter() {
    const lines = mcpLineCount();
    let out = '';
    for (let i = 1; i <= lines; i++) out += '<div class="dev-mcp-ln" data-ln="' + i + '">' + i + '</div>';
    return out;
  }
  function locateJsonError(text) {
    let i = 0, line = 1, col = 1;
    function fail(msg) { const e = new Error(msg); e.jsonPos = { line: line, col: col }; throw e; }
    function adv(n) { for (let k = 0; k < n; k++) { if (text[i] === '\n') { line++; col = 1; } else col++; i++; } }
    function ws() { while (i < text.length && ' \t\r\n'.indexOf(text[i]) >= 0) adv(1); }
    function str() {
      if (text[i] !== '"') fail('应为字符串');
      adv(1);
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') { adv(1); if (i >= text.length) fail('字符串未结束'); adv(1); }
        else if (text[i] === '\n') fail('字符串内出现换行');
        else adv(1);
      }
      if (i >= text.length) fail('字符串未结束');
      adv(1);
    }
    function num() {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (!m) fail('数字格式无效');
      adv(m[0].length);
    }
    function val() {
      ws();
      const c = text[i];
      if (c === '{') {
        adv(1); ws();
        if (text[i] === '}') { adv(1); return; }
        while (true) {
          ws();
          if (text[i] !== '"') fail('对象的键必须是字符串');
          str(); ws();
          if (text[i] !== ':') fail('缺少冒号');
          adv(1); val(); ws();
          if (text[i] === ',') { adv(1); continue; }
          if (text[i] === '}') { adv(1); return; }
          fail('对象缺少逗号或右花括号');
        }
      }
      if (c === '[') {
        adv(1); ws();
        if (text[i] === ']') { adv(1); return; }
        while (true) {
          val(); ws();
          if (text[i] === ',') { adv(1); continue; }
          if (text[i] === ']') { adv(1); return; }
          fail('数组缺少逗号或右方括号');
        }
      }
      if (c === '"') { str(); return; }
      if (c === '-' || (c >= '0' && c <= '9')) { num(); return; }
      if (text.startsWith('true', i)) { adv(4); return; }
      if (text.startsWith('false', i)) { adv(5); return; }
      if (text.startsWith('null', i)) { adv(4); return; }
      fail(c === undefined ? '内容意外结束' : ('意外的字符 ' + c));
    }
    try {
      val(); ws();
      if (i < text.length) fail('多余的内容');
      return null;
    } catch (e) {
      if (e.jsonPos) return { line: e.jsonPos.line, col: e.jsonPos.col, message: e.message };
      throw e;
    }
  }
  function validateJson(text) {
    if (!String(text || '').trim()) return { ok: false, empty: true, message: '空配置' };
    try { const value = JSON.parse(text); return { ok: true, value: value }; }
    catch (e) {
      const msg = String(e.message || 'JSON 解析失败');
      let line = 1, col = 1;
      const pm = /position (\d+)/.exec(msg);
      if (pm) {
        const pos = Math.min(+pm[1], text.length);
        const before = text.slice(0, pos);
        line = before.split('\n').length;
        col = pos - before.lastIndexOf('\n');
      } else {
        const lm = /line (\d+)/.exec(msg); const cm = /column (\d+)/.exec(msg);
        if (lm) line = +lm[1]; if (cm) col = +cm[1];
      }
      const located = locateJsonError(text);
      if (located) { line = located.line; col = located.col; }
      const short = located ? located.message : msg.replace(/\s*in JSON at position \d+.*$/, '').replace(/\s*\(line \d+ column \d+\)$/, '');
      return { ok: false, message: short, line: line, col: col };
    }
  }
  function mcpStatus() {
    const v = validateJson(dev.mcp.content);
    const el = $('#mcpValidate');
    if (el) {
      el.className = 'dev-mcp-validate ' + (v.ok ? 'ok' : v.empty ? '' : 'err');
      el.textContent = v.ok ? ('JSON 有效 · ' + Object.keys(v.value || {}).length + ' 个顶层键') : v.empty ? '空配置' : ('第 ' + v.line + ' 行第 ' + v.col + ' 列 · ' + v.message);
    }
    const gutter = $('#mcpGutter');
    if (gutter) $$('.dev-mcp-ln', gutter).forEach(x => x.classList.toggle('err', !v.ok && !v.empty && +x.dataset.ln === v.line));
    const pre = $('#mcpHighlight');
    if (pre) $$('.dev-mcp-line', pre).forEach((x, idx) => x.classList.toggle('err', !v.ok && !v.empty && idx + 1 === v.line));
    return v;
  }
  function caretPos(input) {
    const pos = input.selectionStart || 0;
    const before = input.value.slice(0, pos);
    return { line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
  }
  function syncEditorScroll() {
    const input = $('#mcpInput'), pre = $('#mcpHighlight'), gutter = $('#mcpGutter');
    if (!input) return;
    if (pre) { pre.scrollTop = input.scrollTop; pre.scrollLeft = input.scrollLeft; }
    if (gutter) gutter.scrollTop = input.scrollTop;
  }
  function paintCursor() {
    const input = $('#mcpInput'), cursor = $('#mcpCursor');
    if (!input || !cursor) return;
    const p = caretPos(input);
    cursor.textContent = '行 ' + p.line + '，列 ' + p.col;
  }
  function paintMcpState() {
    const el = $('#mcpSaveState'); if (!el) return;
    el.className = 'dev-mcp-state ' + (dev.mcp.dirty ? 'dirty' : (dev.mcp.stateKind || ''));
    el.textContent = dev.mcp.dirty ? '未保存' : (dev.mcp.state || (dev.mcp.loaded ? '已读取' : '草稿'));
  }
  function paintMcpPath() {
    const el = $('#mcpPath'); if (!el) return;
    el.textContent = dev.mcp.path || '路径未提供';
    el.title = dev.mcp.path || '后端未提供路径';
  }
  function setMcpBanner(html, kind) {
    dev.mcp.banner = html || ''; dev.mcp.bannerKind = kind || '';
    const el = $('#mcpBanner'); if (!el) return;
    el.className = 'dev-mcp-banner' + (kind ? ' ' + kind : '') + (html ? '' : ' hidden');
    el.innerHTML = html || '';
  }
  function refreshEditor(syncValue) {
    const input = $('#mcpInput'), pre = $('#mcpHighlight'), gutter = $('#mcpGutter');
    if (!input || !pre || !gutter) return;
    if (syncValue) input.value = dev.mcp.content;
    pre.innerHTML = renderHighlight();
    gutter.innerHTML = renderGutter();
    mcpStatus(); paintCursor(); syncEditorScroll(); paintMcpState();
    const meta = $('#mcpMeta');
    if (meta) meta.textContent = String(dev.mcp.content || '').length + ' 字符 · ' + mcpLineCount() + ' 行';
  }
  function mcpGapHTML(e) {
    if (e && e.status === 404) return icon('alert', 'sm') + '<span><b>后端没有提供 mcp.json 读写接口。</b>接口返回 404。需要 <code>GET /api/mcp/config</code> → <code>{path, exists, content}</code>，以及 <code>PUT /api/mcp/config</code> <code>{content}</code> 校验后原子写入并返回 <code>{path}</code>。当前编辑内容只是内存草稿，不会写入磁盘。</span>';
    return icon('alert', 'sm') + '<span><b>mcp.json 读取失败。</b>请求没有完成：' + esc((e && e.message) || '未知错误') + '。当前编辑内容只是内存草稿，不会写入磁盘；请检查后端连接后重试。</span>';
  }
  function touchMcpDraft(content) {
    dev.mcp.revision = (dev.mcp.revision || 0) + 1;
    if (content !== undefined) dev.mcp.content = content;
    dev.mcp.dirty = true;
  }
  async function mcpRead(auto) {
    if (dev.mcp.busy) return;
    if (mcpSavesPending > 0) { if (!auto) AS.toast('保存进行中，请稍后再读取 mcp.json', 'info', 1800); return; }
    const revisionAtRead = dev.mcp.revision || 0, savesAtRead = mcpSaveStarted;
    dev.mcp.busy = true; dev.mcp.tried = true;
    dev.mcp.state = '读取中…'; dev.mcp.stateKind = 'pending'; paintMcpState();
    try {
      const r = await AS.api('/api/mcp/config');
      dev.mcp.path = r.path || '';
      dev.mcp.loaded = true; dev.mcp.apiMissing = false;
      paintMcpPath();
      const changed = (dev.mcp.revision || 0) !== revisionAtRead || mcpSaveStarted !== savesAtRead;
      if (changed) {
        if (dev.mcp.dirty && dev.mcp.stateKind !== 'err') {
          dev.mcp.state = '读取完成，本地草稿已保留'; dev.mcp.stateKind = 'warn';
          setMcpBanner(icon('alert', 'sm') + '<span><b>已读取磁盘版本，但没有覆盖当前草稿。</b> 读取期间编辑或保存操作已开始，本地内容较新，尚未写入磁盘；请核对后再次保存。</span>', 'warn');
        }
        refreshEditor(false);
        if (!auto) AS.toast('已读取 mcp.json；当前草稿较新，未覆盖', 'info', 2400);
        return;
      }
      dev.mcp.content = typeof r.content === 'string' ? r.content : '';
      dev.mcp.dirty = false;
      dev.mcp.state = '已从后端读取'; dev.mcp.stateKind = 'ok';
      if (!r.exists && !dev.mcp.content) setMcpBanner('配置文件不存在：<code>' + esc(r.path || '路径未提供') + '</code>。输入有效配置（例如 <code>{"mcpServers":{}}</code>）后保存，后端会原子创建该文件。', 'info');
      else setMcpBanner('', '');
      refreshEditor(true);
      if (!auto) AS.toast('已读取 mcp.json', 'ok', 1600);
    } catch (e) {
      const missing = !!(e && e.status === 404);
      dev.mcp.loaded = false; dev.mcp.apiMissing = missing;
      dev.mcp.state = missing ? '后端未接入' : '读取失败'; dev.mcp.stateKind = missing ? 'warn' : 'err';
      if (!auto) AS.toast('读取失败：' + e.message, 'error');
      setMcpBanner(mcpGapHTML(e), 'warn');
      refreshEditor(false);
    } finally {
      dev.mcp.busy = false; paintMcpState();
    }
  }
  function mcpSave() {
    if (dev.mcp.apiMissing) {
      dev.mcp.state = '保存失败'; dev.mcp.stateKind = 'err';
      setMcpBanner(icon('alert', 'sm') + '<span><b>未写入磁盘。</b> 后端未提供 mcp.json 读写接口（GET /api/mcp/config 返回 404），因此不发送 PUT 请求。需要后端实现 <code>PUT /api/mcp/config</code>。</span>', 'err');
      AS.toast('mcp.json 未保存：后端未提供接口', 'error', 3200);
      paintMcpState();
      return Promise.resolve();
    }
    const content = dev.mcp.content, revision = dev.mcp.revision || 0;
    const v = validateJson(content);
    if (!v.ok) { AS.toast(v.empty ? '没有可保存的内容' : ('JSON 无效：第 ' + v.line + ' 行第 ' + v.col + ' 列'), 'warn', 3000); return Promise.resolve(); }
    mcpSaveStarted += 1; mcpSavesPending += 1;
    dev.mcp.state = '保存中…'; dev.mcp.stateKind = 'pending'; paintMcpState();
    const run = mcpSaveQueue.then(() => mcpSaveRun(content, revision));
    mcpSaveQueue = run.catch(() => {});
    return run;
  }
  async function mcpSaveRun(content, revision) {
    try {
      const r = await AS.api('/api/mcp/config', { method: 'PUT', body: { content: content } });
      dev.mcp.path = (r && r.path) || dev.mcp.path; dev.mcp.loaded = true; dev.mcp.apiMissing = false;
      const current = (dev.mcp.revision || 0) === revision && dev.mcp.content === content;
      paintMcpPath();
      if (current) {
        dev.mcp.dirty = false;
        dev.mcp.state = '已保存'; dev.mcp.stateKind = 'ok';
        setMcpBanner('', '');
        AS.toast('mcp.json 已保存', 'ok', 1800);
      } else {
        dev.mcp.dirty = true;
        dev.mcp.state = '先前版本已保存，当前修改尚未保存'; dev.mcp.stateKind = 'warn';
        setMcpBanner(icon('alert', 'sm') + '<span><b>较早版本已保存，当前草稿仍是未保存状态。</b> 保存期间内容有新的修改，或已有更新版本排队；请等待保存完成或再次保存当前内容。</span>', 'warn');
        AS.toast('已保存先前版本，当前修改尚未保存', 'warn', 3200);
      }
    } catch (e) {
      dev.mcp.state = '保存失败'; dev.mcp.stateKind = 'err';
      setMcpBanner(icon('alert', 'sm') + '<span><b>未写入磁盘。</b> 后端拒绝或未能完成保存：' + esc(e.message || '保存失败') + '。</span>', 'err');
      AS.toast('mcp.json 未保存：' + e.message, 'error', 3600);
    } finally {
      mcpSavesPending = Math.max(0, mcpSavesPending - 1);
      paintMcpState();
    }
  }
  function mcpFormat() {
    const v = validateJson(dev.mcp.content);
    if (!v.ok) { AS.toast('JSON 无效，请先修正后再格式化', 'warn'); return; }
    touchMcpDraft(JSON.stringify(v.value, null, 2) + '\n');
    refreshEditor(true);
  }
  function mcpDownload() {
    if (!String(dev.mcp.content || '').trim()) { AS.toast('没有可导出的内容', 'info'); return; }
    AS.copyTextToFile('mcp.json', dev.mcp.content, 'application/json');
    AS.toast('已导出 mcp.json 副本', 'ok');
  }
  function mcpCreateEmpty() {
    touchMcpDraft('{\n  "mcpServers": {}\n}\n');
    setMcpBanner('', ''); refreshEditor(true);
    AS.toast('已创建空配置草稿', 'ok');
  }
  function bindMcp(root) {
    $$('[data-dev-page]', root).forEach(b => b.onclick = () => goPage(b.dataset.devPage));
    const close = $('#devCloseMcp', root);
    if (close) close.onclick = closeMcp;
    const rd = $('#mcpRead', root); if (rd) rd.onclick = () => mcpRead(false);
    const sv = $('#mcpSave', root); if (sv) sv.onclick = mcpSave;
    const fm = $('#mcpFormat', root); if (fm) fm.onclick = mcpFormat;
    const dl = $('#mcpDownload', root); if (dl) dl.onclick = mcpDownload;
    const cr = $('#mcpCreate', root); if (cr) cr.onclick = mcpCreateEmpty;
    const input = $('#mcpInput', root);
    if (!input) return;
    input.oninput = () => { touchMcpDraft(input.value); refreshEditor(false); };
    input.onscroll = syncEditorScroll;
    input.onkeyup = paintCursor;
    input.onclick = paintCursor;
    input.onkeydown = e => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = input.selectionStart, en = input.selectionEnd, v = input.value;
        if (e.shiftKey) {
          const lineStart = v.lastIndexOf('\n', s - 1) + 1;
          const head = v.slice(lineStart, s);
          const m = /^ {1,2}/.exec(head);
          if (m) {
            input.value = v.slice(0, lineStart) + v.slice(lineStart + m[0].length);
            input.selectionStart = input.selectionEnd = s - m[0].length;
          }
        } else {
          input.value = v.slice(0, s) + '  ' + v.slice(en);
          input.selectionStart = input.selectionEnd = s + 2;
        }
        if (input.value !== v) { touchMcpDraft(input.value); refreshEditor(false); }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault(); mcpSave();
      }
    };
  }
  function renderMcp(main) {
    detachDevOverlay();
    main.innerHTML = '<div class="dev-view dev-mcp-view">' +
      '<div class="dev-tabstrip"><button class="dev-tab" data-dev-page="local">' + icon('server', 'sm') + '<span>本地服务</span></button>' +
        '<div class="dev-tab dev-tab-group active"><button type="button" class="dev-tab-main" aria-current="page">' + icon('file', 'sm') + '<span>mcp.json</span></button><button type="button" class="dev-tab-x" id="devCloseMcp" title="关闭标签" aria-label="关闭 mcp.json 标签">' + icon('x', 'sm') + '</button></div></div>' +
      '<div class="dev-mcp-toolbar"><span class="dev-mcp-file">' + icon('file', 'sm') + '<b>mcp.json</b><span class="dev-mcp-path" id="mcpPath" title="' + esc(dev.mcp.path || '后端未提供路径') + '">' + esc(dev.mcp.path || '路径未提供') + '</span></span>' +
        '<span class="dev-mcp-state" id="mcpSaveState">草稿</span><span class="grow"></span>' +
        '<button class="dev-tbtn" id="mcpCreate">创建空配置</button>' +
        '<button class="dev-tbtn" id="mcpRead">读取</button>' +
        '<button class="dev-tbtn" id="mcpFormat">格式化</button>' +
        '<button class="dev-tbtn" id="mcpDownload">下载副本</button>' +
        '<button class="dev-tbtn primary" id="mcpSave">保存</button>' +
      '</div>' +
      '<div class="dev-mcp-banner hidden" id="mcpBanner"></div>' +
      '<div class="dev-mcp-editor"><div class="dev-mcp-gutter" id="mcpGutter" aria-hidden="true"></div><div class="dev-mcp-code"><pre class="dev-mcp-highlight" id="mcpHighlight" aria-hidden="true"></pre><textarea class="dev-mcp-input" id="mcpInput" spellcheck="false" wrap="off" autocomplete="off" autocapitalize="off" placeholder="尚无内容：读取配置或创建空配置" aria-label="mcp.json 内容"></textarea></div></div>' +
      '<div class="dev-mcp-foot"><span class="dev-mcp-validate" id="mcpValidate"></span><span class="muted small" id="mcpCursor">行 1，列 1</span><span class="grow"></span><span class="muted small" id="mcpMeta"></span></div>' +
    '</div>';
    bindMcp(main);
    refreshEditor(true);
    setMcpBanner(dev.mcp.banner, dev.mcp.bannerKind);
    if (!dev.mcp.loaded && !dev.mcp.busy && !dev.mcp.content && !dev.mcp.tried) mcpRead(true);
  }

  /* ---------------- server settings modal ---------------- */
  function openServerSettings() {
    const st = serverState();
    const shownOn = serverTogglePending ? !!serverTogglePendingValue : st.on;
    const e = AS.engine || {};
    const s = AS.server || {};
    const rows = [
      '<div class="dev-set-row"><div class="dev-set-main"><div class="dev-set-title">本地 API</div><div class="dev-set-desc">关闭后 /v1 与 /api/chat/completions 返回 503；控制面与界面仍可用。</div></div>' +
        '<label class="switch"><input type="checkbox" class="dev-server-check" id="devModalToggle"' + (shownOn ? ' checked' : '') + ((serverTogglePending || !st.known) ? ' disabled' : '') + '><span></span></label></div>',
      '<div class="dev-kv"><span class="k">监听地址</span><span class="v">' + esc((s.host || '127.0.0.1') + ':' + (s.port || location.port || '8134')) + '</span></div>',
      '<div class="dev-kv"><span class="k">OpenAI 基础地址</span><span class="v path">' + esc(openaiBase()) + '</span></div>',
      '<div class="dev-kv"><span class="k">引擎状态</span><span class="v">' + engineState().text + '</span></div>',
      '<div class="dev-kv"><span class="k">管理模式</span><span class="v">' + managerLabel() + '</span></div>',
      '<div class="dev-kv"><span class="k">上下文长度</span><span class="v">' + esc(String((e.config || {}).context_length || state.params.context_length || '未提供')) + '</span></div>'
    ].join('');
    AS.openModal('<div class="modal-header"><h2>Server Settings</h2><button class="icon-btn" data-x>' + icon('x') + '</button></div>' +
      '<div class="modal-body dev-modal-body">' + rows + '</div>' +
      '<div class="modal-footer"><button class="btn outline" id="devModalDevSettings">' + icon('code', 'sm') + ' 开发者设置</button><button class="btn outline" id="devModalModelDefaults">模型默认设置</button><button class="btn primary" data-x>完成</button></div>', { cls: 'medium' });
    $$('#modalRoot [data-x]').forEach(b => b.onclick = () => AS.closeModal());
    const t = $('#devModalToggle'); if (t) t.onchange = () => setServerEnabled(t.checked);
    const ds = $('#devModalDevSettings'); if (ds) ds.onclick = () => { AS.closeModal(); AS.openSettings('developer'); };
    const md = $('#devModalModelDefaults'); if (md) md.onclick = () => { AS.closeModal(); AS.openSettings('model-defaults'); };
  }

  /* ---------------- public dispatch ---------------- */
  AS.renderServer = function () {
    ensureSidebarWrapper();
    const main = $('#main'); if (!main) return;
    const id = pageId();
    if (id === 'mcp') renderMcp(main);
    else if (DOCS[id]) renderDoc(main, id);
    else renderLocal(main);
  };
  AS.paintLogs = function () {
    if (prevPaintLogs) prevPaintLogs.apply(this, arguments);
    paintDevLogs();
  };

  /* app.js and other ref modules load after this one; keep one developer wrapper in the shared late-bound sidebar chain. */
  function ensureSidebarWrapper() {
    const cur = AS.renderSidebar;
    // The settings wrapper already delegates to this developer wrapper. Stacking
    // another copy around it makes the shared late-bound chain call itself.
    if (!cur || cur.__devWrapped || cur.__settingsWrapped) return;
    const wrapped = function () {
      if (state.view === 'server') { renderDevNav(); return; }
      return cur.apply(this, arguments);
    };
    wrapped.__devWrapped = true;
    AS.renderSidebar = wrapped;
  }
  function devRenderSignature(detail) {
    const e = AS.engine || {}, st = e.status || {}, lib = AS.lib || {}, server = AS.server || {};
    const shared = [enginePhase(), engineState().text, managerLabel(), modelId(), serverState().text, origin(), openaiBase(), server.base_url || '', server.base || ''];
    if (!detail) return JSON.stringify([false, shared]);
    const rows = loadedRows().map(row => {
      const meta = libFor(row.id) || {};
      return [row.id, row.owned_by || '', !!row.configured, meta.type || '', meta.name || '', Number(meta.size_bytes) || 0];
    });
    const instances = serviceInstances().map(row => [row.id, row.state, row.progress, row.managed, row.detail, row.port || '', !!dev.stopping[row.id]]);
    const libTotal = (lib.models || []).reduce((n, m) => n + (Number(m.size_bytes) || 0), 0);
    return JSON.stringify([true, shared, [
      e.ready, e.state, e.managed, e.modelId, e.loadingModel || '', e.model || '', e.error || '',
      !!e.status, st.state || '', st.message || '', st.models_url || '', (e.config || {}).engine_url || '',
      devProgressValue(e), rows, instances, !!lib.loaded, (lib.models || []).length, libTotal, lib.models || []
    ]]);
  }
  function installLateWrappers() {
    ensureSidebarWrapper();
    const lateRefresh = AS.refreshEngine;
    if (lateRefresh && !lateRefresh.__devWrapped) {
      const wrapped = async function (force) {
        const result = await lateRefresh.call(this, force);
        const id = pageId();
        if (state.view === 'server' && id !== 'mcp') {
          const sig = devRenderSignature(id === 'local');
          if (sig !== dev.lastSig) { dev.lastSig = sig; AS.renderServer(); }
        }
        return result;
      };
      wrapped.__devWrapped = true;
      AS.refreshEngine = wrapped;
    }
    if (state.view === 'server') AS.renderSidebar();
  }
  setTimeout(installLateWrappers, 0);
  window.addEventListener('load', () => { setTimeout(installLateWrappers, 0); setTimeout(installLateWrappers, 300); });

  // Server status has its own control-plane lifecycle; keep the header honest
  // even when it changes outside this tab (CLI, another window, or autostop).
  let serverStatusBusy = false;
  async function refreshServerStatus() {
    if (document.hidden || state.view !== 'server' || serverStatusBusy || serverTogglePending) return;
    serverStatusBusy = true;
    const pollEpoch = serverPollEpoch;
    try {
      const next = await AS.api('/api/server/status');
      if (pollEpoch !== serverPollEpoch || serverTogglePending) return;
      AS.server = next;
      if (state.view === 'server') syncServerUi(); // refresh endpoint text too when base_url changes
    } catch (_) { /* preserve last confirmed status during transient errors */ }
    finally { serverStatusBusy = false; }
  }
  setInterval(refreshServerStatus, 2500);

})();
