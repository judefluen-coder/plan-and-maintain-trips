"use strict";

// This is a view of recorded evidence, not a live availability check.
window.StudioEvidence = (() => {
  const text = value => typeof value === "string" ? value.trim() : "";
  const records = value => Array.isArray(value) ? value.filter(Boolean) : [];
  const labels = {
    bookable:"可预约，尚未预订", not_released:"未开售", date_not_in_system:"日期尚未显示",
    sold_out:"已售罄", same_day:"当天放票", walk_in:"现场前往"
  };

  function source(value) {
    if (typeof value !== "string" || !/^https?:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
    try {
      const url = new URL(value);
      return url.username || url.password ? null : url;
    } catch { return null; }
  }

  function timestamp(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d(?:[T ](?:[01]\d|2[0-3]):\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(value)) return "";
    // Date.parse normalises e.g. February 30 instead of rejecting it.
    if (!Number.isFinite(Date.parse(value)) ||
        new Date(value.slice(0,10)).toISOString().slice(0,10) !== value.slice(0,10)) return "";
    return value.replace("T"," ");
  }

  function entries(trip, date) {
    const tasks = records(trip.planning_checklist).map(t => typeof t === "string" ? {name:t} : t);
    const anchors = new Map(records(trip.anchors).map(a => [a.id,a]));
    const dates = new Map();
    function link(id, day) {
      if (!id || !day) return;
      if (!dates.has(id)) dates.set(id,new Set());
      dates.get(id).add(day);
    }
    for (const anchor of anchors.values()) link(anchor.booking_id,anchor.date);
    for (const day of records(trip.days)) {
      for (const item of records(day.items)) link(item.booking_id || anchors.get(item.anchor_id)?.booking_id,day.date);
    }

    const rows = [];
    for (const b of records(trip.bookings)) {
      const linked = dates.get(b.id);
      const intended = b.intended_date || linked?.values().next().value;
      let index = tasks.findIndex(t => (t.booking_id || t.id) === b.id);
      if (index < 0 && intended && b.item) {
        index = tasks.findIndex(t => !t.booking_id && !t.id && t.date === intended && t.name === b.item);
      }
      const task = index < 0 ? {} : tasks.splice(index,1)[0];
      const first = b.valid_from || b.intended_date;
      const pass = first && b.valid_until && first <= b.valid_until;
      const visit = intended || task.date;
      if (date && visit !== date && !linked?.has(date) && !(pass && first <= date && date <= b.valid_until)) continue;
      const time = !date || date === visit ? text(b.intended_time) : "";
      const when = pass ? [first + " 至 " + b.valid_until, time && visit + " " + time] : [visit,time];
      rows.push({b,task,when:when.filter(Boolean).join(" · ")});
    }
    for (const task of tasks) {
      if (!date || task.date === date) rows.push({b:{},task,when:[task.date || task.when,task.time].filter(Boolean).join(" · ")});
    }
    return rows;
  }

  function assess({b,task,when}, demo, draft) {
    // A checklist link can help the user, but cannot substantiate a booking's stock claim.
    const original = source(b.source_url);
    const url = original || source(task.url);
    const checked = timestamp(b.checked_at);
    const future = checked && Date.parse(b.checked_at) > Date.now();
    const next = timestamp(b.next_check_at);
    const due = next && Date.parse(b.next_check_at) <= Date.now();
    let state = "check", status = "待复核";
    if (demo) status = demo;
    else if (b.status === "booked") {
      state = "booked";
      status = draft ? "草案标记已预约 · 请核对凭证" : "已预约";
    } else if (future) status = "待复核 · 核对时间在未来";
    else if (due) status = "已到复核时间";
    else if (Object.hasOwn(labels,b.status) && original && checked) {
      state = "source";
      status = labels[b.status];
    } else if (b.status === "walk_in") status = "现场前往 · 待核对";
    else if (Object.hasOwn(labels,b.status)) status = original ? "待复核 · 缺核对时间" : "待复核 · 缺票务来源";
    const action = text(task.action) || text(b.note) || (
      state === "booked" ? "请核对票面时间和入口。" : "请到官方渠道核对入场要求和可选时段。");
    const handled = (!draft && state === "booked") || (state === "source" && b.status === "walk_in");
    return {name:text(b.item) || text(task.name) || "未命名项目",when,state,status,action,url,handled,next,
      checked:future ? "" : b.checked_at_precision === "date_only" ? checked.slice(0,10) : checked};
  }

  function node(tag, content, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content) el.textContent = content;
    return el;
  }

  function card(row) {
    const li = node("li",null,"evidence-item");
    li.dataset.state = row.state;
    const heading = node("div",null,"evidence-heading");
    heading.append(node("strong",row.name),node("span",row.status));
    const meta = node("div",null,"evidence-meta");
    meta.append(node("span",row.when || "日期待定"));
    if (row.checked) meta.append(node("span","上次核对 " + row.checked));
    if (row.next) meta.append(node("span","下次复核 " + row.next));
    if (row.url) {
      const link = node("a",row.url.hostname + " ↗");
      link.href = row.url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label","查看" + row.name + "的来源：" + row.url.hostname + "（新窗口）");
      meta.append(link);
    }
    li.append(heading,node("p",row.action),meta);
    return li;
  }

  function render(root, trip, date, draft=false) {
    root.hidden = !trip || !!trip.undated;
    if (root.hidden) return root.replaceChildren();
    const demo = trip.trip?.demo_kind === "historical" ? "历史待复核" : trip.trip?.demo ? "示例待复核" : "";
    const rows = entries(trip,date).map(row => assess(row,demo,draft));
    const order = {check:0,source:1,booked:2};
    rows.sort((a,b) => order[a.state]-order[b.state]);
    const count = rows.filter(row => !row.handled).length;
    const summary = node("summary");
    summary.append(node("strong","预约查证"),node("span",rows.length ? count + " 项待处理 · 共 " + rows.length + " 项" : "暂无记录"));
    const note = !rows.length ? "没有预约记录，不代表所有地点都无需预约。" :
      demo ? "示例仅供参考，不代表实际出票或当前余票。" :
      "按行程记录整理，未实时查询。通票不一定包含入场时段。";
    root.replaceChildren(summary,node("p",note,"evidence-note"));
    if (rows.length) {
      const list = node("ul",null,"evidence-list");
      for (const row of rows) list.append(card(row));
      root.append(list);
    }
  }

  return {render};
})();
