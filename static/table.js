"use strict";

function recordsFor(value) {
  const rows = [
    value,
    value?.rows,
    value?.data,
    value?.items,
    value?.data?.items,
    value?.data?.rows,
  ].find(Array.isArray);
  if (
    !rows ||
    rows.length > 20000 ||
    !rows.every((r) => r && typeof r === "object" && !Array.isArray(r))
  )
    return null;
  const declared =
    rows === value.rows &&
    Array.isArray(value.columns) &&
    value.columns.every((c) => typeof c === "string");
  const keys = new Set(declared ? value.columns : []);
  for (const row of rows) {
    for (const k of Object.keys(row)) keys.add(k);
    if (keys.size > 150) return null;
  }
  if (!keys.size || keys.size > 150 || rows.length * keys.size > 500000)
    return null;
  return {
    columns: [...keys],
    rows,
    declared,
    truncated: value.truncated === true,
  };
}

function cellText(value) {
  if (value === undefined) return "";
  if (value === null) return "null";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
function csvCell(value) {
  let text = cellText(value);
  // Keep spreadsheet readers from executing formulas in labels and text values.
  if (
    typeof value === "string" &&
    /^(?:[\t\n\r]|[\s\u0000-\u001f]*[=+@\-＝＋＠－])/u.test(text)
  )
    text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function drawTable(root, model, search, page, move, name) {
  const { columns, rows, truncated } = model;
  const query = search.trim().toLowerCase();
  const filtered = query
    ? rows.filter((row) =>
        Object.entries(row).some(
          ([k, v]) =>
            k.toLowerCase().includes(query) ||
            cellText(v).toLowerCase().includes(query),
        ),
      )
    : rows;
  const size = 25;
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const summary = element("div", null, "tableSummary");
  const label = query
    ? filtered.length + " / " + rows.length + " 行"
    : rows.length + " 行";
  summary.append(
    element(
      "span",
      label +
        " · " +
        columns.length +
        " 列" +
        (truncated ? " · 已达返回上限" : ""),
    ),
  );
  if (pages > 1) {
    const prev = button("上一页", () => move(page - 1));
    const next = button("下一页", () => move(page + 1));
    prev.disabled = page === 0;
    next.disabled = page === pages - 1;
    summary.append(prev, element("span", page + 1 + " / " + pages), next);
  }
  const field = (r, k) => (Object.hasOwn(r, k) ? r[k] : undefined);
  const save = button(
    "导出 CSV",
    () => {
      const lines = [columns.map(csvCell).join(",")];
      for (const record of filtered)
        lines.push(columns.map((key) => csvCell(field(record, key))).join(","));
      const blob = new Blob(["\uFEFF", lines.join("\r\n"), "\r\n"], {
        type: "text/csv;charset=utf-8",
      });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = name + ".csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    },
    "link",
  );
  save.title = "导出全部匹配行（包括其他页）";
  save.disabled = !filtered.length;
  summary.append(save);
  const scroll = element("div", null, "gridScroll");
  const table = element("table");
  const header = table.createTHead().insertRow();
  for (const k of columns) header.append(element("th", k));
  const body = table.createTBody();
  for (const row of filtered.slice(page * size, (page + 1) * size)) {
    const tr = body.insertRow();
    for (const key of columns) {
      const v = field(row, key),
        text = cellText(v);
      const td = element(
        "td",
        text,
        typeof v === "number" ? "numeric" : v == null ? "muted" : "",
      );
      td.title = text;
      tr.append(td);
    }
  }
  scroll.append(table);
  if (!filtered.length)
    scroll.append(
      element("p", query ? "没有匹配的记录" : "查询成功，暂无记录", "muted"),
    );
  root.append(summary, scroll);
}
