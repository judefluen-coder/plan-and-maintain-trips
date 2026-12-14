const test = require("node:test");
const assert = require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {align,stops,localOption,mapPoints,lighterExample,photoRequests,loadPhotos} = require("../web/cut.js");
const paris=require("../assets/paris.demo.json");
const kyoto=require("../assets/kyoto.example.json");

test("photo lookup deduplicates public stops while preserving the original item indices",()=>{
  const [a,b,lunch,c]=stops(kyoto.days[0],false);
  const jobs=photoRequests([
    {...a,private:true},{...b,media:{url:"already checked"}},lunch,{...a,icon:"rail"},
    {...a,name:"入住酒店"},{...b,lat:NaN},a,{...a,id:"revisit"},c
  ]);
  assert.deepEqual([...jobs.values()],[6,8]);
  assert.notEqual([...photoRequests([{...a,lat:b.lat}]).keys()][0],[...jobs.keys()][0]);
});

test("photo checks are serial and skip bad hosts, missing credit, unavailable images and failures",async()=>{
  const record=require("../web/examples/kyoto/photos.json").kiyomizu;
  const jobs=new Map(["bad-image","bad-source","no-credit","missing","failed","valid"].map((k,i)=>[k,i]));
  const cache=new Map(), progress=[], checked=[];
  let pending=0;
  const concurrency=[];
  await loadPhotos(jobs,async i=>{
    concurrency.push(++pending);
    await Promise.resolve();
    pending--;
    if(i===4) throw Error("Offline");
    const photo=[{...record,url:"https://example.org/image.jpg"},{...record,source:"javascript:void(0)"},
      {...record,credit:""},{...record,url:record.url+"-missing"},null,record][i];
    return {photo};
  },new AbortController().signal,cache,(done,matched)=>progress.push([done,matched]),
  async url=>{ checked.push(url); return url===record.url; });
  assert.deepEqual(concurrency,[1,1,1,1,1,1]);
  assert.deepEqual([...cache],[["valid",record]]);
  assert.deepEqual(checked,[record.url+"-missing",record.url]);
  assert.deepEqual(progress.at(-1),[6,1]);
});

test("switching days or closing cancels remaining lookups and ignores late images",async()=>{
  const photo=require("../web/examples/kyoto/photos.json").kiyomizu;
  for(const cancelAt of ["metadata","image"]) {
    const controller=new AbortController(), cache=new Map(), calls=[];
    await loadPhotos(new Map([["first",0],["second",1]]),async i=>{
      calls.push(i);
      if(cancelAt==="metadata") controller.abort();
      return {photo};
    },controller.signal,cache,()=>calls.push("stale progress"),async()=>{
      calls.push("load image"); controller.abort();
      return true;
    });
    assert.equal(cache.size,0);
    assert.deepEqual(calls,cancelAt==="metadata"?[0]:[0,"load image"]);
  }
});

test("Kyoto points fit both the daily and overview sheets; every photo has a credit",()=>{
  const dir=path.join(__dirname,"../web/examples/kyoto");
  const photos=require("../web/examples/kyoto/photos.json");
  const maps=require("../web/examples/kyoto/maps.json");
  const credits=fs.readFileSync(path.join(dir,"credits.md"),"utf8");
  const days=kyoto.days.map(day=>stops(day,false,{photos}));
  const all=days.flat();
  assert.equal(mapPoints(all).length,16);
  assert.equal(all.filter(s=>s.media).length,12);
  for(const [i,items] of [all,...days].entries()) {
    assert.ok(fs.statSync(path.join(dir,i+".webp")).size>0);
    assert.equal(maps[i].length,4);
    for(const {x,y,stop} of mapPoints(items,maps[i]))
      assert.ok(x>0 && x<100 && y>0 && y<100,stop.name+" on sheet "+i);
  }
  for(const {file,source} of Object.values(photos)) {
    assert.ok(fs.statSync(path.join(dir,file)).size>0);
    assert.ok(credits.includes(file) && credits.includes(source));
  }
  assert.equal(stops({items:[{name:"私人行程",media:photos.kiyomizu}]},false)[0].media,undefined);
});

test("Kyoto preview skips only unlinked optional visits, never a reservation",()=>{
  const original=structuredClone(kyoto);
  for(const [i,day] of kyoto.days.entries()) {
    const option=lighterExample(day);
    if(i>=3) { assert.equal(option,null); continue; }
    assert.equal(option.day.items.length,day.items.length-1);
    assert.deepEqual(option.day.items,day.items.filter(s=>s.rigidity!=="optional" || s.anchor_id || s.booking_id || s.meal));
  }
  assert.deepEqual(kyoto,original);
});

test("Paris comparison is local, scoped to one day, and keeps timed bookings",()=>{
  const snapshot=structuredClone(paris);
  for(const day of paris.days) {
    const option=localOption(day);
    assert.equal(option.date,day.date);
    for(const item of day.items.filter(s=>s.rigidity==="hard" || s.booking_id))
      assert.deepEqual(option.day.items.find(s=>s.id===item.id),item);
  }
  const day=paris.days[3], result=localOption(day);
  assert.equal(result.day.items[0].start,"10:15");
  assert.equal(localOption(day,"去掉书店").day.items.some(s=>s.id==="bookstore"),false);
  assert.throws(()=>localOption(day,"改掉预约"),/本地演示/);
  assert.deepEqual(paris,snapshot);
});

test("a move keeps both orders and an omission leaves a gap",()=>{
  const a=stops(paris.days[3],true);
  const b=[a[2],a[1],...a.slice(3)];
  const pairs=align(a,b);
  assert.equal(pairs[0][1],null);
  assert.deepEqual(pairs.map(p=>p[0]).filter(Boolean),a);
  assert.deepEqual(pairs.map(p=>p[1]).filter(Boolean),b);
});

test("illustration and map coordinates only appear in replay",()=>{
  const source=paris.days[3];
  assert.equal(mapPoints(stops(source,true)).length,7);
  assert.equal(mapPoints(stops(source,false)).length,5);
  assert.ok(stops(source,false).every(s=>!s.image));
  assert.equal(mapPoints(stops({items:["待安排"]})).length,0);
});
