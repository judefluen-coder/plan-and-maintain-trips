const COLORS = ["#ba6650", "#308976", "#cc914a", "#6878a7", "#8a6e97", "#508c9f"];
const DEMO_LABELS = {
  Lisbon: "里斯本", Cascais: "卡斯凯什",
  "Recover from arrival and learn the historic center": "抵达后慢慢认识老城",
  "Focused art and architecture day": "艺术与建筑的一天",
  "Make a low-risk base transfer": "从里斯本从容转往海岸",
  "Explore the coast at an easy pace": "放慢脚步探索海岸",
  "Depart without schedule risk": "留足余裕，轻松离开",
  "Hotel bag drop": "酒店寄存行李", "Riverside orientation walk": "河畔散步，熟悉街区",
  "Market lunch": "市场午餐", "Gallery entry target": "画廊预约入场",
  "Garden recovery break": "花园休息", "Neighborhood dinner": "街区晚餐",
  "Hotel checkout": "酒店退房", "Transfer to the coast": "乘火车前往海岸",
  "Seafront walk": "海滨散步", "Paula Rego House of Stories": "保拉·雷戈故事馆",
  "Long lunch": "悠闲午餐", "Marechal Carmona Park": "卡尔莫纳公园", "Santa Marta Lighthouse Museum": "圣玛尔塔灯塔博物馆",
  "Breakfast near hotel": "酒店附近早餐", "Rainha Beach promenade": "王后海滩散步", "Cascais railway station": "卡斯凯什火车站",
  "Skip the park in rain; recheck museum opening before departure": "下雨则跳过公园；出发前复核博物馆开放情况",
  "Skip the garden and take an indoor café break": "跳过花园，改到室内咖啡馆休息",
  bookable: "可预约", walk_in: "现场前往", needs_recheck: "历史待复核"
};
const $ = (id) => document.getElementById(id);
const studioEmbed = window.parent !== window && new URLSearchParams(location.search).get("studio") === "1";
const studioOrigin = new URL(document.baseURI).origin;
const state = { data: null, source: "demo", selectedDate: null, selectedItem: null, map: null, mapReady: false, markers: [], bridge: null, candidate: null, providerLabel: null, canPropose: false, tripPath: null, version: null, syncError: null, externalUpdate: false, proposal: null, busy: false };
function label(value) { return state.data?.trip?.demo ? DEMO_LABELS[value] || value : value; }
function isHistoricalDemo() { return state.data?.trip?.demo_kind === "historical"; }
function itemTime(item) { return item.start ? `${item.start}${item.end ? ` — ${item.end}` : ""}` : item.time_text || "时间待补"; }

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 4800);
}

function dateLabel(value) {
  if (state.data?.undated || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "日期待定";
  const date = new Date(`${value}T12:00:00`);
  if (!Number.isFinite(date.getTime())) return "日期待定";
  return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}

function items(day) {
  return (day?.items || []).map((item, index) => typeof item === "string" ? {id:studioEmbed ? index : `legacy-${index}`,name:item} :
    studioEmbed && !item.id ? {...item,id:index} : item);
}

function dayColor(index) { return COLORS[index % COLORS.length]; }
function point(item) { return Number.isFinite(item.lat) && Number.isFinite(item.lon); }
function dayAt(data, date) { return data?.days?.find((day) => day.date === date); }
function activeData() {
  if (!state.proposal) return state.data;
  const copy = structuredClone(state.data);
  copy.days = copy.days.map((day) => day.date === state.proposal.date ? state.proposal.after : day);
  return copy;
}

function setStatus(message, action = "了解连接方式") {
  $("status-copy").textContent = message;
  $("status-action").firstChild.textContent = `${action} `;
}

function renderHeader() {
  const trip = state.data.trip || {};
  $("trip-title").textContent = trip.title || "未命名旅程";
  $("trip-meta").textContent = `${trip.start_date || "日期待补"} — ${trip.end_date || "日期待补"}  ·  ${state.data.days.length} 天  ·  ${trip.travelers || "?"} 人`;
  $("data-badge").textContent = isHistoricalDemo() ? "历史案例回放" : state.source === "demo" ? "虚构示例" : state.source === "bridge" ? "本地行程" : "浏览器导入";
  const demo = state.source === "demo";
  if (state.source==="example") $("data-badge").textContent="示例旅程";
  $("save-example").hidden=state.source!=="example";
  if (window.TripCut) $("cut-open").hidden = studioEmbed || !state.data.days.length;
  $("try-demo").hidden = !demo || !isHistoricalDemo() || !state.data.days[1];
  const connected = state.source === "bridge";
  $("connect-button").classList.toggle("connected", connected);
  $("connection-label").textContent = connected ? `已连接 ${state.providerLabel || "本机代理"}` : "连接本机";
  if (state.proposal) setStatus("正在预览修改提案，确认后才会替换原行程。", "查看提案");
  else if (state.externalUpdate) setStatus("本机代理已修改行程，地图与日程已同步；请核对固定预约、票务和路线变化。", "查看行程");
  else if (connected) setStatus(state.canPropose ? `已连接 ${state.providerLabel || "本机代理"}。网页操作会先生成提案，只有确认后才修改本地 trip.json。` : "已连接本机行程文件。让装有 Skill 的代理保存 trip.json，工作台会自动刷新。", "连接说明");
  else if (state.source === "import") setStatus("当前行程只在浏览器标签页中。可复制修改要求交给已安装 Skill 的代理，完成后重新导入。", "使用说明");
  else if (state.source === "example") setStatus("选择一天，进入剪辑台对比行程。示例只在本页试改；可下载行程，交给本机工作台继续规划。","如何继续");
  else if (state.candidate) setStatus("检测到本机工作台链接，请连接后查看你的行程。", "连接本机");
  else setStatus(isHistoricalDemo() ? "巴黎历史案例，不代表当前票况。试着让第 2 天轻松一点，保留 13:00 的奥赛。" : "你正在浏览虚构示例。可在 Day 2 体验模拟修改。", "了解使用方式");
  $("generate-button").hidden = !demo && !state.canPropose;
  $("generate-button").firstChild.textContent = demo ? "预览示例调整 " : "生成修改提案 ";
  $("handoff-download").hidden = demo;
  $("handoff-button").hidden = demo;
  $("rain-suggestion").hidden = demo;
  $("generator-note").textContent = demo ? "仅模拟 Day 2 放松节奏的固定示例，不会调用模型或修改真实行程。" :
    connected ? (state.canPropose ? `当前由 ${state.providerLabel || "本机代理"} 生成真实提案。` : "复制要求给已安装 Skill 的本机代理；它保存同一份 trip.json 后，地图与日程会自动刷新。") : "下载当前 JSON、复制要求交给已安装 Skill 的代理，完成后重新导入；浏览器不调用模型。";
}

// Keep drag data inside this frame. A drop only opens a reviewable placement form.
let draggedStop=null;
function dragSource(button,date,index,item) {
  if(!studioEmbed || state.preview || state.data?.undated || item.anchor_id || item.booking_id || item.rigidity==="hard") return;
  button.draggable=true;
  button.title="拖至另一站调整顺序，或拖至日期标签跨天移动。也可点「编辑」。";
  button.addEventListener("dragstart",event=>{
    draggedStop={date,index};
    event.dataTransfer.effectAllowed="move";
    event.dataTransfer.setData("text/plain","trip-stop");
  });
  button.addEventListener("dragend",()=>{
    draggedStop=null;
    document.querySelectorAll(".drop-stop").forEach(n=>n.classList.remove("drop-stop"));
  });
}
function dragTarget(button,date,index) {
  if(!studioEmbed) return;
  const accepts=()=>draggedStop && !state.preview &&
    (draggedStop.date!==date || (index!=null && index!==draggedStop.index));
  button.addEventListener("dragover",event=>{
    if(!accepts()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect="move";
    button.classList.add("drop-stop");
  });
  button.addEventListener("dragleave",()=>button.classList.remove("drop-stop"));
  button.addEventListener("drop",event=>{
    if(!accepts()) return;
    event.preventDefault();
    button.classList.remove("drop-stop");
    const move={target_date:date,target_index:index ?? items(dayAt(state.data,date)).length};
    parent.postMessage({type:"atlas-move",...draggedStop,move},studioOrigin);
    draggedStop=null;
  });
}
function renderTabs(data) {
  const root = $("day-tabs");
  // Preserve the focused tab and the scrolled strip as the map/timeline re-render.
  if (root.children?.length === data.days.length + 1 &&
      data.days.every((day,i) => root.children[i+1].dataset.date === day.date)) {
    Array.from(root.children).forEach((tab,i) => {
      const active = i ? state.selectedDate === data.days[i-1].date : !state.selectedDate;
      tab.classList.toggle("active",active);
      tab.setAttribute("aria-selected",String(active));
    });
    return;
  }
  root.replaceChildren();
  const overview = document.createElement("button");
  overview.type = "button";
  overview.className = `day-tab overview-tab${state.selectedDate ? "" : " active"}`;
  overview.textContent = "全程";
  overview.setAttribute("role", "tab");
  overview.setAttribute("aria-selected", String(!state.selectedDate));
  overview.addEventListener("click", () => selectDay(null));
  root.append(overview);
  data.days.forEach((day, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `day-tab${state.selectedDate === day.date ? " active" : ""}`;
    button.dataset.date = day.date;
    button.style.setProperty("--day-color", dayColor(index));
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(state.selectedDate === day.date));
    const number = document.createElement("strong");
    number.textContent = String(index + 1).padStart(2, "0");
    const dot = document.createElement("i");
    dot.className = "day-dot";
    const small = document.createElement("small");
    small.textContent = dateLabel(day.date);
    button.append(number, dot, small);
    dragTarget(button,day.date);
    button.addEventListener("click", () => selectDay(day.date));
    root.append(button);
  });
}

function anchorFor(item, data) {
  return item.anchor_id && data.anchors?.find(anchor => anchor.id === item.anchor_id);
}

function bookingFor(item, data) {
  const id = item.booking_id || anchorFor(item, data)?.booking_id;
  return id && data.bookings?.find(booking => booking.id === id);
}

function fixedLabel(item, data) {
  if (!isHistoricalDemo() && bookingFor(item, data)?.status === "booked") return "已预约";
  return item.rigidity === "hard" || anchorFor(item, data)?.rigidity === "hard" ? "固定安排" : "";
}

function fixedStops(data, day) {
  const stops = items(day).filter(item => fixedLabel(item, data));
  const names = stops.map(item => label(item.name));
  const represented = new Set(stops.map(item => item.anchor_id));
  for (const anchor of data.anchors || []) {
    if (anchor.rigidity === "hard" && !represented.has(anchor.id) &&
        (anchor.date === day.date || day.anchor_ids?.includes(anchor.id))) {
      names.push(label(anchor.name || anchor.title || anchor.id));
    }
  }
  return names;
}

const BOOKING_STATUS = {
  bookable: "可预约，尚未预订", not_released: "未开售", date_not_in_system: "日期尚未显示",
  sold_out: "已售罄", walk_in: "现场前往", same_day: "当天放票", booked: "已预约",
  needs_recheck: "待复核", unknown: "待核实"
};
function ticketStatus(entry) {
  if (isHistoricalDemo()) return "历史待复核";
  if (["bookable", "not_released", "date_not_in_system", "sold_out"].includes(entry.status)
      && (!entry.checked_at || !/^https?:\/\//i.test(entry.url))) return "待复核";
  return Object.hasOwn(BOOKING_STATUS, entry.status) ? BOOKING_STATUS[entry.status] : "待核实";
}

function safeExternalLink(url, labelText) {
  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol)) return null;
    const link = document.createElement("a");
    link.href = parsed.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `${labelText} ↗`;
    return link;
  } catch { return null; }
}

function renderOverview(data) {
  $("detail-kicker").textContent = "JOURNEY OVERVIEW / 全程";
  $("detail-title").textContent = "旅程总览";
  $("detail-subtitle").textContent = "点选一天，在地图与时间轴之间深入查看。";
  $("overview-panel").hidden = false;
  $("day-panel").hidden = true;
  $("stat-days").textContent = data.days.length;
  $("stat-stops").textContent = data.days.reduce((sum, day) => sum + items(day).filter(point).length, 0);
  $("stat-anchors").textContent = data.undated ? '—' : data.days.reduce((sum, day) => sum + fixedStops(data, day).length, 0);
  const root = $("overview-days");
  root.replaceChildren();
  data.days.forEach((day, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "overview-day";
    button.style.setProperty("--day-color", dayColor(index));
    const number = document.createElement("b"); number.textContent = String(index + 1).padStart(2, "0");
    const copy = document.createElement("div");
    const title = document.createElement("strong"); title.textContent = label(day.title || day.outcome || day.base || `Day ${index + 1}`);
    const sub = document.createElement("small"); sub.textContent = `${dateLabel(day.date)} · ${label(day.base || "地点待补")} · ${items(day).length} 项`;
    copy.append(title, sub);
    const arrow = document.createElement("span"); arrow.textContent = "↗";
    button.append(number, copy, arrow);
    button.addEventListener("click", () => selectDay(day.date));
    root.append(button);
  });
}

function renderDay(data, day) {
  const index = data.days.findIndex((candidate) => candidate.date === day.date);
  $("detail-kicker").textContent = `DAY ${String(index + 1).padStart(2, "0")} / ${dateLabel(day.date)}`;
  $("detail-title").textContent = label(day.title || day.outcome || `${day.base || "旅程"}的一天`);
  $("detail-subtitle").textContent = label(day.outcome || day.primary_outcome || "按时间顺序查看当天安排。");
  if(studioEmbed && !state.preview && !data.undated) $("detail-subtitle").textContent+=" 可拖动站点到另一站或日期，也可点「编辑」。";
  $("overview-panel").hidden = true;
  $("day-panel").hidden = false;
  $("day-base").textContent = label(day.base || "地点待补");
  $("day-count").textContent = `${items(day).length} 项安排`;
  const root = $("timeline");
  root.replaceChildren();
  const entries = items(day);
  entries.forEach((item, stopIndex) => {
    const row = document.createElement("li");
    row.style.setProperty("--day-color", dayColor(index));
    const button = document.createElement("button");
    button.type = "button";
    button.className = `stop-button${state.selectedItem === item.id ? " selected" : ""}`;
    const icon = document.createElement("span"); icon.className = "stop-icon"; icon.innerHTML = POI_ICONS[poiIconKey(item)];
    const time = document.createElement("span"); time.className = "stop-time"; time.textContent = itemTime(item);
    const title = document.createElement("strong"); title.textContent = label(item.name || "未命名项目");
    const fixed = fixedLabel(item, data);
    if (fixed) title.append(boardNode("span", "lock", "🔒 " + fixed));
    const note = document.createElement("small"); note.textContent = item.note || (point(item) ? "点击地图可查看位置" : "位置未核实 / 不显示地图点");
    button.append(icon, time, title, note);
    button.addEventListener("click", () => { state.selectedItem = item.id; render(); focusItem(item); });
    row.append(button);
    const leg = state.walking?.[day.date]?.legs[stopIndex];
    if (leg?.minutes != null) {
      const risk = leg.status === "short" || leg.status === "overlap";
      row.append(boardNode("small",risk ? "walk-leg tight" : "walk-leg",
        "步行至下一站 · "+leg.minutes+" 分钟 / "+leg.distance_m+" 米"+(leg.gap_minutes==null ? "" : " · "+leg.reason)));
    }
    if (studioEmbed && !data.undated && !state.preview) {
      const edit = boardNode("button","edit-timeline","编辑");
      edit.type = "button";
      edit.setAttribute("aria-label","编辑第 " + (stopIndex+1) + " 项：" + item.name);
      edit.addEventListener("click", () => parent.postMessage({type:"atlas-edit",date:day.date,index:stopIndex},studioOrigin));
      row.classList.add("editable-stop"); row.append(edit);
      dragSource(button,day.date,stopIndex,item);
      dragTarget(button,day.date,stopIndex);
    }
    root.append(row);
  });
  const bookings = ticketEntries(data, day);
  const bookingBox = $("booking-box"); bookingBox.replaceChildren();
  bookingBox.hidden = !!data.undated;
  const caption = document.createElement("b"); caption.textContent = "预约与票务"; bookingBox.append(caption);
  const detail = document.createElement("span");
  detail.textContent = bookings.length ? bookings.map(entry => [entry.time, label(entry.name), ticketStatus(entry)].filter(Boolean).join(" · ")).join("；") : "没有已记录的预约；这不代表所有地点都无需预约。";
  bookingBox.append(detail);
  $("fallback-box").hidden = !day.weather_fallback;
  $("fallback-box").textContent = day.weather_fallback ? `雨天或中断：${label(day.weather_fallback)}` : "";
  $("assistant-context").textContent = `${dateLabel(day.date)} · ${label(day.base || "旅程")}`;
}

function boardNode(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function ticketEntries(data, day = null) {
  // Keep checklist instructions, but let the booking own its date, time and status.
  const entries = (data.planning_checklist || []).filter(Boolean).map(task =>
    typeof task === "string" ? { name: task } : { ...task });
  const linkedDates = new Map();
  for (const route of data.days || []) {
    for (const item of items(route)) {
      const id = item.booking_id || anchorFor(item, data)?.booking_id;
      if (id && !linkedDates.has(id)) linkedDates.set(id, route.date);
    }
  }
  for (const booking of data.bookings || []) {
    const date = booking.intended_date || linkedDates.get(booking.id);
    let entry = booking.id && entries.find(task => (task.booking_id || task.id) === booking.id);
    if (!entry && date && booking.item) {
      entry = entries.find(task => !task.id && !task.booking_id && task.date === date && task.name === booking.item);
    }
    if (!entry) { entry = {}; entries.push(entry); }
    Object.assign(entry, {
      booking_id: booking.id, name: booking.item || entry.name || booking.id,
      date: date || entry.date, time: booking.intended_time || entry.time,
      url: booking.source_url || entry.url, status: booking.status, checked_at: booking.checked_at,
      action: entry.action || booking.note || (booking.status === "walk_in" ? "现场前往；请核对营业情况。" : "请核对票面与官方入口。")
    });
  }
  return day ? entries.filter(entry => entry.date === day.date) : entries;
}

function ticketCard(entry) {
  const card = boardNode("article", "board-ticket");
  const top = boardNode("div", "ticket-top");
  const when = entry.date ? dateLabel(entry.date) : entry.when || "待确认";
  top.append(boardNode("span", "ticket-date", [when, entry.time].filter(Boolean).join(" · ")));
  top.append(boardNode("span", "ticket-status", ticketStatus(entry)));
  card.append(top, boardNode("h4", "", label(entry.name || "未命名项目")), boardNode("p", "", label(entry.action || "请核对官方入口。")));
  const link = safeExternalLink(entry.url, "查看官方入口"); if (link) card.append(link);
  return card;
}

function renderBoardOverview(data) {
  $("board-title").textContent = "全程规划画布";
  $("board-subtitle").textContent = "先看逐日路线，再核对票务与交通。";
  const entries = ticketEntries(data);
  $("board-context").textContent = data.undated ? `${data.days.length} 天 · 日期待定` : `${data.days.length} 天 · ${entries.length} 项票务与待办`;
  const root = $("board-content"); root.replaceChildren();
  const header = boardNode("div", "board-section-heading");
  header.append(boardNode("span", "", "01 / 每日路线"), boardNode("small", "", "点击日卡，同步进入地图与当天执行看板"));
  root.append(header);
  const strip = boardNode("div", "board-day-strip");
  data.days.forEach((day, index) => {
    const card = boardNode("button", "board-day-card"); card.type = "button";
    card.style.setProperty("--day-color", dayColor(index));
    const top = boardNode("div", "board-day-top");
    top.append(boardNode("b", "", `DAY ${String(index + 1).padStart(2, "0")}`), boardNode("span", "", dateLabel(day.date)));
    const title = boardNode("strong", "", label(day.title || day.outcome || day.base || `Day ${index + 1}`));
    const description = day.primary_outcome || day.outcome;
    const titleSource = day.title || day.outcome || day.base;
    const outcome = boardNode("p", "", description && label(description) !== label(titleSource) ? label(description) : "点击查看地图、时间轴与当天执行看板。");
    const foot = boardNode("div", "board-day-foot");
    foot.append(boardNode("span", "", `${items(day).length} 项安排 · ${day.pace === "high" ? "偏高强度" : day.pace === "low" ? "轻松" : day.pace ? "中等节奏" : "节奏待定"}`), boardNode("span", "", "↗"));
    card.append(top, title, outcome, foot);
    card.addEventListener("click", () => { selectDay(day.date); $("workspace").scrollIntoView({ behavior: "smooth", block: "start" }); });
    strip.append(card);
  });
  root.append(strip);
  if (!entries.length) return;
  const bookingHead = boardNode("div", "board-section-heading booking-heading");
  bookingHead.append(boardNode("span", "", "02 / 订票与复核节点"), boardNode("small", "", isHistoricalDemo() ? "历史计划，不代表已经出票或现在可订" : "以下状态以行程数据为准"));
  const grid = boardNode("div", "board-ticket-grid"); entries.forEach((entry) => grid.append(ticketCard(entry)));
  root.append(bookingHead, grid);
}

function renderBoardDay(data, day) {
  const index = data.days.indexOf(day);
  $("board-title").textContent = `Day ${index + 1} · ${label(day.title || day.base || "当天路线")}`;
  $("board-subtitle").textContent = label(day.primary_outcome || day.outcome || "按地图与时间轴执行当天计划。 ");
  $("board-context").textContent = `${dateLabel(day.date)} · ${label(day.base || "地点待补")}`;
  const root = $("board-content"); root.replaceChildren();
  const flowHead = boardNode("div", "board-section-heading");
  flowHead.append(boardNode("span", "", "01 / 路线节奏"), boardNode("small", "", "点击节点，地图定位到对应地标"));
  const flow = boardNode("div", "board-route-flow");
  items(day).forEach((item, stopIndex) => {
    const card = boardNode("button", `board-flow-stop${state.selectedItem === item.id ? " active" : ""}`); card.type = "button";
    const glyph = boardNode("span", "board-flow-glyph"); glyph.innerHTML = POI_ICONS[poiIconKey(item)];
    const meta = boardNode("span", "board-flow-meta", `${String(stopIndex + 1).padStart(2, "0")}  ·  ${itemTime(item)}`);
    const title = boardNode("strong", "", label(item.name || "未命名项目"));
    card.append(glyph, meta, title);
    const fixed = fixedLabel(item, data);
    if (fixed) card.append(boardNode("small", "board-flow-hard", fixed));
    card.addEventListener("click", () => { state.selectedItem = item.id; render(); focusItem(item); if (point(item)) $("map-frame").scrollIntoView({ behavior: "smooth", block: "center" }); });
    flow.append(card);
  });
  root.append(flowHead, flow);
  const fixed = fixedStops(data, day);
  const decision = boardNode("div", "board-decision-strip");
  [[fixed.length ? "必须保护" : "当天主线", fixed.length ? fixed.join(" · ") : label(day.primary_outcome || day.outcome || "尚未指定")], ["先删什么", label(day.first_cut || "尚未指定")], ["雨天 / 中断", label(day.weather_fallback || "尚未指定")]].forEach(([title, copy], i) => {
    const item = boardNode("div", `board-decision decision-${i + 1}`);
    item.append(boardNode("span", "", title), boardNode("strong", "", copy)); decision.append(item);
  });
  root.append(decision);
  const grid = boardNode("div", "board-action-grid");
  const guide = day.guide || {};
  [["01", "出发前确认", "before", "◌"], ["02", "交通与动线", "transport", "↗"], ["03", "吃饭与休息", "food", "◕"], ["04", "临场取舍", "decision", "↪"]].forEach(([number, title, key, glyph]) => {
    const card = boardNode("article", `board-action action-${key}`);
    const badge = boardNode("div", "board-action-badge"); badge.append(boardNode("span", "", number), boardNode("b", "", glyph));
    card.append(badge, boardNode("h3", "", title), boardNode("p", "", guide[key] ? label(guide[key]) : "这项执行信息尚未记录。"));
    grid.append(card);
  });
  root.append(grid);
  const tickets = ticketEntries(data, day);
  if (tickets.length) {
    const ticketHead = boardNode("div", "board-section-heading booking-heading");
    ticketHead.append(boardNode("span", "", "02 / 当天票券与预约"), boardNode("small", "", isHistoricalDemo() ? "所有链接需按新的出行日期重新核对" : "以真实确认邮件或二维码为准"));
    const ticketGrid = boardNode("div", "board-ticket-grid"); tickets.forEach((entry) => ticketGrid.append(ticketCard(entry)));
    root.append(ticketHead, ticketGrid);
  }
  if (guide.links?.length) {
    const sources = boardNode("div", "board-source-dock"); sources.append(boardNode("span", "", "原攻略相关入口"));
    guide.links.forEach((entry) => { const link = safeExternalLink(entry.url, entry.label); if (link) sources.append(link); });
    root.append(sources);
  }
}

function renderBoard(data, day) { if (day) renderBoardDay(data, day); else renderBoardOverview(data); }

function renderLegend(data) {
  const root = $("map-legend"); root.replaceChildren();
  data.days.forEach((day, index) => {
    const label = document.createElement("span");
    const dot = document.createElement("i"); dot.style.background = dayColor(index);
    label.append(dot, document.createTextNode(`Day ${index + 1}`)); root.append(label);
  });
}

function renderMapEmpty(data) {
  const day = state.selectedDate ? dayAt(data, state.selectedDate) : null;
  $("day-cut").hidden = !window.TripCut || !day || data.undated || !!state.proposal;
  const empty = !studioEmbed && day && !items(day).some(point);
  $("map-empty").hidden = !empty;
  $("map-frame").classList.toggle("has-empty", Boolean(empty));
  if (!empty && (!state.mapReady || studioEmbed)) {
    renderStudioSchematic(data,day);
    return;
  }
  pinObserver?.disconnect();
  $("map-fallback").hidden = true;
  $("map-frame").classList.remove("schematic-mode");
  if (!empty) return;
  const index = data.days.indexOf(day) + 1;
  $("map-empty-kicker").textContent = `DAY ${String(index).padStart(2, "0")} / ${label(day.base || "地点待补")}`;
  $("map-empty-title").textContent = label(day.title || day.outcome || "这一天的地图点待补充");
  const root = $("map-empty-items"); root.replaceChildren();
  items(day).forEach((item) => {
    const chip = document.createElement("span");
    chip.innerHTML = POI_ICONS[poiIconKey(item)];
    chip.append(document.createTextNode(label(item.name || "未命名项目")));
    root.append(chip);
  });
}

function appendPin(element, item, index) {
  const emblem = boardNode("span", "map-pin-emblem");
  emblem.innerHTML = POI_ICONS[poiIconKey(item)];
  const number = boardNode("span", "map-pin-number", String(index + 1).padStart(2, "0"));
  element.append(emblem, number, boardNode("span", "map-pin-label", label(item.name)));
}

// Keep the route fixed. Try a few neighbouring slots for the buttons only.
function spreadPins(points, width, height, diameter) {
  const placed = [], gap = diameter + 10;
  const offsets = [[0,0]];
  for (const r of [1,2]) offsets.push([-r,0],[r,0],[0,r],[0,-r],[-r,r],[r,r],[-r,-r],[r,-r]);
  for (const [x,y] of points) {
    const left = x * width / 100, top = y * height / 60;
    const offset = offsets.find(([dx,dy]) => {
      const u = left + dx * gap, v = top + dy * gap;
      return u >= diameter/2 && u <= width-diameter/2 && v >= diameter/2 && v <= height-diameter/2 &&
        !placed.some(([px,py]) => Math.abs(px-u) < gap-.01 && Math.abs(py-v) < gap-.01);
    }) || [0,0];
    placed.push([left + offset[0] * gap, top + offset[1] * gap]);
  }
  return placed;
}

// Route geometry is scoped to one preview and supplied only by the paired host.
// A dashed link across unlocated activities is an order hint, never a walking path.
function routeSegments(day) {
  const stops = items(day).map((item,index)=>({item,index})).filter(s=>point(s.item));
  if (stops.length < 2) return [];
  if (!state.walking?.[day.date]?.legs.some(leg=>leg.geometry)) {
    return [{walk:false,coordinates:stops.map(s=>[s.item.lon,s.item.lat])}];
  }
  return stops.slice(1).map((end,i)=>{
    const start = stops[i], leg = state.walking?.[day.date]?.legs[start.index];
    const path = leg?.to_index===end.index && leg?.geometry?.coordinates;
    return {walk:!!path, coordinates:path || [start,end].map(s=>[s.item.lon,s.item.lat])};
  });
}

let pinObserver;
// An offline map built only from the itinerary; no map scripts, fonts or tiles needed.
// Without coordinates we show the real day/stop order instead of inventing positions.
function renderStudioSchematic(data, selectedDay) {
  pinObserver?.disconnect();
  const root = $("map-fallback"), days = selectedDay ? [selectedDay] : data.days;
  const routes = days.map(day => ({day, index:data.days.indexOf(day), stops:items(day).map((item,index) => ({item,index})).filter(s => point(s.item))}));
  const located = routes.flatMap(r => r.stops), show = !state.mapReady || !located.length;
  root.hidden = !show; $("map-frame").classList.toggle("schematic-mode",show);
  if (!show) return;
  root.classList.add("studio-schematic"); root.replaceChildren();
  const heading = studioEmbed ? "本机路线示意 · 北 ↑" : "路线示意 · 北 ↑";
  root.append(boardNode("strong","schematic-heading",located.length ? heading : "路线顺序 · 尚无已定位站点"));
  if (!located.length) {
    const list = boardNode("div","route-sequence");
    (selectedDay ? items(selectedDay) : days).forEach((entry,i) => {
      const b = boardNode("button","sequence-entry"); b.type = "button";
      b.append(boardNode("b","","" + (i+1)),boardNode("span","",label(selectedDay ? entry.name : entry.title || entry.primary_outcome || entry.base || ("Day " + (i+1)))));
      if (selectedDay && state.selectedItem === entry.id) b.setAttribute("aria-pressed","true");
      b.addEventListener("click", () => { if (!selectedDay) selectDay(entry.date); else { state.selectedItem = entry.id; render(); } });
      list.append(b);
    });
    root.append(list,boardNode("small","schematic-note","这是按顺序排列的行程，不代表地点的地理位置。"));
    return;
  }
  const plot = boardNode("div","schematic-plot"), ns = "http://www.w3.org/2000/svg";
  const lines = document.createElementNS(ns,"svg"); lines.setAttribute("viewBox","0 0 100 60"); lines.setAttribute("preserveAspectRatio","none"); lines.setAttribute("aria-hidden","true");
  plot.append(lines);
  const baseLon = located[0].item.lon, dx = item => ((item.lon-baseLon+540)%360)-180;
  let xmin = 0, xmax = 0, ymin = located[0].item.lat, ymax = ymin;
  for (const route of routes) {
    route.parts = routeSegments(route.day);
    const extend = item => {
      xmin = Math.min(xmin,dx(item)); xmax = Math.max(xmax,dx(item));
      ymin = Math.min(ymin,item.lat); ymax = Math.max(ymax,item.lat);
    };
    route.stops.forEach(s=>extend(s.item));
    route.parts.forEach(p=>p.coordinates.forEach(([lon,lat])=>extend({lon,lat})));
  }
  const cos = Math.max(.05,Math.cos((ymin+ymax)*Math.PI/360)), scale = Math.max((xmax-xmin)*cos/80,(ymax-ymin)/44,1e-8);
  const sheet=selectedDay ? data.days.indexOf(selectedDay)+1 : 0;
  const box=state.pack?.maps?.[sheet];
  if(box) {
    const image=boardNode("img","atlas-base");
    image.src=state.pack.base+sheet+".webp"; image.alt="";
    plot.prepend(image);
    plot.classList.add("offline-sheet");
  }
  const xy = item => {
    if (box) {
      const [p]=window.TripCut.mapPoints([item],box);
      return [p.x,p.y*.6];
    }
    return [50+(dx(item)-(xmin+xmax)/2)*cos/scale,30+((ymin+ymax)/2-item.lat)/scale];
  };
  const pins = [];
  routes.forEach(({day,index,stops,parts}) => {
    for (const part of parts) {
      const line = document.createElementNS(ns,"polyline");
      line.setAttribute("points",part.coordinates.map(([lon,lat])=>xy({lon,lat}).join(",")).join(" "));
      if (part.walk) line.setAttribute("stroke-dasharray","none");
      line.setAttribute("stroke",dayColor(index)); line.setAttribute("vector-effect","non-scaling-stroke"); lines.append(line);
    }
    (selectedDay ? stops : stops.slice(0,1)).forEach(({item,index:stopIndex}) => {
      const [x,y] = xy(item), b = boardNode("button","schematic-stop"); b.type = "button";
      if (selectedDay) {
        b.classList.add("schematic-poi");
        b.setAttribute("aria-pressed", String(state.selectedItem === item.id));
        appendPin(b, item, stopIndex);
        dragSource(b,day.date,stopIndex,item);
        dragTarget(b,day.date,stopIndex);
      } else b.textContent = "D" + (index+1);
      b.style.setProperty("--day-color",dayColor(index));
      pins.push({b, point:[x,y], color:dayColor(index)});
      b.title = label(selectedDay ? item.name : "Day "+(index+1)+" · "+(day.title || day.base || "路线")); b.setAttribute("aria-label",b.title);
      b.addEventListener("click", () => { if (selectedDay) { state.selectedItem = item.id; render(); } else selectDay(day.date); });
      plot.append(b);
    });
  });
  const guides = document.createElementNS(ns,"g");
  guides.setAttribute("stroke-dasharray","none");
  guides.setAttribute("stroke-width","1.5");
  lines.append(guides);
  const hasWalking = routes.some(r=>r.parts.some(p=>p.walk));
  root.append(plot,boardNode("small","schematic-note",hasWalking ? "彩色实线为步行路网，虚线仅表示顺序，细线指向图标原位。非实时导航。" : "虚线表示游览顺序，短实线指向错开图标的原位置。非导航路线。"));
  if(box) {
    const credit=boardNode("div","atlas-credit");
    for(const [name,url] of [["OpenFreeMap","https://openfreemap.org/"],["© OpenMapTiles","https://openmaptiles.org/"],
      ["© OpenStreetMap","https://www.openstreetmap.org/copyright"]]) {
      const link=boardNode("a","",name);
      link.href=url;link.target="_blank";link.rel="noopener noreferrer";
      credit.append(link);
    }
    plot.append(credit);
  }
  const positionPins = () => {
    const width = plot.clientWidth, height = plot.clientHeight;
    if (!width || !height) return;
    const positions = spreadPins(pins.map(pin => pin.point), width, height, pins[0].b.offsetWidth);
    guides.replaceChildren();
    pins.forEach(({b, point:[x,y], color}, i) => {
      const [left, top] = positions[i];
      b.style.left = left + "px"; b.style.top = top + "px";
      b.classList.toggle("label-left", left > width/2);
      const u = left * 100 / width, v = top * 60 / height;
      if (Math.abs(x-u) < .01 && Math.abs(y-v) < .01) return;
      const guide = document.createElementNS(ns,"polyline");
      guide.setAttribute("points", `${x},${y} ${u},${v}`);
      guide.setAttribute("stroke",color);
      guide.setAttribute("vector-effect","non-scaling-stroke");
      guides.append(guide);
    });
  };
  if (window.ResizeObserver) {
    pinObserver = new ResizeObserver(positionPins);
    pinObserver.observe(plot);
  } else positionPins();
}

function renderMap(data) {
  if (!state.mapReady) return;
  state.markers.forEach((marker) => marker.remove()); state.markers = [];
  const lines = [];
  const bounds = new maplibregl.LngLatBounds();
  data.days.forEach((day, index) => {
    if (state.selectedDate && day.date !== state.selectedDate) return;
    const dayItems = items(day);
    const points = dayItems.filter(point);
    for (const {walk,coordinates} of routeSegments(day)) {
      lines.push({type:"Feature", properties:{color:dayColor(index),walk},geometry:{type:"LineString",coordinates}});
      if (walk) coordinates.forEach(pair=>bounds.extend(pair));
    }
    if (!state.selectedDate) {
      points.forEach((item) => bounds.extend([item.lon, item.lat]));
      const representative = points[0];
      if (representative) {
        const element = document.createElement("button");
        element.type = "button";
        element.className = "map-day-pin";
        element.style.setProperty("--day-color", dayColor(index));
        element.innerHTML = `<span>DAY</span><strong>${String(index + 1).padStart(2, "0")}</strong>`;
        const name = document.createElement("span"); name.className = "map-day-label"; name.textContent = label(day.title || day.outcome || day.base);
        element.append(name);
        element.title = `${dateLabel(day.date)} · ${name.textContent}`;
        element.setAttribute("aria-label", `进入 Day ${index + 1}：${name.textContent}`);
        element.addEventListener("click", () => selectDay(day.date));
        state.markers.push(new maplibregl.Marker({ element, anchor: "center" }).setLngLat([representative.lon, representative.lat]).addTo(state.map));
      }
      return;
    }
    const centerLon = points.length ? (Math.min(...points.map((item) => item.lon)) + Math.max(...points.map((item) => item.lon))) / 2 : 0;
    points.forEach((item) => {
      bounds.extend([item.lon, item.lat]);
      const element = document.createElement("button");
      element.type = "button";
      element.className = `map-pin${state.selectedDate === day.date && state.selectedItem === item.id ? " selected" : ""}${item.lon > centerLon ? " label-left" : ""}`;
      element.style.setProperty("--day-color", dayColor(index));
      appendPin(element, item, dayItems.indexOf(item));
      element.title = `${dateLabel(day.date)} · ${label(item.name)}`;
      element.setAttribute("aria-label", element.title);
      element.addEventListener("click", () => { state.selectedDate = day.date; state.selectedItem = item.id; render(); focusItem(item); });
      state.markers.push(new maplibregl.Marker({ element, anchor: "bottom", offset: [0, -7] }).setLngLat([item.lon, item.lat]).addTo(state.map));
    });
  });
  state.map.getSource("route-lines").setData({ type: "FeatureCollection", features: lines });
  if (!bounds.isEmpty()) {
    if (bounds.getNorth() === bounds.getSouth() && bounds.getEast() === bounds.getWest()) state.map.flyTo({ center: bounds.getCenter(), zoom: 13, duration: 650 });
    else state.map.fitBounds(bounds, { padding: { top: 80, right: 80, bottom: 90, left: 80 }, maxZoom: 14, duration: 650 });
  } else if (state.selectedDate) {
    const selectedDay = dayAt(data, state.selectedDate);
    const knownBasePoint = data.days.filter((day) => day.base === selectedDay.base).flatMap(items).find(point);
    if (knownBasePoint) state.map.flyTo({ center: [knownBasePoint.lon, knownBasePoint.lat], zoom: 12, duration: 650 });
  }
}

function focusItem(item) {
  if (state.mapReady && point(item)) state.map.flyTo({ center: [item.lon, item.lat], zoom: 14.5, duration: 600 });
}

function render() {
  if (!state.data) return;
  const data = activeData();
  renderHeader(); renderTabs(data); renderLegend(data);
  const day = state.selectedDate ? dayAt(data, state.selectedDate) : null;
  if (day) {
    renderDay(data, day);
    $("map-title").textContent = `Day ${data.days.indexOf(day) + 1} · ${label(day.base || "当日地图")}`;
    $("map-location-kicker").textContent = `DAY ${String(data.days.indexOf(day) + 1).padStart(2, "0")} · ${dateLabel(day.date)}`;
    $("map-location-title").textContent = label(day.title || day.outcome || day.base || "当天路线");
    $("map-location-note").textContent = state.proposal?.date === day.date ? "修改提案预览 · 尚未应用" : `${items(day).filter(point).length} 个已定位站点`;
  } else {
    renderOverview(data);
    $("map-title").textContent = "全程概览";
    $("map-location-kicker").textContent = "ALL DAYS / 全程";
    $("map-location-title").textContent = "整段旅程，一眼看清";
    $("map-location-note").textContent = state.proposal ? "含尚未应用的修改预览" : "点 Day 圆章或右侧列表，展开当天路线。";
    $("assistant-context").textContent = "全程旅程";
  }
  renderMapEmpty(data);
  renderMap(data);
  renderBoard(data, day);
}

function selectDay(date) {
  state.selectedDate = date; state.selectedItem = null;
  render();
  if (studioEmbed) window.parent.postMessage({type:"atlas-date",date},studioOrigin);
}

function initMap() {
  if (!window.maplibregl) return;
  try {
    const first = (activeData()?.days || []).flatMap(items).find(point);
    state.map = new maplibregl.Map({ container: "map", style: "https://tiles.openfreemap.org/styles/liberty", center: first ? [first.lon,first.lat] : [0,0], zoom: first ? 10 : 1, attributionControl: true });
    state.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    state.map.on("load", () => {
      state.map.addSource("route-lines", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      for (const walk of [false,true]) {
        const paint = {"line-color":["get","color"],"line-width":4,"line-opacity":.85};
        if (!walk) paint["line-dasharray"] = [1,1];
        state.map.addLayer({id:walk ? "walk-lines":"route-lines",type:"line",source:"route-lines",
          filter:["==",["get","walk"],walk],paint});
      }
      state.mapReady = true; render();
    });
  } catch { toast("未能打开街道底图，仍可查看路线示意。"); }
}

function addStylesheet(href) {
  const el=document.createElement("link"); el.rel="stylesheet"; el.href=href; document.head.append(el);
}
let streetMapLoading = false;
function loadStreetMap() {
  if (streetMapLoading) return;
  streetMapLoading = true;
  const trigger = $("load-street-map");
  trigger.disabled = true; trigger.textContent = "正在加载街道底图…";
  addStylesheet("https://unpkg.com/maplibre-gl@5.16.0/dist/maplibre-gl.css");
  const lib = document.createElement("script");
  lib.crossOrigin="anonymous"; lib.integrity="sha256-VYO6tYxE3T+h6noUzJ2iAtqHOsDUWrcu2xQoIIYW/XI=";
  lib.onload = () => { initMap(); trigger.hidden = true; };
  lib.onerror = () => { streetMapLoading = false; trigger.disabled = false; trigger.textContent = "重试在线底图"; };
  lib.src = "https://unpkg.com/maplibre-gl@5.16.0/dist/maplibre-gl.js"; document.head.append(lib);
}

function openDrawer() {
  $("assistant-drawer").classList.add("open"); $("assistant-drawer").setAttribute("aria-hidden", "false");
  $("drawer-backdrop").hidden = false; $("assistant-fab").setAttribute("aria-expanded", "true");
  $("drawer-close").focus();
}
function closeDrawer() {
  $("assistant-drawer").classList.remove("open"); $("assistant-drawer").setAttribute("aria-hidden", "true");
  $("drawer-backdrop").hidden = true; $("assistant-fab").setAttribute("aria-expanded", "false");
  $("assistant-fab").focus();
}

function demoProposal(day) {
  if (isHistoricalDemo()) {
    const after = structuredClone(day);
    after.items = items(day).filter((item) => !["rodin", "rest-morning"].includes(item.id));
    after.items.unshift({ id: "rest-morning", name: "上午放慢节奏 · 咖啡与休息", start: "10:00", end: "10:45", rigidity: "optional", note: "示意调整；未指定地点，不绘制地图点" });
    after.title = "左岸艺术 · 轻松版";
    after.pace = "medium";
    after.primary_outcome = "保留13:00奥赛，上午缩减一馆";
    after.first_cut = "特罗卡德罗看铁塔闪灯";
    if (after.guide) {
      after.guide.before = "上午改为10:00—10:45休息；仍须12:40到奥赛安检，保护13:00时段。";
      after.guide.transport = "休息后前往荣军院，再步行到奥赛；这只是路线模拟，交通与管制未重新核验。";
      after.guide.decision = "迟到时可再删荣军院，不能压缩奥赛到场缓冲；下雨或疲劳取消铁塔夜景。";
    }
    return { summary: "示意：删去罗丹美术馆，上午留休息；荣军院与13:00奥赛保持原时段。", day: after, warnings: ["这是历史案例的本地模拟，不代表真实改票或重新核验了开放情况。"] };
  }
  const after = structuredClone(day);
  after.items = items(day).filter((item) => !["garden", "free-afternoon"].includes(item.id));
  after.items.splice(1, 0, { id: "free-afternoon", name: "自由午后 · 咖啡与休息", start: "12:30", end: "15:00", rigidity: "optional", note: "可随体力调整；尚未指定地点，不在地图上虚构点位。" });
  after.outcome = "保留已预约的画廊，午后留出充足休息时间";
  after.first_cut = "自由午后 · 咖啡与休息";
  return { summary: "保留 10:00 的画廊入场；去掉固定花园行程，午后改为可自行决定的休息时段。", day: after, warnings: ["这是虚构示例的模拟提案，没有查询真实营业时间或票务。"] };
}

function diffRows(before, after) {
  const oldItems = items(before), newItems = items(after);
  const oldById = new Map(oldItems.map((item) => [item.id, item]));
  const newById = new Map(newItems.map((item) => [item.id, item]));
  const rows = [];
  oldItems.forEach((item) => {
    if (!newById.has(item.id)) rows.push({ type: "removed", text: `${item.start || "—"} · ${label(item.name)}` });
    else if (JSON.stringify(item) !== JSON.stringify(newById.get(item.id))) rows.push({ type: "removed", text: `${item.start || "—"} · ${label(item.name)}（原安排）` });
    else if (fixedLabel(item, state.data)) rows.push({ type: "kept", text: `${item.start || "—"} · ${label(item.name)}（固定安排保留）` });
  });
  newItems.forEach((item) => {
    if (!oldById.has(item.id) || JSON.stringify(item) !== JSON.stringify(oldById.get(item.id))) rows.push({ type: "added", text: `${item.start || "—"} · ${label(item.name)}` });
  });
  return rows.length ? rows : [{ type: "kept", text: "站点未变化；请核对说明和风险提示。" }];
}

function showProposal(result, before, proposalId = null) {
  state.proposal = { date: before.date, after: result.day, before, id: proposalId, summary: result.summary, warnings: result.warnings || [] };
  $("proposal-panel").hidden = false;
  $("proposal-title").textContent = `${dateLabel(before.date)} 的调整`;
  $("proposal-summary").textContent = result.summary;
  const diff = $("proposal-diff"); diff.replaceChildren();
  diffRows(before, result.day).forEach((row) => {
    const node = document.createElement("div"); node.className = `diff-row ${row.type}`;
    const mark = document.createElement("span"); mark.textContent = row.type === "added" ? "+" : row.type === "removed" ? "−" : "=";
    const copy = document.createElement("span"); copy.textContent = row.text;
    node.append(mark, copy); diff.append(node);
  });
  $("proposal-warnings").hidden = !state.proposal.warnings.length;
  $("proposal-warnings").textContent = state.proposal.warnings.join("；");
  $("apply-button").textContent = state.source === "bridge" ? "确认并写入本地行程 →" : "应用到当前示例 →";
  render();
  $("proposal-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}

async function api(path, method = "GET", body = undefined, { bridge = state.bridge || state.candidate, signal } = {}) {
  if (!bridge) throw new Error("缺少本机连接信息；请先启动 bridge/server.py 并使用它给出的链接。 ");
  const response = await fetch(`http://127.0.0.1:${bridge.port}/api/${path}`, { method, signal, headers: { "Content-Type": "application/json", "X-Trip-Token": bridge.token }, body: body ? JSON.stringify(body) : undefined, cache: "no-store", targetAddressSpace: "loopback" });
  const value = await response.json();
  if (!response.ok) throw new Error(value.details?.length ? `${value.error}：${value.details.join("；")}` : value.error || `HTTP ${response.status}`);
  return value;
}

// A newer selection wins even if an older read is already parsing JSON.
let sourceChange = null, syncRequest = null;
function cancelSync() {
  syncRequest?.abort();
  syncRequest = null;
}

function beginSourceChange() {
  cancelSync();
  sourceChange?.abort();
  sourceChange = new AbortController();
  return sourceChange.signal;
}

function finishSourceChange(signal) {
  if (signal.aborted) return;
  sourceChange = null;
  $("connect-confirm").disabled = false;
}

function setTrip(data, source) {
  state.pack=null;
  Object.assign(state, { data, source, selectedDate: null, selectedItem: null, proposal: null, syncError: null, externalUpdate: false });
  $("proposal-panel").hidden = true;
  $("change-request").value = "";
  render();
}

async function connect() {
  if (state.busy) return toast("请等待当前调整完成再切换旅程。");
  if (!state.candidate && !state.bridge) { toast("先运行本机桥接，再使用它打印的专属链接打开此页面。"); return; }
  const signal = beginSourceChange(), bridge = state.candidate || state.bridge;
  $("connect-confirm").disabled = true;
  try {
    const health = await api("health", "GET", undefined, {bridge, signal});
    if (signal.aborted) return;
    if (!health.provider_available && !health.codex_available) throw new Error(`本机未找到 ${health.provider_label || "所选代理 CLI"}，请先安装或配置 --cli-bin`);
    const result = await api("trip", "GET", undefined, {bridge, signal});
    if (signal.aborted) return;
    if (!result.trip?.trip || !Array.isArray(result.trip.days)) throw new Error("本机行程格式不完整");
    if (result.validation_errors?.length) throw new Error(`本机行程未通过校验：${result.validation_errors[0]}`);
    state.bridge = bridge;
    state.providerLabel = health.provider_label || "本机代理";
    state.canPropose = health.can_propose ?? Boolean(health.codex_available);
    state.tripPath = health.trip_path || null;
    state.version = result.version;
    setTrip(result.trip, "bridge");
    $("connect-dialog").close(); toast(state.canPropose ? `已连接 ${state.providerLabel}。修改前仍会要求你确认。` : "已连接本机行程。代理保存文件后，工作台会自动刷新。");
  } catch (error) {
    if (signal.aborted) return;
    const hint = error instanceof TypeError ? "请检查桥接是否仍在运行，并在浏览器网站设置中允许此页面访问本机／回环网络后重试。" : error.message;
    toast(`连接失败：${hint}`);
  }
  finally { finishSourceChange(signal); }
}

async function generate() {
  if (state.busy || sourceChange) return;
  if (!state.selectedDate) { toast("请先选择要调整的某一天。"); return; }
  const request = $("change-request").value.trim();
  if (request.length < 3) { toast("请用至少 3 个字描述想调整的地方。"); return; }
  cancelSync();
  state.busy = true; $("generate-button").disabled = true; $("proposal-loading").querySelector("strong").textContent = state.source === "demo" ? "正在预览示例调整…" : `${state.providerLabel || "代理"} 正在整理修改提案…`; $("proposal-loading").hidden = false; $("proposal-panel").hidden = true;
  try {
    const before = dayAt(state.data, state.selectedDate);
    if (state.source === "bridge" && state.canPropose) {
      const result = await api("propose", "POST", { date: state.selectedDate, request });
      showProposal(result.proposal, result.before, result.proposal_id);
    } else if (state.source === "demo" && state.selectedDate === state.data.days[1]?.date) {
      await new Promise((resolve) => setTimeout(resolve, 650));
      showProposal(demoProposal(before), before);
    } else {
      throw new Error("这个示例只提供 Day 2 的模拟调整，请先选择第 2 天。");
    }
  } catch (error) { toast(error.message); }
  finally { state.busy = false; $("generate-button").disabled = false; $("proposal-loading").hidden = true; }
}

async function copyHandoff() {
  if (!state.selectedDate) { toast("请先选择要调整的某一天。"); return; }
  const request = $("change-request").value.trim();
  if (request.length < 3) { toast("请先写下至少 3 个字的修改要求。"); return; }
  const shared = state.source === "bridge" && !state.canPropose && state.tripPath;
  const target = shared ? `请直接修改本机文件 ${state.tripPath}。` : "请修改我提供的 trip.json。";
  const finish = shared ? "保存并校验同一份文件后告诉我；工作台会自动刷新。" : "完成后请给我可下载的完整 trip.json，我会重新导入工作台。";
  const message = `请使用已安装的 plan-and-maintain-trips Skill。${target}只调整 ${state.selectedDate}，要求：${request}\n请保护所有硬预约、固定时间、地点和预订编号；核实会变化的开放与票务信息；更新受影响的清单和说明。不要改 Skill 目录里的示例。${finish}未确认的事实请标注待核实，不要伪造。`;
  try {
    await navigator.clipboard.writeText(message);
    toast(shared ? "已复制要求。交给你的本机 AI 代理；保存同一文件后工作台会自动刷新。" : "已复制要求。请先下载当前行程 JSON，连同要求交给你的 AI 代理；完成后重新导入。");
  } catch { toast("复制失败，请检查浏览器的剪贴板权限。"); }
}

async function applyProposal() {
  if (!state.proposal || state.busy || sourceChange) return;
  state.busy = true; $("apply-button").disabled = true;
  try {
    if (state.source === "bridge") {
      const result = await api("apply", "POST", { proposal_id: state.proposal.id });
      state.data = result.trip;
      state.version = result.version;
      state.externalUpdate = false;
      toast("已写入本地 trip.json；原文件另有 .bak 备份。");
    } else {
      state.data.days = state.data.days.map((day) => day.date === state.proposal.date ? state.proposal.after : day);
      toast("已应用到当前浏览器示例；刷新会恢复原状，可下载 JSON 保存。");
    }
    state.proposal = null; $("proposal-panel").hidden = true; render(); closeDrawer();
  } catch (error) { toast(`未应用：${error.message}`); }
  finally { state.busy = false; $("apply-button").disabled = false; }
}

function downloadTrip() {
  const blob = new Blob([`${JSON.stringify(state.data, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = `${state.data.trip?.id || "trip"}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function syncTrip() {
  if (state.source !== "bridge" || state.busy || state.proposal || sourceChange || syncRequest ||
      document.visibilityState === "hidden" || (window.TripCut && document.querySelector(".trip-cut[open]"))) return;
  const request = new AbortController(), bridge = state.bridge, version = state.version;
  syncRequest = request;
  const stale = () => request.signal.aborted || state.source !== "bridge" || state.bridge !== bridge || state.version !== version || state.busy || state.proposal;
  try {
    const result = await api("trip", "GET", undefined, {bridge, signal: request.signal});
    if (stale()) return;
    if (result.validation_errors?.length) throw new Error(`文件未通过校验：${result.validation_errors[0]}`);
    if (result.version !== state.version) {
      state.data = result.trip;
      state.version = result.version;
      state.externalUpdate = true;
      if (!dayAt(state.data, state.selectedDate)) state.selectedDate = null;
      state.selectedItem = null;
      render();
      toast("本机行程已更新，地图和日程已同步。");
    }
    state.syncError = null;
  } catch (error) {
    if (stale()) return;
    if (error.message !== state.syncError) toast(`暂未同步：${error.message}`);
    state.syncError = error.message;
  } finally { if (syncRequest === request) syncRequest = null; }
}

function openCut(index) {
  if (!window.TripCut || !state.data || state.busy || sourceChange || studioEmbed) return;
  cancelSync();
  const data=state.data;
  const paris=state.source==="demo" && isHistoricalDemo();
  const bridge=state.source==="bridge" && state.canPropose;
  const old=state.proposal;
  const current=data.days.findIndex(d=>d.date===(old?.date || state.selectedDate));
  window.TripCut.open({
    data, pack:state.pack, index:current>=0 ? current : data.days[index] ? index : paris ? 3 : 0,
    mode:paris?"demo":bridge?"bridge":state.source==="example"?"example":"read",
    option:old && {...old,day:old.after},
    generate:bridge ? async (date,message)=>{
      const result=await api("propose","POST",{date,request:message || "当天轻松一点，保护所有预约。"});
      return {...result.proposal,date,id:result.proposal_id};
    } : null,
    exit:date=>selectDay(date),
    adopt:(option,date,message)=>{
      selectDay(date);
      openDrawer();
      if (option) showProposal(option,dayAt(data,date),option.id);
      else { $("change-request").value=message || ""; $("change-request").focus(); }
    }
  });
}

function wireEvents() {
  if (window.TripCut) $("cut-open").addEventListener("click",()=>openCut());
  $("try-demo").addEventListener("click", () => {
    if (state.source !== "demo" || !isHistoricalDemo() || !state.data.days[1]) return;
    selectDay(state.data.days[1].date);
    $("change-request").value = "把上午安排得轻松一点，保留 13:00 的奥赛博物馆。";
    $("workspace").scrollIntoView({block: "start"});
    openDrawer();
    $("generate-button").focus();
  });
  $("plan-own").addEventListener("click", () => $("start-dialog").showModal());
  $("connect-button").addEventListener("click", () => $("connect-dialog").showModal());
  $("status-action").addEventListener("click", () => {
    if (state.proposal) openDrawer();
    else if (state.externalUpdate) $("workspace").scrollIntoView({block:"start"});
    else if ((state.source === "demo" || state.source === "example") && !state.candidate) $("start-dialog").showModal();
    else $("connect-dialog").showModal();
  });
  $("connect-confirm").addEventListener("click", connect);
  $("import-button").addEventListener("click", () => $("trip-file").click());
  $("trip-file").addEventListener("change", async (event) => {
    const file = event.target.files?.[0]; if (!file) return;
    event.target.value = "";
    if (state.busy) return toast("请等待当前调整完成再切换旅程。");
    const signal = beginSourceChange();
    try {
      const data = JSON.parse(await file.text());
      if (signal.aborted) return;
      if (!data.trip || !Array.isArray(data.days) || !data.days.length) throw new Error("文件缺少 trip 或 days");
      Object.assign(state, {bridge: null, candidate: null, providerLabel: null, canPropose: false, tripPath: null, version: null});
      sessionStorage.removeItem("trip-bridge");
      setTrip(data, "import");
      toast("已在浏览器中打开行程；没有上传到服务器。");
    } catch (error) { if (!signal.aborted) toast(`导入失败：${error.message}`); }
    finally { finishSourceChange(signal); }
  });
  $("map-overview").addEventListener("click", () => selectDay(null));
  $("export-button").addEventListener("click", downloadTrip);
  $("save-example").addEventListener("click",downloadTrip);
  $("assistant-fab").addEventListener("click", openDrawer);
  $("adjust-button").addEventListener("click", openDrawer);
  $("drawer-close").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && $("assistant-drawer").classList.contains("open")) closeDrawer(); });
  $("relax-suggestion").addEventListener("click", () => { $("change-request").value = "把这一天放松一点，但保留所有已预约项目和固定时间。"; });
  $("rain-suggestion").addEventListener("click", () => { $("change-request").value = "准备雨天替代方案，保留已预约项目和固定时间。"; });
  $("generate-button").addEventListener("click", generate);
  $("handoff-download").addEventListener("click", downloadTrip);
  $("handoff-button").addEventListener("click", copyHandoff);
  $("discard-button").addEventListener("click", () => { state.proposal = null; $("proposal-panel").hidden = true; render(); toast("已放弃提案，原行程没有变化。"); });
  $("apply-button").addEventListener("click", applyProposal);
}

async function exampleMedia(id) {
  // The example registry, not imported JSON, selects a trusted local asset directory.
  const base=new URL("./examples/"+id+"/",document.baseURI).href;
  const read=name=>fetch(base+name).then(r=>r.ok?r.json():{}).catch(()=>({}));
  const [maps,photos]=await Promise.all([read("maps.json"),read("photos.json")]);
  for(const item of Object.values(photos)) item.url=base+encodeURIComponent(item.file);
  return {base,maps,photos};
}

async function boot() {
  const trigger=$("load-street-map"), consent=$("map-consent");
  trigger.addEventListener("click", () => { consent.returnValue = "cancel"; consent.showModal(); });
  consent.addEventListener("close", () => { if (consent.returnValue === "online") loadStreetMap(); });
  $("day-cut").addEventListener("click",()=>{
    if (studioEmbed) parent.postMessage({type:"atlas-cut",date:state.selectedDate},studioOrigin);
    else openCut();
  });
  if (studioEmbed) {
    // The local planner owns authentication, writes and conversation. This frame only renders.
    document.body.classList.add("studio-embed");
    document.querySelectorAll(".topbar,.masthead,.status-ribbon,.assistant-fab,.assistant-drawer,#export-button").forEach(el => { el.hidden = true; });
    document.querySelector(".site-note").textContent = "本机旅行画布 · 在线街道底图由 OpenStreetMap contributors / OpenFreeMap 提供，仅在你选择时加载。";
    $("map-overview").addEventListener("click", () => selectDay(null));
    $("adjust-button").textContent = "用对话调整这一天 ↗";
    $("adjust-button").addEventListener("click", () => parent.postMessage({type:"atlas-chat",date:state.selectedDate},studioOrigin));
    trigger.hidden = false;
    const shell = document.querySelector(".shell");
    let previousHeight = 0;
    const report = () => {
      const height = Math.ceil(shell.getBoundingClientRect().height);
      if (height && height !== previousHeight) { previousHeight = height; parent.postMessage({type:"atlas-height",height},studioOrigin); }
    };
    if (window.ResizeObserver) new ResizeObserver(report).observe(shell);
    window.addEventListener("resize",report);
    window.addEventListener("message", event => {
      if (event.source !== parent || event.origin !== studioOrigin || event.data?.type !== "studio-trip") return;
      const {trip,date} = event.data;
      if (!trip?.trip || !Array.isArray(trip.days)) return;
      state.data = trip; state.source = "studio"; state.selectedDate = dayAt(trip,date) ? date : null;
      state.pack=event.data.pack || null;
      state.walking = event.data.walking;
      state.preview = !!event.data.preview;
      $("adjust-button").hidden = state.preview;
      document.querySelector(".map-scale-note").textContent = "实线为步行路网估算，虚线只表示顺序。请按实际入口导航。";
      if (!streetMapLoading) trigger.hidden = !trip.days.some(day => items(day).some(point));
      state.selectedItem = null; render();
      report();
    });
    parent.postMessage({type:"atlas-ready"},studioOrigin);
    return;
  }
  wireEvents();
  addStylesheet("https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Noto+Sans+SC:wght@400;500;600;700&family=Noto+Serif+SC:wght@500;600;700&display=swap");
  setInterval(syncTrip, 5000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncTrip(); });
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const port = Number(hash.get("port")); const token = hash.get("token");
  if (Number.isInteger(port) && port >= 1024 && port <= 65535 && token && token.length >= 32) {
    state.candidate = { port, token };
    sessionStorage.setItem("trip-bridge", JSON.stringify(state.candidate));
    history.replaceState(null, "", location.pathname + location.search);
    setStatus("检测到本机工作台链接。点击「连接本机」并允许浏览器连接本机服务。", "连接本机");
  } else {
    try { state.candidate = JSON.parse(sessionStorage.getItem("trip-bridge") || "null"); }
    catch { sessionStorage.removeItem("trip-bridge"); }
  }
  try {
    const query=new URLSearchParams(location.search);
    const example=new Map([["kyoto","kyoto.example.json"]]).get(query.get("example"));
    const demoFile = example || (query.get("demo") === "lisbon" ? "trip.example.json" : "paris.demo.json");
    const response = await fetch(`../assets/${demoFile}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const demo = await response.json();
    const pack = example ? await exampleMedia(query.get("example")) : null;
    if (state.source === "demo") {
      if(example) {
        state.source="example"; state.pack=pack;
        $("switch-example").href="./";
        $("switch-example").textContent="巴黎示例";
      }
      state.data = demo; render();
      const cut = Number(new URLSearchParams(location.search).get("cut"));
      if (Number.isInteger(cut) && cut>0 && cut<=demo.days.length) openCut(cut-1);
    }
  } catch (error) {
    if (state.source !== "demo") return;
    $("trip-title").textContent = "暂时无法打开示例";
    setStatus(`示例数据加载失败：${error.message}。可尝试导入自己的 trip.json。`);
  } finally {
    // A direct replay already has an offline basemap. Don't fetch another map behind it.
    if (state.source!=="example" && (!window.TripCut || !document.querySelector(".trip-cut[open]"))) loadStreetMap();
    else $("load-street-map").hidden = false;
  }
}

boot();
