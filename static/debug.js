"use strict";
const byId = (id) => document.getElementById(id);
const embedded = location.pathname === "/debug";
let server = "default";
const pretty = (v) => JSON.stringify(v, null, 2);
function element(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(text, fn, cls) {
  const btn = element("button", text, cls);
  btn.onclick = async () => {
    try {
      await fn();
    } catch (e) {
      alert(e.message);
    }
  };
  return btn;
}
const post = (op, data = {}) =>
  api("/api/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
async function servers() {
  if (embedded) return;
  const data = await api("/api/servers");
  byId("servers").replaceChildren(
    ...data.servers.map((s) =>
      button(
        (s.connected ? "● " : "○ ") + s.name,
        () => switchServer(s.name),
        s.name === server ? "activeServer" : "",
      ),
    ),
  );
}
async function switchServer(name) {
  server = name;
  clearTools();
  byId("serverKey").value = name;
  if (!embedded) {
    const cur = await api("/api/current-config");
    if (server !== name) return;
    if (cur.ok) applyConfig(cur.config);
    const profiles = await api("/api/profiles");
    if (server !== name) return;
    currentProfileName = Object.hasOwn(profiles.profiles, name) ? name : null;
    await refreshProfiles();
    await servers();
  }
  const status = await api("/api/status");
  if (server !== name) return;
  if (status.connected) {
    setStatus("on", "已连接 · " + name);
    await refreshTools();
  } else showError("连接已断开", status.error || "请重新连接");
}
async function disconnect() {
  const target = server;
  await post("disconnect");
  if (target === server) clearTools();
  await servers();
}
setInterval(async () => {
  const target = server;
  if (!byId("statusBadge").classList.contains("on")) return;
  try {
    const data = await api("/api/status");
    if (target !== server || data.connected) return;
    clearTools();
    if (
      !embedded &&
      byId("retry").checked &&
      byId("serverKey").value === target
    ) {
      byId("retry").checked = false;
      const cur = await api("/api/current-config");
      if (cur.ok && server === target) {
        applyConfig(cur.config);
        await connectMCP();
        return;
      }
    }
    showError("连接已断开", data.error || "请重新启动");
  } catch (e) {
    showError("检查失败", e.message);
  }
}, 15000);

// Each widget returns a typed reader. Never interpret a schema as HTML.
function widget(root, name, schema, required, value, defs, depth = 0) {
  if (schema.$ref) schema = defs[schema.$ref.split("/").pop()] || {};
  const alternatives = (schema.anyOf || []).filter((s) => s.type !== "null");
  if (alternatives.length === 1) schema = { ...schema, ...alternatives[0] };
  const type = alternatives.length > 1 ? "json" : schema.type || "json";
  const field = element("div", null, "field");
  root.append(field);
  const label = element(
    "label",
    name +
      (required ? " *" : "") +
      " · " +
      type +
      (schema.description ? " — " + schema.description : ""),
  );
  field.append(label);
  const box = element("div");
  field.append(box);
  let read;
  if (type === "object" && schema.properties && depth < 6) {
    box.className = "nested";
    read = fields(box, schema, value || {}, defs, depth + 1);
  } else if (type === "array" && depth < 6) {
    box.className = "nested";
    const entries = new Map();
    function add(v) {
      const row = element("div");
      box.append(row);
      entries.set(
        row,
        widget(row, "项", schema.items || {}, true, v, defs, depth + 1),
      );
      row.append(
        button("移除", () => {
          entries.delete(row);
          row.remove();
        }),
      );
    }
    (Array.isArray(value) ? value : []).forEach(add);
    box.append(button("＋ 添加项", () => add()));
    read = (partial) => [...entries.values()].map((fn) => fn(partial));
  } else {
    const complex = !["integer", "number", "string", "boolean"].includes(type);
    const input = element(
      schema.enum ? "select" : complex ? "textarea" : "input",
    );
    box.append(input);
    if (schema.enum) {
      for (const item of schema.enum)
        input.add(new Option(String(item), JSON.stringify(item)));
      if (value != null) input.value = JSON.stringify(value);
      read = () => JSON.parse(input.value);
    } else if (type === "boolean") {
      input.type = "checkbox";
      input.checked = value ?? schema.default ?? false;
      read = () => input.checked;
    } else {
      const numeric = type === "number" || type === "integer";
      if (numeric) {
        input.type = "number";
        input.step = type === "integer" ? "1" : "any";
      }
      if (schema.format === "date-time") input.type = "datetime-local";
      const initial = value ?? schema.default;
      if (initial != null) {
        if (input.type === "datetime-local") {
          const date = new Date(initial);
          if (!Number.isNaN(date.getTime()))
            input.value = new Date(+date - date.getTimezoneOffset() * 60000)
              .toISOString()
              .slice(0, 19);
        } else input.value = complex ? pretty(initial) : initial;
      }
      read = (partial) => {
        if (partial && !input.value) return undefined;
        if (!input.value && required) throw Error(name + " 为必填项");
        if (numeric) {
          if (!input.value || !input.validity.valid)
            throw Error(name + " 数字格式不正确");
          return input.valueAsNumber;
        }
        if (input.type === "datetime-local")
          return new Date(input.value).toISOString();
        return complex ? JSON.parse(input.value) : input.value;
      };
    }
  }
  if (required) return read;
  const enabled = element("input");
  enabled.type = "checkbox";
  enabled.checked = value !== undefined;
  label.prepend(enabled);
  const update = () => (box.hidden = !enabled.checked);
  enabled.onchange = update;
  update();
  return (partial) => (enabled.checked ? read(partial) : undefined);
}
function fields(root, schema, initial, defs, depth) {
  const readers = Object.entries(schema.properties || {}).map(([k, s]) => [
    k,
    widget(root, k, s, schema.required?.includes(k), initial[k], defs, depth),
  ]);
  return (partial) =>
    Object.fromEntries(
      readers
        .map(([k, read]) => [k, read(partial)])
        .filter(([, v]) => v !== undefined),
    );
}

const historyRows = [],
  cases = [];
let baseline;
function mask(v) {
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        /password|token|credential|secret|cookie|authorization|api[-_]?key/i.test(
          k,
        )
          ? "***"
          : mask(x),
      ]),
    );
  return typeof v === "string"
    ? v.replace(
        /(bearer\s+|(?:authorization|token|password|secret|cookie|api[-_]?key)["']?\s*[:=]\s*)[^\r\n,;&]+/gi,
        "$1***",
      )
    : v;
}
async function invoke(name, args, id) {
  const start = performance.now(),
    key = server;
  let data;
  try {
    data = await post("call", { name, arguments: args, id });
  } catch (e) {
    data = { error: e.message };
  }
  const record = {
    server: key,
    name,
    args,
    time: new Date().toLocaleString(),
    ms: Math.round(performance.now() - start),
    failed: !data.ok || data.result?.isError,
    result: data.result ?? data.error,
  };
  historyRows.unshift(mask(record));
  historyRows.length = Math.min(historyRows.length, 60);
  return record;
}
function renderDetail(t, initial) {
  const schema = t.input_schema || {};
  byId("content").innerHTML =
    '<div class="card"><h2 id="title"></h2><p id="description" class="muted"></p><div class="bar" id="modeBar"></div></div><div class="card"><div id="form"></div><div class="field"><textarea id="raw" rows="10" hidden></textarea></div><div class="bar" id="runBar"></div></div><div class="card"><div id="summary" class="bar"></div><pre class="result" id="result">尚未执行</pre></div>';
  byId("title").textContent = t.name;
  byId("description").textContent = t.description;
  const raw = byId("raw"),
    form = byId("form"),
    result = byId("result"),
    summary = byId("summary");
  let read, id;
  function draw(values) {
    form.replaceChildren();
    const get = fields(form, schema, values, schema.$defs || {}, 0);
    const extra = Object.fromEntries(
      Object.entries(values).filter(
        ([k]) => !Object.hasOwn(schema.properties || {}, k),
      ),
    );
    read = (partial) => ({ ...extra, ...get(partial) });
  }
  draw(initial || {});
  const parse = () => {
    const v = JSON.parse(raw.value);
    if (!v || Array.isArray(v) || typeof v !== "object")
      throw Error("需要 JSON 对象");
    return v;
  };
  function json() {
    if (!raw.hidden) return;
    raw.value = pretty(read(true));
    raw.hidden = false;
    form.hidden = true;
  }
  byId("modeBar").append(
    button("表单", () => {
      if (!raw.hidden) {
        draw(parse());
        raw.hidden = true;
        form.hidden = false;
      }
    }),
    button("JSON", json),
    button("复制结果", () => navigator.clipboard.writeText(result.textContent)),
  );
  if (initial) {
    json();
    raw.value = pretty(initial);
  }
  const cancel = button("取消", () => post("cancel", { id }));
  cancel.disabled = true;
  const execute = button(
    "执行",
    async () => {
      const args = raw.hidden ? read() : parse();
      id = crypto.randomUUID();
      execute.disabled = true;
      cancel.disabled = false;
      result.textContent = "执行中…";
      try {
        const row = await invoke(t.name, args, id);
        summary.textContent =
          (row.failed ? "失败" : "成功") + " · " + row.ms + " ms";
        result.textContent = pretty(row.result);
        result.className = "result" + (row.failed ? " err-text" : "");
      } finally {
        execute.disabled = false;
        cancel.disabled = true;
      }
    },
    "primary",
  );
  byId("runBar").append(execute, cancel);
}
function replay(row) {
  if (pretty(row.args).includes("***")) throw Error("请载入并补全脱敏参数");
  return invoke(row.name, row.args, crypto.randomUUID());
}
async function panel(mode) {
  const modal = byId("panel"),
    root = byId("rows");
  root.replaceChildren();
  byId("panelTitle").textContent = {
    trace: "协议日志",
    history: "历史与测试 · 当前页面",
    info: "服务能力",
  }[mode];
  if (!modal.open) modal.showModal();
  const show = (v) =>
    root.append(
      element("pre", typeof v === "string" ? v : pretty(v), "result"),
    );
  if (mode === "trace") {
    root.append(button("刷新", () => panel(mode)));
    const data = await api("/api/trace");
    show(
      data.rows
        .map(
          (r) =>
            new Date(r.time * 1000).toLocaleTimeString() +
            " " +
            r.direction +
            " " +
            r.message,
        )
        .join("\n"),
    );
  } else if (mode === "info") {
    const status = await api("/api/status");
    show(status.info);
    for (const kind of ["resources", "prompts"]) {
      if (!status.info?.capabilities?.[kind]) continue;
      const list = await post(kind);
      if (!list.ok) show(list.error);
      for (const item of list.result?.[kind] || []) {
        root.append(
          button(kind + " · " + item.name, async () => {
            const data =
              kind === "resources"
                ? await post("read", { uri: item.uri })
                : await post("prompt", {
                    name: item.name,
                    arguments: JSON.parse(
                      prompt(
                        "参数 JSON " + pretty(item.arguments || []),
                        "{}",
                      ) || "{}",
                    ),
                  });
            show(data.result ?? data.error);
          }),
        );
      }
    }
  } else {
    root.append(
      button(
        "运行当前服务的测试 (" +
          cases.filter((c) => c.server === server).length +
          ")",
        async () => {
          const key = server;
          for (const c of cases.filter((c) => c.server === key)) {
            if (server !== key) break;
            const r = await replay(c);
            show(
              c.name +
                " · " +
                r.ms +
                " ms · " +
                (pretty(mask(r.result)) === pretty(c.result) &&
                r.failed === c.failed
                  ? "通过"
                  : "响应不同"),
            );
          }
        },
      ),
      button("清空历史", () => {
        historyRows.length = 0;
        baseline = null;
        panel(mode);
      }),
      button("清空用例", () => {
        cases.length = 0;
        panel(mode);
      }),
    );
    show("以保存时的响应为预期值。脱敏参数需重新填写，重放会产生真实请求。");
    for (const row of historyRows) {
      const bar = element("div", null, "bar");
      bar.append(
        element(
          "strong",
          row.server +
            " / " +
            row.name +
            " · " +
            row.time +
            " · " +
            row.ms +
            " ms",
          row.failed ? "err-text" : "ok-text",
        ),
      );
      if (row.server === server)
        bar.append(
          button("载入", () => {
            const tool = tools.find((t) => t.name === row.name);
            if (!tool) throw Error("工具不存在");
            modal.close();
            currentTool = tool;
            renderToolList();
            renderDetail(tool, row.args);
          }),
          button("重放", async () => {
            await replay(row);
            panel(mode);
          }),
          button("存为用例", () => {
            cases.push(row);
            panel(mode);
          }),
        );
      bar.append(
        button("设为基准", () => {
          baseline = row;
          panel(mode);
        }),
      );
      if (baseline && baseline !== row)
        bar.append(
          button("对比", () => {
            const a = pretty(baseline.result).split("\n"),
              b = pretty(row.result).split("\n");
            const diff = Array.from(
              { length: Math.max(a.length, b.length) },
              (_, i) =>
                a[i] === b[i]
                  ? ""
                  : "- " + (a[i] ?? "") + "\n+ " + (b[i] ?? ""),
            ).filter(Boolean);
            bar.after(element("pre", diff.join("\n") || "相同", "result"));
          }),
        );
      root.append(bar);
      show({ arguments: row.args, result: row.result });
    }
  }
}
