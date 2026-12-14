"use strict";

// A view on a snapshot. The caller owns comparison requests, review and persistence.
const TripCut = (() => {
  const pad = n => String(n).padStart(2,"0");
  const boxes = [
    [2.278,48.858,2.36,48.899], [2.275,48.843,2.339,48.875],
    [2.297,48.8495,2.346,48.874], [2.3265,48.8437,2.3565,48.8593], [2.095,48.797,2.134,48.818]
  ];
  // OpenStreetMap venue points for the replay only, never assertions about entrances.
  const art = new Map([
    ["luxembourg", ["luxembourg","卢森堡公园"]],
    ["pantheon", ["pantheon","先贤祠"]],
    ["bookstore", ["bookstore","莎士比亚书店",2.34711,48.852574]],
    ["racine-lunch", ["lunch","午餐",2.342014,48.850156]],
    ["chapelle", ["chapelle","圣礼拜堂"]],
    ["notredame", ["notredame","巴黎圣母院"]],
    ["existentialism", ["germain","圣日耳曼"]]
  ]);
  const asset = name => new URL("cut/"+name,scriptBase).href;
  const scriptBase = typeof document === "undefined" ? "" : document.currentScript.src;
  const clock = item => (item.start || item.time_text || "").match(/\b([01]?\d|2[0-3]):[0-5]\d/)?.[0].padStart(5,"0");
  function stops(day, paris, pack) {
    return (day?.items || []).map((value,i) => {
      const item = typeof value==="string" ? {name:value} : value;
      const [image, short, x, y] = paris && art.get(item.id) || [];
      const media=pack?.photos && Object.hasOwn(pack.photos,item.id) ? pack.photos[item.id] : undefined;
      const name = item.name || item.title || item.id || "未命名";
      return {...item, name, key:item.id || name+"-"+i, image, media, short:short || name,
        lon: item.lon ?? x, lat:item.lat ?? y, time:clock(item) || item.time_text || "待定"};
    });
  }

  // Longest common subsequence: a gap is a deleted/added stop, a move has both.
  function align(a,b) {
    const lengths = Array.from({length:a.length+1},()=>new Uint32Array(b.length+1));
    for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--)
      lengths[i][j] = a[i].key===b[j].key ? lengths[i+1][j+1]+1 :
        Math.max(lengths[i+1][j], lengths[i][j+1]);
    const pairs = [];
    let i=0, j=0;
    while(i<a.length || j<b.length) {
      if (a[i] && b[j] && a[i].key===b[j].key) pairs.push([a[i++], b[j++]]);
      else if (!b[j] || (a[i] && lengths[i+1][j]>=lengths[i][j+1])) pairs.push([a[i++],null]);
      else pairs.push([null,b[j++]]);
    }
    return pairs;
  }

  function localOption(day, message="") {
    const removals = ["tertre","rodin","orangerie","luxembourg","trianon"];
    const text = message.trim();
    const remove = /书店/.test(text) ? "bookstore" : removals.find(id=>day.items.some(s=>s.id===id));
    const item = day.items.find(s=>s.id===remove);
    if (text && !["轻松一点","轻松版","去掉书店","跳过书店","晚出发","晚出发45分钟"].includes(text.replaceAll(" ","")))
      throw Error("这是本地演示。可输入「轻松一点」或在第 4 天试试「去掉书店」「晚出发」。");
    if (/晚出发/.test(text) && remove!=="luxembourg") throw Error("晚出发示例在第 4 天。");
    if (!item || item.rigidity==="hard" || item.booking_id || item.anchor_id) return null;
    const after = structuredClone(day);
    after.items = after.items.filter(s=>s.id!==remove);
    const summary = remove==="luxembourg" ? "晚出发 45 分钟，保留午餐。" :
      "跳过"+item.name+"，其余时间不变。";
    after.primary_outcome = summary;
    if (after.guide) {
      after.guide.before = summary;
      after.guide.decision = "其余站点按原时段安排，出行前需重新核对开放与预约。";
    }
    after.first_cut = after.items.find(s=>s.rigidity==="optional" && !s.booking_id)?.name || "";
    return {day:after,date:day.date,summary,style:"relaxed",warnings:["历史示例，仅在当前标签页中试改。"]};
  }

  function lighterExample(day) {
    const item=day.items.find(i=>i.rigidity==="optional" && !i.anchor_id && !i.booking_id && !i.meal);
    if(!item || day.items.length<2) return null;
    const summary="略过"+item.name+"，其余时段不变。";
    const after={...day,items:day.items.filter(i=>i!==item),first_cut:"",primary_outcome:summary,
      guide:{...day.guide,before:summary,decision:"按原定时段游览，重新核对站点间的交通。"}};
    return {date:day.date,day:after,style:"relaxed",summary,warnings:["示例只在本页调整。"]};
  }

  function el(tag, cls="", text) {
    const n = document.createElement(tag);
    if (cls) n.className=cls;
    if (text!=null) n.textContent=text;
    return n;
  }
  function img(file,cls="") {
    const n=el("img",cls); n.alt=""; n.src=asset(file); return n;
  }
  const icon = name=>img(name+".svg","cut-icon");
  function button(text,cls,fn,active) {
    const b=el("button",cls,text); b.type="button"; b.addEventListener("click",fn);
    if (active!=null) b.setAttribute("aria-pressed",String(active));
    return b;
  }
  function mark(stop, cls) {
    if(stop.image) return img(stop.image+".jpg",cls+" cut-"+stop.image);
    if(stop.media) {
      const image=el("img",cls);
      image.referrerPolicy="no-referrer";
      image.onerror=()=>image.replaceWith(mark({...stop,media:null},cls));
      image.src=stop.media.url; image.alt="";
      return image;
    }
    const picture=el("span",cls+" cut-symbol");
    const key=typeof poiIconKey==="function" ? poiIconKey(stop) : stop.icon;
    if(typeof POI_ICONS!=="undefined" && Object.hasOwn(POI_ICONS,key))
      picture.innerHTML=POI_ICONS[key]; // local, static icon catalog only
    else picture.append(icon("map-pin"));
    return picture;
  }
  function mapPoints(list, box) {
    const points = list.filter(s=>Number.isFinite(s.lat) && Number.isFinite(s.lon));
    const merc = lat=>Math.asinh(Math.tan(Math.min(85,Math.max(-85,lat))*Math.PI/180));
    const xs=points.map(s=>s.lon), ys=points.map(s=>merc(s.lat));
    const cx=(Math.max(...xs)+Math.min(...xs))/2, cy=(Math.max(...ys)+Math.min(...ys))/2;
    const dx=Math.max(.01,Math.max(...xs)-Math.min(...xs));
    const dy=Math.max(.00016,Math.max(...ys)-Math.min(...ys));
    return points.map(s=>({stop:s,
      x:box ? (s.lon-box[0])/(box[2]-box[0])*100 : 50+72*(s.lon-cx)/dx,
      y:box ? (merc(box[3])-merc(s.lat))/(merc(box[3])-merc(box[1]))*100 : 55-60*(merc(s.lat)-cy)/dy}));
  }

  // Keep the dot at its projected coordinate, then fit its label at measured size.
  function placeLabels(map) {
    const width=map.clientWidth, height=map.clientHeight;
    const occupied=[];
    const pins=Array.from(map.querySelectorAll(".cut-pin"),pin=>{
      const label=pin.firstChild;
      return {pin,label,x:pin.offsetLeft,y:pin.offsetTop,w:label.offsetWidth,h:label.offsetHeight};
    });
    for(const {pin,x,y,w,h,label} of pins) {
      const positions=[[0,0],[-.66,0],[.66,0],[0,1.28],[-.77,1],[.77,1],[-1.1,0],[1.1,0],[0,-1.2]];
      let best;
      for(const [u,v] of positions) {
        const l=Math.max(4,Math.min(width-w-4,x+(u-.5)*w));
        const t=Math.max(32,Math.min(height-h-26,y+(v-1)*h-7));
        const overlap=occupied.reduce((area,r)=>area+
          Math.max(0,Math.min(l+w+5,r.right)-Math.max(l-5,r.l))*
          Math.max(0,Math.min(t+h+5,r.bottom)-Math.max(t-5,r.t)),0);
        const covered=pins.some(p=>p.pin!==pin && p.x>l-6 && p.x<l+w+6 && p.y>t-6 && p.y<t+h+6);
        const score=overlap*10+(covered?500:0)+Math.hypot(l+w/2-x,t+h-y);
        if(!best || best.score>score) best={l,t,score,right:l+w,bottom:t+h};
      }
      occupied.push(best);
      label.style.transform="translate("+(best.l-x)+"px,"+(best.bottom-y+7)+"px)";
      const dx=Math.max(best.l,Math.min(x,best.right))-x;
      const dy=Math.max(best.t,Math.min(y,best.bottom))-y;
      const distance=Math.hypot(dx,dy);
      pin.style.setProperty("--leader",distance>10 ? distance+"px" : "0px");
      pin.style.setProperty("--direction",Math.atan2(dy,dx)+"rad");
    }
  }

  function mapView({all,before,active,selected,pick,atlas,version,online,install,pack,number}) {
    const map=el("section","cut-geo");
    map.setAttribute("aria-label","地图，连线表示游览顺序，不是导航");
    const box=boxes[atlas-1] || pack?.maps?.[number];
    if (box) {
      const background=el("img","cut-basemap");
      background.alt="";
      background.src=atlas ? asset("paris-"+atlas+".webp") : pack.base+number+".webp";
      map.append(background);
    }
    if (atlas===4) {
      map.append(el("span","cut-seine","塞纳河"), el("span","cut-quarter","拉丁区"));
    }
    const sheet=!box && window.GeoSheet;
    if (sheet) {
      const layer=el("div","cut-layer");
      map.append(layer);
      install(sheet.mount(layer,all.map(stop=>({stop,lat:stop.lat,lon:stop.lon})),{
        online,onLayout(points) {
          map.querySelectorAll(".cut-pin,svg.cut-paths").forEach(n=>n.remove());
          draw(points);
        }
      }));
    } else {
      const points=mapPoints(all,box);
      draw(points);
      if (!atlas && window.ResizeObserver) {
        const observer=new ResizeObserver(()=>placeLabels(map));
        observer.observe(map);
        install(()=>observer.disconnect());
      }
    }
    function draw(pts) {
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.classList.add("cut-paths");
    svg.setAttribute("viewBox","0 0 770 530"); svg.setAttribute("preserveAspectRatio","none");
    svg.setAttribute("aria-hidden","true");
    function trace(points,cls) {
      if(points.length<2) return;
      const line=document.createElementNS(svg.namespaceURI,"polyline");
      line.setAttribute("class", cls);
      line.setAttribute("points",points.map(p=>[7.7*p.x,5.3*p.y].join(",")).join(" "));
      svg.append(line);
    }
    const current=active.map(s=>pts.find(p=>p.stop.key===s.key)).filter(Boolean);
    const original=before.map(s=>pts.find(p=>p.stop.key===s.key)).filter(Boolean);
    trace(original,"cut-shadow"); trace(original,"cut-old");
    trace(current,"cut-shadow"); trace(current,"cut-line");
    map.append(svg);
    if(!sheet && !pts.length) map.append(el("p","cut-missing","暂无已定位的站点 · 仍可从列表选择安排"));

    const placed=[];
    for(const p of pts) {
      const s=p.stop, index=all.indexOf(s);
      const dim=!active.some(t=>t.key===s.key);
      const pin=button("","cut-pin",()=>pick(s,dim ? 1-version : version),s.key===selected.key);
      pin.dataset.image=s.image || "";
      pin.title=s.name+(dim ? version?" · 仅原方案":" · 仅备选":"");
      pin.setAttribute("aria-label",pin.title);
      // Separate labels near adjacent venues without shifting the coordinate dot.
      let shift=0;
      for(const other of placed) {
        if(Math.abs(other.x-p.x)<18 && Math.abs(other.y-(p.y+shift))<16)
          shift=other.y-p.y+(p.y>=other.y ? 18 : -18);
      }
      placed.push({x:p.x,y:p.y+shift});
      pin.style.left=p.x+"%"; pin.style.top=p.y+"%";
      pin.style.setProperty("--offset",shift+"cqh");
      const marker=el("span","cut-marker");
      const badge=el("span","cut-badge");
      badge.append(el("b","",index+1),el("span","",s.short));
      marker.append(s.image ? img(s.image+".png","cut-art") : mark(s,"cut-art"),badge);
      pin.append(marker);
      pin.classList.toggle("cut-omitted",dim);
      map.append(pin);
    }
    if (!atlas && map.isConnected) placeLabels(map);
    }
    if(sheet) return map;
    const north=el("span","cut-north","N"); north.append(icon("navigation"));
    const source=el("small","cut-source",box ? "顺序示意 · " : "位置示意 · 连线非导航");
    if(box) {
      const meters=(box[2]-box[0])*111320*Math.cos((box[1]+box[3])*Math.PI/360);
      const distance=[500,250,100,50,20,10].find(n=>n<meters*.26) || 5;
      const scale=el("small","cut-distance",distance+" m");
      scale.style.width=distance*100/meters+"%";
      map.append(scale);
      for(const [name,href] of [["OpenFreeMap","https://openfreemap.org/"],["© OpenMapTiles","https://openmaptiles.org/"],["© OpenStreetMap","https://www.openstreetmap.org/copyright"]]) {
        const link=el("a","",name); link.href=href; link.target="_blank"; link.rel="noopener noreferrer";
        source.append(link," ");
      }
    }
    map.append(north,source);
    return map;
  }

  function tracks({pairs,selected,rows,pick,version,titles,switchTo}) {
    const scroll=el("section","cut-scroll"), timeline=el("div","cut-tracks");
    scroll.setAttribute("aria-label","方案对比时间轴");
    const slots=pairs.length;
    timeline.style.setProperty("--slots",Math.max(1,slots));
    const times=pairs.flat().filter(Boolean).map(clock).filter(Boolean).sort();
    const ruler=el("div","cut-ruler");
    const first=Number(times[0]?.slice(0,2)), last=Number(times.at(-1)?.slice(0,2))+1;
    if(times.length) {
      const step=Math.max(1,Math.ceil((last-first)/10));
      for(let tick=first;tick<=last;tick+=step) {
        const t=el("span","",pad(tick)+":00");
        t.style.left=(tick-first)*100/(last-first)+"%";
        ruler.append(t);
      }
    } else ruler.textContent="按游览顺序排列 · 暂无明确时段";
    timeline.append(ruler);
    rows.forEach((row,v)=>{
      const band=el("div","cut-band");
      const tab=button(titles[v],"cut-band-name",()=>switchTo(v),version===v);
      band.append(tab);
      pairs.forEach(pair=>{
        const s=pair[v];
        if(!s) { band.append(el("span","cut-hole")); return; }
        const card=button("","cut-clip",()=>pick(s,v),version===v && s.key===selected.key);
        card.title=s.time+" "+s.name;
        const caption=el("span","cut-caption");
        caption.append(el("b","",s.time),el("span","",s.short));
        if(s.image==="chapelle") caption.append(el("small","","待核实"));
        card.append(mark(s,"cut-thumb"),caption);
        band.append(card);
      });
      timeline.append(band);
    });
    if(selected && clock(selected)) {
      const time=clock(selected);
      const [hour,minute]=time.split(":").map(Number);
      const cursor=el("span","cut-cursor");
      cursor.style.left=(hour+minute/60-first)*100/(last-first)+"%";
      cursor.append(el("b","",time));
      rows.forEach(()=>cursor.append(el("i")));
      ruler.append(cursor);
    }
    scroll.append(timeline);
    return scroll;
  }

  // A stop id can survive a move or replacement. Do not key photos by id alone.
  const photoKey = s=>JSON.stringify([s.name,s.lat,s.lon,s.wikipedia]);
  function publicStop(s) {
    return Number.isFinite(s.lat) && Math.abs(s.lat)<=90 && Number.isFinite(s.lon) && Math.abs(s.lon)<=180 &&
      (s.lat!==0 || s.lon!==0) && !s.private && !s.meal && !["hotel","rail","food"].includes(s.icon) &&
      ![s.name,s.id,s.kind,s.type,s.category].some(value=>/hotel|hostel|lodging|airbnb|private|酒店|住宿|民宿|旅館|旅馆|住址|私人|ホテル/i.test(value));
  }
  function photoRequests(items) {
    const jobs=new Map();
    items.forEach((stop,i)=>{
      const key=photoKey(stop);
      if(publicStop(stop) && !stop.media && !jobs.has(key)) jobs.set(key,i);
    });
    return jobs;
  }
  function checkImage(url,signal) {
    return new Promise(resolve=>{
      const image=new Image();
      image.referrerPolicy="no-referrer";
      const cancel=()=>finish(false);
      const timer=setTimeout(cancel,10000);
      function finish(ok) {
        clearTimeout(timer);
        signal.removeEventListener("abort",cancel);
        image.onload=image.onerror=null;
        if(!ok) image.removeAttribute("src");
        resolve(ok);
      }
      signal.addEventListener("abort",cancel,{once:true});
      image.onload=()=>finish(true);
      image.onerror=cancel;
      image.src=url;
    });
  }
  // Serial by design: only the selected day/variant, and only one Wikimedia lookup at a time.
  async function loadPhotos(jobs,lookup,signal,cache,progress,verify=checkImage) {
    let done=0, matched=0;
    for(const [key,index] of jobs) {
      if(signal.aborted) return;
      try {
        const record=(await lookup(index,signal)).photo;
        if(!signal.aborted && record?.url?.startsWith("https://upload.wikimedia.org/") &&
          record.source?.startsWith("https://commons.wikimedia.org/wiki/File:") &&
          record.credit && await verify(record.url,signal) && !signal.aborted) {
          cache.set(key,record); matched++;
        }
      } catch { /* A failed lookup keeps its original icon. */ }
      if(!signal.aborted) progress(++done,matched);
    }
  }
  function placeCard(stop,ordinal,day,lookup,busy) {
    const card=el("figure","cut-place cut-photo");
    const caption=el("figcaption","cut-place-caption");
    const iconBox=mark({...stop,media:null},"cut-place-symbol");
    caption.append(el("b","",day.base || "当日行程"),el("span","",pad(ordinal+1)+" / "+pad(day.items.length)));
    const info=el("div","cut-place-info");
    info.append(el("b","",stop.time),el("span","",stop.end?"至 "+stop.end:"建议到达"));
    card.append(caption,iconBox,info);
    if(stop.media) {
      const record=stop.media;
      const src=el("a","cut-credit",record.credit+" ↗");
      src.href=record.source; src.target="_blank"; src.rel="noopener noreferrer";
      const picture=el("img","cut-photo-image");
      picture.alt=record.title; picture.referrerPolicy="no-referrer"; picture.decoding="async";
      picture.onload=()=>card.replaceChildren(picture,src);
      picture.src=record.url;
    } else if(lookup && !busy && publicStop(stop)) {
      card.append(button("只查本站照片","cut-look",()=>lookup(new Map([[photoKey(stop),ordinal]]),false)));
    }
    return card;
  }

  function open({data,index=0,mode,option,generate,adopt,exit,photo,pack,edit}) {
    if (!data?.days?.length) return;
    const paris=mode==="demo" && data.trip.id==="paris-2026-route-replay";
    const dialog=el("dialog","trip-cut");
    const photos=new Map();
    const studio=mode==="studio";
    let release,online=false,loading,report="";
    function cancelPhotos() {
      loading?.abort();
      loading=null;
      report="";
    }
    function dismiss() {
      cancelPhotos(); release?.();
      dialog.close(); dialog.remove();
    }
    dialog.setAttribute("aria-label","行程剪辑台");
    let version, key, pending=false, message="", compare=true;
    function close(date) {
      if(pending) return;
      dismiss(); exit(date);
    }
    function changeDay(i) {
      if(pending || !data.days[i]) return;
      cancelPhotos();
      online=false;
      photos.clear();
      index=i;
      const day=data.days[index];
      if(paris) option=localOption(day);
      else if(mode==="example") option=lighterExample(day);
      version=option && (!option.date || option.date===day.date) ? 1 : 0;
      message=""; key=null; compare=true;
      paint();
      dialog.scrollTop=0;
    }

    function paint(focus) {
      const day=data.days[index];
      const variant=option && (!option.date || option.date===day.date) ?
        option.day || option.trip?.days.find(d=>d.date===day.date) : null;
      const before=stops(day,paris,pack), after=stops(variant,paris);
      for(const s of after) {
        s.media=before.find(t=>t.key===s.key && photoKey(t)===photoKey(s))?.media;
      }
      if(studio) for(const s of [...before,...after]) {
        if(publicStop(s)) s.media ??= photos.get(photoKey(s));
      }
      const rows=variant?[before,after]:[before];
      const pairs=align(before,after);
      const active=rows[version] || before;
      const all=before.map(s=>active.find(t=>t.key===s.key) || s)
        .concat(after.filter(s=>!before.some(t=>t.key===s.key)));
      const bounds=pack?.maps?.[index+1];
      const localMap=bounds && all.every(s=>!Number.isFinite(s.lon) || !Number.isFinite(s.lat) ||
        (s.lon>=bounds[0] && s.lon<=bounds[2] && s.lat>=bounds[1] && s.lat<=bounds[3]));
      const canMap=!paris && !localMap && window.GeoSheet && all.some(s=>Number.isFinite(s.lat) && Number.isFinite(s.lon));
      const canSearch=studio && photo;
      const jobs=canSearch ? photoRequests(active) : new Map();
      async function lookup(requests,includeMap) {
        if(pending || loading) return;
        const onMap=includeMap && canMap;
        const details=onMap ? "OpenStreetMap 会收到地图区域、IP 和页面来源（域名、端口）。" : "";
        if(!window.confirm((includeMap?"仅限 "+day.date+" 当前方案":"仅查本站")+" · "+requests.size+" 处地标。"+
          details+"将向 Wikipedia 查询公开条目名或约百米精度的坐标，并从 Wikimedia Commons 加载照片。不会发送完整行程、备注或预约信息。继续吗？")) return;
        const controller=loading=new AbortController();
        const source=version?option:null;
        if(onMap) online=true;
        let matched=0;
        report="查找照片 0/"+requests.size;
        paint();
        await loadPhotos(requests,(i,signal)=>photo(day.date,i,source,signal),controller.signal,photos,(done,count)=>{
          matched=count;
          report="查找照片 "+done+"/"+requests.size;
          const status=dialog.querySelector(".cut-media-report");
          if(status) status.textContent=report;
        });
        if(controller.signal.aborted || !dialog.open) return;
        loading=null;
        report="已匹配 "+matched+"/"+requests.size+" 张照片"+(matched<requests.size?" · 其余保留图标":"");
        const typing=dialog.querySelector(".cut-form input:focus");
        paint(true);
        if(typing) {
          const input=dialog.querySelector(".cut-form input");
          input.focus({preventScroll:true});
          input.setSelectionRange(typing.selectionStart,typing.selectionEnd);
        }
      }
      const selected=active.find(s=>s.key===key) || active[0] || all[0];
      key=selected?.key;
      const titles=["原方案",option?.style==="compact"?"充实版":mode==="bridge"?"备选版":"轻松版"];
      const pick=(stop,v=version)=>{
        if(pending) return;
        if(v!==version) { cancelPhotos(); online=false; }
        version=v; key=stop.key; paint(true);
      };
      const switchTo=v=>pick({key},v);
      const trip=data.trip;
      const shell=el("div",studio?"cut-shell cut-studio":"cut-shell"), head=el("div","cut-head");
      const brand=button("远行策划","cut-brand",()=>close(day.date));
      brand.prepend(icon("asterisk")); brand.title="返回工作台";
      const location=el("label","cut-location");
      const city=el("select");
      city.setAttribute("aria-label","按目的地与日期选择");
      data.days.forEach((d,i)=>city.add(new Option((d.base || "第 "+(i+1)+" 天")+" · "+d.date,i)));
      city.value=String(index);
      city.onchange=()=>changeDay(Number(city.value));
      location.append(el("b","",day.base || "目的地"),icon("chevron-down"),city);
      const nav=el("nav","cut-days"); nav.setAttribute("aria-label","选择行程日");
      nav.append(button("总览","",()=>close(null)));
      data.days.forEach((d,i)=>{
        const tab=button(pad(i+1),"",()=>changeDay(i),i===index);
        tab.title=d.date+" · "+(d.title || d.base || "");
        nav.append(tab);
      });

      const toggle=button(compare?"比较方案":"展开对比","cut-compare",()=>{
        compare=!compare; paint();
      },compare);
      toggle.prepend(icon("arrows-exchange"));
      head.append(brand,el("span","cut-module","行程剪辑台"),location,
        el("b","cut-trip",paris?"巴黎五日":trip.title),
        el("span","cut-meta", [trip.start_date+" 至 "+trip.end_date,trip.travelers && trip.travelers+" 人"].filter(Boolean).join(" · ")),
        nav,toggle,el("span","cut-kind",paris?"历史示例":mode==="studio"?"本机草案":"行程预览"));
      const stage=el("div","cut-stage");
      const heading=el("div","cut-heading");
      const d=new Date(day.date+"T12:00:00");
      const stamp=Number.isFinite(+d) ? d.toLocaleDateString("zh-CN",{month:"long",day:"numeric"})+
        "（"+d.toLocaleDateString("zh-CN",{weekday:"short"})+"）" : day.date;
      heading.append(el("b","","第"+("一二三四五六七八九十"[index] || (index+1))+"天  ·  "+stamp),
        el("h1","",paris && index===3 ? "左岸与西岱岛" : day.title || day.primary_outcome || day.base || "当天行程"));

      const list=el("div","cut-list");
      all.forEach((s,i)=>{
        const live=active.find(t=>t.key===s.key);
        const target=live || s;
        const jump=button("","cut-step",()=>pick(target,live?version:1-version),key===s.key);
        const details=el("span");
        details.append(el("b","",target.time),el("strong","",target.short));
        if(s.image==="chapelle") details.lastChild.append(el("small","","（待核实）"));
        jump.append(el("b","",pad(i+1)),details);
        if(key===s.key) jump.append(icon("chevron-right"));
        jump.title=target.name+(live?"":version?" · 仅原方案":" · 仅备选");
        jump.classList.toggle("cut-omitted",!live);
        list.append(jump);
      });
      if(!all.length) list.append(el("p","","当天暂无站点"));
      const side=el("aside","cut-side"), tabs=el("div","cut-versions");
      rows.forEach((_,v)=>tabs.append(button(titles[v],"",()=>switchTo(v),version===v)));
      side.append(tabs);
      if(selected) {
        const visual=selected.image ? mark(selected,"cut-photo") :
          placeCard(selected,Math.max(0,active.indexOf(selected)),version?variant:day,canSearch && lookup,loading);
        if(selected.image) visual.alt=selected.short+" · 生成式示意图";
        side.append(visual);
      }
      const first=selected && active[0]===selected;
      const title=selected ? (first && version && selected.short.length<=7 ? "从"+selected.short+"开始" : selected.short) : "当天待安排";
      const blurb=el("div","cut-blurb");
      const detail=selected && [selected.start && selected.start+(selected.end?" – "+selected.end:"") || selected.time_text,
        selected.short!==selected.name ? selected.name : selected.note].filter(Boolean).join(" · ");
      const name=el("div","cut-title");
      name.append(el("h2","",title));
      if(studio && edit && !version && selected && before.includes(selected)) {
        const editButton=button("编辑此站","cut-edit",()=>{
          dismiss(); edit(day.date,before.indexOf(selected));
        });
        editButton.title="调整时间、移动或更换这一站";
        name.append(editButton);
      }
      blurb.append(name,el("p","", version && first ? option.summary :
        detail || day.primary_outcome || "选择一个站点查看详情。"));
      if(version && !first) blurb.append(el("small","",option.summary));
      if(version && mode!=="demo" && option.warnings?.length)
        blurb.append(el("small","cut-alert",option.warnings.join("；")));
      if(mode==="example" && !variant) blurb.append(el("small","","可选活动关联了预约，未自动删减。可在本机调整时间。"));
      const status=el("div","cut-alert");
      status.setAttribute("role","status");
      side.append(blurb,status);
      async function request() {
        if(pending) return;
        if(loading) { cancelPhotos(); paint(); }
        pending=true;
        const currentStatus=dialog.querySelector(".cut-side > .cut-alert");
        currentStatus.textContent=paris?"正在调整示例…":"正在生成当天备选…";
        dialog.querySelectorAll("button,select,input").forEach(b=>b.disabled=true);
        try {
          const result=paris ? localOption(day,message) : await generate(day.date,message);
          if (!result) throw Error("这一天暂无更多示例调整。");
          option=result; key=null; version=1; message=""; compare=true; online=false; report=""; paint();
        } catch(error) {
          currentStatus.textContent=error.message;
          dialog.querySelectorAll("button,select,input").forEach(b=>b.disabled=false);
        } finally { pending=false; }
      }
      const adoptable=variant && version===1;
      const defaultAction=adoptable?"只采用这一天":variant?"查看"+titles[1]:paris?"返回当天行程":
        generate?"生成当天备选":"整理调整要求";
      const actionLabel=()=>studio && generate && message.trim() ? "按要求生成当天备选" : defaultAction;
      const act=button(actionLabel(),"cut-primary",()=>{
        if(studio && generate && message.trim()) request();
        else if(adoptable) {
          dismiss(); adopt(option,day.date);
        } else if(variant) switchTo(1);
        else if(paris) close(day.date);
        else if(generate) request();
        else { dismiss(); adopt(null,day.date,message); }
      });
      act.append(icon("arrow-right"));
      side.append(act);
      if(paris || generate) {
        const form=el("form","cut-form"), input=el("input");
        input.maxLength=4000; input.value=message;
        input.oninput=()=>{message=input.value; act.firstChild.textContent=actionLabel();};
        input.placeholder=paris ? index===3?"再改一点…  试试「去掉书店」":"本地演示：轻松一点" :
          studio?"例如：晚出发 45 分钟，保留预约":"描述当天的调整要求";
        input.setAttribute("aria-label","修改当天备选");
        const send=button("","",request);
        send.setAttribute("aria-label","发送调整要求");
        send.append(icon("send"));
        form.onsubmit=e=>{ e.preventDefault(); request(); };
        form.append(input,send);
        if(studio) {
          const row=el("div","cut-ideas");
          row.append(el("b","",variant?"从原方案再改":"只改当天"));
          const prompts=[["晚点出发","晚出发 45 分钟，保留所有预约。"],["少走路","少走路，尽量把相邻景点排在一起，保留预约。"]];
          for(const [label,prompt] of prompts) {
            const example=button(label,"cut-prompt",()=>{
              if(!input.value.includes(prompt)) {
                input.value=(input.value.trim()+" "+prompt).trim().slice(0,input.maxLength);
                input.oninput();
              }
              input.focus();
            });
            example.title=prompt;
            row.append(example);
          }
          side.append(row);
        }
        side.append(form);
      }
      release?.();
      const geo=mapView({all,before,active,selected,pick,version,atlas:paris?index+1:0,pack:localMap?pack:null,number:index+1,
        online,install:cleanup=>{release=cleanup;}});
      const tools=el("div","cut-map-tools");
      if(loading) {
        tools.append(button("停止查找","cut-visualize",()=>{
          cancelPhotos(); report="已停止 · 已匹配的照片保留在当天"; paint(true);
        }));
      } else if(jobs.size) {
        tools.append(button(canMap && !online?"当天地图与照片":"查找当天照片","cut-visualize",()=>lookup(jobs,true)));
      }
      if(canMap) {
        tools.append(button(online?"关闭街道图":"仅街道图","cut-map-switch",()=>{
          if(online || window.confirm("当前方案将向 OpenStreetMap 请求所看区域的地图瓦片，对方会收到地图区域、IP 和页面来源（域名、端口）。不发送行程、路径或配对信息。照片另行选择。继续吗？")) {
            online=!online; paint();
          }
        }));
      }
      if(tools.childElementCount) geo.append(tools);
      if(report) {
        const status=el("span","cut-media-report",report);
        status.setAttribute("role","status");
        heading.firstChild.append(status);
      }
      stage.append(heading,geo,list,side);
      shell.append(head,stage);
      if(compare && pairs.length) shell.append(tracks({pairs,selected,rows,pick,version,titles,switchTo}));
      const note=mode==="example"?"离线示例 · 仅在本页试改，刷新还原。带预约关联的站点不会自动移除。":
        paris?"本地示例 · 图片为生成示意，地图仅供参考，非入口导航。采用前可复核；刷新还原。":
        "按站点对齐，刻度表示当日时间。仅展示已知坐标，连线不代表实际道路。";
      const foot=el("footer","cut-foot",note);
      if(pack) {
        const link=el("a","","地图与照片署名 ↗");
        link.href=pack.base+"credits.md";
        link.target="_blank";
        link.rel="noopener noreferrer";
        foot.append(" ",link);
      }
      if(photos.size) {
        const credits=el("details","cut-credits");
        credits.append(el("summary","","在线照片署名与许可"));
        for(const record of photos.values()) {
          const link=el("a","",record.title+" · "+record.credit+" ↗");
          link.href=record.source; link.target="_blank"; link.rel="noopener noreferrer";
          credits.append(link);
        }
        foot.append(credits);
      }
      shell.append(foot);
      const oldScroll=dialog.querySelector(".cut-scroll")?.scrollLeft || 0;
      dialog.replaceChildren(shell);
      const selectedStep=list.querySelector('[aria-pressed="true"]');
      if(selectedStep) {
        list.scrollTop=Math.max(0,selectedStep.offsetTop-list.clientHeight/2);
        list.scrollLeft=Math.max(0,selectedStep.offsetLeft+(selectedStep.offsetWidth-list.clientWidth)/2);
      }
      const track=shell.querySelector(".cut-scroll");
      if(track && focus) {
        track.scrollLeft=oldScroll;
        const clip=track.querySelector('.cut-clip[aria-pressed="true"]');
        if(clip) {
          const rect=clip.getBoundingClientRect(), view=track.getBoundingClientRect();
          if(rect.left<view.left || rect.right>view.right)
            track.scrollLeft+=rect.left-view.left+(rect.width-view.width)/2;
        }
      }
      const tab=nav.querySelector('[aria-pressed="true"]');
      if(tab) nav.scrollLeft=Math.max(0,tab.offsetLeft-nav.clientWidth/2);
      if(focus) selectedStep?.focus({preventScroll:true});
    }
    dialog.addEventListener("cancel",e=>{ e.preventDefault(); close(data.days[index].date); });
    document.body.append(dialog);
    dialog.showModal();
    changeDay(index);
  }
  return {open,align,stops,mapPoints,localOption,lighterExample,photoRequests,loadPhotos};
})();
if(typeof window!=="undefined") window.TripCut=TripCut;
if(typeof module!=="undefined") module.exports=TripCut;
