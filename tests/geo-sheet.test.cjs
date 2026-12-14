"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const source = readFileSync(join(__dirname,"../web/geo-sheet.js"),"utf8");
const origin = {lat:0,lon:0};

// Simulated image requests only. Never exercise the public tile server in CI.
function view(points, online=false, protocol="http:") {
  const requests = [], layouts = [], timers = new Map(), listeners = {};
  function element(tag) {
    return {
      tag, style:{}, children:[],
      get childElementCount() { return this.children.length; },
      append(...nodes) { for (const n of nodes) { n.parent=this; this.children.push(n); } },
      replaceChildren() { this.children=[]; },
      remove() { if (this.parent) this.parent.children=this.parent.children.filter(n=>n!==this); },
      setAttribute(k,v) { this[k]=v; },
      removeAttribute(k) { delete this[k]; },
      set src(url) { this.url=url; requests.push(this); }
    };
  }
  const document = {
    createElement:element,
    addEventListener(k,fn) { listeners[k]=fn; },
    removeEventListener(k) { delete listeners[k]; }
  };
  function observer(key) {
    return class {
      constructor(fn) { listeners[key]=fn; }
      observe() {}
      disconnect() { delete listeners[key]; }
    };
  }
  const window = {location:{protocol},IntersectionObserver:observer("intersection"),ResizeObserver:observer("resize")};
  vm.runInNewContext(source,{window,document,...window,
    setTimeout(fn,delay) { timers.set(fn,delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  function tick() {
    for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); }
  }
  const container = Object.assign(element("div"),{clientWidth:600,clientHeight:400});
  const dispose = window.GeoSheet.mount(container,points,{online,onLayout:p=>layouts.push([...p])});
  const sheet = container.children[0];
  const content = el => [el.textContent, ...el.children.map(content)].filter(Boolean).join(" ");
  return {container,sheet,requests,layouts,tick,dispose,listeners,document,timers,
    text:()=>content(container),
    resize(w,h) { container.clientWidth=w; container.clientHeight=h; listeners.resize(); },
    show() { listeners.intersection([{isIntersecting:true}]); tick(); }
  };
}

test("offline coordinates preserve point order, direction and one pixel scale across aspect ratios", () => {
  const points = [{...origin,id:"ok"},null,{lat:null,lon:25},{lat:90,lon:30},{lat:1,lon:181},
    {lat:"0",lon:1},{lat:0,lon:.01},{lat:.01,lon:0}];
  const map = view(points);
  for (const [width,height] of [[600,400],[320,570],[1040,310]]) {
    map.resize(width,height);
    const [a,b,c] = map.layouts.at(-1);
    assert.equal(map.layouts.at(-1).length,3);
    assert.equal(a.id,"ok");
    assert.ok(b.x>a.x && c.y<a.y);
    assert.ok(Math.abs((b.x-a.x)*width - (a.y-c.y)*height) < .01);
    assert.ok(a.x>10 && b.x<90 && a.y<92 && c.y>18);
  }
  assert.equal(map.layouts.length,3);
  assert.equal(points[0].x,undefined);
  assert.match(map.text(),/北.*位置示意.*\d+ m/);
  map.tick();
  assert.equal(map.requests.length,0);
});

test("no implicit consent, invalid coordinates, or file-origin requests", () => {
  for (const map of [view([origin],"true"),view([origin],true,"file:"),view([{lat:NaN,lon:0}],true)]) {
    if (map.listeners.intersection) map.show();
    map.tick();
    assert.equal(map.requests.length,0);
    assert.match(map.text(),/位置示意|无法加载|暂无可定位/);
  }
});

test("date-line neighbours take the short arc and tile columns wrap", () => {
  const map = view([{lat:-17,lon:179.99},{lat:-17,lon:-179.99}],true);
  const [a,b] = map.layouts[0];
  assert.ok(b.x>a.x && a.y===b.y);
  map.show();
  const columns = new Set(map.requests.map(img=>Number(img.url.split("/")[4])));
  const z = Number(map.requests[0].url.split("/")[3]);
  assert.ok(z>10 && columns.has(0) && columns.has(2**z-1));
});

test("a transcontinental route fits without invalid polar tiles or repeated worlds", () => {
  const map = view([{lat:85,lon:110},{lat:-85,lon:-40}],true);
  map.resize(900,250);
  map.show();
  const [a,b] = map.layouts.at(-1);
  assert.ok(a.y>0 && a.y<b.y && b.y<100);
  assert.ok(map.requests.length>=1 && map.requests.length<=2);
  for (const img of map.requests) {
    assert.ok(img.url.endsWith("/0/0/0.png"));
    img.onload();
  }
  assert.match(map.sheet.children[0].style.clipPath,/inset\(0 [1-9]/);
  map.resize(260,300);
  map.tick();
  for (const img of map.requests) img.onload?.();
  assert.match(map.text(),/© OpenStreetMap$/);
});

test("only visible PNGs, no itinerary data, alignment at the equator and linked attribution", () => {
  const map = view([{...origin,name:"private"},origin],true);
  map.tick();
  map.document.hidden=true;
  map.show();
  assert.equal(map.requests.length,0);
  map.document.hidden=false;
  map.listeners.visibilitychange();
  map.tick();
  const [a,b] = map.layouts[0];
  assert.ok(a.x===b.x && a.y===b.y);
  assert.ok(map.requests.length>0 && map.requests.length<=12);
  for (const img of map.requests) {
    assert.match(img.url,/^https:\/\/tile\.openstreetmap\.org\/15\/\d+\/\d+\.png$/);
    assert.equal(img.referrerPolicy,"origin");
    assert.equal(img.crossOrigin,"anonymous");
    const [x,y,w,h] = ["left","top","width","height"].map(k=>parseFloat(img.style[k]));
    assert.ok(x<600 && x+w>0 && y<400 && y+h>0);
    img.onload();
  }
  const center = map.requests.find(img=>img.url.endsWith("/16384/16384.png"));
  assert.ok(Math.abs(parseFloat(center.style.left)-a.x*6)<=.5);
  assert.ok(Math.abs(parseFloat(center.style.top)-a.y*4)<=.5);
  const link = map.sheet.children.find(n=>n.tag==="a");
  assert.equal(link.href,"https://www.openstreetmap.org/copyright");
  assert.match(map.text(),/© OpenStreetMap contributors/);
  assert.equal(map.timers.size,0);
});

test("failed and timed-out rasters fall back atomically without moving pins or retrying", () => {
  for (const timeout of [false,true]) {
    const map = view([origin,{lat:60,lon:130}],true);
    map.show();
    const count = map.requests.length;
    if (timeout) map.tick();
    else map.requests[0].onerror();
    assert.match(map.text(),/加载失败.*km/);
    assert.equal(map.sheet.children[0].children.length,0);
    assert.equal(map.layouts.length,1);
    map.resize(420,300);
    map.tick();
    assert.equal(map.requests.length,count);
  }
});

test("resize and cleanup invalidate obsolete tile events and release observers", () => {
  const map = view([origin],true);
  map.show();
  const late = map.requests[0].onerror;
  map.resize(0,0);
  map.tick();
  map.resize(320,280);
  map.tick();
  late();
  assert.doesNotMatch(map.text(),/失败/);
  assert.equal(map.layouts.length,2);
  map.dispose();
  assert.equal(map.timers.size,0);
  assert.deepEqual(map.listeners,{});
  assert.equal(map.container.childElementCount,0);
  assert.ok(map.requests.every(img=>!img.onload && !img.onerror));
});
