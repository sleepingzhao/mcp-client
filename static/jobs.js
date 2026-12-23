"use strict";

const jobStates = {
  queued: "排队中",
  running: "运行中",
  cancelling: "取消中",
  completed: "已完成",
  cancelled: "已取消",
  timeout: "已超时",
  failed: "失败",
};
let jobTimer,
  jobVersion = 0;
const activeJob = (j) => ["queued", "running", "cancelling"].includes(j.status);
function appSession(key, value) {
  try {
    const name = location.pathname + ":" + key;
    if (value === undefined) return sessionStorage.getItem(name);
    sessionStorage.setItem(name, value);
  } catch {
    /* Storage may be disabled. */
  }
}
function resetJobs() {
  clearTimeout(jobTimer);
  jobVersion++;
  byId("jobsBadge").hidden = true;
  byId("jobList").replaceChildren();
  byId("jobSummary").textContent = "";
  byId("clearJobs").hidden = true;
  byId("jobNotice").textContent = "连接服务后可在此查看后台任务。";
}
function showJobs() {
  dismissRail();
  const dialog = byId("jobPanel");
  if (!dialog.open) dialog.showModal();
  refreshJobs();
}
async function refreshJobs() {
  clearTimeout(jobTimer);
  if (!workspace) {
    resetJobs();
    return;
  }
  const version = ++jobVersion;
  const scope = workspace.scope;
  try {
    const data = await post("jobs", { scope });
    if (version !== jobVersion) return;
    if (!data.ok) throw Error(data.error);
    const active = data.jobs.filter(activeJob).length;
    const badge = byId("jobsBadge");
    badge.hidden = !data.jobs.length;
    badge.textContent = active || data.jobs.length;
    badge.classList.toggle("working", !!active);
    if (byId("jobPanel").open) drawJobs(data.jobs, active);
    if (active || byId("jobPanel").open)
      jobTimer = setTimeout(refreshJobs, active ? 900 : 5000);
  } catch (e) {
    if (version !== jobVersion) return;
    byId("jobNotice").textContent = e.message;
    if (byId("jobPanel").open) jobTimer = setTimeout(refreshJobs, 3000);
  }
}
function drawJobs(rows, active) {
  byId("jobSummary").textContent =
    server +
    " · " +
    (active ? active + " 项待完成" : "共 " + rows.length + " 项");
  byId("clearJobs").hidden = active === rows.length;
  byId("jobNotice").textContent = rows.length
    ? "结果最多保留 15 分钟，断开连接或重启服务后清除。取消后请核实业务端状态。"
    : "点击工具下方的「后台执行」，可在这里查看进度和结果。";
  const root = byId("jobList");
  const obsolete = new Map(
    Array.from(root.children, (el) => [el.dataset.id, el]),
  );
  for (const [i, job] of rows.entries()) {
    let el = obsolete.get(job.id);
    obsolete.delete(job.id);
    if (!el) {
      el = element("section", null, "jobRow");
      el.dataset.id = job.id;
      const heading = element("div", null, "bar");
      heading.append(
        element("strong", job.name),
        element("span", null, "jobState"),
      );
      const info = element("div", null, "jobInfo");
      info.append(
        heading,
        element("small", null, "jobMeta"),
        element("progress"),
        element("div", null, "jobMessage"),
      );
      const action = button(
        "",
        async () => {
          if (el.dataset.active === "yes") {
            action.disabled = true;
            try {
              const data = await post("job-cancel", {
                id: job.id,
                scope: workspace.scope,
              });
              if (!data.ok) throw Error(data.error);
              await refreshJobs();
            } finally {
              action.disabled = false;
            }
          } else await inspectJob(job.id);
        },
        "link",
      );
      el.append(info, action);
      root.insertBefore(el, root.children[i] || null);
    }
    const running = activeJob(job);
    el.dataset.active = running ? "yes" : "no";
    el.dataset.state = job.status;
    const pct =
      job.progress == null ? "" : " · " + Math.round(job.progress) + "%";
    el.querySelector(".jobState").textContent =
      jobStates[job.status] + (job.status === "running" ? pct : "");
    const when = new Date(job.created * 1000).toLocaleTimeString("zh-CN", {
      hour12: false,
    });
    el.querySelector(".jobMeta").textContent =
      when +
      " · " +
      (job.ms < 1000 ? job.ms + " ms" : (job.ms / 1000).toFixed(1) + " 秒") +
      " · #" +
      job.id.slice(0, 6);
    const progress = el.querySelector("progress");
    progress.hidden = job.status !== "running";
    progress.max = 100;
    progress.setAttribute("aria-label", job.name + " 进度");
    if (job.progress == null) progress.removeAttribute("value");
    else progress.value = job.progress;
    el.querySelector(".jobMessage").textContent = job.message;
    const action = el.querySelector("button");
    action.textContent = running
      ? "取消"
      : job.status === "completed"
        ? "查看结果"
        : "查看详情";
    action.disabled = job.status === "cancelling";
  }
  obsolete.forEach((el) => el.remove());
}
async function inspectJob(id) {
  const target = workspace;
  const data = await post("job-result", { id, scope: target.scope });
  if (target !== workspace) return;
  if (!data.ok) {
    refreshJobs();
    throw Error(data.error);
  }
  const job = data.job;
  const tool = tools.find((t) => t.name === job.name);
  if (!tool) throw Error("当前工具列表已变化，请刷新工具");
  const { rawResult, ...result } = data.result || {};
  const row = {
    server,
    scope: data.scope,
    name: job.name,
    args: data.arguments,
    ms: job.ms,
    time: new Date(job.created * 1000).toLocaleString(),
    failed: job.status !== "completed",
    kind: job.status === "cancelled" ? "cancel" : undefined,
    result: data.result ? result : job.message,
  };
  byId("jobPanel").close();
  openTab(tool, row.args, true);
  target.active.showResult(row, rawResult);
  byId("summary").scrollIntoView({ block: "nearest" });
}
byId("clearJobs").onclick = async () => {
  const data = await post("job-clear", { scope: workspace.scope });
  if (!data.ok) byId("jobNotice").textContent = data.error;
  else refreshJobs();
};
