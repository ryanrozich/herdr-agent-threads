// agent-threads: the link rules on a reply's text, as methods of the pane. The loop at the end of
// main.js copies each method of ReplyLinkMethods onto the pane's class, so `this` is the pane, as
// in a method written there. Nothing here keeps state: the pane's own fields are linkMemo (a
// session let go empties it, hold.js) and stepLinked, by step.
import { now } from "./shared.js";
import { linkify, MD_MAX } from "./ui.js";

// The parts whose links are kept, the ones used last. More than the open turns of a pane hold
// (a reply of 200,000 characters has about 60): with fewer, each build let go the part the next
// one asked for first, and some never had their links.
const PARTS = 1500;
// And at most this many characters of them, before the links and after.
const PART_CHARS = 8e6;

export class ReplyLinkMethods {
  // Link rules on a reply's prose segments, kept per turn until the reply, the rules or the
  // repo change. The caps (20,000 characters, 25 links) are for all of them together. A segment
  // that is drawn in parts has its links found in each part (linkPart), not here for nothing: null.
  linkedSegs(key, segs) {
    if (!this.links.length) return null;
    const sig = `${this.linksVer}|${this.repoSig()}|${segs.map((x) => `${x.kind}${x.text.length}`).join(",")}`;
    const memo = (this.linkMemo ??= new Map());
    const m = memo.get(key);
    // The texts too: a running answer can be another text of the same length.
    if (m?.sig === sig && m.segs.every((x, i) => x.text === segs[i].text)) return m.out;
    const ctx = this.linkCtx();
    let chars = 20000;
    let matches = 25;
    const out = segs.map((seg) => {
      if (seg.kind === "md" && seg.text.length > MD_MAX) return null;
      if (seg.kind !== "md" || chars <= 0 || matches <= 0) { chars -= seg.text.length; return seg.kind === "md" ? { md: seg.text, links: 0 } : null; }
      const r = linkify(seg.text, this.links, ctx, { maxChars: chars, maxMatches: matches });
      chars -= seg.text.length;
      matches -= r.links;
      return r;
    });
    if (memo.size > 200) {
      const parts = memo.get("parts"); // linkPart's
      memo.clear();
      if (parts) memo.set("parts", parts);
    }
    memo.set(key, { sig, segs, out });
    return out;
  }
  // An interim text with the link rules applied, kept for the step until the rules or the
  // repo change. Every rebuild of the rows asks for each step of every open turn, and the
  // rules run a set of patterns over the text: for hundreds of steps that ran past Herdr's
  // time for a draw ("This view could not be re-rendered", interrupted). New texts share the
  // reshaping time (SHAPE_MS): past it a text shows as written, and the next frame links it.
  // Link rules lengthen the text; past 4,000 characters it stays as written, since Herdr
  // draws nothing for Markdown over 4,096.
  stepLinks(st) {
    const ver = this.linksFor();
    this.stepLinked ??= new WeakMap();
    const known = this.stepLinked.get(st);
    if (known?.ver === ver) return known.lk;
    if ((this.shapeSpent ?? 0) > this.shapeMax()) {
      this.shapeLeft = (this.shapeLeft ?? 0) + 1;
      this.otherLeft = (this.otherLeft ?? 0) + 1;
      return { md: st.t, links: 0 };
    }
    const t0 = now();
    const linked = this.linkOne(st.t);
    const lk = linked.md.length <= 4000 ? { md: linked.md, links: linked.links } : { md: st.t, links: 0 };
    this.stepLinked.set(st, { ver, lk });
    this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
    return lk;
  }
  // What link rules fill {repo} and {owner} from: the terminal's origin, with its host.
  linkCtx() { return { repo: this.remote.repo, owner: this.remote.owner, host: this.remote.host ?? null }; }
  repoSig() { return this.remote.repo ? `${this.remote.host ?? ""}/${this.remote.repo}` : ""; }
  // What a text's links hold for: other rules, another repo or owner, and they are found anew.
  linksFor() { return `${this.linksVer}|${this.links.length}|${this.repoSig()}|${this.remote.owner ?? ""}`; }
  linkOne(md) { return this.links.length ? linkify(md, this.links, this.linkCtx()) : { md, links: 0 }; }
  // One part of a long reply with its links, kept: every build of the open turn's rows asks for
  // all its parts, and the build after one that Herdr stopped goes on from the parts that one had
  // done. Past the draw's reshaping time (SHAPE_MS in main.js) a part shows as written, and the
  // next frame links it.
  linkPart(md) {
    if (!this.links.length) return { md, links: 0 };
    const memo = (this.linkMemo ??= new Map());
    const ver = this.linksFor();
    let parts = memo.get("parts");
    if (parts?.ver !== ver) memo.set("parts", (parts = { ver, map: new Map(), chars: 0 }));
    const { map } = parts;
    let made = map.get(md);
    if (made) map.delete(md); // set again below, as the one used last
    else {
      if ((this.shapeSpent ?? 0) > this.shapeMax()) {
        this.shapeLeft = (this.shapeLeft ?? 0) + 1;
        this.otherLeft = (this.otherLeft ?? 0) + 1;
        return { md, links: 0 };
      }
      const t0 = now();
      made = this.linkOne(md);
      this.shapeSpent = (this.shapeSpent ?? 0) + (now() - t0);
      parts.chars += md.length + made.md.length;
      while (map.size && (map.size >= PARTS || parts.chars > PART_CHARS)) {
        const [old, was] = map.entries().next().value;
        map.delete(old);
        parts.chars -= old.length + was.md.length;
      }
    }
    map.set(md, made);
    return made;
  }
}
