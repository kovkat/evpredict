// End-to-end user scenarios (Playwright). Build the client, start fake Open-Meteo and OSRM and the server, then:
//   BASE_URL=http://localhost:5000 node e2e/smoke.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const pw = (await import(process.env.PLAYWRIGHT_MODULE ?? "playwright")).default;
const b = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const ctx = await b.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1.5, acceptDownloads: true });
const p = await ctx.newPage(); const errs = [];
p.on("pageerror", (e) => errs.push(e.message)); p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
const SHOTS = process.env.SHOTS_DIR ?? "e2e/shots"; mkdirSync(SHOTS, { recursive: true });
const B = process.env.BASE_URL ?? "http://127.0.0.1:5000"; const res = [];
const t = async (name, fn) => { try { await fn(); res.push(["PASS", name]); } catch (e) { res.push(["FAIL", name, e.message.split("\n")[0]]); await p.screenshot({ path: `${SHOTS}/fail-${res.length}.png`, fullPage: true }).catch(() => {}); } };
const num = (s) => parseFloat(String(s).replace(",", ".").replace("−", "-"));
const email = `e2e-${Date.now()}@example.com`, password = "e2e-password";

await t("E1 login page without a session", async () => {
  await p.goto(B + "/prediction"); await p.waitForURL(/\/login$/); await p.waitForSelector("text=Увійдіть в EVPredict");
  await p.screenshot({ path: `${SHOTS}/login.png` });
});
await t("E2 registration: password mismatch, then success", async () => {
  await p.click("[data-testid=link-auth-switch]"); await p.waitForURL(/\/register$/);
  await p.fill("[data-testid=input-auth-name]", "Тестовий водій"); await p.fill("[data-testid=input-auth-email]", email);
  await p.fill("[data-testid=input-auth-password]", password); await p.fill("[data-testid=input-auth-confirm-password]", "other-password");
  await p.click("[data-testid=button-auth-submit]"); await p.waitForSelector("[data-testid=text-auth-error] >> text=не збігаються");
  await p.fill("[data-testid=input-auth-confirm-password]", password); await p.click("[data-testid=button-auth-submit]");
  await p.waitForURL(/\/dashboard$/); await p.waitForSelector("text=Вітаємо, Тестовий водій");
});
await t("E3 forecast without a vehicle asks to choose one", async () => {
  await p.click("[data-testid=link-nav-prediction]"); await p.waitForSelector("text=Автомобіль не обрано");
});
await t("E4 vehicle and SoH, invalid SoH blocks saving", async () => {
  await p.click("[data-testid=link-nav-vehicle]"); await p.waitForSelector("[data-testid=select-vehicle-model] option[value=fiat-500e-2013]", { state: "attached" });
  await p.selectOption("[data-testid=select-vehicle-model]", "fiat-500e-2013"); await p.fill("[data-testid=input-vehicle-soh]", "20");
  if (!(await p.isDisabled("[data-testid=button-save-vehicle]"))) throw new Error("not disabled");
  await p.fill("[data-testid=input-vehicle-soh]", "88"); await p.screenshot({ path: `${SHOTS}/vehicle.png` });
  await p.click("[data-testid=button-save-vehicle]"); await p.waitForSelector("[data-testid=text-vehicle-label]");
  if (!(await p.textContent("[data-testid=text-header-vehicle]")).includes("Fiat 500e")) throw new Error("header");
});
await t("E5 physics forecast with explanation and what-if", async () => {
  await p.click("[data-testid=link-nav-prediction]"); await p.waitForSelector("[data-testid=chart-contributions]");
  await p.waitForSelector("[data-testid=table-what-if] tbody tr");
  await p.waitForTimeout(400); await p.screenshot({ path: `${SHOTS}/forecast-physics.png`, fullPage: true });
});
await t("E6 speed change updates the forecast", async () => {
  const before = await p.textContent("[data-testid=text-forecast-energy]");
  await p.fill("[data-testid=input-speed-highway]", "130"); await p.waitForTimeout(900);
  const after = await p.textContent("[data-testid=text-forecast-energy]");
  if (before === after) throw new Error(`${before} = ${after}`);
  await p.fill("[data-testid=input-speed-highway]", "110"); await p.waitForTimeout(700);
});
await t("E7 trip beyond range shows a warning", async () => {
  await p.fill("[data-testid=input-km-highway]", "160"); await p.waitForTimeout(900);
  const s = await p.textContent("[data-testid=text-forecast-status]"); if (!s.includes("не вистачить")) throw new Error(s);
  await p.screenshot({ path: `${SHOTS}/forecast-insufficient.png` });
  await p.fill("[data-testid=input-km-highway]", "70"); await p.waitForTimeout(700);
});
await t("E8 invalid trip (0 km) shows a message", async () => {
  for (const r of ["city", "highway"]) await p.fill(`[data-testid=input-km-${r}]`, "0");
  await p.waitForSelector("[data-testid=text-forecast-error]");
  await p.fill("[data-testid=input-km-city]", "8"); await p.fill("[data-testid=input-km-highway]", "70"); await p.waitForTimeout(700);
});
await t("E8a forecast temperature for city and departure time", async () => {
  await p.click("[data-testid=button-weather-open]"); await p.waitForSelector("[data-testid=select-weather-city] option[value=lviv]", { state: "attached" });
  await p.selectOption("[data-testid=select-weather-city]", "lviv"); await p.click("[data-testid=button-weather-load]");
  await p.waitForSelector("[data-testid=text-weather-note] >> text=Львів");
  const v = await p.inputValue("[data-testid=input-temp]"); if (v === "-5") throw new Error("temp not replaced");
});
await t("E8b forecast recommendations: speed table and savings with time cost", async () => {
  await p.waitForSelector("[data-testid=card-trip-recommendations]");
  if ((await p.locator("[data-testid=table-reco-speed] tbody tr").count()) < 2) throw new Error("speed table");
  const items = await p.locator("[data-testid=list-recommendations] li").allTextContents();
  if (!items.length || !items.every((x) => x.includes("батареї"))) throw new Error(items.join(" / "));
  await p.locator("[data-testid=card-trip-recommendations]").screenshot({ path: `${SHOTS}/forecast-recommendations.png` });
});
await t("E9 manual trip, invalid SoC rejected", async () => {
  await p.click("[data-testid=link-nav-trips]"); await p.click("[data-testid=button-add-trip]"); await p.waitForSelector("[data-testid=table-trips] tbody tr");
  await p.fill("[data-testid=input-trip-socEnd]", "95"); await p.click("[data-testid=button-add-trip]");
  const m = await p.textContent("[data-testid=text-trips-message]"); if (!m.includes("має бути меншим")) throw new Error(m);
});
await t("E10 40 trips of a dynamic driver from the car simulator file, k learned", async () => {
  // fixtures/dynamic-driver.csv: pnpm sim:trips -- --vehicle fiat-500e-2013 --soh 88 --profile dynamic --count 40 --seed 7
  await p.setInputFiles("[data-testid=input-import-csv]", new URL("./fixtures/dynamic-driver.csv", import.meta.url).pathname);
  await p.waitForSelector("text=Імпортовано 40 поїздок");
  await p.waitForTimeout(1200);
  const k = num(await p.textContent("[data-testid=text-summary-k]"));
  if (!(k > 1.05)) throw new Error("k=" + k);
  await p.screenshot({ path: `${SHOTS}/trips.png`, fullPage: true });
});
await t("E11 history persists after reload", async () => {
  await p.waitForTimeout(800); await p.reload(); await p.waitForSelector("[data-testid=table-trips] tbody tr");
  const n = await p.locator("[data-testid=table-trips] tbody tr").count(); if (n !== 41) throw new Error("rows " + n);
});
await t("E12 personal forecast uses k", async () => {
  await p.click("[data-testid=link-nav-prediction]"); await p.waitForSelector("text=Персоналізовано");
  await p.waitForTimeout(900); await p.screenshot({ path: `${SHOTS}/forecast-personal.png`, fullPage: true });
  const s = await p.textContent("[data-testid=chart-contributions]"); if (!s.includes("Ваш стиль водіння")) throw new Error("no personal row");
});
await t("E13 CSV export and import keep the same k", async () => {
  await p.click("[data-testid=link-nav-trips]"); await p.waitForSelector("[data-testid=text-trips-k]");
  await p.waitForFunction(() => document.querySelector("[data-testid=text-trips-k]")?.textContent?.startsWith("k ="), null, { timeout: 5000 }).catch(() => {});
  const before = (await p.textContent("[data-testid=text-trips-k]")).trim();
  if (!before.startsWith("k =")) throw new Error("no history: " + before);
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("[data-testid=button-export-csv]")]);
  const file = `${SHOTS}/trips.csv`; await dl.saveAs(file);
  const lines = readFileSync(file, "utf8").trim().split("\n");
  if (!lines[0].startsWith("date,km_city")) throw new Error("header " + lines[0]);
  await p.click("[data-testid=button-clear-trips]"); await p.waitForSelector("text=Поїздок ще немає");
  await p.setInputFiles("[data-testid=input-import-csv]", file);
  await p.waitForSelector(`[data-testid=text-trips-message] >> text=Імпортовано ${lines.length - 1}`);
  await p.waitForFunction(() => document.querySelector("[data-testid=text-trips-k]")?.textContent?.startsWith("k ="));
  const after = (await p.textContent("[data-testid=text-trips-k]")).trim();
  if (after !== before) throw new Error(`${before} ≠ ${after}`);
});
await t("E14 battery: model range and actual consumption", async () => {
  await p.click("[data-testid=link-nav-consumption]"); await p.waitForSelector("[data-testid=table-range] tbody tr");
  await p.waitForSelector("[data-testid=chart-consumption] svg"); await p.waitForTimeout(500);
  const v = await p.textContent("[data-testid=text-metric-cycles]"); if (!(num(v) > 0)) throw new Error(v);
  await p.screenshot({ path: `${SHOTS}/battery.png`, fullPage: true });
});
await t("E15 driver profile: k, road factors, sigma", async () => {
  await p.click("[data-testid=link-nav-consumption]"); await p.click("[data-testid=tab-driver]"); await p.waitForSelector("[data-testid=list-road-factors]");
  const k = num(await p.textContent("[data-testid=text-metric-k]")); if (!(k > 1.05)) throw new Error("k " + k);
  const s = num(await p.textContent("[data-testid=text-metric-sigma]")); if (!(s >= 1)) throw new Error("sigma " + s);
  await p.waitForTimeout(400); await p.screenshot({ path: `${SHOTS}/behavior.png`, fullPage: true });
});
await t("E16 models: learning curve, comparison with the simple planner, parameter registry", async () => {
  await p.click("[data-testid=link-nav-profile]"); await p.click("[data-testid=link-models]"); await p.waitForSelector("[data-testid=chart-learning] svg");
  if ((await p.locator("[data-testid=table-benchmark] tbody tr").count()) < 3) throw new Error("benchmark");
  const all = await p.locator("[data-testid=table-params] tbody tr").count();
  await p.selectOption("[data-testid=select-param-group]", "status");
  const rel = await p.locator("[data-testid=table-params] tbody tr").count(); if (!(rel > 0 && rel < all)) throw new Error(`${rel}/${all}`);
  await p.screenshot({ path: `${SHOTS}/models.png`, fullPage: true });
});
await t("E17 overview shows vehicle, trips, error", async () => {
  await p.click("[data-testid=link-nav-dashboard]"); await p.waitForTimeout(1000);
  const v = await p.textContent("[data-testid=text-metric-mape]"); if (!v.includes("%")) throw new Error(v);
  await p.screenshot({ path: `${SHOTS}/dashboard.png` });
});
await t("E18 nearby stations with live status", async () => {
  await p.click("[data-testid=link-nav-charging]"); await p.waitForSelector("[data-testid=list-stations] > div");
  await p.check("[data-testid=checkbox-dc-only]"); await p.waitForTimeout(700); await p.waitForSelector("[data-testid=list-stations] > div [data-testid=text-station-status]");
  await p.screenshot({ path: `${SHOTS}/charging.png`, fullPage: true });
});
await t("E19 route: car without DC gets an explanation", async () => {
  await p.click("[data-testid=link-nav-routes]");
  // nothing is chosen until the driver chooses
  if (await p.inputValue("[data-testid=select-to]") !== "") throw new Error("destination prefilled");
  await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv");
  await p.waitForSelector("[data-testid=text-route-no-dc]");
});
await t("E19a own charging point: car without DC reaches Zhytomyr", async () => {
  await p.click("[data-testid=link-nav-charging]"); await p.waitForSelector("[data-testid=own-stations]");
  for (const [title, coords] of [["Дача", "50.38 29.90"], ["Батьки", "50,32, 29,28"]]) {
    await p.fill("[data-testid=input-own-title]", title); await p.fill("[data-testid=input-own-coords]", coords);
    await p.click("[data-testid=button-own-add]"); await p.waitForSelector(`[data-testid=list-own-stations] >> text=${title}`);
  }
  // ~164 km by road with a 21 kWh battery: needs charging
  await p.click("[data-testid=link-nav-routes]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "zhytomyr");
  await p.fill("[data-testid=input-route-soc]", "100");
  await p.waitForSelector("[data-testid=card-evpredict] [data-testid=text-own-stop]");
  if (!/Дача|Батьки/.test(await p.textContent("[data-testid=card-evpredict]"))) throw new Error("own stop title");
  await p.screenshot({ path: `${SHOTS}/route-own-station.png`, fullPage: true });
  await p.selectOption("[data-testid=select-to]", "lviv"); await p.fill("[data-testid=input-route-soc]", "90");
  await p.click("[data-testid=link-nav-charging]");
  for (let i = 0; i < 2; i++) { await p.click("[data-testid=list-own-stations] button >> nth=0"); await p.waitForTimeout(400); }
  await p.waitForSelector("[data-testid=list-own-stations]", { state: "detached" });
});
await t("E20 Kyiv to Lviv: EVPredict vs baseline, plan saved", async () => {
  await p.click("[data-testid=link-nav-vehicle]"); await p.click("[data-testid=button-edit-vehicle]");
  await p.selectOption("[data-testid=select-vehicle-model]", "nissan-leaf-40"); await p.fill("[data-testid=input-vehicle-soh]", "88");
  await p.click("[data-testid=button-save-vehicle]"); await p.waitForSelector("text=Nissan Leaf 40 kWh");
  await p.click("[data-testid=link-nav-routes]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForSelector("[data-testid=card-evpredict] ol li");
  const c = await p.textContent("[data-testid=text-route-conditions]");
  if (!c.includes("У розрахунку") || !c.includes("Рельєф: Київ")) throw new Error("conditions: " + c);
  if (!(await p.textContent("[data-testid=cold-start-note]")).includes("σ = 1,32")) throw new Error("cold-start note");
  if (!(await p.textContent("[data-testid=text-roads]")).includes("по дорозі")) throw new Error("roads: " + await p.textContent("[data-testid=text-roads]"));
  if ((await p.locator("[data-testid=map-route] .leaflet-overlay-pane path").count()) < 4) throw new Error("map lines");
  await p.screenshot({ path: `${SHOTS}/route-weather.png`, fullPage: true });
  await p.uncheck("[data-testid=checkbox-route-weather]"); await p.waitForSelector("[data-testid=input-route-temp]");
  await p.fill("[data-testid=input-route-temp]", "-5"); await p.waitForTimeout(1500);
  await p.waitForFunction(() => document.querySelector("[data-testid=text-route-conditions]")?.textContent?.includes("задана вручну"), null, { timeout: 15000 });
  await p.waitForSelector("[data-testid=text-route-summary]");
  if (!(await p.isVisible("[data-testid=text-baseline-warning]"))) throw new Error("no baseline warning");
  await p.click("[data-testid=button-save-route]"); await p.waitForSelector("[data-testid=list-saved-routes] li");
  await p.screenshot({ path: `${SHOTS}/route-kyiv-lviv.png`, fullPage: true });
});
await t("E20a station scenario: busy stations and stations that do not work", async () => {
  await p.selectOption("[data-testid=select-queue-load]", "very-high"); await p.locator("[data-testid=input-route-outage]").fill("50");
  await p.waitForSelector("[data-testid=text-route-queue]");
  if (!(await p.textContent("[data-testid=text-route-queue]")).includes("50 % станцій не працює")) throw new Error("queue conditions");
  const states = await p.locator("[data-testid=card-evpredict] [data-testid=text-stop-state]").allTextContents();
  if (states.some((x) => x.includes("не працює"))) throw new Error("a stop at a station that does not work");
  await p.screenshot({ path: `${SHOTS}/route-queue.png`, fullPage: true });
  await p.selectOption("[data-testid=select-queue-load]", "none"); await p.locator("[data-testid=input-route-outage]").fill("0");
  await p.waitForSelector("[data-testid=text-route-queue]", { state: "detached" });
});
await t("E20b route recommendations: a change is applied and the plan is rebuilt", async () => {
  await p.fill("[data-testid=input-route-soc]", "40"); await p.waitForSelector("[data-testid=card-route-recommendations]");
  await p.waitForSelector("[data-testid=list-route-recommendations] li, [data-testid=text-route-reco-empty]");
  await p.locator("[data-testid=card-route-recommendations]").screenshot({ path: `${SHOTS}/route-recommendations.png` });
  const apply = p.locator("[data-testid^=button-apply-]").first();
  if (await apply.count()) {
    const id = (await apply.getAttribute("data-testid")).replace("button-apply-", "");
    await apply.click(); await p.waitForTimeout(1200);
    if (id === "start-soc" && (await p.inputValue("[data-testid=input-route-soc]")) === "40") throw new Error("start charge not applied");
    if (id === "route-speed") await p.waitForSelector("[data-testid=text-route-speed]");
  }
  await p.fill("[data-testid=input-route-soc]", "90"); await p.waitForTimeout(900);
});
await t("E20c fewer-stops mode: not more stops than the fastest plan", async () => {
  const stopsNow = async () => Number((await p.textContent("[data-testid=text-route-summary]")).match(/(\d+) зарядн/)?.[1] ?? 0);
  // the plan after the applied recommendation may still be loading
  await p.waitForLoadState("networkidle"); await p.waitForSelector("[data-testid=text-route-summary]"); const fast = await stopsNow();
  await p.click("[data-testid=button-fewer-stops]"); await p.waitForTimeout(500); await p.waitForLoadState("networkidle"); await p.waitForSelector("[data-testid=text-route-summary]");
  const few = await stopsNow();
  if (few > fast) throw new Error(`fewer stops: ${few} > ${fast}`);
  if ((await p.getAttribute("[data-testid=button-fewer-stops]", "aria-checked")) !== "true") throw new Error("mode not selected");
  await p.click("[data-testid=button-fastest]"); await p.waitForTimeout(900);
});
await t("E20d destination picked on the map", async () => {
  await p.selectOption("[data-testid=select-to]", "point");
  await p.waitForSelector("[data-testid=map-pick-to]"); await p.waitForTimeout(500);
  const pick = p.locator("[data-testid=map-pick-to]"); await pick.scrollIntoViewIfNeeded();
  const box = await pick.boundingBox(); await pick.click({ position: { x: box.width * 0.5, y: box.height * 0.6 } });
  await p.waitForFunction(() => /\d+\.\d{4}, \d+\.\d{4}/.test(document.body.textContent ?? ""));
  await p.waitForSelector("[data-testid=text-route-summary]", { timeout: 60000 });
  await p.screenshot({ path: `${SHOTS}/map-point.png` });
  await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForTimeout(900);
});
await t("E20e waypoint: the plan goes through it", async () => {
  await p.click("[data-testid=button-add-via]");
  await p.selectOption("[data-testid=select-via-0]", "vinnytsia");
  await p.waitForFunction(() => /Через: Вінниця/.test(document.body.textContent ?? ""), null, { timeout: 60000 });
  await p.screenshot({ path: `${SHOTS}/via.png`, fullPage: false });
  await p.click("[data-testid=button-remove-via-0]"); await p.waitForTimeout(900);
});
await t("E20f destination found by address", async () => {
  await p.selectOption("[data-testid=select-to]", "point");
  await p.fill("[data-testid=map-pick-to-address]", "площа Ринок 1 Львів");
  await p.click("[data-testid=map-pick-to-search]");
  await p.waitForFunction(() => /площа Ринок, 1, Львів/.test(document.body.textContent ?? ""), null, { timeout: 30000 });
  await p.waitForSelector("[data-testid=text-route-summary]", { timeout: 60000 });
  await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForTimeout(900);
});
await t("E30 trip replay: the car moves, a station fails, the plan is rebuilt", async () => {
  await p.goto(B + "/routes"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv");
  await p.waitForSelector("[data-testid=button-demo-trip]", { timeout: 60000 }); await p.click("[data-testid=button-demo-trip]");
  await p.waitForSelector("[data-testid=card-drive-demo]"); await p.click("[data-testid=button-demo-play]");
  await p.waitForFunction(() => /км/.test(document.querySelector("[data-testid=text-drive-km]")?.textContent ?? "") && document.querySelectorAll("[data-testid=list-demo-events] li").length >= 1);
  await p.waitForTimeout(1500); await p.click("[data-testid=button-demo-fail]");
  await p.waitForFunction(() => /новий план/.test(document.querySelector("[data-testid=list-demo-events]")?.textContent ?? ""), null, { timeout: 60000 });
  // drive to the end: the driven legs go to the trip history
  await p.click("role=radio[name=швидко]");
  if (await p.isVisible("[data-testid=button-demo-play]") && /Далі|Їхати/.test(await p.textContent("[data-testid=button-demo-play]"))) await p.click("[data-testid=button-demo-play]");
  await p.waitForFunction(() => /записано|закінчився/.test(document.querySelector("[data-testid=list-demo-events]")?.textContent ?? ""), null, { timeout: 120000 });
  await p.screenshot({ path: `${SHOTS}/replay-end.png`, fullPage: true });
  await p.click("[data-testid=button-drive-finish]");
  await p.goto(B + "/routes"); await p.waitForSelector("[data-testid=select-to]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv"); 
});
await t("E30b trip replay through a waypoint: a failed station rebuilds the plan", async () => {
  await p.click("[data-testid=button-add-via]"); await p.selectOption("[data-testid=select-via-0]", "zhytomyr");
  await p.waitForFunction(() => /Через: Житомир/.test(document.body.textContent ?? ""), null, { timeout: 60000 });
  await p.waitForSelector("[data-testid=button-demo-trip]", { timeout: 60000 }); await p.click("[data-testid=button-demo-trip]");
  await p.waitForSelector("[data-testid=card-drive-demo]"); await p.click("[data-testid=button-demo-play]");
  await p.waitForFunction(() => document.querySelectorAll("[data-testid=list-demo-events] li").length >= 1);
  await p.waitForTimeout(1500); await p.click("[data-testid=button-demo-fail]");
  await p.waitForFunction(() => /новий план/.test(document.querySelector("[data-testid=list-demo-events]")?.textContent ?? ""), null, { timeout: 60000 });
  await p.click("[data-testid=button-drive-finish]");
  await p.goto(B + "/routes"); await p.waitForSelector("[data-testid=select-to]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv");
});
await t("E30c going back to a page shows what was there, without rebuilding the plan", async () => {
  await p.waitForSelector("[data-testid=text-route-summary]", { timeout: 60000 });
  const before = await p.textContent("[data-testid=text-route-summary]");
  let plans = 0; const count = (r) => { if (r.url().includes("/api/route/plan")) plans++; };
  p.on("request", count);
  await p.click("[data-testid=link-nav-prediction]"); await p.waitForSelector("[data-testid=chart-contributions]");
  await p.click("[data-testid=link-nav-routes]"); await p.waitForSelector("[data-testid=text-route-summary]", { timeout: 5000 });
  await p.waitForTimeout(1500); p.off("request", count);
  if ((await p.textContent("[data-testid=text-route-summary]")) !== before) throw new Error("summary changed");
  if (plans) throw new Error(`plan rebuilt ${plans} times`);
});
await t("E21 same cities show a message", async () => {
  await p.selectOption("[data-testid=select-to]", "kyiv"); await p.waitForSelector("[data-testid=text-route-error]");
  await p.selectOption("[data-testid=select-to]", "odesa"); await p.waitForSelector("[data-testid=text-route-summary]");
});
await t("E22 mobile width: no horizontal scroll", async () => {
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, storageState: await ctx.storageState() }); const mp = await m.newPage();
  for (const path of ["/prediction", "/consumption"]) {
    await mp.goto(B + path); await mp.waitForSelector(path === "/prediction" ? "[data-testid=chart-contributions]" : "[data-testid=table-range]"); await mp.waitForTimeout(500);
    const w = await mp.evaluate(() => document.documentElement.scrollWidth); await mp.screenshot({ path: `${SHOTS}/mobile${path.replace("/", "-")}.png`, fullPage: true });
    if (w > 392) throw new Error(`${path} scrollWidth ${w}`);
  }
  await m.close();
});
await t("E29 data modes: learning mode is labelled, live mode without a feed never shows simulated status", async () => {
  await p.click("[data-testid=link-nav-charging]"); await p.waitForSelector("[data-testid=tag-mode-simulation]");
  await p.click("[data-testid=chip-data-mode]"); await p.waitForSelector("#data-sources");
  await p.check("[data-testid=radio-mode-live]");
  if (!(await p.textContent("[data-testid=chip-data-mode]")).includes("Реальні")) throw new Error("chip");
  await p.click("[data-testid=link-nav-charging]"); await p.waitForSelector("[data-testid=tag-mode-live]");
  await p.waitForSelector("[data-testid=list-stations]");
  const statuses = await p.locator("[data-testid=text-station-status]").allTextContents();
  if (!statuses.length || !statuses.every((x) => x.includes("немає актуальних даних"))) throw new Error(statuses.slice(0, 3).join(" / "));
  if (await p.locator("text=симуляція").count()) throw new Error("simulated status shown in live mode");
  await p.click("[data-testid=link-nav-routes]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForSelector("[data-testid=tag-route-live]");
  await p.screenshot({ path: `${SHOTS}/route-live.png`, fullPage: true });
  await p.click("[data-testid=chip-data-mode]"); await p.check("[data-testid=radio-mode-simulation]");
  await p.click("[data-testid=link-nav-routes]"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForSelector("[data-testid=tag-route-simulation]");
});

// phone: installable app, bottom navigation, offline, en route
const phone = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  storageState: await ctx.storageState(), geolocation: { latitude: 50.4501, longitude: 30.5234 }, permissions: ["geolocation"] });
const mp = await phone.newPage();
await t("E25 installable: manifest, icons and service worker", async () => {
  const man = await (await mp.request.get(B + "/manifest.webmanifest")).json();
  if (man.display !== "standalone" || !man.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")) throw new Error("manifest");
  for (const i of man.icons) if ((await mp.request.get(B + i.src)).status() !== 200) throw new Error(i.src);
  await mp.goto(B + "/dashboard");
  const scope = await mp.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  if (!scope.endsWith("/")) throw new Error(scope);
  await mp.reload(); await mp.waitForFunction(() => !!navigator.serviceWorker.controller);
});
await t("E26 phone: bottom navigation, side menu behind \"More\", no horizontal scroll", async () => {
  await mp.waitForSelector("[data-testid=nav-bottom]");
  await mp.click("[data-testid=link-bottom-routes]"); await mp.waitForURL(/\/routes$/); await mp.selectOption("[data-testid=select-from]", "kyiv"); await mp.selectOption("[data-testid=select-to]", "lviv"); await mp.waitForSelector("[data-testid=text-route-summary]");
  await mp.screenshot({ path: `${SHOTS}/phone-routes.png` });
  for (const path of ["/dashboard", "/routes", "/drive", "/charging", "/trips"]) {
    await mp.goto(B + path); await mp.waitForTimeout(700);
    const w = await mp.evaluate(() => document.documentElement.scrollWidth);
    if (w > 392) throw new Error(`${path} scrollWidth ${w}`);
  }
  await mp.click("[data-testid=button-open-navigation]"); await mp.click("[data-testid=link-nav-consumption]"); await mp.waitForURL(/\/consumption$/);
});
await t("E27 en route: plan followed by GPS, charge below plan, new plan from here", async () => {
  await mp.goto(B + "/drive"); await mp.waitForSelector("[data-testid=link-drive-routes]");
  await mp.goto(B + "/routes"); await mp.selectOption("[data-testid=select-from]", "kyiv"); await mp.selectOption("[data-testid=select-to]", "lviv");
  await mp.waitForSelector("[data-testid=text-route-summary]"); await mp.waitForTimeout(600);
  await mp.click("[data-testid=button-start-trip]"); await mp.waitForURL(/\/drive$/);
  await mp.waitForSelector("[data-testid=card-drive-next]");
  await mp.screenshot({ path: `${SHOTS}/phone-drive.png` });
  // about 60 km west along the road to Zhytomyr, charge well below the plan
  await phone.setGeolocation({ latitude: 50.40, longitude: 29.70 }); await mp.waitForTimeout(800);
  const done = Number((await mp.textContent("[data-testid=text-drive-km]")).replace(/\D/g, ""));
  await mp.fill("[data-testid=input-drive-soc]", "44"); await mp.waitForSelector("[data-testid=text-drive-action]");
  await mp.screenshot({ path: `${SHOTS}/phone-drive-replan.png` });
  // a new plan from here, or a clear message when even the risky search finds none
  await mp.click("[data-testid=button-drive-replan]"); await mp.waitForSelector("[data-testid=text-drive-replanned], [data-testid=text-drive-error]");
  if (!done) throw new Error("no distance to the next stop");
});
await t("E31 en route: advice when the charge on arrival falls below the reserve, station found not working", async () => {
  // charge low enough that the next stop is reached below the reserve: speed or cabin advice, or a clear call to replan
  await mp.fill("[data-testid=input-drive-soc]", "30"); await mp.waitForSelector("[data-testid=card-drive-advice]");
  const adv = await mp.textContent("[data-testid=text-drive-advice]");
  if (!/км\/год|салон|Перебудуйте/.test(adv)) throw new Error(adv);
  await mp.screenshot({ path: `${SHOTS}/phone-drive-advice.png` });
  // the driver reports the next station as not working: a new plan from here without it
  const before = await mp.textContent("[data-testid=card-drive-next]");
  await mp.waitForSelector("[data-testid=button-drive-station-down]");
  await mp.click("[data-testid=button-drive-station-down]");
  await mp.waitForSelector("[data-testid=text-drive-replanned], [data-testid=text-drive-error]");
  const avoid = await mp.evaluate(() => JSON.parse(localStorage.getItem("evpredict.drive") ?? "{}").avoid ?? []);
  if ((await mp.$("[data-testid=text-drive-replanned]")) && !avoid.length) throw new Error("station not remembered");
  if ((await mp.$("[data-testid=text-drive-replanned]")) && (await mp.textContent("[data-testid=card-drive-next]")) === before) throw new Error("same next stop");
});
await t("E28 offline: saved data, forecast on the device, trip plan kept", async () => {
  await mp.goto(B + "/prediction"); await mp.waitForSelector("[data-testid=chart-contributions]");
  await phone.setOffline(true);
  await mp.reload(); await mp.waitForSelector("[data-testid=text-offline]");
  await mp.fill("[data-testid=input-km-highway]", "77"); await mp.waitForSelector("[data-testid=text-forecast-local]");
  await mp.screenshot({ path: `${SHOTS}/phone-offline.png` });
  await mp.click("[data-testid=link-bottom-drive]"); await mp.waitForSelector("[data-testid=card-drive-next]");
  if (!(await mp.isDisabled("[data-testid=button-drive-replan]"))) throw new Error("replan should wait for network");
  await phone.setOffline(false);
  await mp.click("[data-testid=button-drive-finish]"); await mp.waitForSelector("[data-testid=link-drive-routes]");
});
await phone.close();
await t("E23 logout and login keep data", async () => {
  await p.click("[data-testid=link-nav-profile]"); await p.click("[data-testid=button-logout]"); await p.waitForURL(/\/login$/);
  await p.fill("[data-testid=input-auth-email]", email); await p.fill("[data-testid=input-auth-password]", "wrong-password");
  await p.click("[data-testid=button-auth-submit]"); await p.waitForSelector("[data-testid=text-auth-error]");
  await p.fill("[data-testid=input-auth-password]", password); await p.click("[data-testid=button-auth-submit]"); await p.waitForURL(/\/dashboard$/);
  if (!(await p.textContent("[data-testid=text-header-vehicle]")).includes("Nissan Leaf")) throw new Error("vehicle lost");
});
await t("E24 account deletion", async () => {
  await p.click("[data-testid=link-nav-profile]"); await p.click("[data-testid=button-delete-account]"); await p.click("[data-testid=button-confirm-delete]");
  await p.waitForURL(/\/login$/);
  await p.fill("[data-testid=input-auth-email]", email); await p.fill("[data-testid=input-auth-password]", password);
  await p.click("[data-testid=button-auth-submit]"); await p.waitForSelector("[data-testid=text-auth-error]");
});
console.log(res.map((r) => r.join(" | ")).join("\n")); writeFileSync(`${SHOTS}/results.txt`, res.map((r) => r.join(" | ")).join("\n"));
// expected 401 responses are not app errors
console.log("other errors:", errs.filter((e) => !e.includes("401")));
await b.close();
if (res.some((r) => r[0] === "FAIL")) process.exit(1);
