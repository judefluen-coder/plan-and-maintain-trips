"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const paris = require("../assets/paris.demo.json");

const read = name => readFileSync(join(__dirname, "..", "web", name), "utf8");
const source = read("poi-icons.js") + "\n" + read("app.js") + "\nstate;";
const ok = data => ({ok: true, json: async () => data});
const trip = id => ({trip: {id, title:id}, days: [{date:"2031-06-01", items:[]}]});

// Run the shipped functions and listeners. No network, model, timers or real downloads.
async function app() {
  const fields = new Map();
  let download;
  class LocalURL extends URL {
    static createObjectURL(blob) { download = blob; return "blob:test"; }
    static revokeObjectURL() {}
  }
  const element = () => ({
    style: {setProperty() {}}, classList: {add() {}, remove() {}, toggle() {}},
    children: [], firstChild: {}, value: "", events: {}, dataset: {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren() { this.children = []; },
    addEventListener(type, callback) { this.events[type] = callback; },
    setAttribute(name, value) { this[name] = value; },
    click() { return this.events.click?.(); },
    focus() {}, close() {}, scrollIntoView() {}, querySelector: element
  });
  const field = id => { if (!fields.has(id)) fields.set(id, element()); return fields.get(id); };
  const env = {
    AbortController, Blob, URL: LocalURL, URLSearchParams, structuredClone,
    window: {}, location: {search:"", hash:""}, setTimeout:queueMicrotask, clearTimeout() {}, setInterval() {},
    sessionStorage: {getItem(){}, removeItem(){}},
    document: {
      baseURI:"https://example.org/", head: element(), getElementById:field, addEventListener(){},
      createElement:element, createElementNS:element, createTextNode:s => s
    },
    fetch: async () => ok(structuredClone(paris))
  };
  env.window.parent = env.window;
  const state = vm.runInNewContext(source, env);
  await new Promise(resolve => setImmediate(resolve));
  const importTrip = text => field("trip-file").events.change({target:{files:[{text}]}});
  return {env, state, field, importTrip, exported: async () => {
    field("export-button").click();
    return JSON.parse(await download.text());
  }};
}

test("a late bridge poll cannot overwrite an import or its downloadable content", async () => {
  const {env, state, field, importTrip, exported} = await app();
  Object.assign(state, {source:"bridge", bridge:{port:1000}, version:"old", data:trip("A")});
  let release, signal;
  env.fetch = (url, options) => new Promise(resolve => { release = resolve; signal = options.signal; });
  const stale = env.syncTrip();
  await importTrip(() => JSON.stringify(trip("B")));
  assert.equal(signal.aborted, true);
  release(ok({trip:trip("A2"), version:"late"})); // Ignore cancellation to exercise the commit guard.
  await stale;
  assert.equal(state.source, "import");
  assert.equal(field("trip-title").textContent, "B");
  assert.equal((await exported()).trip.id, "B");
  assert.equal(state.syncError, null);
  assert.equal(field("try-demo").hidden, true);
});

test("a stale health response cannot claim a newer connection", async () => {
  const {env, state} = await app();
  const health = {provider_available:true, can_propose:false};
  let release;
  env.fetch = async url => {
    if (url.includes(":1000/")) return new Promise(resolve => { release = resolve; });
    return ok(url.endsWith("health") ? health : {trip:trip("B"), version:"new"});
  };
  state.candidate = {port:1000};
  const stale = env.connect();
  state.candidate = {port:2000};
  await env.connect();
  release(ok({...health, can_propose:true}));
  await stale;
  assert.equal(state.bridge.port, 2000);
  assert.equal(state.data.trip.id, "B");
  assert.equal(state.canPropose, false);
});

test("file reads completing in reverse order retain the latest selection", async () => {
  const {importTrip, exported} = await app();
  let release;
  const old = importTrip(() => new Promise(resolve => { release = resolve; }));
  await importTrip(() => JSON.stringify(trip("B")));
  release(JSON.stringify(trip("A")));
  await old;
  assert.equal((await exported()).trip.id, "B");
});

test("merge by booking ID or date/name without hiding other reservations and soft-anchor tickets", async () => {
  const {env, state} = await app();
  const data = trip("A"), day = data.days[0];
  state.data = data;
  data.anchors = [{id:"anchor", rigidity:"soft", booking_id:"lunch"}];
  day.items = [{name:"午餐", anchor_id:"anchor"}, {name:"展览", booking_id:"museum"}, {name:"晚餐", rigidity:"hard"}];
  data.planning_checklist = [
    {name:"行前检查", date:"2031-05-28"},
    {name:"餐厅", booking_id:"lunch", action:"带上预约邮件"},
    {name:"展览", date:day.date, status:"unknown"}
  ];
  data.bookings = [
    {item:"午餐", id:"lunch", status:"booked"},
    {item:"展览", id:"museum", status:"booked", intended_date:day.date, intended_time:"15:00"},
    {item:"展览", id:"extra", status:"sold_out", intended_date:day.date, intended_time:"17:00"}
  ];
  const original = structuredClone(data);
  const daily = env.ticketEntries(data, day);
  assert.equal(env.ticketEntries(data).length, 4);
  assert.equal(daily.length, 3);
  assert.equal(daily[0].action, "带上预约邮件");
  assert.equal(daily[1].time, "15:00");
  assert.deepEqual(Array.from(daily, env.ticketStatus), ["已预约","已预约","待复核"]);
  assert.deepEqual(day.items.map(it => env.fixedLabel(it, data)), ["已预约","已预约","固定安排"]);
  assert.deepEqual(data, original);
});

test("Paris demo opens Day 2 without generating, keeping the offline icons and actual visit indices", async () => {
  const {state, field, env} = await app();
  assert.equal(env.ticketEntries(state.data).length, 8);
  assert.equal(field("try-demo").hidden, false);
  field("try-demo").click();
  assert.equal(state.selectedDate, paris.days[1].date);
  assert.equal(field("assistant-drawer")["aria-hidden"], "false");
  assert.match(field("change-request").value, /13:00/);
  assert.equal(state.proposal, null);
  assert.equal(env.ticketStatus({status:"booked"}), "历史待复核");
  const plot = field("map-fallback").children[1];
  const stop = plot.children.find(button => button.title === "奥赛博物馆");
  assert.ok(stop.children[0].innerHTML.includes("<svg"));
  assert.equal(stop.children[1].textContent, "04");
  stop.click();
  assert.equal(state.selectedItem, "orsay");
});

test("nearby Paris pins avoid each other on phone and desktop without moving their route anchors", async () => {
  const {state, field, env} = await app();
  const makeElement = env.document.createElement;
  for (const [width,height,size] of [[250,160,35], [640,420,43]]) {
    for (const day of [state.data.days[0], null]) {
      const diameter = day ? size : 28;
      env.document.createElement = () => Object.assign(makeElement(), {clientWidth:width,clientHeight:height,offsetWidth:diameter});
      env.selectDay(day?.date || null);
      const [lines,...pins] = field("map-fallback").children[1].children;
      assert.equal(pins.length, day ? 3 : 5);
      const points = pins.map(pin => [parseFloat(pin.style.left),parseFloat(pin.style.top)]);
      points.forEach(([x,y], index) => {
        assert.ok(x >= diameter / 2 && x <= width - diameter / 2);
        assert.ok(y >= diameter / 2 && y <= height - diameter / 2);
        for (const [u,v] of points.slice(0, index)) {
          assert.ok(Math.abs(x-u) >= diameter || Math.abs(y-v) >= diameter);
        }
      });
      const guides = lines.children.at(-1).children;
      if (day) {
        const realStop = lines.children[0].points.split(" ").at(-1);
        assert.ok(guides.some(guide => guide.points.startsWith(realStop + " ")));
      }
    }
  }
  assert.deepEqual(state.data, paris);
});

test("walk lines use a matching adjacent leg only; missing stops keep their dashed link", async () => {
  const {env,state} = await app();
  const day = {date:"2031-06-01",items:[{lat:2,lon:1},{lat:3,lon:4},{name:"unknown"},{lat:5,lon:6}]};
  const path = [[1,2],[3,3],[4,3]];
  state.walking = {[day.date]:{legs:[{to_index:1,geometry:{coordinates:path}},
    {to_index:2,geometry:{coordinates:path}}]}};
  const [first,second] = env.routeSegments(day);
  assert.equal(first.walk,true);
  assert.equal(first.coordinates,path);
  assert.equal(second.walk,false);
  assert.equal(env.routeSegments({...day,date:"2031-06-02"})[0].walk,false);
});

test("Pages uses clickable schematic until tiles are ready and retains its unlocated-day card", async () => {
  const {env, field, state} = await app();
  const fallback = field("map-fallback");
  assert.equal(fallback.hidden, false);
  assert.equal(fallback.children[0].textContent, "路线示意 · 北 ↑");
  fallback.children[1].children[1].click();
  assert.equal(state.selectedDate, state.data.days[0].date);
  state.data.days[0].items = [{name:"未定位"}];
  env.renderMapEmpty(state.data);
  assert.equal(field("map-empty").hidden, false);
  assert.equal(fallback.hidden, true);
  state.selectedDate = null;
  env.renderMapEmpty(state.data);
  assert.equal(fallback.hidden, false);
  state.mapReady = true;
  env.renderMapEmpty(state.data);
  assert.equal(fallback.hidden, true);
  assert.equal(field("map-empty").hidden, true);
});

test("importing after a Paris preview clears the sample change, exposes handoff and never shows a model button", async () => {
  const {state, field, importTrip, exported} = await app();
  field("try-demo").click();
  await field("generate-button").click();
  assert.equal(field("proposal-panel").hidden, false);
  assert.equal(state.proposal.after.items.find(item => item.id === "orsay").start, "13:00");
  assert.equal(state.proposal.after.items.some(item => item.id === "rodin"), false);
  assert.equal(state.data.days[1].items.some(item => item.id === "rodin"), true);
  await importTrip(() => JSON.stringify(trip("B")));
  assert.equal(state.proposal, null);
  assert.equal(field("proposal-panel").hidden, true);
  assert.equal(field("change-request").value, "");
  assert.equal(field("generate-button").hidden, true);
  assert.equal(field("handoff-button").hidden, false);
  assert.equal((await exported()).trip.id, "B");
});
