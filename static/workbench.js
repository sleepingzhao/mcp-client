"use strict";
// Only mount the visible editor. Detached controls retain partial input,
// event handlers and in-flight responses without writing data to storage.
const sessions = new Map();
let workspace;

function park() {
  const tab = workspace?.active;
  if (!tab) return;
  tab.scroll = document.querySelector(".scroll").scrollTop;
  tab.fragment.append(...byId("content").childNodes);
}
function suspendTabs() {
  park();
  workspace = null;
  paintTabs();
}
async function reloadRuntime() {
  if (!embedded) return;
  await switchServer("default");
  workspace?.tabs.forEach((tab) => tab.onRestart());
}
function syncTabs(scope) {
  suspendTabs();
  workspace = sessions.get(server);
  if (!workspace || workspace.scope !== scope) {
    workspace = { scope, tabs: [], active: null };
    sessions.set(server, workspace);
  }
  workspace.tabs = workspace.tabs.filter((tab) =>
    tools.some(
      (t) =>
        t.name === tab.tool.name &&
        t.background === tab.tool.background &&
        pretty(t.input_schema) === pretty(tab.tool.input_schema) &&
        pretty(t.origin) === pretty(tab.tool.origin),
    ),
  );
  const selected = workspace.tabs.includes(workspace.active)
    ? workspace.active
    : workspace.tabs[0];
  workspace.active = null;
  if (selected) activate(selected);
  else if (tools.length) openTab(tools[0]);
  else renderToolList();
}
function openTab(tool, initial, duplicate = false) {
  if (!workspace) return;
  const matches = workspace.tabs.filter((tab) => tab.tool.name === tool.name);
  if (!duplicate && matches.length)
    return activate(
      matches.includes(workspace.active) ? workspace.active : matches[0],
    );
  let number = 1;
  while (matches.some((t) => t.number === number)) number++;
  const tab = {
    tool,
    number,
    scope: workspace.scope,
    fragment: document.createDocumentFragment(),
  };
  workspace.tabs.push(tab);
  activate(tab, initial);
}
function activate(tab, initial) {
  dismissRail();
  if (workspace.active === tab) return;
  park();
  workspace.active = tab;
  currentTool = tools.find((t) => t.name === tab.tool.name);
  renderToolList();
  if (tab.fragment.childNodes.length) {
    byId("content").replaceChildren(tab.fragment);
    byId("description").textContent = currentTool.description;
  } else renderDetail(currentTool, initial, tab);
  paintTabs();
  document.querySelector(".scroll").scrollTop = tab.scroll || 0;
}
function paintTabs() {
  const strip = byId("tabStrip");
  strip.replaceChildren();
  strip.hidden = !workspace?.tabs.length;
  if (strip.hidden) return;
  const { tabs, active } = workspace;
  for (const tab of tabs) {
    const item = element("span", null, tab === active ? "current" : "");
    const name = tab.tool.name + (tab.number > 1 ? " · " + tab.number : "");
    const select = button(name, () => activate(tab));
    select.title = name;
    if (tab === active) select.setAttribute("aria-current", "page");
    if (tab.busy) select.prepend("… ");
    item.append(select);
    if (tabs.length > 1) {
      const close = button("×", () => {
        const i = tabs.indexOf(tab);
        tabs.splice(i, 1);
        if (active === tab) activate(tabs[Math.min(i, tabs.length - 1)]);
        else paintTabs();
      });
      close.setAttribute("aria-label", "关闭 " + name);
      close.disabled = !!tab.busy;
      item.append(close);
    }
    strip.append(item);
  }
  const add = button("", () => openTab(currentTool, undefined, true), "icon");
  add.innerHTML = icon("plus");
  add.title = "在新标签打开当前工具";
  add.setAttribute("aria-label", add.title);
  strip.append(add);
  strip
    .querySelector(".current")
    ?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
installFinder(() => [
  ...(mounted
    ? [
        {
          label: "返回生成器",
          detail: "工作区",
          kind: "cube",
          run: () => byId("backToGenerator").click(),
        },
      ]
    : []),
  ...tools.map((t) => ({
    label: t.name,
    keywords: [t.description, t.origin?.source, t.origin?.tool].join(" "),
    detail: t.origin?.source || "工具",
    kind: "static",
    run: () => openTab(t),
  })),
  ...Array.from(document.querySelectorAll("#servers button"), (b) => ({
    label: b.dataset.name,
    detail: "连接",
    kind: "server",
    run: () => b.click(),
  })),
  ...Array.from(
    document.querySelectorAll(".rail .nav[data-i]:not(#profileBtn)"),
    (b) => ({
      label: b.textContent.trim(),
      detail: "调试",
      kind: b.dataset.i,
      run: () => b.click(),
    }),
  ),
  ...(embedded
    ? []
    : [
        { label: "新建连接", detail: "操作", kind: "plus", run: newConnection },
        {
          label: "已保存的配置",
          detail: "操作",
          kind: "folder",
          run: toggleManagePanel,
        },
      ]),
  ...(currentTool
    ? [
        {
          label: "新标签打开当前工具",
          kind: "plus",
          detail: "操作",
          run: () => openTab(currentTool, undefined, true),
        },
      ]
    : []),
]);

function diagnosis(row) {
  const message = String(payload(row.result) ?? "");
  const marker = message.match(
    /\[(HTTP|ENV|NETWORK|PARAM|PLACEHOLDER|RESPONSE|SQL|PROXY|POLL)\]\s+(.+)/,
  );
  const detail = marker?.[2];
  if (row.kind === "local") return ["参数有误 · 未发送", message];
  if (row.kind === "connection")
    return [
      "连接异常",
      "检查服务进程和连接地址。超时后请先确认服务端是否已执行。",
    ];
  if (row.kind === "cancel")
    return ["已取消等待", message || "服务端可能仍在执行，请先确认处理状态。"];
  if (marker?.[1] === "POLL") return ["异步任务未完成", detail, "polling"];
  if (marker?.[1] === "PROXY") return ["上游 MCP 服务异常", detail, "proxy"];
  if (marker?.[1] === "SQL") return ["数据库查询未完成", detail, "sql"];
  if (marker?.[1] === "RESPONSE")
    return ["响应处理失败", detail, "response_path"];
  if (marker?.[1] === "ENV")
    return [
      "缺少环境变量 · 未执行请求",
      "请为当前环境设置 " +
        (embedded && parent !== window
          ? "MCP_" + parent.document.getElementById("client").dataset.env + "_"
          : "") +
        detail +
        "，然后重启服务。",
      "variables",
    ];
  if (marker?.[1] === "PLACEHOLDER")
    return [
      "模板参数不存在",
      "检查配置中的 {" + detail + "} 与工具参数名是否一致。",
      "url",
    ];
  if (marker?.[1] === "NETWORK")
    return ["上游连接异常", detail + "，请检查地址、网络和超时设置。", "url"];
  if (marker?.[1] === "HTTP") {
    const code = Number(detail.split(" ")[0]);
    const help = {
      401: "上游拒绝认证。检查 Headers 中的认证方式和凭据。",
      403: "上游拒绝访问。检查凭据权限和接口访问范围。",
      404: "上游未找到资源。核对 URL、路径参数和资源编号。",
      429: "请求过于频繁，请稍后再试。",
    };
    return [
      code ? "HTTP " + code + " · 上游响应" : "HTTP 响应异常",
      help[code] ||
        (code >= 500
          ? "上游服务异常，请检查服务日志。"
          : code
            ? "检查请求方法、参数与接口约定。"
            : detail),
      [401, 403].includes(code) ? "headers" : "url",
    ];
  }
  if (
    row.kind === "params" ||
    marker?.[1] === "PARAM" ||
    /validation error|invalid (arguments|params)|input validation/i.test(
      message,
    )
  )
    return [
      "参数校验失败",
      "检查" +
        (marker?.[1] === "PARAM" ? " " + detail + " " : "") +
        "必填项、类型和取值范围。",
    ];
  return [
    row.kind === "protocol" ? "MCP 协议异常" : "MCP 工具执行失败",
    "展开详情查看服务返回的信息，或在协议日志中核对调用过程。",
    "url",
  ];
}

function highlighted(text, query, cls) {
  const span = element("span", null, cls);
  const index = query ? text.toLowerCase().indexOf(query) : -1;
  if (index < 0) span.textContent = text;
  else
    span.append(
      text.slice(0, index),
      element("mark", text.slice(index, index + query.length)),
      text.slice(index + query.length),
    );
  return span;
}

function jsonTree(value, query, expanded, copyPath, base = "$") {
  // Limit DOM growth even for a small JSON string containing thousands of objects.
  let budget = 1800;
  function branch(v, key, path, depth, include) {
    if (--budget < 0 || depth > 64) throw new RangeError();
    const array = Array.isArray(v),
      group = v !== null && typeof v === "object";
    const label = key === null ? "$" : key;
    const text = group ? "" : JSON.stringify(v);
    const match =
      include ||
      label.toLowerCase().includes(query) ||
      text.toLowerCase().includes(query);
    if (!group && !match) return null;
    const node = element(group ? "details" : "div", null, "branch");
    const line = element(group ? "summary" : "div", null, "leaf");
    const name = element("button", null, "path");
    name.append(highlighted(label || '""', query, "key"));
    name.title = "复制路径 " + path;
    name.setAttribute("aria-label", name.title);
    name.onclick = (e) => {
      e.preventDefault();
      copyPath(path, v);
    };
    line.append(name);
    node.append(line);
    if (!group) {
      line.append(
        ": ",
        highlighted(text, query, typeof v === "string" ? "value" : "number"),
      );
    } else {
      const entries = Object.entries(v);
      line.append(
        element(
          "span",
          array ? " [" + entries.length + "]" : " {" + entries.length + "}",
          "muted",
        ),
      );
      node.open = !!query || (expanded ?? depth < 3);
      for (const [k, child] of entries) {
        const suffix = array
          ? "[" + k + "]"
          : /^[A-Za-z_$][\w$]*$/.test(k)
            ? "." + k
            : "[" + JSON.stringify(k) + "]";
        const nested = branch(child, k, path + suffix, depth + 1, match);
        if (nested) node.append(nested);
      }
      if (!match && node.childElementCount === 1) return null;
    }
    return node;
  }
  return (
    branch(value, null, base, 0, false) ||
    element("span", "没有匹配的字段或值", "muted")
  );
}

function createViewer(root, copy, tool) {
  const bar = element("div", null, "viewBar");
  const search = element("input"),
    notice = element("span", null, "pathNotice");
  search.type = "search";
  search.placeholder = "搜索字段或值";
  search.setAttribute("aria-label", search.placeholder);
  notice.setAttribute("role", "status");
  let raw, tree, original, expanded, timer, focus, tableMode, page;
  const picked = element("div", null, "picked");
  const selectedPath = element("code");
  const zoom = button("只看此处", () => {
    focus = focus ? null : selection;
    page = 0;
    search.value = "";
    draw();
  });
  let selection;
  const usePath = button("用于响应", () =>
    parent.postMessage(
      {
        type: "mcp-edit",
        tool: tool.name,
        field: "response_path",
        path: selection.path,
      },
      location.origin,
    ),
  );
  const copyValue = button("复制值", () =>
    write(
      typeof selection.value === "string"
        ? selection.value
        : pretty(selection.value),
      false,
      "已复制字段值",
    ),
  );
  picked.append(selectedPath, zoom, copyValue, usePath);
  picked.hidden = true;
  function pick(path, value) {
    selection = { path, value };
    selectedPath.textContent = path;
    picked.hidden = false;
    zoom.textContent = focus ? "完整结果" : "只看此处";
    usePath.hidden = !(
      embedded &&
      window !== parent &&
      tree &&
      Object.hasOwn(tree, "status") &&
      Object.hasOwn(tree, "data") &&
      path !== "$"
    );
    write(path, true);
  }
  const table = button("表格", () => {
    tableMode = true;
    raw = false;
    page = 0;
    draw();
  });
  const view = button("树形", () => {
    tableMode = false;
    raw = false;
    draw();
  });
  const source = button("原始", () => {
    tableMode = false;
    raw = true;
    draw();
  });
  source.title = "查看 MCP CallToolResult";
  const fold = button("", () => {
    const open = !root.querySelector("details[open]");
    expanded = open;
    root.querySelectorAll("details").forEach((d) => (d.open = open));
    fold.textContent = open ? "全部折叠" : "全部展开";
  });
  const modes = element("div", null, "viewModes");
  modes.append(view, table, source);
  bar.append(modes, search, fold);
  bar.hidden = true;
  root.before(bar, picked);
  root.after(notice);
  async function write(text, path = false, message = "已复制完整结果") {
    try {
      await navigator.clipboard.writeText(text);
      notice.textContent = path ? "已复制 " + text : message;
      clearTimeout(timer);
      timer = setTimeout(() => (notice.textContent = ""), 2300);
    } catch {
      if (path) window.prompt("请复制字段路径", text);
      else {
        window.prompt("请复制结果", text);
      }
    }
  }
  copy.onclick = () =>
    write(raw ? original : pretty(focus ? focus.value : tree));
  function draw() {
    const data = recordsFor(focus ? focus.value : tree);
    if (!data) tableMode = false;
    table.hidden = !data;
    table.setAttribute("aria-pressed", String(tableMode));
    view.setAttribute("aria-pressed", String(!raw && !tableMode));
    source.setAttribute("aria-pressed", String(raw));
    search.hidden = raw;
    fold.hidden = raw || tableMode;
    picked.hidden = raw || !selection;
    zoom.textContent = focus ? "完整结果" : "只看此处";
    root.replaceChildren();
    root.scrollTop = 0;
    root.classList.toggle("tableResult", tableMode);
    if (tableMode) {
      drawTable(
        root,
        data,
        search.value,
        page,
        (n) => {
          page = n;
          draw();
        },
        tool.name,
      );
      return;
    }
    if (raw) {
      const pre = element("pre");
      if (original.length < 100000) pre.innerHTML = tintJSON(original);
      else pre.textContent = original;
      root.append(pre);
      return;
    }
    try {
      root.append(
        jsonTree(
          focus ? focus.value : tree,
          search.value.trim().toLowerCase(),
          expanded,
          pick,
          focus?.path,
        ),
      );
      fold.disabled = !root.querySelector("details");
      fold.textContent = root.querySelector("details[open]")
        ? "全部折叠"
        : "全部展开";
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      raw = true;
      view.disabled = true;
      notice.textContent = "结果较大，已切换到原始视图";
      draw();
    }
  }
  root.addEventListener(
    "toggle",
    () => {
      fold.textContent = root.querySelector("details[open]")
        ? "全部折叠"
        : "全部展开";
    },
    true,
  );
  search.oninput = () => {
    page = 0;
    draw();
  };
  function reset() {
    picked.hidden = true;
    focus = selection = null;
    bar.hidden = copy.hidden = true;
    root.className = "result codebox";
    root.textContent = "执行中…";
    notice.textContent = search.value = "";
    clearTimeout(timer);
    tree = original = expanded = undefined;
    raw = tableMode = false;
    page = 0;
  }
  function show(row, rawResult) {
    reset();
    original = pretty(rawResult ?? row.result);
    if (row.failed) {
      raw = true;
      const [title, advice, field] = diagnosis(row);
      root.className = "result codebox failure";
      root.replaceChildren(
        element("strong", title, "err-text"),
        element("p", advice),
      );
      if (row.kind !== "local") {
        copy.hidden = false;
        const more = element("details");
        more.append(
          element("summary", "查看请求与错误"),
          element(
            "pre",
            pretty(mask({ 工具: tool.name, 参数: row.args, 错误: row.result })),
          ),
        );
        root.append(more);
      }
      if (field && embedded && window !== parent) {
        root.append(
          button(
            "返回配置",
            () =>
              parent.postMessage(
                { type: "mcp-edit", tool: tool.name, field },
                location.origin,
              ),
            "link",
          ),
        );
      }
      return;
    }
    tree = row.result?.structuredContent ?? payload(row.result);
    bar.hidden = copy.hidden = false;
    const model = recordsFor(tree);
    view.disabled = original.length > 500000;
    tableMode = !!model && (model.declared || view.disabled);
    raw = view.disabled && !tableMode;
    if (raw) notice.textContent = "结果较大，已切换到原始视图";
    draw();
  }
  return { show, reset };
}
