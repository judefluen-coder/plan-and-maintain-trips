"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");
const paris = require("../assets/paris.demo.json");

function element(tag) {
  return {
    tag, dataset:{}, children:[],
    set innerHTML(_) { throw new Error("Render only text"); },
    setAttribute(name,value) { this[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; }
  };
}
const env = {window:{},URL,document:{createElement:element}};
vm.runInNewContext(readFileSync(join(__dirname,"../web/studio-evidence.js"),"utf8"),env);
const {render} = env.window.StudioEvidence;
const content = el => [el.textContent, ...el.children.map(content)].filter(Boolean).join(" ");
function panel(trip,date="",draft=false) {
  const root = element("details");
  render(root,trip,date,draft);
  return {root, rows:root.children[2]?.children || [], text:content(root)};
}
const date = "2030-05-02", official = "https://example.com/tickets", checked = "2026-01-02T13:00:00+01:00";

test("Paris merges checklist by ID or date and name; no live claims or invented check times", () => {
  const before = structuredClone(paris);
  assert.equal(panel(paris).rows.length,8);
  const {rows,text} = panel(paris,"2026-09-26");
  assert.equal(rows.length,1);
  assert.match(text,/历史待复核.*核对真实票面.*上次核对 2026-09-23/);
  assert.doesNotMatch(text,/00:00|已预约/);
  assert.equal(panel(paris,"2026-09-29").rows.length,1);
  assert.deepEqual(paris,before);
});

test("canonical evidence controls stock statuses, missing or overdue checks never claim availability", () => {
  const valid = {id:"a",item:"画廊",source_url:official,checked_at:checked};
  const checklist = [{booking_id:"a",url:official,action:"带证件"}];
  for (const status of ["bookable","same_day","not_released","date_not_in_system","sold_out"]) {
    const view = patch => panel({bookings:[{...valid,status,...patch}],planning_checklist:checklist});
    assert.equal(view({}).rows[0].dataset.state,"source");
    for (const missing of [{source_url:null},{checked_at:null},{checked_at:"2025-02-30"},
                           {checked_at:"2099-05-01"},{next_check_at:"2026-01-03"}]) {
      assert.equal(view(missing).rows[0].dataset.state,"check");
      assert.doesNotMatch(view(missing).text,/可预约|当天放票|未开售|日期尚未显示|已售罄/);
    }
  }
  const {text} = panel({bookings:[{...valid,status:"date_not_in_system",next_check_at:"2099-05-01"}]});
  assert.match(text,/日期尚未显示.*上次核对 2026-01-02 13:00:00\+01:00.*下次复核 2099-05-01/);
});

test("a pass covers each day inclusively; timed entry is not repeated and unlinked days stay separate", () => {
  const trip = {
    bookings:[{id:"p",status:"booked",item:"通票",intended_date:date,intended_time:"10:00",valid_until:"2030-05-04"},
      {id:"a",status:"booked",item:"午餐"},{id:"m",status:"unknown",item:"音乐会"}],
    anchors:[{id:"table",date,booking_id:"a"}],
    days:[{date,items:[{anchor_id:"table"},{booking_id:"m"}]}],
    planning_checklist:[{booking_id:"a",action:"出示预约邮件"},"行前检查"]
  };
  assert.equal(panel(trip).rows.length,4);
  const first = panel(trip,date);
  assert.match(first.text,/1 项待处理 · 共 3 项.*10:00.*出示预约邮件/);
  assert.equal(first.rows[0].dataset.state,"check");
  for (const visit of ["2030-05-03","2030-05-04"]) {
    assert.match(panel(trip,visit).text,/0 项待处理 · 共 1 项.*通票 已预约/);
    assert.doesNotMatch(panel(trip,visit).text,/10:00/);
  }
  assert.match(panel(trip,"2030-05-04",true).text,/1 项待处理.*草案标记已预约/);
  assert.match(panel(trip,"2030-05-05").text,/不代表所有地点都无需预约/);
});

test("no secrets, markup, unsafe links or stale evidence from the previous trip", () => {
  const tasks = [official,"javascript:alert(1)","https://user:secret@example.com","https://bad host/"].map(
    url => ({name:"<b>预约</b>",action:"<img onerror=bad>",url}));
  const {root,rows} = panel({planning_checklist:tasks});
  const links = rows.flatMap(row => row.children[2].children.filter(el => el.tag==="a"));
  assert.equal(links.length,1);
  assert.equal(links[0].href,official);
  assert.equal(links[0].rel,"noopener noreferrer");
  assert.doesNotMatch(content(root),/secret/);
  for (const trip of [null,{undated:true,planning_checklist:tasks}]) {
    render(root,trip,"");
    assert.equal(root.hidden,true);
    assert.equal(root.children.length,0);
  }
});
