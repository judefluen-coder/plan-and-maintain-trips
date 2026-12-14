"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {canvasResult, scopedRequest, itemChanges} = require("../web/studio.js");

test("generation and discussion share the selected day; the independent brief is trip-wide", () => {
  assert.deepEqual(scopedRequest("改午餐", "v", "2027-04-12", null, true),
    {version:"v",message:"改午餐",date:"2027-04-12"});
  assert.match(scopedRequest("改午餐", "v", null, 2, true).message,/第 2 天/);
  assert.deepEqual(scopedRequest("表单", "v", "2027-04-12", 2, false),
    {version:"v",message:"表单",date:null});
});

test("restored outline never qualifies a clarification as a new plan", () => {
  const plan = {role:"assistant",outline:{days:[{title:"古城",items:["午餐"]}]}};
  const previous = {history:[plan]};
  assert.equal(canvasResult(previous,{history:[plan,{role:"assistant",content:"几个人？"}]}),"clarify");
  assert.equal(canvasResult(previous,{history:[plan,plan]}),"outline");
  assert.equal(canvasResult({pending:{id:1}},{pending:{id:1}}),"clarify");
  assert.equal(canvasResult({pending:{id:1}},{pending:{id:2}}),"draft");
});

test("the review displays edits to notes without presenting two different visits", () => {
  const stop = {id:"lunch",name:"午餐",start:"12:00",note:"店内"};
  const [row] = itemChanges([stop],[{...stop,note:"露台"}]);
  assert.equal(row.type,"调整");
  assert.deepEqual(row.fields,[{label:"备注",before:"店内",after:"露台"}]);
});

test("duplicate visits, order and removals are distinguishable", () => {
  const a = {id:"one",name:"咖啡"}, b = {id:"two",name:"咖啡"};
  assert.deepEqual(itemChanges([a,b],[b,a]).map(r=>r.fields[0].label),["顺序","顺序"]);
  assert.equal(itemChanges(["咖啡","咖啡"],["咖啡"])[0].type,"移除");
  assert.equal(itemChanges([a,b],[b]).length,1);
});
