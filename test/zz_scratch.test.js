import { test } from "bun:test";
import { draw, H, openAt, scripted, settleList, setup, simList } from "./render-harness.js";
setup();
const turn = (i) => { const ts = new Date(Date.UTC(2026, 10, 1, 9) + i * 1000).toISOString(); return [{ k: "p", o: "human", t: `Prompt ${i}: check order ${i}.`, ts }, { k: "t", t: `Reply ${i}: the order is fine.` }, { k: "d", ts }]; };
test("probe", async () => {
  for (const how of (process.env.HOW??"rail,outline,number").split(",")) for (const [from, to] of [["0:100", "0:150"], ["0:100","0:110"], ["0:20","0:250"], ["0:200","0:100"]]) for (const late of [0, 16, 48, 130]) {
    const ev = []; for (let i = 0; i < 300; i++) ev.push(...turn(i));
    const { v, cx } = await scripted(ev);
    v.debug = false; v.probeDue = () => []; v.width = 560; v.rootH = 700; v.listH = 600;
    const sim = simList(v);
    openAt(v, cx, sim, 562);
    v.command(`search:#${Number(from.slice(2))+1}`, cx); v.command("escape", cx); settleList(v, cx, sim);
    cx.timers = [];
    v.probeDue = () => []; if (how === "rail") v.railJump(to, cx);
    else if (how === "outline") { v.outline = true; draw(v, cx); v.leaveOutline(to); }
    else { v.command(`search:#${Number(to.slice(2))+1}`, cx); v.command("escape", cx); }
    cx.timers = cx.timers.filter(x=>false);
    const out = [];
    const pos = () => { const f = sim.last(); const i = f.keys.indexOf(to); if (process.env.DBG) console.log(i, f.off, f.sizes.slice(i-2,i+3), f.keys.slice(i-2,i+3), v.listH, f.sizes.length); return Math.round(f.sizes.slice(0, i).reduce((a, b) => a + b, 0) - f.off); };
    draw(v, cx); out.push(["click", pos()]);
    let now = 0; const seen = new Map(); const ran = [];
    const stamp = () => { for (const x of cx.timers) if (!seen.has(x)) seen.set(x, now + x.ms); };
    const advance = (ms) => { stamp(); const end = now + ms; for (;;) { const q = cx.timers.filter(x => seen.get(x) <= end).sort((a,b)=>seen.get(a)-seen.get(b)); if (!q.length) break; const x = q[0]; cx.timers.splice(cx.timers.indexOf(x), 1); now = seen.get(x); ran.push(x.ms); x.fn(cx); stamp(); } now = end; };
    const draws = [];
    if (late) { advance(late); }
    for (let k = 0; k < 16; k++) { draw(v, cx); out.push(pos()); advance(late === 0 ? 8 : 16); }
    const ms = ran;
    console.log(how, from, to, late, JSON.stringify(ms), JSON.stringify(out), v.scrollTo ? "pending":"", v.landed?.key===to?JSON.stringify(v.landed):"");
    H.listWindow = null;
  }
}, 100000);
