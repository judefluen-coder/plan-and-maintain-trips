"use strict";

// Same asset path as the original studio so a running, older local server can serve it.
const TripOutline = (() => {
  const plain = s => s.replace(/\*\*|__/g,"").trim();
  const label = /^(?:day\s*(\d{1,3})|第\s*([〇零一二两三四五六七八九十\d]+)\s*[天日]|(抵达日|到达日|首日)|(离开日|离境日|返程日|最后一天|末日))(?=\s|[：:｜|—–·、，,.-]|$)/i;
  function ordinal(s) {
    if (/^\d+$/.test(s)) return Number(s);
    const digits = "零一二三四五六七八九", n = c => digits.indexOf(c === "两" ? "二" : c);
    if (/^[一二两三四五六七八九]?十[一二三四五六七八九]?$/.test(s)) {
      const [a,b] = s.split("十"); return (a ? n(a) : 1)*10 + (b ? n(b) : 0);
    }
    return s.length === 1 ? n(s) : -1;
  }
  function explicit(value) {
    if (!Array.isArray(value?.days) || !value.days.length) return null;
    const days = [];
    for (const day of value.days) {
      if (typeof day?.title !== "string" || !day.title.trim() ||
          !Array.isArray(day.items) || !day.items.every(item => typeof item === "string" && item.trim())) return null;
      days.push({title:day.title.trim(),items:day.items.map(item => item.trim())});
    }
    return {days};
  }
  function legacy(content) {
    if (typeof content !== "string") return null;
    const days = [];
    let sublines = false, finalDay = false;
    for (const source of content.split(/\r?\n/)) {
      let line = source.trim().replace(/^#{1,6}\s+/,"").replace(/^[-*•]\s+/,"");
      const prefix = line.match(/^(\d{1,3})[.)、．]\s*/);
      if (prefix) line = line.slice(prefix[0].length);
      const clean = plain(line), mark = clean.match(label);
      if (!mark) {
        if (sublines && !prefix && clean && (/^\s*[-*•]\s+/.test(source) || /^(?:上午|早上|中午|下午|傍晚|晚上|\d{1,2}:\d{2})/.test(clean))) {
          days.at(-1).items.push(clean);
        } else if (clean || !days.length) sublines = false;
        continue;
      }
      const next = days.length+1;
      const number = mark[1] ? Number(mark[1]) : mark[2] ? ordinal(mark[2]) : mark[3] ? 1 : next;
      if (finalDay || number !== next || (prefix && Number(prefix[1]) !== next)) return null;
      finalDay = !!mark[4]; sublines = true;
      // Keep body text from the same line, e.g. "**Day 2: Gallery** Take a lunch break."
      const bold = line.match(/^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/);
      const rest = (bold ? plain(bold[1]) : clean).slice(mark[0].length).replace(/^[\s：:｜|—–·、，,.-]+/,"");
      const title = rest.replace(/[。.]$/,"").trim() || mark[0];
      if (/[?？]/.test(clean)) return null;
      days.push({title,items:bold && bold[2] ? [plain(bold[2])] : []});
    }
    return days.length >= 2 && days.every(d => !label.test(d.title) || d.items.length) ? {days} : null;
  }
  function fromHistory(history) {
    if (!Array.isArray(history)) return null;
    for (let i = history.length-1; i >= 0; i--) {
      const turn = history[i];
      if (turn?.role !== "assistant") continue;
      const outline = explicit(turn.outline) || legacy(turn.content);
      if (outline) return outline;
    }
    return null;
  }
  return {fromHistory};
})();
// A form submission must never consume hidden text from a different editor.
function scopedRequest(message, version, date, relativeDay, fromComposer) {
  const prefix = fromComposer && relativeDay ? "[当前画布：日期未定，第 " + relativeDay + " 天] " : "";
  return {version, date:fromComposer ? date : null, message:prefix + message};
}
function canvasResult(before, after) {
  if (after.pending && after.pending.id !== before.pending?.id) return "draft";
  // Restoring a previous outline on reload is different from receiving a new one.
  const replies = (after.history || []).slice(before.history?.length || 0);
  return !after.trip && !after.pending && TripOutline.fromHistory(replies.slice(-1)) ? "outline" : "clarify";
}

const stable = (value) => JSON.stringify(value, (_, v) => (
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v
));
const changeLabels = {
  name:"名称", start:"开始", end:"结束", note:"备注", address:"地址", title:"主题", base:"住宿地",
  status:"状态", time_text:"时间说明", intended_date:"预约日", intended_time:"预约时段",
  booking_id:"关联预约", rigidity:"固定程度", anchor_id:"关联安排", anchor_ids:"固定安排",
  mode_from_previous:"交通方式", arrival_buffer_minutes:"提前到场（分钟）", lat:"纬度", lon:"经度", time:"时间", date:"日期",
  primary_outcome:"当天重点", outcome:"当天重点", pace:"节奏", first_cut:"优先可删",
  weather_fallback:"天气备选", guide:"执行指南", links:"链接", before:"出门前", food:"餐食",
  transport:"交通", decision:"临场取舍", source_url:"来源", checked_at:"核验时间", item:"项目",
  action:"待办", fallback:"备选", start_date:"起始日期", end_date:"结束日期", travelers:"人数"
};
function fieldChanges(before,after) {
  const keys = new Set([...Object.keys(before),...Object.keys(after)]);
  return [...keys].filter(k => stable(before[k]) !== stable(after[k])).map(k => ({
    label:changeLabels[k] || k, before:before[k], after:after[k]
  }));
}
// Consume one matching record at a time: two identical stops are still two visits.
function itemChanges(before=[],after=[]) {
  const record = x => typeof x === "string" ? {name:x} : x;
  const old = before.map(record), next = after.map(record);
  const ids = new Map();
  old.forEach((item,i) => {
    const key = item.id != null ? "id:"+item.id : "name:"+(item.name || item.item || "");
    if (!ids.has(key)) ids.set(key,[]);
    ids.get(key).push(i);
  });
  const matches = next.map(item => {
    const key = item.id != null ? "id:"+item.id : "name:"+(item.name || item.item || "");
    return ids.get(key)?.shift();
  });
  const kept = matches.filter(i => i !== undefined);
  const reordered = kept.some((i,n) => n && i < kept[n-1]);
  const changes = [];
  next.forEach((item,i) => {
    const prev = matches[i];
    if (prev === undefined) { changes.push({type:"新增",item,index:i}); return; }
    const fields = fieldChanges(old[prev],item);
    if (reordered && i !== prev) fields.unshift({label:"顺序",before:prev+1,after:i+1});
    if (fields.length) changes.push({type:"调整",item,index:i,fields});
  });
  for (const missing of ids.values()) {
    for (const i of missing) changes.push({type:"移除",item:old[i],index:i});
  }
  return changes;
}

if (typeof document === "undefined") {
  module.exports = {...TripOutline,scopedRequest,canvasResult,itemChanges,fieldChanges};
} else {
window.TripOutline = TripOutline;
const byId = (id) => document.getElementById(id);
const frame = byId("map");
const tokenKey = "trip-studio-pair";
// A refresh always opens the overview, not the previously scrolled day.
// Don't restore the previous iframe's scroll offset halfway through the new layout.
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
const fragment = new URLSearchParams(location.hash.slice(1));
const token = fragment.get("token") || sessionStorage.getItem(tokenKey);
if (fragment.has("token")) {
  sessionStorage.setItem(tokenKey, token);
  history.replaceState(null, "", location.pathname + location.search);
}
let session = null;
let date = null;
let busy = false;
let generatingCanvas = false;
let stopped = false;
let frameReady = false;
let refreshNeeded = false;
const shownTrip = () => session?.pending?.trip || session?.trip;
// Relative keys are view-only: never send them to the dated trip API or exports.
function atlasTrip() {
  if (shownTrip()) return planning?.preview()?.trip || shownTrip();
  if (!relativeOutline) return null;
  return {undated:true,trip:{title:relativeOutline.days.length+" 天旅行预览"},anchors:[],bookings:[],segments:[],
    days:relativeOutline.days.map((day,i) => ({date:"day-"+(i+1),title:day.title,
      items:day.items.map(name=>({name}))}))};
}
function setPane(name, open, focus = false) {
  const pane = byId(name+"-pane"), button = byId(name === "chat" ? "toggle-chat" : "toggle-editor");
  if (!pane || !button) return;
  pane.hidden = !open; button.setAttribute("aria-expanded",String(open));
  if (open) {
    if (name === "chat" && focus) byId("message").focus();
    else if (focus) pane.scrollIntoView({block:"start"});
  }
}
function openChat() { setPane("chat",true,true); }
const node = (tag, value, className) => {
  const element = document.createElement(tag);
  if (value != null) element.textContent = value;
  if (className) element.className = className;
  return element;
};
const planning = window.StudioPlanning?.({api, action, render, controls, selectDate, node, setPane, openReview, notice, replyText, editStop});
const editor = window.StudioEditor?.({api,action,render,openReview,selectDate,node,snapshot:()=>session,stale:()=>refreshNeeded});
function replyText(value) {
  const p = node("p"), text = String(value || "");
  const urls = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s<>\[\]()]+)\)|(https?:\/\/[^\s<>\[\]()，。；、）】]+)/gi;
  let start = 0;
  for (const match of text.matchAll(urls)) {
    p.append(document.createTextNode(text.slice(start,match.index)));
    const raw = match[2] || match[3].replace(/[.,;:!?]+$/,"");
    let link;
    try {
      const parsed = new URL(raw);
      if (["https:","http:"].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        link = node("a",match[1] || raw); link.href = parsed.href; link.target = "_blank"; link.rel = "noopener noreferrer";
      }
    } catch { /* unparseable citations remain plain text */ }
    if (link) {
      p.append(link);
      if (match[3]) p.append(document.createTextNode(match[3].slice(raw.length)));
    } else p.append(document.createTextNode(match[0]));
    start = match.index + match[0].length;
  }
  p.append(document.createTextNode(text.slice(start))); return p;
}

function notice(message = "") {
  byId("notice").replaceChildren();
  if (message) byId("notice").append(message);
  byId("notice").hidden = !message;
}
function error(message = "") {
  byId("error-text").textContent = message;
  byId("error").hidden = !message;
  if (message) {
    if (byId("review-dialog").open) byId("review-dialog").close();
    byId("error").scrollIntoView({block:"nearest"});
  }
}
async function api(path, body, binary = false, signal) {
  if (session?.capabilities?.planning_tools && ["chat","generate","compare","routes"].includes(path)) {
    return planning.track(path, body, request);
  }
  return request(path, body, binary, signal);
}
async function request(path, body, binary = false, signal) {
  if (!token) throw new Error("本页缺少本机配对凭据，请使用工作台启动时打开的专属链接。");
  const init = {method:body === undefined ? "GET" : "POST", cache:"no-store", headers:{"X-Trip-Token":token}};
  if (signal) init.signal=signal;
  if (body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
  let response;
  try { response = await fetch("/api/" + path, init); }
  catch { throw new Error("未能连接本机工作台。请检查服务是否仍在运行，再重新读取；未发送的文字仍在输入框。"); }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if ([401,403,409].includes(response.status)) refreshNeeded = true;
    throw new Error(data.error || ("本机服务返回 " + response.status));
  }
  return binary ? response.blob() : response.json();
}
function controls() {
  const pending = session?.pending;
  const blocked = stopped || busy || !session || refreshNeeded || !!planning?.preview();
  byId("import-plan").disabled = blocked;
  byId("import-plan").hidden = !!(shownTrip() || session?.history?.some(m=>m.role==="user"));
  byId("sample-plan").hidden=byId("import-plan").hidden || !editor;
  byId("sample-plan").disabled=blocked;
  byId("versions-open").disabled=blocked || !editor || !!pending;
  byId("versions-open").title=pending?"先保存或放弃草案，再查看历史版本":"查看与当前版本的差异";
  planning?.block(stopped || busy || !session || refreshNeeded);
  byId("toggle-chat").disabled = byId("toggle-editor").disabled = !!planning?.preview();
  byId("intake-generate").textContent = generatingCanvas ? "正在生成画布…" : "生成逐日画布 →";
  byId("send").disabled = blocked;
  const canGenerate = !!(shownTrip() || session?.history?.some(m => m.role === "user") || byId("message").value.trim());
  const generate = byId("generate-canvas");
  generate.disabled = blocked || !canGenerate;
  byId("start").textContent = "先自由聊聊 →";
  byId("start").disabled = blocked;
  generate.textContent = generatingCanvas ? "正在整理画布…" : shownTrip() ? "根据对话更新画布" : relativeOutline && !byId("message").value.trim() ? "查看逐日画布" : "生成行程画布";
  byId("canvas-hint").textContent = !canGenerate ? "先写一点旅行想法，即可直接生成；也可以先发送、聊几轮再生成。" :
    shownTrip() ? "用画布编辑单项，或用对话调整几天；草案可以继续改。" : "根据已聊内容和输入框里的补充，按天整理成可编辑的草案。";
  document.querySelectorAll(".canvas-edit-control").forEach(b => b.disabled = blocked);
  document.querySelectorAll("[data-outline-action],#intake-discuss,#intake-generate").forEach(b => b.disabled = blocked);
  byId("toggle-editor").hidden = !shownTrip();
  byId("message").readOnly = busy || stopped;
  byId("send").textContent = busy && !generatingCanvas ? "处理中…" : "发送 ↑";
  byId("apply").disabled = blocked || !!document.querySelector(".protected input:not(:checked)");
  byId("discard").disabled = blocked;
  byId("review-open").disabled = byId("review-dock").disabled = blocked;
  byId("export").disabled = blocked || !session?.trip || !!pending;
  byId("publish").disabled = blocked || !session?.trip || !!pending || !session?.feishu_available;
  byId("publish").title = session?.feishu_available ? "发布已确认的版本" : "本机未配置可用飞书发布工具，可先下载攻略包";
  byId("retry").disabled = busy || stopped;
  byId("stop").disabled = busy || !session || stopped;
  byId("hint").textContent = stopped ? "本机服务已停止。下次打开同一旅程即可继续。" : busy ? byId("work-progress").textContent || "正在处理，请保留本页面。" : pending ? "还可继续讨论这份草案，确认后才会替换已保存的版本。" :
    "行程将发送给你授权的 Codex；变更须先确认。";
}
async function action(work, {propagate=false}={}) {
  if (busy || stopped) return;
  busy = true; notice(); error(); controls();
  try { return await work(); }
  catch (err) {
    error(err.message);
    if (!session) { byId("connection").textContent = "未连接本机工作台"; byId("connection").dataset.online = "false"; }
    if (propagate) throw err;
  }
  finally { busy = false; controls(); }
}
function itemText(item) {
  if (typeof item === "string") return item;
  return [item.start && [item.start,item.end].filter(Boolean).join("–"), item.name || item.title || item.id].filter(Boolean).join("  ");
}
function dayTitle(day) { return day.title || day.primary_outcome || day.base || "当天计划"; }
function sendMap() {
  const trip = atlasTrip();
  if (!frameReady || !trip) return;
  // The opaque sandbox (no allow-same-origin) can only receive via '*'. Never send pairing credentials.
  const selected = relativeOutline && selectedOutlineDay() ? "day-"+selectedOutlineDay() : date;
  frame.contentWindow.postMessage({type:"studio-trip",trip,date:selected,walking:planning?.walking(),
    pack:planning?.preview()?null:session.pack,preview:!!planning?.preview()},"*");
}
function selectDate(value, mapToo = true) {
  date = value && shownTrip()?.days?.some(d => d.date === value) ? value : null;
  byId("scope").value = date || "";
  byId("scope-label").textContent = date || "全程";
  planning?.sync(session,date);
  renderDays();
  if (mapToo) sendMap();
}
window.addEventListener("message", e => {
  if (e.source !== frame.contentWindow || e.origin !== "null" || !e.data) return;
  if (e.data.type === "atlas-ready") { frameReady = true; sendMap(); }
  if (e.data.type === "atlas-height") {
    const h = e.data.height;
    if (Number.isFinite(h) && h > 0) {
      frame.style.height = Math.min(10000,Math.max(420,Math.ceil(h)))+"px";
      frame.setAttribute("aria-busy","false");
    }
  }
  if (["atlas-date","atlas-chat","atlas-edit","atlas-cut","atlas-move"].includes(e.data.type)) {
    const key = e.data.date;
    if (key != null && !atlasTrip()?.days.some(d=>d.date===key)) return;
    if (relativeOutline) {
      relativeIndex = key == null ? null : relativeOutline.days.findIndex((_,i)=>"day-"+(i+1)===key);
      renderOutline(relativeOutline);
    } else selectDate(key,false);
    if (e.data.type==="atlas-cut" && date && !relativeOutline) {
      byId("cut-open").click();
      return;
    }
    if (planning?.preview() && e.data.type !== "atlas-date") return;
    if (e.data.type === "atlas-chat") openChat();
    if (e.data.type==="atlas-edit") editStop(key,e.data.index);
    if (e.data.type==="atlas-move") editStop(key,e.data.index,e.data.move);
  }
});
byId("scope").addEventListener("change", e => selectDate(e.target.value));
function showAtlas(focus=false) {
  if (!atlasTrip()) return;
  byId("map-section").hidden = false;
  if (!frame.hasAttribute("src")) {
    frame.setAttribute("aria-busy","true");
    frame.src = "/web/index.html?studio=1";
  }
  else sendMap();
  if (focus) { byId("map-section-title").tabIndex=-1; byId("map-section-title").focus(); }
}
byId("show-map").addEventListener("click", () => showAtlas(true));
byId("close-map").addEventListener("click", () => {
  byId("map-section").hidden = true; byId("show-map").focus();
});
let editingStop = null;
const stopFields = ["name","start","end","note"];
function dayControl(text, onClick) {
  const b = node("button",text,"canvas-edit-control");
  b.type = "button"; b.disabled = busy || stopped || refreshNeeded || !session;
  b.addEventListener("click",onClick); return b;
}
function editStop(key,index,move) {
  if (relativeOutline || busy || stopped || refreshNeeded || byId("edit-dialog").open) return;
  const day=shownTrip()?.days.find(d=>d.date===key);
  if (!day || !Number.isInteger(index) || index<0 || index>=(day.items||[]).length) return;
  if (move && !dayAtTarget(move)) return;
  openStopEditor(day,index,`edit-stop-${key}-${index}`,move);
}
function dayAtTarget(move) {
  const target=shownTrip().days.find(d=>d.date===move.target_date);
  return target && Number.isInteger(move.target_index) && move.target_index>=0 && move.target_index<=(target.items||[]).length;
}
function openStopEditor(day, index, buttonId, move) {
  const item = day.items[index], data = typeof item === "string" ? {name:item} : item;
  const original = Object.fromEntries(stopFields.map(k => [k,data[k] || ""]));
  editingStop = {original, date:day.date, index, version:session.version, buttonId};
  stopFields.forEach(key => { byId("edit-" + key).value = original[key]; });
  byId("edit-context").textContent = day.date + "  ·  第 " + (index+1) + " 站";
  byId("edit-help").textContent = ["名称只用于更正原名。要去别处，请选「替换」。",
    session.capabilities?.canvas_edit ? "本次编辑不调用 AI，预览后再确认保存。" :
      "此会话使用旧版服务；预览将请 AI 生成草案，请核对结果后再保存。"].join(" ");
  editor?.prepare(editingStop,shownTrip().days,move);
  byId("edit-status").textContent = ""; byId("edit-dialog").showModal();
}
byId("edit-cancel").addEventListener("click", () => byId("edit-dialog").close());
byId("edit-dialog").addEventListener("cancel", event => { if (busy) event.preventDefault(); });
byId("edit-dialog").addEventListener("close", () => { editingStop = null; });
byId("edit-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!editingStop || busy || stopped || refreshNeeded) return;
  if (editor?.arrange()) return;
  const {original,date:focusDate,index,version,buttonId} = editingStop;
  const values = Object.fromEntries(stopFields.map(k => [k,byId("edit-" + k).value.trim()]));
  const status = byId("edit-status");
  if (!values.name) { status.textContent = "请先填写活动名称。"; byId("edit-name").focus(); return; }
  if (!!values.start !== !!values.end || (values.start && values.end <= values.start)) {
    status.textContent = "请同时填写开始和结束时间，结束应晚于开始；也可以两个都留空。"; return;
  }
  const fields = Object.fromEntries(Object.entries(values).filter(([key,v]) => original[key] !== v));
  if (!Object.keys(fields).length) { status.textContent = "还没有改动。你可以继续编辑，也可以取消。"; return; }
  const direct = !!session.capabilities?.canvas_edit;
  const labels = {name:"活动名称",start:"开始时间",end:"结束时间",note:"当天备注"};
  const changes = Object.entries(fields).map(([key,v]) => labels[key] + "：" + (v ? JSON.stringify(v) : "清除")).join("；");
  const message = `请生成待确认的行程草案：编辑 ${focusDate} 第 ${index+1} 项（原名 ${JSON.stringify(original.name)}）：${changes}。这是同一地点的显示与日程信息调整，不替换地点；保留其他字段、站点、日期、预约与坐标。若有固定开始时间冲突，请先说明，不改约。`;
  const dialog = byId("edit-dialog");
  action(async () => {
    status.textContent = direct ? "正在预览修改…" : "正在请 AI 整理草案…";
    const inputs = [...stopFields.map(k => byId("edit-" + k)),byId("edit-cancel")];
    inputs.forEach(el => { el.disabled = true; });
    try {
      const before = session.pending?.id;
      const snapshot = direct ? await api("edit",{version,date:focusDate,index,fields}) :
        await api("chat",{version,date:focusDate,message});
      render(snapshot); if (dialog.open) dialog.close();
      notice(snapshot.pending && snapshot.pending.id !== before ? "修改已在画布预览。还可以继续调整，确认后才会保存。" :
        "请查看规划对话中的回复。本次未生成新的修改草案。");
      if (snapshot.pending && snapshot.pending.id !== before) openReview();
      else requestAnimationFrame(() => byId(buttonId)?.focus({preventScroll:true}));
    } catch (err) {
      if (dialog.open && !refreshNeeded) status.textContent = err.message;
      else { if (dialog.open) dialog.close(); throw err; }
    } finally { inputs.forEach(el => { el.disabled = false; }); }
  });
});
function renderDays() {
  const days = shownTrip()?.days || [], list = byId("day-list"); list.replaceChildren();
  days.forEach((day, i) => {
    if (date && day.date !== date) return;
    const article = node("article",null,"day"), heading = node("button",null,"day-title");
    heading.type = "button"; heading.append(node("small",`DAY ${String(i+1).padStart(2,"0")}  /  ${day.date}`),node("strong",dayTitle(day)));
    heading.addEventListener("click", () => selectDate(day.date)); article.append(heading);
    if (day.primary_outcome && day.primary_outcome !== dayTitle(day)) article.append(node("p",day.primary_outcome));
    const items = day.items || [];
    const expanded = !!date || days.length === 1;
    if (expanded) {
      const ol = node("ol"); items.forEach((item,index) => {
        const li = node("li"), row = node("div",null,"stop-entry"), copy = node("div",itemText(item));
        if (typeof item === "object" && item.note) copy.append(node("p",item.note,"stop-note"));
        const id = `edit-stop-${day.date}-${index}`;
        const edit = dayControl("编辑", () => openStopEditor(day,index,id));
        edit.id = id; edit.setAttribute("aria-label", "编辑第 " + (index+1) + " 项：" + (typeof item === "string" ? item : item.name));
        row.append(copy,edit); li.append(row); ol.append(li);
      }); article.append(ol);
      if (day.weather_fallback) article.append(node("p","雨天备选：" + day.weather_fallback));
    } else article.append(node("p",items.map(it => typeof it === "string" ? it : it.name).filter(Boolean).slice(0,5).join(" → ")));
    const actions = node("div",null,"day-actions");
    if (!expanded && items.length) actions.append(dayControl("展开并编辑站点", () => {
      selectDate(day.date); byId(`edit-stop-${day.date}-0`)?.focus();
    }));
    actions.append(dayControl("用对话调整这一天", () => {
      selectDate(day.date); openChat();
    }));
    article.append(actions); list.append(article);
  });
}
let relativeOutline = null, relativeIndex = null;
function selectedOutlineDay() {
  return relativeOutline && relativeIndex !== null ? relativeIndex + 1 : null;
}
function renderOutline(outline) {
  relativeOutline = outline?.days?.length ? outline : null;
  const region = byId("relative-canvas"), cards = byId("relative-days");
  region.hidden = !relativeOutline;
  if (!relativeOutline) { relativeIndex = null; return; }
  const days = relativeOutline.days;
  if (relativeIndex !== null && relativeIndex >= days.length) relativeIndex = null;
  const one = selectedOutlineDay();
  byId("relative-title").textContent = days.length + " 天路线预览";
  byId("scope-label").textContent = one ? "第 " + one + " 天 · 日期未定" : "全程 · 日期未定";
  cards.hidden = !!one; byId("relative-detail").hidden = !one;
  if (!one) {
    cards.replaceChildren(...days.map((day, i) => {
      const button = node("button",null,"relative-card");
      button.type = "button"; button.dataset.ordinal = String(i);
      button.append(node("small","DAY " + String(i+1).padStart(2,"0")),node("strong",day.title));
      if (day.items.length) button.append(node("span",day.items[0],"relative-excerpt"));
      button.setAttribute("aria-label","查看第 " + (i+1) + " 天：" + day.title);
      return button;
    }));
  } else {
    const day = days[relativeIndex];
    byId("relative-detail-day").textContent = "DAY " + String(one).padStart(2,"0") + " / 日期未定";
    byId("relative-detail-title").textContent = day.title;
    byId("relative-items").replaceChildren(...day.items.map(item => node("li",item)));
  }
}
byId("relative-days").addEventListener("click", e => {
  const choice = e.target.closest("button[data-ordinal]");
  if (!choice || !relativeOutline) return;
  relativeIndex = Number(choice.dataset.ordinal);
  renderOutline(relativeOutline); sendMap(); byId("relative-detail-title").focus();
});
byId("relative-back").addEventListener("click", () => {
  const previous = relativeIndex;
  relativeIndex = null; renderOutline(relativeOutline); sendMap();
  byId("relative-days").querySelector('[data-ordinal="' + previous + '"]')?.focus();
});
byId("relative-discuss").addEventListener("click", openChat);
byId("relative-date-form").addEventListener("submit", e => {
  e.preventDefault();
  const arrival = byId("relative-date");
  if (!relativeOutline || !arrival.reportValidity() || !arrival.value || busy || stopped || refreshNeeded) return;
  generateCanvas("我确认本次行程第 1 天是 " + arrival.value + "。请把目前这份逐日预览转换为带日期的完整行程草案，保留已讨论的安排。");
});
function renderHistory() {
  const root = byId("history"); root.replaceChildren();
  const messages = session?.history || [];
  if (!messages.length) root.append(node("p",session?.trip ? "已打开已保存的旅程。继续讨论全程，或选一天深入调整。" : "想去哪儿？什么时候出发？有不能动的预约也一起告诉我。还没想好的部分可以边聊边定。","history-empty"));
  messages.forEach(msg => {
    const block = node("article",null,"turn");
    if (msg.role === "user") block.classList.add("user");
    block.append(node("small",msg.role === "user" ? "你" : "旅行策划师"),msg.role === "user" ? node("p",msg.content) : replyText(msg.content));
    root.append(block);
  });
  root.scrollTop = root.scrollHeight;
}
const valueLabels = {booked:"已预约",needs_recheck:"待复核",bookable:"可预约",sold_out:"已售罄",not_released:"未开售",hard:"固定",soft:"可调整",optional:"可选"};
function readable(value) {
  if (value == null || value === "") return "未填写";
  if (Array.isArray(value)) return value.map(readable).join("、") || "无";
  if (typeof value === "object") return Object.entries(value).map(([k,v]) => (changeLabels[k] || k)+"："+readable(v)).join("；");
  return Object.hasOwn(valueLabels,value) ? valueLabels[value] : String(value);
}
function appendFields(container,fields) {
  for (const field of fields) {
    const row = node("div",null,"field-diff");
    row.append(node("b",field.label),node("del",readable(field.before)),node("span","→"),node("ins",readable(field.after)));
    container.append(row);
  }
}
function appendRecords(container,oldItems,newItems,stops=false) {
  for (const {item,index,type,fields} of itemChanges(oldItems,newItems)) {
    const row = node("section",null,"record-diff");
    const title = item.name || item.item || item.title || item.id || "第 "+(index+1)+" 项";
    row.append(node("strong",type+" · "+(stops ? "第 "+(index+1)+" 站　" : "")+title));
    if (fields) appendFields(row,fields);
    else if (stops) row.append(node("p",[item.start && [item.start,item.end].filter(Boolean).join("–"),item.note,item.address].filter(Boolean).join(" · ")));
    else row.append(node("p",readable(item)));
    container.append(row);
  }
}
function detail(root, title, oldValue, newValue) {
  const group = node("details"); group.append(node("summary",title));
  const format = v => v === undefined ? "（无）" : JSON.stringify(v, null, 2);
  group.append(node("b","原来"),node("pre",format(oldValue)),node("b","草案"),node("pre",format(newValue)));
  root.append(group);
}
function renderReview() {
  const p = session?.pending, root = byId("changes"); root.replaceChildren(); byId("review").hidden = !p;
  if (!p) return;
  byId("proposal-summary").textContent = p.summary || "草案已显示在行程画布，确认前不会替换已保存的版本。";
  const warnings = [...(p.warnings || [])];
  for (const {date,legs} of Object.values(planning?.walking() || {})) {
    for (const leg of legs) {
      if (leg.status==="short" && leg.minutes!=null) warnings.push(date+" · "+leg.from_name+" → "+leg.to_name+"："+leg.reason);
    }
  }
  if (warnings.length) {
    const notes = node("ul"); warnings.forEach(w => notes.append(node("li",String(w))));
    root.append(node("b","校验提醒"),notes);
  }
  const next=p.trip;
  const editedImport=!session.trip && p.imported && stable(p.imported)!==stable(next);
  const old=session.trip || (editedImport ? p.imported : {});
  if(editedImport) root.append(node("p","以下与导入原版比较。首次保存时，原版也会留在历史版本中。","unchanged"));
  const oldDays = new Map((old.days || []).map(d => [d.date,d])), newDays = new Map(next.days.map(d => [d.date,d]));
  const dates = [...new Set([...oldDays.keys(),...newDays.keys()])].sort();
  dates.forEach(d => {
    const a = oldDays.get(d), b = newDays.get(d);
    if (stable(a) === stable(b)) return;
    const group = node("details"); group.append(node("summary",`${!a ? "新增" : !b ? "移除" : "调整"} ${d} · ${dayTitle(b || a)}`));
    group.open = !!a && !!b;
    const {items:oldItems,...oldDay} = a || {}, {items:newItems,...newDay} = b || {};
    appendRecords(group,oldItems,newItems,true);
    if (a && b) appendFields(group,fieldChanges(oldDay,newDay));
    detail(group,"查看完整记录",a,b); root.append(group);
  });
  const labels = {trip:"旅程信息",bookings:"预约",anchors:"固定安排",planning_checklist:"待办清单",restaurants:"餐厅",segments:"旅行分段",transport:"交通",preferences:"偏好",sources:"来源",lodging:"住宿",decisions:"决策记录",evidence:"查证记录"};
  [...new Set([...Object.keys(old),...Object.keys(next)])].filter(k => k !== "days" && stable(old[k]) !== stable(next[k]))
    .forEach(k => {
      const group = node("details");
      group.append(node("summary",labels[k] || k));
      group.open = !!session.trip && ["bookings","anchors"].includes(k);
      const before = old[k], after = next[k];
      if ([before,after].every(v=>v == null || (Array.isArray(v) && v.every(x=>x && typeof x === "object" || typeof x === "string")))) {
        appendRecords(group,before || [],after || []);
      } else if (before && after && typeof before === "object" && typeof after === "object") {
        appendFields(group,fieldChanges(before,after));
      } else group.append(node("p",readable(after ?? before)));
      detail(group,"查看完整记录",before,after); root.append(group);
    });
  if ((session.trip || editedImport) && stable(old.bookings) === stable(next.bookings) && stable(old.anchors) === stable(next.anchors) && !p.hard_changes?.length) {
    root.append(node("p","预约记录和固定安排未变。","unchanged"));
  }
  if (p.hard_changes?.length) {
    const warning = node("div",null,"protected"); warning.append(node("b","草案会改动固定预约，请逐项确认："));
    p.hard_changes.forEach(change => {
      const label = node("label"), box = node("input"); box.type = "checkbox"; box.addEventListener("change",controls);
      label.append(box,document.createTextNode(String(change))); warning.append(label);
    });
    root.append(warning);
  }
}
function render(snapshot) {
  session = snapshot; refreshNeeded = false;
  const data = shownTrip(), days = data?.days || [], p = session.pending;
  const outline = data ? null : TripOutline.fromHistory(session.history || []);
  byId("connection").textContent = "已连接本机工作台"; byId("connection").dataset.online = "true";
  byId("title").textContent = data?.trip?.title || (outline ? outline.days.length+" 天旅行路线" : "规划你的下一程");
  byId("meta").textContent = data ? [data.trip.start_date + " 至 " + data.trip.end_date,days.length + " 天",data.trip.travelers + " 人"].join("  ·  ") : outline ? "日期未定 · 已按旅行天数排好，可先查看或调整，确定抵达日后再转为正式行程。" : "从目的地、天数和同行人数开始。";
  byId("revision").textContent = p ? "待确认草案" : data ? "已保存" : outline ? "日期未定 · 路线预览" : "新旅程"; byId("revision").dataset.preview = String(!!p || !!outline);
  byId("tools").hidden = !session.trip; byId("empty").hidden = !!(data || outline); byId("itinerary").hidden = !data;
  const starters = byId("starter-prompts");
  if (starters) starters.hidden = !!data || !!session.history?.length;
  const sel = byId("scope"); sel.replaceChildren(new Option("全程","")); days.forEach((d,i) => sel.add(new Option(`Day ${i+1} · ${d.date}`,d.date)));
  selectDate(date,false); renderOutline(outline);
  if (data || outline) showAtlas(); else {
    byId("map-section").hidden = true; frameReady = false; frame.removeAttribute("src");
  }
  if (!data) setPane("edit",false);
  renderReview(); renderHistory(); controls();
  byId("review-open").hidden = byId("review-dock").hidden = !p;
  if (!p && byId("review-dialog").open) byId("review-dialog").close();
}
byId("toggle-chat").addEventListener("click", () => setPane("chat",byId("chat-pane").hidden,true));
byId("toggle-editor").addEventListener("click", () => setPane("edit",byId("edit-pane").hidden,true));
byId("close-chat").addEventListener("click", () => { setPane("chat",false); byId("toggle-chat").focus(); });
byId("close-editor").addEventListener("click", () => { setPane("edit",false); byId("toggle-editor").focus(); });
document.addEventListener("keydown",e => {
  if (e.key==="Escape" && !document.querySelector("dialog[open]") && !byId("chat-pane").hidden) {
    setPane("chat",false); byId("toggle-chat").focus();
  }
});
function openReview() {
  if (!session?.pending) return;
  renderReview();
  controls();
  byId("review-dialog").showModal();
  byId("review-heading").focus();
  byId("review").scrollTop = 0;
}
byId("review-open").addEventListener("click",openReview);
byId("review-dock").addEventListener("click",openReview);
byId("review-close").addEventListener("click",()=>byId("review-dialog").close());
byId("start").addEventListener("click",openChat);
byId("retry").addEventListener("click", () => action(async () => render(await api("session"))));
byId("message").addEventListener("input", controls);
byId("generate-canvas").addEventListener("click", () => generateCanvas());
async function generateCanvas(formMessage=null) {
  if (busy || stopped || refreshNeeded || !session) return;
  const box = byId("message"), fromComposer = formMessage === null;
  const message = fromComposer ? box.value.trim() : formMessage;
  if (!message && relativeOutline) { setPane("chat",false); showAtlas(true); return; }
  if (!message && byId("generate-canvas").disabled) return;
  generatingCanvas = true;
  try {
    await action(async () => {
      const input = scopedRequest(message, session.version, date, selectedOutlineDay(), fromComposer);
      // A studio opened before the update still serves the new page, but only knows /chat.
      const request = "请将已讨论的安排整理成行程画布。若目的地和天数已知但起始日期未定，不要追问日期或编造日期：用‘第1天：主题’‘第2天：主题’的连续逐行格式列出完整路线，每行附当天活动。若已有真实日期则生成结构化可审阅的行程草案。保留已有决定，不编造坐标或预约。";
      const snapshot = session.capabilities?.canvas_generate && (session.capabilities.canvas_outline || shownTrip() || formMessage?.startsWith("我确认本次行程第 1 天是")) ?
        await api("generate",input) :
        await api("chat",{...input,message:input.message ? request + "\n我的补充：" + input.message : request});
      const outcome = canvasResult(session,snapshot);
      if (fromComposer) box.value = "";
      render(snapshot);
      if (outcome === "draft") {
        selectDate(input.date);
        setPane("chat",false);
        showAtlas(true);
        notice("逐日草案已显示在画布上。可以先看地图、编辑活动或继续聊，满意后再保存。");
      } else if (outcome === "outline") {
        setPane("chat",false); showAtlas(true); notice("已显示逐日路线预览。无需先定日期；确认抵达日后可生成带日期的正式草案。");
      } else {
        const reply=snapshot.history?.at(-1);
        notice((atlasTrip() ? "画布尚未更新。" : "") + (reply?.role==="assistant" ? "还需要补充：" + reply.content : "请补充目的地和天数。"));
        openChat();
      }
    });
  } finally { generatingCanvas = false; controls(); }
}
async function sendDiscussion(message, fromComposer=true) {
  const relativeDay = selectedOutlineDay(), before=session.pending?.id;
  const legacy = relativeOutline && !session.capabilities?.canvas_outline ?
    "（若需修改未定日期的画布，按‘第1天：主题’等格式完整重列调整后的每天，不编造日期；普通问题直接回答即可。）" : "";
  const input = scopedRequest(message+legacy,session.version,date,relativeDay,fromComposer);
  const snapshot = await api("chat",input);
  if (fromComposer) byId("message").value = "";
  render(snapshot);
  if (snapshot.pending && snapshot.pending.id !== before) notice("地图和时间轴已更新。核对草案后再保存。");
}
const intake=byId("intake-form"), intakeArrival=byId("intake-date"), undated=byId("intake-undated");
function syncIntakeDate() { intakeArrival.disabled=undated.checked; intakeArrival.required=!undated.checked; }
undated.addEventListener("change",syncIntakeDate); syncIntakeDate();
document.querySelectorAll(".sample-route [data-icon]").forEach(el => {
  // Only these built-in landmark illustrations are markup, never form content.
  el.insertAdjacentHTML("afterbegin",POI_ICONS[el.dataset.icon]);
});
function previewBrief() {
  const destination = byId("intake-destination").value.trim();
  const count = byId("intake-days").valueAsNumber, people = byId("intake-travelers").valueAsNumber;
  const hasDays = Number.isInteger(count) && count > 0 && count <= 365;
  const start = !undated.checked && intakeArrival.valueAsDate;
  const list = byId("preview-days");
  byId("preview-title").textContent = destination || "一座城，慢慢逛";
  const summary = [hasDays && count+" 天",people > 0 && people+" 人",start ? intakeArrival.value+" 抵达" : "日期未定"].filter(Boolean);
  byId("preview-caption").textContent = destination || hasDays ? summary.join(" · ")+"｜示意路线" : "示意路线 · 先填出行条件，也可以直接聊。";
  list.hidden = !hasDays;
  list.replaceChildren();
  if (!hasDays) return;
  for (const i of count > 5 ? [0,1,-1,count-1] : Array.from({length:count},(_,i)=>i)) {
    const row = node("li");
    if (i === -1) row.textContent = "另有 "+(count-3)+" 天";
    else {
      const when = start && new Date(+start + 86400000*i);
      row.append(node("strong","Day "+(i+1)),node("span",when ? (when.getUTCMonth()+1)+"/"+when.getUTCDate() : "日期未定"));
    }
    list.append(row);
  }
}
intake.addEventListener("input",previewBrief);
byId("sample-plan").addEventListener("click",()=>action(async()=>{
  const result=await api("import",{version:session.version,example:"kyoto"});
  render(result);
  selectDate(result.pending.trip.days[0].date);
  showAtlas(true);
  notice("已载入京都示例草案。可拖动站点或在剪辑台调整；保存后成为本机行程。");
}));
byId("import-plan").addEventListener("click",()=>byId("import-json").click());
byId("import-json").addEventListener("change",e=>{
  const file=e.target.files?.[0];
  e.target.value="";
  if(!file || !session || busy || stopped || refreshNeeded || shownTrip()) return;
  const version=session.version;
  action(async()=>{
    if (file.size>1000000) throw Error("文件过大，请选择 1 MB 以内的 trip.json。");
    let trip;
    try { trip=JSON.parse(await file.text()); }
    catch { throw Error("文件无法读取，请选择有效的 trip.json 行程文件。"); }
    const snapshot=await api("import",{version,trip});
    render(snapshot);
    showAtlas(true);
    notice("行程已导入本机草案。可以先选一天调整，再审阅保存。");
  });
});
previewBrief();
intake.addEventListener("submit",e=>{
  e.preventDefault(); if (!session || busy || stopped || refreshNeeded) return;
  const field=k=>byId("intake-"+k).value.trim(), dest=field("destination"), issue=byId("intake-error");
  if (!dest) { issue.textContent="请填写目的地或想比较的地区。"; issue.hidden=false; byId("intake-destination").focus(); return; }
  issue.hidden=true;
  const brief=["目的地或候选地区："+dest,undated.checked?"抵达日期未定，按 Day 1 起排，不编造日历日期。":"第一天日期："+intakeArrival.value,
    "旅行天数："+field("days"),"同行人数："+field("travelers"),
    ...[["budget","预算"],["interests","兴趣与节奏"],["anchors","不能移动的安排"]].map(([k,label])=>field(k)?label+"："+field(k):"").filter(Boolean)].join("\n");
  if (e.submitter?.value==="discuss") {
    openChat(); action(()=>sendDiscussion("请先讨论行程方向，不急于定稿。\n"+brief,false));
  } else generateCanvas(brief);
});
byId("chat-form").addEventListener("submit", e => {
  e.preventDefault(); const box = byId("message"), message = box.value.trim();
  if (!message) { box.focus(); return; }
  if (!session) return;
  action(() => sendDiscussion(message));
});
byId("apply").addEventListener("click", () => action(async () => {
  const p = session.pending; if (!p || document.querySelector(".protected input:not(:checked)")) return;
  const payload = {id:p.id}; if (p.hard_changes?.length) payload.confirm_protected = true;
  render(await api("apply",payload)); notice("行程已保存。下次打开同一旅程，可以继续规划。");
}));
byId("discard").addEventListener("click", () => action(async () => {
  render(await api("discard",{id:session.pending.id})); notice("已放弃草案，未改动已保存的行程。");
}));
byId("export").addEventListener("click", () => action(async () => {
  const url = URL.createObjectURL(await api("export",undefined,true));
  const a = node("a"); a.href = url; a.download = "旅行攻略.zip"; a.click(); setTimeout(() => URL.revokeObjectURL(url),60000); notice("已生成攻略包，请查看浏览器下载记录。");
}));
function confirmIn(dialog) { dialog.returnValue = "cancel"; dialog.showModal(); }
byId("publish").addEventListener("click", () => confirmIn(byId("publish-dialog")));
byId("publish-dialog").addEventListener("close", e => {
  if (e.target.returnValue !== "publish") return;
  action(async () => {
    const result = await api("publish",{version:session.version,confirm_publish:true});
    render(result.session);
    const url = new URL(result.url);
    if (url.protocol !== "https:") throw new Error("文档可能已创建，但未返回有效的 HTTPS 链接；请先在飞书查看，不要重复发布。");
    const link = node("a","打开飞书攻略 ↗"); link.href = url.href; link.target = "_blank"; link.rel = "noopener noreferrer";
    notice(link);
  });
});
byId("stop").addEventListener("click", () => confirmIn(byId("stop-dialog")));
byId("stop-dialog").addEventListener("close", e => {
  if (e.target.returnValue !== "stop") return;
  action(async () => {
    await api("close",{});
    stopped = true;
    byId("connection").textContent = "本机服务已停止"; byId("connection").dataset.online = "false";
    sessionStorage.removeItem(tokenKey);
    notice("本机服务已停止，可关闭此页。已保存的行程、草案与对话仍在本机。");
  });
});
action(async () => render(await api("session")));

// Optional first-turn examples are local composer shortcuts, not model requests.
const starterExamples = {
  decided:`我们两人计划 ${new Date().getFullYear()+1} 年 4 月 12 日到 16 日去京都，喜欢庭院和小书店，住宿每晚不超过 900 元人民币。每天留一段自由时间，不想换酒店。请推荐住哪一片，再排逐日路线。`,
  open:"我想带爸妈从上海出发玩 4 天，还没选目的地。三人总预算 8000 元人民币，不自驾，每次走半小时就想歇一歇。先比较两个适合的地方，不急着排每天。",
  booked:"两个人在巴黎玩 4 天，第 2 天上午 10 点的卢浮宫已经订好，请别动。还想看塞纳河夜景，不登铁塔。先围绕这张票排路线，再列出还需要预约的地方。"
};
let lastStarter = "";
byId("starter-prompts").addEventListener("click", event => {
  const button = event.target.closest("button[data-starter]");
  if (!button || !session || stopped || busy) return;
  const example = starterExamples[button.dataset.starter], box = byId("message"), note = byId("starter-note");
  if (!example) return;
  if (box.value && box.value !== lastStarter) {
    note.textContent = "已保留你正在写的内容。可以参考这句：" + example;
    note.hidden = false;
    return;
  }
  box.value = lastStarter = example;
  note.hidden = true;
  box.dispatchEvent(new Event("input", {bubbles:true}));
  box.focus();
});
}
