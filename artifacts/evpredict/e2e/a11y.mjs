// Accessibility audit: axe-core against WCAG 2.1 A/AA on every page, light and dark theme,
// desktop and phone. Also checks horizontal scrolling on the phone and console errors.
//   BASE_URL=http://localhost:5000 node e2e/a11y.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const pw = (await import(process.env.PLAYWRIGHT_MODULE ?? "playwright")).default;
const axe = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const B = process.env.BASE_URL ?? "http://127.0.0.1:5000";
const OUT = process.env.SHOTS_DIR ?? "e2e/shots"; mkdirSync(OUT, { recursive: true });
const b = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, geolocation: { latitude: 50.4501, longitude: 30.5234 }, permissions: ["geolocation"] });
const p = await ctx.newPage();

// an account with a car, trips and an active trip, so every page has content
await p.goto(B + "/register");
await p.fill("[data-testid=input-auth-name]", "Аудит"); await p.fill("[data-testid=input-auth-email]", `a11y${Date.now()}@example.com`);
await p.fill("[data-testid=input-auth-password]", "pass-12345"); await p.fill("[data-testid=input-auth-confirm-password]", "pass-12345");
await p.click("[data-testid=button-auth-submit]"); await p.waitForURL(/dashboard/);
await p.goto(B + "/vehicle"); await p.waitForSelector("[data-testid=select-vehicle-model] option[value=nissan-leaf-40]", { state: "attached" });
await p.selectOption("[data-testid=select-vehicle-model]", "nissan-leaf-40"); await p.click("[data-testid=button-save-vehicle]"); await p.waitForSelector("[data-testid=text-vehicle-label]");
await p.goto(B + "/trips"); await p.setInputFiles("[data-testid=input-import-csv]", new URL("./fixtures/normal-driver-leaf.csv", import.meta.url).pathname); await p.waitForSelector("text=Імпортовано 40 поїздок");   // pnpm sim:trips -- --vehicle nissan-leaf-40 --profile normal --count 40 --seed 11
await p.goto(B + "/routes"); await p.selectOption("[data-testid=select-from]", "kyiv"); await p.selectOption("[data-testid=select-to]", "lviv"); await p.waitForSelector("[data-testid=text-route-summary]"); await p.waitForTimeout(800);
await p.click("[data-testid=button-start-trip]"); await p.waitForSelector("[data-testid=card-drive-next]");
const state = await ctx.storageState();
await ctx.close();

const PAGES = ["/dashboard", "/vehicle", "/consumption", "/behavior", "/prediction", "/trips", "/routes", "/drive", "/charging", "/models", "/profile", "/settings"];
const PUBLIC = ["/login", "/register"];
const report = [];
for (const theme of ["light", "dark"]) for (const [device, opts] of [["desktop", { viewport: { width: 1280, height: 900 } }], ["phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]]) {
  for (const [pages, storage] of [[PAGES, state], [PUBLIC, undefined]]) {
    const c = await b.newContext({ ...opts, storageState: storage, geolocation: { latitude: 50.40, longitude: 29.70 }, permissions: ["geolocation"] });
    await c.addInitScript((th) => localStorage.setItem("evpredict.theme", th), theme);
    const pg = await c.newPage();
    const errors = [];
    pg.on("pageerror", (e) => errors.push(e.message));
    pg.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource|tile|ERR_TUNNEL/i.test(m.text())) errors.push(m.text()); });
    for (const path of pages) {
      errors.length = 0;
      await pg.goto(B + path); await pg.waitForLoadState("networkidle").catch(() => {}); await pg.waitForTimeout(900);
      await pg.addScriptTag({ content: axe });
      const r = await pg.evaluate(async () => {
        // map tiles come from a third party and are decorative
        const res = await window.axe.run({ exclude: [[".leaflet-tile-pane"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
        return res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: v.nodes[0]?.target.join(" "), html: v.nodes[0]?.html.slice(0, 160) }));
      });
      const scrollW = await pg.evaluate(() => document.documentElement.scrollWidth);
      report.push({ theme, device, path, violations: r, overflow: device === "phone" && scrollW > 392 ? scrollW : 0, errors: [...errors] });
      if (device === "phone" && theme === "light") await pg.screenshot({ path: `${OUT}/a11y-phone${path.replace(/\//g, "-")}.png`, fullPage: true });
    }
    await c.close();
  }
}
await b.close();
writeFileSync(`${OUT}/a11y.json`, JSON.stringify(report, null, 2));
const bad = report.filter((r) => r.violations.length || r.overflow || r.errors.length);
for (const r of bad) console.log(`${r.theme} ${r.device} ${r.path}:`, r.violations.map((v) => `${v.id}(${v.nodes}) ${v.target}`).join("; "), r.overflow ? `overflow ${r.overflow}` : "", r.errors.join(" | ").slice(0, 300));
console.log(`${report.length} page checks, ${bad.length} with problems`);
process.exit(bad.length ? 1 : 0);
