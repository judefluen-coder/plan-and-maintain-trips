"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");
const source = readFileSync(join(__dirname,"../web/studio-planning.js"),"utf8");
const first = "2030-05-01", second = "2030-05-02";

function element() {
  return {
    dataset:{},classList:{toggle(){}},listeners:{},
    addEventListener(name,fn) { this.listeners[name] = fn; },
    setAttribute(){},append(){},replaceChildren(){},querySelector(){},querySelectorAll(){ return []; }
  };
}

function setup() {
  const elements = {}, el = id=>elements[id] ??= element();
  const days = [first,second].map(date=>({date,items:[]}));
  const routes = Object.fromEntries(days.map(({date})=>[date,{legs:[]}]));
  const trip = {days}, pending = {trip:{days,title:"正在编辑"}};
  const ctx = {snapshot:{version:"v1",trip,pending,routes,capabilities:{planning_tools:true}},calls:[],reviews:0};
  const window = {TripCut:{open(config){ctx.editor=config;}},StudioEvidence:{render(){}}};
  vm.runInNewContext(source,{window,document:{getElementById:el},Option:function(){}});
  const selectDate = date=>{ctx.date=date; planning.sync(ctx.snapshot,date);};
  const planning = window.StudioPlanning({
    node:element, selectDate, controls(){}, setPane(){}, notice(){}, replyText:element,
    render(snapshot){ ctx.snapshot=snapshot; selectDate(ctx.date); },
    openReview(){ ctx.reviews++; },
    action(work,{propagate=false}={}) {
      planning.block(true);
      ctx.work = work().catch(err=>{if (propagate) throw err;}).finally(()=>planning.block(false));
      return ctx.work;
    },
    async api(path,body) {
      ctx.calls.push([path,{...body}]);
      if (ctx.failure) throw ctx.failure;
      if (path==="adopt") return {...ctx.snapshot,version:"v2"};
      if (ctx.wait) await ctx.wait;
      return {id:"new",date:body.date,version:body.version,style:body.style,trip:{days},
        before:{},after:{},routes,summary:"多留一段休息",warnings:[]};
    }
  });
  ctx.button = el("cut-open");
  ctx.open = ()=>ctx.button.listeners.click();
  ctx.planning = planning;
  ctx.select = selectDate;
  selectDate(second);
  return ctx;
}

test("cut opens on the selected draft day only when supported and unlocked",()=>{
  const ctx = setup();
  assert.equal(ctx.button.hidden,false);
  ctx.planning.block(true);
  ctx.open();
  assert.equal(ctx.button.disabled,true);
  assert.equal(ctx.editor,undefined);
  ctx.planning.block(false);
  ctx.open();
  assert.equal(ctx.editor.mode,"studio");
  assert.equal(ctx.editor.index,1);
  assert.equal(ctx.editor.data,ctx.snapshot.pending.trip);
  ctx.editor.exit(null);
  assert.equal(ctx.date,null);
  ctx.planning.sync({...ctx.snapshot,capabilities:{}},second);
  assert.equal(ctx.button.hidden,true);
  ctx.planning.sync({...ctx.snapshot,version:"v2",pending:null,trip:null},null);
  assert.equal(ctx.button.hidden,true);
});

test("cut generation is scoped, errors preserve the preview and adoption stages a review",async()=>{
  const ctx = setup();
  ctx.open();
  const option = await ctx.editor.generate(first,"保留午餐");
  assert.deepEqual(ctx.calls,[["compare",{version:"v1",date:first,style:"relaxed",message:"保留午餐"}]]);
  assert.equal(ctx.planning.preview(),option);
  assert.equal(ctx.date,first);
  ctx.failure = new Error("没有找到不同的路线");
  await assert.rejects(ctx.editor.generate(second,"少走些"),ctx.failure);
  assert.equal(ctx.planning.preview(),option);
  assert.equal(ctx.date,first);
  ctx.failure = null;
  ctx.editor.exit(first);
  ctx.open();
  assert.equal(ctx.editor.option,option);
  ctx.editor.adopt(option,first);
  await ctx.work;
  assert.deepEqual(ctx.calls.at(-1),["adopt",{version:"v1",date:first,option_id:option.id}]);
  assert.equal(ctx.calls.length,3);
  assert.equal(ctx.planning.preview(),undefined);
  assert.equal(ctx.reviews,1);
});

test("a late option cannot jump back from overview, and stale editors cannot submit",async()=>{
  const ctx = setup();
  ctx.open();
  let finish;
  ctx.wait = new Promise(resolve=>{finish=resolve;});
  const response = ctx.editor.generate(second,"不赶时间");
  await assert.rejects(ctx.editor.generate(first,"不重复生成"));
  ctx.editor.exit(null);
  finish();
  const result = await response;
  assert.equal(ctx.date,null);
  assert.equal(ctx.planning.preview(),undefined);
  ctx.open();
  ctx.planning.sync({...ctx.snapshot,version:"v2"},first);
  await assert.rejects(ctx.editor.generate(first,"过期"));
  ctx.editor.adopt(result,second);
  assert.equal(ctx.calls.length,1);
  assert.equal(ctx.reviews,0);
});
