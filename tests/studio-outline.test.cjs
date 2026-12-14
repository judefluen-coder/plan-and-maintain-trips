"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {fromHistory} = require("../web/studio.js");
const answer = content => ({role:"assistant",content});
const old = [
  "先按五天整理，日期可以之后补：", "",
  "1. **抵达日｜河边散步。** 放好行李，再看体力。",
  "2. **第二天｜艺术馆。** 午后休息。",
  "3. **第三天｜看塔。** 不安排登塔。",
  "4. **第四天｜老城。** 留出自由活动时间。",
  "5. **离开日｜早餐退房。**", "",
  "第二天和第三天可根据天气对调。"
].join("\n");

test("old studio: recover the five-day plan behind repeated date clarifications", () => {
  const turns = [answer(old), {role:"user",content:"生成画布"},answer("哪天抵达？"),answer("请告诉我抵达日。")];
  const preview = fromHistory(turns);
  assert.deepEqual(preview.days.map(d=>d.title), ["河边散步","艺术馆","看塔","老城","早餐退房"]);
  assert.deepEqual(preview.days[0].items, ["放好行李，再看体力。"]);
  assert.deepEqual(preview.days[4].items, []);
});

test("plain Chinese/English day labels and activity bullet lines", () => {
  assert.deepEqual(fromHistory([answer("第 1 天：港口\n- 渡轮\n第2天：花园\n下午散步")]),
    {days:[{title:"港口",items:["渡轮"]},{title:"花园",items:["下午散步"]}]});
  assert.deepEqual(fromHistory([answer("### Day 1: Bridge\n### DAY 2 – Market")]).days.map(d=>d.title),["Bridge","Market"]);
});

test("use the most recent usable revision, not a merged or cached copy", () => {
  const explicit = {days:[{title:"西岸",items:["午餐"]}]};
  const transcript = [answer(old), {...answer("更新完成。"),outline:explicit},answer("还有其他偏好吗？")];
  const rendered = fromHistory(transcript);
  assert.deepEqual(rendered,explicit);
  rendered.days[0].items.push("new");
  assert.equal(explicit.days[0].items.length,1);
  assert.deepEqual(fromHistory([...transcript, answer("Day 1: Beach\nDay 2: Bay")]).days.map(d=>d.title), ["Beach","Bay"]);
});

test("reject generic lists, date questions, gaps, duplicates and fragments missing the first days", () => {
  for (const text of ["1. 预算\n2. 交通", "1. 5/1：河边\n2. 5/2：公园", "第几天去呢？", "Day 1: 去哪？\nDay 2: 去哪？",
      "Day 3: Art\nDay 4: Bay", "Day 1: Art\nDay 3: Market", "1. 抵达日：河边\n3. 离开日：机场",
      "Day 1: Art\nDay 2: Bay\nDay 1: Lake", "## Day 1\n## Day 2", "Day 1: Desk"]) {
    assert.equal(fromHistory([answer(text)]),null,text);
  }
  assert.equal(fromHistory([{role:"user",content:old},null,answer(null)]),null);
  assert.equal(fromHistory([{...answer("好。"),outline:{days:[{title:"Day",items:[null]}]}}]),null);
});
