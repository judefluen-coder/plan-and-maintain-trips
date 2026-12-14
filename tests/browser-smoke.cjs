// Run from the repository with Playwright and Chromium installed: node tests/browser-smoke.cjs
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");

// Real local session/edit/save APIs, isolated trips. No model, routing or publishing traffic.
const fixture = `
import json, sys, tempfile, threading, shutil
from pathlib import Path
sys.path.insert(0, "bridge")
import studio, studio_model, studio_routes, copy, time
def turn(cli, context, history, message, date, **kwargs):
    if context:
        if context["trip"].get("id") == "kyoto-2027-may":
            assert date == "2027-05-17" and "八坂神社" in message
            revised = copy.deepcopy(context)
            revised["days"][0]["items"].pop()
            return dict(reply="略过八坂神社，上午安排不变。", trip=revised)
        kwargs["progress"]("正在比较已排时长")
        time.sleep(1)
        revised = copy.deepcopy(context)
        revised["days"][3]["items"].pop(0)
        return dict(reply="从先贤祠开始", trip=revised)
    if history:
        return dict(reply="请补充出行偏好", trip=None)
    return dict(reply="已排好", trip=None, outline={"days":[
        {"title":"左岸", "items":["奥赛"]}, {"title":"西岱岛", "items":["圣礼拜堂"]}]})
studio.run_turn = turn
studio_model.run_turn = turn
studio_routes._request = lambda points: [
    dict(distance=993,duration=720,steps=[dict(mode="walking",geometry=dict(type="LineString",coordinates=[list(a),list(b)]))])
    for a,b in zip(points,points[1:])]
studio.feishu_available = lambda: False
studio.publish_feishu = lambda *args: sys.exit("Publishing disabled")
with tempfile.TemporaryDirectory() as tmp:
    blank, paris, kyoto = [studio.Journey(Path(tmp)/name, None) for name in ("blank","paris","kyoto")]
    shutil.copyfile("assets/paris.demo.json", paris.file)
    with studio.StudioHTTP(blank) as a, studio.StudioHTTP(paris) as b, studio.StudioHTTP(kyoto) as c:
        for server in (a,b,c):
            threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps(["http://" + s.authority + "/#token=" + s.token for s in (a,b,c)]))
        sys.stdin.read()
        for server in (a,b,c):
            server.shutdown()
`;

async function check(page, [blank, paris, kyoto]) {
  page.setDefaultTimeout(10000);
  const frame = page.frameLocator("#map");
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(blank);
  const capture=async name=>{
    if (process.env.TRIP_CAPTURE_DIR) await page.screenshot({
      path:join(process.env.TRIP_CAPTURE_DIR,name.replace("studio-","studio-v1-")+".png"),animations:"disabled",fullPage:false
    });
  };
  await page.locator("#sample-plan:enabled").waitFor();
  await capture("studio-start");
  await page.click("#start");
  await page.fill("#message", "未提交草稿");
  await page.click("#close-chat");
  await page.fill("#intake-destination", "巴黎");
  await page.fill("#intake-days", "2");
  await page.fill("#intake-travelers", "2");
  await page.check("#intake-undated");
  const [request] = await Promise.all([page.waitForRequest("**/api/generate"), page.click("#intake-generate")]);
  const { message } = request.postDataJSON();
  assert.match(message, /巴黎/);
  assert.doesNotMatch(message, /未提交草稿/);
  await frame.getByRole("tab", {name:/02/}).waitFor();
  await page.click("#toggle-chat");
  assert.equal(await page.inputValue("#message"), "未提交草稿");
  await page.fill("#message", "轻松点");
  await page.click("#generate-canvas");
  await page.locator("#notice").filter({hasText:"画布尚未更新"}).waitFor();
  await page.locator("#chat-pane #history").getByText("请补充出行偏好").waitFor();

  await page.goto(paris);
  await page.locator("#planning-tools").waitFor();
  await page.click("#compare-panel summary");
  await page.click("#compare-go");
  await page.locator("#work-progress").filter({hasText:"正在比较已排时长"}).waitFor();
  await page.locator("#option-banner").waitFor();
  assert.equal(await page.isDisabled("#export"),true);
  const option = page.locator("#compare-options .comparison");
  assert.equal(await option.count(),2);
  await option.first().click();
  assert.equal(await page.isVisible("#option-banner"),false);
  await option.last().click();
  await page.getByRole("button",{name:"只采用这一天"}).click();
  await page.locator("#review-dialog .record-diff").filter({hasText:"卢森堡公园"}).waitFor();
  await page.click("#discard");
  await page.locator("#review-dialog").waitFor({state:"hidden"});
  async function select(day, title, stop) {
    await page.locator('#map[aria-busy="false"]').waitFor();
    const tab = frame.getByRole("tab", {name:new RegExp("^0" + day)});
    await tab.click();
    await frame.locator("#detail-title").filter({hasText:title}).waitFor();
    await frame.locator("#board-title").filter({hasText:title}).waitFor();
    await frame.locator("#map-title").filter({hasText:"Day " + day}).waitFor();
    await frame.getByRole("button", {name:stop, exact:true}).waitFor();
    await frame.locator(".stop-button").filter({hasText:stop}).waitFor();
    // The parent applies the embedded timetable's new height asynchronously.
    // Verify the same date in both views before interacting with a new row.
    await page.locator('#scope-label').filter({hasText:"2026-09-" + (24 + day)}).waitFor({state:"attached"});
  }
  const day4 = () => select(4, "拉丁区", "卢森堡公园");
  await day4();
  await select(5, "凡尔赛主宫", "凡尔赛宫主宫");
  await day4();
  const lunch = frame.getByRole("button", {name:/编辑第 .*Bouillon Racine/});
  await lunch.scrollIntoViewIfNeeded();
  await lunch.click();
  const note = "改为室内午餐";
  await page.fill("#edit-note", note);
  await page.click("#edit-propose");
  await page.locator("#review-dialog .field-diff ins").filter({hasText:note}).waitFor();
  await capture("studio-review");
  assert.match(await page.innerText("#review-dialog .field-diff del"), /历史计划/);
  await page.click("#apply");
  await page.locator("#revision").filter({hasText:"已保存"}).waitFor();
  await page.reload();
  await day4();
  await frame.locator(".stop-button").filter({hasText:note}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await select(5, "凡尔赛主宫", "凡尔赛宫主宫");
  await frame.getByRole("tab",{name:/^04/}).press("Enter");
  await frame.locator("#map-title").filter({hasText:"Day 4"}).waitFor();
  await page.click("#evidence-panel summary");
  await page.locator(".evidence-item").filter({hasText:"圣礼拜堂"}).first().waitFor();
  await page.click("#route-panel summary");
  await page.selectOption("#route-date","2026-09-26");
  await page.locator("#route-legs li").filter({hasText:"提前到场 20 分"}).waitFor();
  const calls = [];
  page.on("request", req=>{if (req.url().endsWith("/api/routes")) calls.push(req.postDataJSON());});
  await page.click("#route-go");
  await page.click("#route-consent [value=cancel]");
  assert.equal(calls.length,0);
  await page.click("#route-go");
  await page.click("#route-consent [value=online]");
  await page.locator("#route-legs [data-status=short]").filter({hasText:"还差 2 分钟"}).waitFor();
  await frame.locator(".walk-leg.tight").filter({hasText:"12 分钟"}).waitFor();
  await frame.locator('.schematic-plot svg > polyline[stroke-dasharray="none"]').first().waitFor({state:"attached"});
  assert.equal(calls.length,1);
  assert.equal(calls[0].confirm_online,true);
  await page.selectOption("#route-date","2026-09-28");
  await frame.locator("#map-title").filter({hasText:"Day 4"}).waitFor();
  assert.equal(await frame.locator(".walk-leg").count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);

  // A separate, fresh installation: sample -> local editing -> saved version -> recovery.
  await page.setViewportSize({width:1440,height:900});
  const external=[];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/,route=>{
    external.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  await page.goto(kyoto);
  await page.click("#sample-plan");
  await frame.locator(".atlas-base").waitFor();
  await page.click("#review-open");
  const save=async()=>{
    await page.click("#apply");
    await page.locator("#revision").filter({hasText:"已保存"}).waitFor();
  };
  await save();
  const timeline = name=>frame.locator(".stop-button").filter({hasText:name});
  await timeline("三年坂").dragTo(timeline("八坂神社"));
  await page.locator("#move-place").waitFor();
  assert.equal(await page.inputValue("#move-place"),"3");
  await page.click("#edit-propose");
  await save();
  await page.reload();
  await frame.getByRole("tab",{name:/^01/}).click();
  await timeline("三年坂").waitFor();
  assert.match(await frame.locator(".stop-button").last().innerText(),/三年坂/);
  await page.click("#versions-open");
  await page.click("#version-list button");
  await page.locator("#proposal-summary").filter({hasText:"恢复"}).waitFor();
  await save();
  await frame.getByRole("tab",{name:/^01/}).click();
  await timeline("八坂神社").waitFor();
  assert.match(await frame.locator(".stop-button").last().innerText(),/八坂神社/);
  await timeline("八坂神社").dragTo(frame.getByRole("tab",{name:/^02/}));
  await page.locator("#move-date").waitFor();
  assert.equal(await page.inputValue("#move-date"),"2027-05-18");
  await page.click("#edit-propose");
  await page.locator("#proposal-summary").filter({hasText:"2027-05-18"}).waitFor();
  await page.click("#discard");
  await page.locator("#review-dialog").waitFor({state:"hidden"});
  await frame.getByRole("tab",{name:/^01/}).click();
  await page.click("#cut-open");
  await page.locator(".cut-pin").filter({hasText:"三年坂"}).click();
  await page.click(".cut-edit");
  await page.click('[data-mode="replace"]');
  await page.fill("#replace-name","新地点");
  await page.click("#edit-propose");
  await page.locator("#changes").filter({hasText:"新地点"}).waitFor();
  await page.click("#discard");
  await page.locator("#review-dialog").waitFor({state:"hidden"});
  await page.click("#cut-open");
  await page.fill(".cut-form input","不去八坂神社，其他四天不动");
  await page.click(".cut-primary");
  await page.locator(".cut-primary").filter({hasText:"只采用这一天"}).waitFor();
  await page.locator(".cut-basemap").evaluate(img=>img.decode());
  await capture("studio-kyoto");
  await page.click(".cut-primary");
  await page.locator("#changes").filter({hasText:"八坂神社"}).waitFor();
  await save();
  await page.reload();
  await frame.getByRole("tab",{name:/^01/}).click();
  await timeline("清水寺").waitFor();
  assert.equal(await timeline("八坂神社").count(),0);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors, []);
}

async function main() {
  const server = spawn("python3", ["-B", "-u", "-c", fixture], {
    cwd:join(__dirname, ".."), stdio:["pipe", "pipe", "inherit"]
  });
  const closed = once(server, "close");
  let browser;
  try {
    const lines = createInterface({input:server.stdout});
    const {value} = await lines[Symbol.asyncIterator]().next();
    assert.ok(value, "Studio fixture failed to start");
    browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL});
    await check(await browser.newPage(), JSON.parse(value));
    console.log("Studio browser smoke passed");
  } finally {
    server.stdin.end();
    await Promise.all([browser?.close(), closed]);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
