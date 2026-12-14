"use strict";

// Temporary tools belong to a specific snapshot, never to the saved trip or export.
window.StudioPlanning = ({api, action, render, controls, selectDate, node, setPane, openReview, notice, replyText, editStop}) => {
  const el = id => document.getElementById(id);
  const titles = {relaxed:"轻松漫游", compact:"充实探索"};
  const options = new Map(), walking = new Map();
  const compareHint = el("compare-help").textContent;
  let session, date, preview, locked, checking;
  const current = () => session.pending?.trip || session.trip;
  const view = () => preview?.trip || current();
  const routes = () => walking.get(preview?.id) || {};
  const scope = d => d ? "Day " + (view().days.findIndex(day=>day.date===d)+1) : "全程";
  const button = (label, fn, cls) => {
    const b = node("button",label,cls);
    b.type = "button"; b.addEventListener("click",fn);
    return b;
  };

  async function track(path, body, request) {
    const id = crypto.randomUUID(), banner = el("work-progress"), start = Date.now();
    let stage = path === "routes" ? "正在准备路段" : "正在提交规划要求", active = true;
    const show = () => {
      banner.textContent = stage + "  ·  " + Math.floor((Date.now()-start)/1000) + " 秒";
      if (!el("chat-pane").hidden) el("hint").textContent = banner.textContent;
    };
    banner.hidden = false; show();
    let timer;
    async function read() {
      try {
        const result = await request("progress");
        if (result.id === id && result.stage) stage = result.stage;
      } catch { /* The planner request itself owns failure reporting. */ }
      if (active) { show(); timer = setTimeout(read,900); }
    }
    timer = setTimeout(read,300);
    try { return await request(path,{...body,request_id:id}); }
    finally {
      active = false; clearTimeout(timer);
      banner.hidden = true; banner.textContent = "";
    }
  }

  function block(value) {
    locked = value;
    el("planning-tools").querySelectorAll("button,select,input").forEach(control => {
      control.disabled = locked || control.dataset.unavailable === "true";
    });
    el("option-back").disabled = el("cut-open").disabled = locked;
  }

  function choose(option) {
    preview = option;
    setPane("edit",false); setPane("chat",false);
    selectDate(option?.date || date);
    controls();
  }

  function card(option, stats) {
    const selected = option === preview;
    const b = button("",()=>choose(option),"comparison");
    b.setAttribute("aria-pressed",String(selected));
    const name = option ? titles[option.style] : "当前行程";
    const km = stats.distance_km == null ? "距离待补" : stats.distance_km + " km 直线";
    const minutes = stats.scheduled_minutes;
    const time = minutes ? [minutes>=60 && Math.floor(minutes/60)+" 小时",minutes%60 && minutes%60+" 分"].filter(Boolean).join(" ") : "时长待定";
    b.append(node("strong",name),node("span",stats.stop_count + " 项 · "+time),
      node("small",km + " · 已定位 " + stats.known_legs + "/" + stats.total_legs + " 段"),
      node("small",stats.untimed_count+" 项时间未定 · "+stats.overlap_count+" 处重叠"));
    return b;
  }

  function adopt(option, day) {
    action(async () => {
      const snapshot = await api("adopt",{version:session.version,option_id:option.id,date:day});
      render(snapshot);
      if (day) selectDate(day);
      el("compare-panel").open = false;
      notice("已放入草案。请核对变动，确认之后才会保存。");
      openReview();
    });
  }

  function compareView() {
    const first = options.values().next().value;
    el("compare-scope").textContent = first ? scope(first.date)+" · "+(options.size+1)+" 版可切换" : scope(date)+" · 试试不同节奏";
    el("compare-go").textContent = "生成"+scope(date)+"备选";
    const cards = el("compare-options"), decision = el("compare-decision");
    cards.replaceChildren(); decision.replaceChildren();
    el("option-banner").hidden = !preview;
    if (!first) { el("compare-help").textContent = compareHint; return; }
    cards.append(card(undefined, first.before));
    for (const option of options.values()) cards.append(card(option,option.after));
    const active = cards.querySelector('[aria-pressed="true"]');
    if (active) cards.scrollLeft = Math.max(0, active.offsetLeft-cards.offsetLeft);
    el("compare-help").textContent = "每次基于原方案调用一次 Codex。下方仅比较"+scope(first.date)+"，距离为相邻已定位站点的直线和。切换生成范围或刷新会清空比较。";
    if (!preview) return;
    const option = preview;
    el("option-label").textContent = "预览中 · "+scope(option.date)+"「"+titles[option.style]+"」 · 未采用";
    decision.append(replyText(option.summary));
    if (option.warnings.length) decision.append(node("p",option.warnings.join("；"),"planning-warn"));
    const row = node("div",null,"decision-row");
    row.append(button("将"+scope(option.date)+"放入草案",()=>adopt(option,option.date),"primary"));
    if (!option.date) {
      const daySelect = node("select");
      daySelect.setAttribute("aria-label","只采用哪一天");
      option.trip.days.forEach((day,i)=>{
        if (JSON.stringify(day) !== JSON.stringify(current().days[i])) daySelect.add(new Option("Day "+(i+1)+" · "+day.date,day.date));
      });
      if (daySelect.length && option.trip.days.length>1) {
        if ([...daySelect.options].some(o=>o.value===date)) daySelect.value = date;
        row.append(daySelect,button("只采用这一天",()=>adopt(option,daySelect.value)));
      }
    }
    decision.append(row);
  }

  async function compare(query) {
    const result = await api("compare",query);
    if (query.version !== session.version || result.version !== query.version) {
      throw new Error("行程已更新，请重新比较。");
    }
    if (options.size && options.values().next().value.date !== query.date) {
      for (const old of options.values()) walking.delete(old.id);
      options.clear();
    }
    const previous = options.get(query.style);
    if (previous) walking.delete(previous.id);
    options.set(query.style,result);
    el("compare-style").value = query.style==="relaxed" ? "compact" : "relaxed";
    return result;
  }

  el("compare-form").addEventListener("submit",e=>{
    e.preventDefault();
    if (locked) return;
    const query = {version:session.version,date,style:el("compare-style").value,message:el("compare-note").value};
    action(async()=>{
      const result = await compare(query);
      el("compare-panel").open = true;
      choose(result);
    });
  });

  el("cut-open").addEventListener("click",()=>{
    if (locked || el("cut-open").hidden) return;
    const data = current(), version = session.version;
    const index = Math.max(0,data.days.findIndex(d=>d.date===(date || preview?.date)));
    let closed = false;
    const canUse = day => !closed && !locked && session.version===version && data.days.some(d=>d.date===day);
    setPane("edit",false); setPane("chat",false);
    window.TripCut.open({
      mode:"studio", data, index, pack:session.pack,
      photo:(day,index,option,signal)=>{
        if (!canUse(day)) throw new Error("行程已更新，请重新打开剪辑台。");
        return api("photo",{version,date:day,index,option_id:option?.id,confirm_online:true},false,signal);
      },
      edit:editStop && ((day,index)=>{
        if (!canUse(day)) { notice("行程已更新，请重新打开剪辑台。"); return; }
        closed = true;
        preview = undefined;
        selectDate(day);
        controls();
        editStop(day,index);
      }),
      option:preview?.date && preview.date!==data.days[index].date ? undefined : preview,
      async generate(day,message) {
        if (!canUse(day)) throw new Error("当前日期不可用或工作台正在处理请求，请稍后重新打开剪辑台。");
        return action(async()=>{
          const result = await compare({version,date:day,style:"relaxed",message});
          if (!closed) choose(result);
          else {
            // A late result may replace a cached option but must not change the day the user left on.
            if (preview && options.get(preview.style)!==preview) preview = undefined;
            selectDate(date);
          }
          return result;
        },{propagate:true});
      },
      adopt(option,day) {
        if (!canUse(day) || !option || options.get(option.style)?.id!==option.id || (option.date && option.date!==day)) {
          notice("这份备选已失效或不属于当天，请重新比较。");
          return;
        }
        closed = true;
        adopt(option,day);
      },
      exit(day) {
        closed = true;
        if (session.version!==version) return;
        if (preview?.date && preview.date!==day) preview = undefined;
        selectDate(day);
        controls();
      }
    });
  });
  el("option-back").addEventListener("click",()=>choose(undefined));
  el("option-open").addEventListener("click",()=>{
    el("compare-panel").open = true;
    el("compare-panel").scrollIntoView({block:"start"});
  });

  function routeView() {
    const checked = routes(), day = date || view().days[0].date;
    const days = {...(preview || session).routes,...checked};
    const focus = days[day];
    const considered = date ? [focus] : Object.values(days);
    const legs = considered.flatMap(d=>d.legs);
    const risks = legs.filter(r=>r.status==="overlap" || r.status==="short").length;
    const unknown = legs.filter(r=>r.status==="unknown").length;
    const count = el("route-count");
    count.textContent = [scope(date),risks ? risks+" 处偏紧" : null,unknown ? unknown+" 段待核" : null,
      !risks && !unknown ? (legs.length ? "未见冲突" : "暂无路段") : null].filter(Boolean).join(" · ");
    count.classList.toggle("planning-warn",risks>0);
    el("route-credit").hidden = !Object.values(checked).some(r=>r.source);
    const pick = el("route-date");
    pick.replaceChildren(...view().days.map((d,i)=>new Option("Day "+(i+1)+" · "+d.date,d.date)));
    pick.value = day;
    el("route-description").textContent = focus.source ?
      "步行估算 · "+new Date(focus.checked_at).toLocaleString("zh-CN")+" · 不含排队" :
      focus.online ? "未取得步行路网结果，请看各段说明。" : "本机检查时段与到场预留。步行需另查路网。";
    const list = el("route-legs"); list.replaceChildren();
    el("route-go").dataset.unavailable = String(!focus.legs.length);
    if (!focus.legs.length) list.append(node("li","这一天没有相邻站点。"));
    for (const leg of focus.legs) {
      const row = node("li");
      row.dataset.status = leg.status;
      const info = [leg.gap_minutes!=null && "间隔 "+leg.gap_minutes+" 分",
        leg.buffer_minutes>0 && "提前到场 "+leg.buffer_minutes+" 分",leg.fixed && "固定安排",
        leg.minutes!=null && "步行 "+leg.minutes+" 分 / "+leg.distance_m+" 米"];
      const pair = node("div");
      pair.append(node("strong",leg.from_name+" → "+leg.to_name),node("small",info.filter(Boolean).join(" · ")));
      row.append(node("b",String(leg.from_index+1).padStart(2,"0")),pair,node("span",leg.reason));
      list.append(row);
    }
  }

  el("route-date").addEventListener("change",e=>selectDate(e.target.value));
  const dialog = el("route-consent");
  el("route-go").addEventListener("click",()=>{
    const day = el("route-date").value;
    checking = {version:session.version,date:day,option_id:preview?.id};
    el("route-consent-scope").textContent = (preview ? titles[preview.style] : "当前行程")+" · "+day;
    dialog.returnValue = "cancel"; dialog.showModal();
  });
  dialog.addEventListener("close",()=>{
    if (dialog.returnValue !== "online") return;
    const query = checking;
    action(async()=>{
      const result = await api("routes",{...query,confirm_online:true});
      const days = routes();
      days[query.date] = result;
      walking.set(query.option_id,days);
      selectDate(query.date);
    });
  });

  function sync(snapshot, key) {
    if (session?.version !== snapshot.version) {
      // Keep a checked day's results through adoption/saving only if its complete inputs still match.
      const retained = {};
      const next = snapshot.pending?.trip || snapshot.trip;
      if (next && session) {
        for (const variant of [undefined, preview]) {
          const previous = variant?.trip || current();
          if (!previous || JSON.stringify(previous.anchors)!==JSON.stringify(next.anchors) ||
              JSON.stringify(previous.bookings)!==JSON.stringify(next.bookings)) continue;
          for (const [d, result] of Object.entries(walking.get(variant?.id) || {})) {
            const before = previous.days.find(day=>day.date===d);
            const after = next.days.find(day=>day.date===d);
            if (after && JSON.stringify(before)===JSON.stringify(after)) retained[d] = result;
          }
        }
      }
      options.clear(); walking.clear(); preview = undefined;
      walking.set(undefined,retained);
    }
    session = snapshot; date = key || null;
    el("planning-tools").hidden = !session.capabilities?.planning_tools || !current();
    el("cut-open").hidden = el("planning-tools").hidden || !window.TripCut?.open;
    if (el("planning-tools").hidden) {
      el("option-banner").hidden = el("route-credit").hidden = true;
      return;
    }
    compareView(); routeView();
    window.StudioEvidence.render(el("evidence-panel"),view(),date,!!(session.pending || preview));
    block(locked);
  }
  return {preview:()=>preview,walking:routes,sync,block,track};
};
