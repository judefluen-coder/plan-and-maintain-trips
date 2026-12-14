"use strict";

// The studio owns its draft. The map can request an editor but never submit a write.
window.StudioEditor = ({api,action,render,openReview,selectDate,node,snapshot,stale}) => {
  const el = id=>document.getElementById(id);
  const modes=Array.from(document.querySelectorAll(".edit-modes button"));
  const tips={
    move:"保留停留时长，其他站的时间不动。跨天仅限同一住宿地，移动后请重查交通。",
    replace:"保留时段，清除旧地点的坐标和介绍。需要新地点的位置或票务？请用规划对话核实。",
    delete:"只在草案中移除这一站。保存前可核对路线变化。"
  };
  let info, mode;
  function setMode(next) {
    mode=next;
    modes.forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.mode===mode)));
    for(const name of ["edit","move","replace"]) {
      const group=el(name+"-fields");
      group.hidden=group.disabled=name!==mode;
    }
    el("edit-title").textContent=mode==="edit"?"编辑这项安排":info.name;
    el("edit-help").textContent=tips[mode] || info.help;
    el("edit-status").textContent="";
    el("edit-propose").textContent=mode==="delete"?"预览移除":"预览修改";
  }
  modes.forEach(b=>b.addEventListener("click",()=>setMode(b.dataset.mode)));
  function places(position) {
    const date=el("move-date").value;
    const day=info.days.find(d=>d.date===date);
    const rest=(day?.items || []).filter((_,i)=>date!==info.date || i!==info.index);
    const list=el("move-place");
    list.replaceChildren(...rest.map((s,i)=>new Option("在 "+(s.start||"")+" "+(s.name||s.title||s)+" 之前",i)),
      new Option("当天最后一站",rest.length));
    list.selectedIndex=position ?? (date===info.date ? info.index : rest.length);
  }
  el("move-date").addEventListener("change",()=>places());
  function prepare(draft,days,move) {
    info={...draft,days,name:draft.original.name,help:el("edit-help").textContent};
    const item=days.find(d=>d.date===draft.date).items[draft.index];
    const linked=item.anchor_id || item.booking_id || item.rigidity==="hard";
    if (linked) info.help="关联预约或固定安排，请用规划对话核对后移动、替换或移除。";
    modes.forEach(b=>{b.disabled=b.dataset.mode!=="edit" && !!linked;});
    el("replace-name").value=el("move-time").value="";
    const dates=el("move-date");
    dates.replaceChildren(...days.map((d,i)=>new Option("第 "+(i+1)+" 天 · "+d.date+" "+(d.base||""),d.date)));
    dates.value=move?.target_date || draft.date;
    places(move?.target_index);
    setMode(move && !linked?"move":"edit");
  }

  function preview(path,body,dialog,status) {
    const buttons=Array.from(dialog.querySelectorAll("button")).filter(b=>!b.disabled);
    action(async()=>{
      buttons.forEach(b=>b.disabled=true);
      try {
        const result=await api(path,body);
        dialog.close();
        render(result);
        selectDate(body.target_date || body.date || null);
        openReview();
      } catch(err) {
        if(stale() || !dialog.open) { dialog.close(); throw err; }
        status.textContent=err.message;
      } finally { buttons.forEach(b=>b.disabled=false); }
    });
  }
  function arrange() {
    if(mode==="edit") return false;
    const {date,index,version}=info;
    const body={op:mode,version,date,index};
    if(mode==="move") {
      body.target_date=el("move-date").value;
      body.target_index=Number(el("move-place").value);
      if(el("move-time").value) body.start=el("move-time").value;
    }
    if(mode==="replace") body.name=el("replace-name").value.trim();
    preview("arrange",body,el("edit-dialog"),el("edit-status"));
    return true;
  }
  const dialog=el("versions-dialog");
  el("versions-close").addEventListener("click",()=>dialog.close());
  el("versions-open").addEventListener("click",()=>action(async()=>{
    const version=snapshot().version;
    const {versions}=await api("revisions",{version});
    const status=el("versions-status");
    status.textContent=versions.length?"":"还没有旧版本。下次保存修改时，会自动保留当前行程。";
    el("version-list").replaceChildren(...versions.map(v=>{
      const row=node("button"), when=new Date(v.saved).toLocaleString("zh-CN",{hour12:false});
      row.type="button";
      row.append(node("strong",v.title+" · "+v.days+" 天 / "+v.stops+" 站"),node("small",when+" 归档"),node("span","预览 →"));
      row.addEventListener("click",()=>preview("restore",{version,id:v.id},dialog,status));
      return row;
    }));
    dialog.showModal();
  }));
  return {prepare,arrange};
};
