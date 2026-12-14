"use strict";

// One Web Mercator frame for the local plot, the optional PNGs and the caller's pins.
window.GeoSheet = (() => {
  const {PI} = Math;
  const maxLat = Math.atan(Math.sinh(PI)) * 180 / PI;
  const tileServer = "https://tile.openstreetmap.org";

  function project(points) {
    const valid = points.filter(p => Number.isFinite(p?.lat) && Math.abs(p.lat) <= maxLat &&
      Number.isFinite(p.lon) && Math.abs(p.lon) <= 180);
    if (!valid.length) return [];
    // Cut the world in its largest empty longitude gap, not through a date-line trip.
    const longitudes = valid.map(p => p.lon).sort((a,b) => a-b);
    let start = longitudes[0], gap = start + 360 - longitudes.at(-1);
    for (let i=1; i<longitudes.length; i++) {
      const size = longitudes[i] - longitudes[i-1];
      if (size > gap) {
        gap = size;
        start = longitudes[i];
      }
    }
    return valid.map(stop => ({
      stop, x:(stop.lon + 180) / 360 + (stop.lon < start ? 1 : 0),
      y:(1 - Math.asinh(Math.tan(stop.lat * PI / 180)) / PI) / 2
    }));
  }

  function fit(points, width, height) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const west = Math.min(...xs), north = Math.min(...ys);
    const dx = Math.max(...xs)-west, dy = Math.max(...ys)-north;
    const pad = Math.min(width*.16,100);
    const head = Math.min(height*.34, width*.09+55), foot = Math.min(height*.18,55);
    // Keep a single scale in both axes. Coincident stops get a neighbourhood view.
    const world = Math.min((width-2*pad)/dx, (height-head-foot)/dy, 256 * 2**(dx || dy ? 19 : 15));
    const left = (west + dx/2)*world - width/2;
    const top = (north + dy/2)*world - (height+head-foot)/2;
    const centerY = (top + height/2)/world;
    const metersPerPixel = 2*PI*6378137 / (world * Math.cosh(PI*(1-2*centerY)));
    const pins = points.map(({stop,x,y}) => ({...stop,
      x:100*(x*world-left)/width, y:100*(y*world-top)/height
    }));
    const margin = Math.max(0,(width-world)/2);
    return {width,height,world,left,top,margin,metersPerPixel,pins};
  }

  function node(tag, css, text="") {
    const el = document.createElement(tag);
    Object.assign(el.style, {position:"absolute"}, css);
    el.textContent = text;
    return el;
  }

  function scaleBar(el, {width,metersPerPixel}) {
    const target = metersPerPixel * Math.min(100,width*.28);
    const unit = 10**Math.floor(Math.log10(target));
    const meters = [5,2,1].find(n => n*unit <= target) * unit;
    el.style.width = meters/metersPerPixel + "px";
    el.textContent = meters >= 1000 ? meters/1000+" km" : meters+" m";
    el.title = "地图中心纬度附近的比例尺";
  }

  // https://operations.osmfoundation.org/policies/tiles/ — current viewport only,
  // browser HTTP cache, no offline copies. Wrap columns but never wrap polar rows.
  function tiles({width,height,world,left,top,margin}) {
    const z = Math.max(0,Math.round(Math.log2(world/256)));
    const count = 2**z, size = world/count;
    const first = Math.floor((left+margin)/size);
    const end = Math.ceil((left+width-margin)/size);
    const images = [];
    for (let col=first; col<end; col++) {
      for (let row=Math.max(0,Math.floor(top/size)); row<Math.min(count,(top+height)/size); row++) {
        const x = Math.round(col*size-left), y = Math.round(row*size-top);
        const right = Math.round((col+1)*size-left), bottom = Math.round((row+1)*size-top);
        if (x>=width-margin || right<=margin || y>=height || bottom<=0) continue;
        const img = node("img", {
          left:x+"px", top:y+"px", maxWidth:"none",
          width:right-x+"px", height:bottom-y+"px"
        });
        img.alt = "";
        img.referrerPolicy = "origin";
        img.crossOrigin = "anonymous";
        images.push({img,url:tileServer+"/"+z+"/"+((col%count+count)%count)+"/"+row+".png"});
      }
    }
    return images;
  }

  function mount(container, points, {online=false,onLayout}={}) {
    const mapped = project(points);
    const sheet = node("div", {inset:0, overflow:"hidden", pointerEvents:"none",
      background:"radial-gradient(#c8d1d9 0.8px, transparent 1px) 50% 50% / 24px 24px #f2f5f6"});
    const label = {background:"#fffffff2", color:"#233654", font:"500 12px/1.5 system-ui,sans-serif"};
    const status = node("span", {...label, top:"6px", left:"6px", padding:"2px 6px"});
    status.setAttribute("role","status");
    const scale = node("span", {...label, bottom:"5px", left:"8px", textAlign:"center",
      whiteSpace:"nowrap", borderBottom:"2px solid"});
    const credit = node("a", {...label, bottom:0, right:0, padding:"2px 5px", pointerEvents:"auto", zIndex:3,
      textDecoration:"underline"}, "© OpenStreetMap contributors");
    credit.href = "https://www.openstreetmap.org/copyright";
    credit.target = "_blank";
    credit.rel = "noopener noreferrer";
    const raster = node("div", {inset:0,filter:"saturate(.58)"});
    sheet.append(raster,status,scale);
    container.append(sheet);

    if (!mapped.length) {
      scale.remove();
      status.textContent = "暂无可定位的站点";
      onLayout([]);
      return () => sheet.remove();
    }
    const enabled = online === true && /^https?:$/.test(window.location.protocol);
    let visible = !window.IntersectionObserver, disposed = false, failed = false;
    let frame, timer, pending = [];
    function cancel() {
      clearTimeout(timer);
      for (const {img} of pending) {
        img.onload = img.onerror = null;
        img.removeAttribute("src");
      }
      pending = [];
    }
    function message(text) {
      status.textContent = "↑ 北 · " + text;
    }
    function load() {
      if (disposed || !visible || document.hidden || failed || !frame) return;
      const batch = pending = tiles(frame);
      let remaining = batch.length;
      function fail() {
        if (batch !== pending) return;
        cancel();
        failed = true;
        message("街道图加载失败 · 仅示位置");
      }
      function loaded() {
        if (batch !== pending || --remaining) return;
        clearTimeout(timer);
        pending = [];
        for (const {img} of batch) {
          img.onload = img.onerror = null;
          raster.append(img);
        }
        sheet.append(credit);
        message("连线非导航");
      }
      timer = setTimeout(fail,10000);
      for (const {img,url} of batch) {
        img.onload = loaded;
        img.onerror = fail;
        img.src = url;
      }
    }

    function schedule() {
      cancel();
      if (!disposed && enabled && visible && !document.hidden && !failed && frame && !raster.childElementCount)
        timer = setTimeout(load,120);
    }
    function layout() {
      const {clientWidth:width,clientHeight:height} = container;
      if (disposed || (frame?.width===width && frame?.height===height)) return;
      cancel();
      raster.replaceChildren();
      credit.remove();
      frame = null;
      if (!width || !height) return;
      frame = fit(mapped,width,height);
      // In a panoramic view, only show one Earth even when an edge tile wraps.
      raster.style.clipPath = "inset(0 " + frame.margin + "px)";
      credit.textContent = width < 310 ? "© OpenStreetMap" : "© OpenStreetMap contributors";
      scaleBar(scale,frame);
      if (failed) message("街道图加载失败 · 仅示位置");
      else if (enabled) message("街道图加载中");
      else message(online === true ? "此页面无法加载街道图 · 仅示位置" : "位置示意 · 连线非导航");
      schedule();
      onLayout(frame.pins);
    }

    const resize = new ResizeObserver(layout);
    resize.observe(container);
    let visibility;
    if (enabled) {
      if (window.IntersectionObserver) {
        visibility = new IntersectionObserver(([entry]) => {
          visible = entry.isIntersecting;
          schedule();
        });
        visibility.observe(container);
      }
      document.addEventListener("visibilitychange",schedule);
    }
    layout();
    return () => {
      disposed = true;
      resize.disconnect();
      visibility?.disconnect();
      document.removeEventListener("visibilitychange",schedule);
      cancel();
      sheet.remove();
    };
  }

  return {mount};
})();
