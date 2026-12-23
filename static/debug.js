"use strict";
const byId = (id) => document.getElementById(id);
const embedded = ["/debug", "/client/debug"].includes(location.pathname);
const mounted = location.pathname === "/client/";
const inGenerator = mounted && window !== parent;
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
    ...data.servers.map((s) => {
      const b = button(
        "",
        () => switchServer(s.name),
        s.name === server ? "active" : "",
      );
      b.dataset.name = s.name;
      b.append(
        element("i", null, s.connected ? "dot live" : "dot"),
        element("span", s.name),
      );
      return b;
    }),
  );
  if (inGenerator)
    parent.postMessage(
      {
        type: "client-count",
        count: data.servers.filter((s) => s.connected).length,
      },
      location.origin,
    );
  return data.servers;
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
  sessions.delete(target);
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
    if (inGenerator) await servers();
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
    read = (partial) => {
      if (!partial && entries.size < schema.minItems)
        throw Error(name + " 至少需要 " + schema.minItems + " 项");
      if (!partial && entries.size > schema.maxItems)
        throw Error(name + " 最多允许 " + schema.maxItems + " 项");
      return [...entries.values()].map((fn) => fn(partial));
    };
  } else {
    const complex = !["integer", "number", "string", "boolean"].includes(type);
    const input = element(
      schema.enum ? "select" : complex ? "textarea" : "input",
    );
    box.append(input);
    if (schema.minimum != null) input.min = schema.minimum;
    if (schema.maximum != null) input.max = schema.maximum;
    if (schema.minLength != null) input.minLength = schema.minLength;
    if (schema.maxLength != null) input.maxLength = schema.maxLength;
    input.addEventListener("input", () =>
      input.removeAttribute("aria-invalid"),
    );
    function invalid(msg) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
      throw Error(name + " " + msg);
    }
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
        if (!input.value && required) invalid("为必填项");
        if (input.validity.rangeUnderflow) invalid("不能小于 " + input.min);
        if (input.validity.rangeOverflow) invalid("不能大于 " + input.max);
        if (input.validity.tooShort || input.validity.tooLong)
          invalid("长度不符合要求");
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

const historyRows = [];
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
async function invoke(name, args, id, scope, raw = false) {
  const start = performance.now(),
    key = server;
  let data;
  try {
    data = await post("call", { name, arguments: args, id, scope, raw });
  } catch (e) {
    data = { error: e.message, kind: "connection" };
  }
  const record = {
    scope: data.scope,
    server: key,
    name,
    args,
    time: new Date().toLocaleString(),
    ms: Math.round(performance.now() - start),
    kind: data.kind,
    failed: !data.ok || data.result?.isError,
    result: data.result ?? data.error,
  };
  historyRows.unshift(mask(record));
  historyRows.length = Math.min(historyRows.length, 60);
  return { ...record, rawResult: data.rawResult };
}
function renderDetail(t, initial, tab) {
  const schema = t.input_schema || {};
  byId("content").innerHTML = `
  <div class="hero"><span class="emblem">${icon("static")}</span><div class="heading"><h2 id="title"></h2><p id="description"></p></div></div>
  <section class="block"><div class="section-title"><h2>输入参数</h2><div id="modeBar"></div></div>
  <div id="form"></div><textarea aria-label="JSON 参数" id="raw" rows="7" hidden></textarea>
  <div class="bar" id="runBar"></div></section>
  <section class="block output"><div class="section-title"><h2>执行结果</h2><div id="summary" class="bar"></div><button id="copyResult" class="icon" aria-label="复制结果" title="复制结果">${icon("copy")}</button></div>
  <div class="result codebox" id="result">尚未执行</div></section>`;
  byId("title").textContent = t.name;
  byId("description").textContent = t.description;
  if (t.origin)
    byId("description").after(
      element(
        "p",
        "上游 · " + t.origin.source + " / " + t.origin.tool,
        "originLabel",
      ),
    );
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
  if (!form.childElementCount) form.append(element("p", "无需参数", "muted"));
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
  );
  const viewer = createViewer(result, byId("copyResult"), t);
  tab.onRestart = () => {
    if (!tab.busy) {
      viewer.reset();
      result.textContent = "配置已更新，请确认参数后执行";
      summary.replaceChildren();
    }
  };
  if (initial) {
    json();
    raw.value = pretty(initial);
  }
  const cancel = button("取消", () => post("cancel", { id }));
  cancel.disabled = true;
  tab.showResult = (row, rawResult) => {
    summary.textContent =
      (row.failed ? "失败" : "成功") + " · " + row.ms + " ms";
    viewer.show(row, rawResult);

    if (row.scope) {
      const save = button("保存为用例", () => saveSnapshot(mask(row)));
      save.id = "saveSnapshot";
      summary.append(save);
    }
  };
  async function run(background) {
    let args;
    try {
      args = raw.hidden ? read() : parse();
    } catch (e) {
      summary.textContent = "参数有误";
      viewer.show({
        failed: true,
        kind: "local",
        result:
          e instanceof SyntaxError
            ? "JSON 格式不正确，请检查引号、逗号和括号。"
            : e.message,
      });
      return;
    }
    if (background) {
      const target = server;
      launch.disabled = true;
      try {
        const response = await post("job-start", {
          name: t.name,
          scope: tab.scope,
          arguments: args,
          timeout: t.background ? 3600 : 900,
        });
        if (!response.ok) throw Error(response.error);
        if (server === target && workspace?.scope === tab.scope) showJobs();
      } finally {
        launch.disabled = false;
      }
      return;
    }
    id = crypto.randomUUID();
    execute.disabled = true;
    cancel.disabled = false;
    summary.replaceChildren();
    viewer.reset();
    tab.busy = true;
    paintTabs();
    try {
      const { rawResult, ...row } = await invoke(
        t.name,
        args,
        id,
        tab.scope,
        true,
      );
      tab.showResult(row, rawResult);
    } finally {
      tab.busy = false;
      paintTabs();
      execute.disabled = false;
      cancel.disabled = true;
    }
  }
  const execute = button(
    "执行",
    () => run(false),
    t.background ? "soft" : "primary",
  );
  const launch = button(
    "后台执行",
    () => run(true),
    t.background ? "primary" : "link",
  );
  launch.title = "可关闭标签页，稍后在后台任务查看结果";
  execute.title = "在此等待，最长 60 秒";
  (t.background ? launch : execute).insertAdjacentHTML(
    "afterbegin",
    icon("play"),
  );
  byId("runBar").append(
    ...(t.background ? [launch, execute] : [execute, launch]),
    cancel,
  );
}
function replay(row) {
  if (pretty(row.args).includes("***")) throw Error("请载入并补全脱敏参数");
  return invoke(row.name, row.args, crypto.randomUUID(), row.scope);
}
async function panel(mode) {
  const modal = byId("panel"),
    root = byId("rows");
  root.replaceChildren();
  modal.toggleAttribute("data-protect-edits", mode === "save");
  byId("panelTitle").textContent = {
    trace: "协议日志",
    history: "调用历史",
    library: "本地用例库",
    save: "保存回归用例",
    info: "服务能力",
  }[mode];
  dismissRail();
  if (!modal.open) modal.showModal();
  const show = (v) =>
    root.append(
      element("pre", typeof v === "string" ? v : pretty(v), "result"),
    );
  if (mode === "library") {
    try {
      await library(root);
    } catch (error) {
      root.textContent = error.message;
    }
    return;
  }
  if (mode === "save") return;
  if (mode === "trace") {
    // Keep the output mounted while refreshing, even on a slow connection.
    const log = element("pre", "暂无协议日志", "result");
    log.setAttribute("role", "status");
    const reload = button("刷新", update);
    root.append(reload, log);
    async function update() {
      reload.disabled = true;
      try {
        const data = await api("/api/trace");
        if (!data.ok) throw Error(data.error);
        log.textContent =
          data.rows
            .map((r) =>
              [
                new Date(r.time * 1000).toLocaleTimeString(),
                r.direction,
                r.message,
              ].join(" "),
            )
            .join("\n") || "暂无协议日志";
      } catch (error) {
        log.textContent = error.message;
      } finally {
        reload.disabled = false;
      }
    }
    await update();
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
      button("本地用例库", () => panel("library")),
      button("清空历史", () => {
        historyRows.length = 0;
        baseline = null;
        panel(mode);
      }),
    );
    show("历史仅保存在当前页面。重放会发送真实请求。");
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
            openTab(tool, row.args, true);
          }),
          button("重放", async () => {
            await replay(row);
            panel(mode);
          }),
          button("存为用例", () => saveSnapshot(row)),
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

// Compare JSON text as data, retaining all other MCP result metadata.
function payload(value) {
  if (!value?.content || !Array.isArray(value.content)) return value;
  function parseContent(v) {
    if (v.type !== "text") return v;
    try {
      return { ...v, text: JSON.parse(v.text) };
    } catch {
      return v;
    }
  }
  const content = value.content.map(parseContent);
  if (
    content.length === 1 &&
    content[0].type === "text" &&
    !value.structuredContent
  )
    return content[0].text;
  return { ...value, content };
}
function differences(a, b, path = "$", out = []) {
  if (Object.is(a, b) || out.length >= 50) return out;
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      differences(
        Object.hasOwn(a, k) ? a[k] : undefined,
        Object.hasOwn(b, k) ? b[k] : undefined,
        path + (Array.isArray(a) ? "[" + k + "]" : "." + k),
        out,
      );
    }
  } else out.push([path, pretty(a) ?? "缺失", pretty(b) ?? "缺失"]);
  return out;
}
let activeSuite = "";
async function caseApi(method = "GET", data, scope) {
  const response = await api("/api/cases", {
    method,
    headers: { "Content-Type": "application/json", "X-MCP-Scope": scope || "" },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error(response.error);
  return response;
}
async function saveSnapshot(row) {
  if (!row.scope || server !== row.server)
    throw Error("请先连接原服务并重新调用");
  if (pretty(row.args).includes("***"))
    throw Error("含脱敏参数，无法保存自动重放用例");
  await panel("save");
  const root = byId("rows");
  const title = element("input"),
    suite = element("input");
  title.id = "caseName";
  suite.id = "suiteName";
  title.value = row.name;
  suite.value = activeSuite || "默认集合";
  for (const [label, input] of [
    ["集合", suite],
    ["用例名称", title],
  ]) {
    const field = element("div", null, "field");
    field.append(element("label", label), input);
    root.append(field);
  }
  root.append(
    element(
      "p",
      "将参数和预期结果写入工具所在机器的 SQLite。请检查下方内容，避免保存隐私信息。",
      "hint",
    ),
    element(
      "pre",
      pretty({ 参数: row.args, 预期: payload(row.result) }),
      "result",
    ),
    button(
      "确认保存",
      async () => {
        await caseApi(
          "POST",
          { cases: [{ ...row, title: title.value, suite: suite.value }] },
          row.scope,
        );
        activeSuite = suite.value.trim();
        await panel("library");
      },
      "primary",
    ),
  );
  title.select();
}
async function library(root) {
  const key = server;
  const { cases, scope } = await caseApi();
  if (key !== server || byId("panelTitle").textContent !== "本地用例库") return;
  const bar = element("div", null, "bar");
  const list = element("section");
  const report = element("div", null, "suiteReport");
  const select = element("select");
  select.id = "suite";
  for (const name of new Set(cases.map((c) => c.suite)))
    select.add(new Option(name, name));
  if (cases.some((c) => c.suite === activeSuite)) select.value = activeSuite;
  const file = element("input");
  file.type = "file";
  file.accept = ".json";
  file.hidden = true;
  file.onchange = async () => {
    try {
      const f = file.files[0];
      if (!f) return;
      if (f.size > 4 * 1024 * 1024) throw Error("文件超过 4 MiB");
      const batch = JSON.parse(await f.text());
      if (batch.version !== 1 || !batch.cases?.length)
        throw Error("需要本工具导出的用例集合");
      if (
        !confirm(
          "将 " + batch.cases.length + " 条用例导入当前连接？不会自动执行。",
        )
      )
        return;
      await caseApi("POST", batch, scope);
      activeSuite = batch.cases[0].suite;
      await panel("library");
    } catch (e) {
      alert(e.message);
    } finally {
      file.value = "";
    }
  };
  const load = button("导入 JSON", () => file.click());
  bar.append(file, load);
  root.append(bar, report, list);
  if (!cases.length) {
    list.append(
      element(
        "p",
        "当前服务还没有用例。执行工具后，点击「保存为用例」。",
        "muted",
      ),
    );
    return;
  }
  const selected = () => cases.filter((c) => c.suite === select.value);
  const run = button(
    "运行集合",
    async () => {
      const batch = selected();
      if (!confirm("向当前服务发送 " + batch.length + " 次真实调用？")) return;
      const started = performance.now();
      bar.setAttribute("aria-busy", "true");
      let passed = 0;
      bar
        .querySelectorAll("button,select")
        .forEach((el) => (el.disabled = true));
      try {
        for (const [i, item] of batch.entries()) {
          if (key !== server || !byId("panel").open || !list.isConnected) break;
          report.textContent = "执行中 · " + (i + 1) + " / " + batch.length;
          const card = byId("snapshot" + item.id);
          const row = await invoke(
            item.name,
            item.args,
            crypto.randomUUID(),
            scope,
          );
          const diff = differences(
            payload(item.result),
            payload(mask(row.result)),
          );
          const ok =
            row.scope === scope && !diff.length && row.failed === item.failed;
          if (ok) passed++;
          const badge = card.querySelector(".verdict");
          badge.textContent = (ok ? "通过" : "未通过") + " · " + row.ms + " ms";
          badge.className = "verdict " + (ok ? "ok-text" : "err-text");
          const delta = card.querySelector(".delta");
          delta.replaceChildren();
          if (!ok) {
            if (!diff.length)
              delta.append(element("div", "调用状态不一致", "err-text"));
            for (const [path, old, next] of diff) {
              const line = element("div", null, "changeLine");
              line.append(
                element("code", path),
                element("span", "预期 " + old),
                element("strong", "实际 " + next),
              );
              delta.append(line);
            }
          }
          report.textContent =
            passed +
            " / " +
            (i + 1) +
            " 通过　·　" +
            (i + 1 - passed) +
            " 未通过　·　" +
            Math.round(performance.now() - started) +
            " ms";
        }
      } finally {
        bar.removeAttribute("aria-busy");
        bar
          .querySelectorAll("button,select")
          .forEach((el) => (el.disabled = false));
      }
    },
    "primary",
  );
  bar.prepend(
    select,
    run,
    button("导出 JSON", () => {
      const a = element("a");
      a.download = "mcp-cases.json";
      const blob = new Blob(
        [
          pretty({
            version: 1,
            cases: selected().map(
              ({ suite, title, name, args, result, failed }) => ({
                suite,
                title,
                name,
                args,
                result,
                failed,
              }),
            ),
          }),
        ],
        { type: "application/json" },
      );
      a.href = URL.createObjectURL(blob);
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }),
  );
  function render() {
    activeSuite = select.value;
    list.replaceChildren();
    report.textContent =
      selected().length +
      " 条用例　·　保存在工具所在机器　·　运行会发出真实请求";
    for (const item of selected()) {
      const card = element("div", null, "snapshot");
      card.id = "snapshot" + item.id;
      const top = element("div", null, "bar");
      const details = element("details");
      details.append(
        element("summary", item.name + "  ·  参数与预期结果"),
        element(
          "pre",
          pretty({ 参数: item.args, 预期: payload(item.result) }),
          "result",
        ),
      );
      top.append(
        element("strong", item.title),
        element("span", null, "spacer"),
        element("b", "待执行", "verdict"),
        button("载入", () => {
          const t = tools.find((t) => t.name === item.name);
          if (!t) throw Error("当前服务无此工具");
          byId("panel").close();
          openTab(t, item.args, true);
        }),
        button("删除", async () => {
          if (confirm("删除「" + item.title + "」？")) {
            await caseApi("DELETE", { id: item.id }, scope);
            await panel("library");
          }
        }),
      );
      card.append(top, element("div", null, "delta"), details);
      list.append(card);
    }
  }
  select.onchange = render;
  render();
}
