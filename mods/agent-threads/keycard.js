// agent-threads: the settings card's Keybindings section, as methods of the pane. It shows the chord each
// of the mod's keys from anywhere in Herdr has (Open Chat, Open Inspector), and sets, changes or
// clears one in the person's own keys.json. The loop at the end of main.js copies each method of
// KeyCardMethods onto the pane's class, so `this` is the pane, as in a method written there.
// keysfile.js works out the file's new text. A press starts every write, never a draw.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { appHome, readTextFile, updates } from "herdr";
import { atLeast, capitalOut, chordLabel } from "./ui.js";
import { KEYS_UNREAD, parseChord, planKey, readKeys } from "./keysfile.js";
import { keysPath, saveKeysText } from "./settings.js";
import { CardParts } from "./card.js";
import { ICON, maybe } from "./shared.js";

// The field's name in fieldFocused.
const FIELD = "modkey";
const HOW = "Type it, such as cmd-alt-i, then Enter.";
// Open Inspector's action has arguments, which an older Herdr cannot read: one such line would
// make the whole of keys.json unreadable there.
const ARGS_FROM = "0.1.13";
const TOO_OLD = `Herdr ${ARGS_FROM} or newer is needed to set this key.`;
const takesArgs = () => { try { return atLeast(updates().app.version, ARGS_FROM); } catch { return false; } };
const SMALL = { h: 24, px: 8, gap: 5, icon: 12 };

export class KeyCardMethods {
  // Whether the section has the mod's two keys: only when Herdr's keys() says what is bound (readModKeys).
  modKeysKnown() { return this.modKeys?.[0]?.known === true; }

  // Read as the card opens: whether keys.json can be changed here at all. Only the newest read
  // counts: a slow one from an earlier opening says nothing about the file now.
  readKeysFile(cx) {
    this.keysUnread = false;
    const mine = {};
    this.keysRead = mine;
    if (!cx || !this.modKeysKnown()) return;
    cx.spawn(async (cx) => {
      const text = await readTextFile(keysPath(appHome())).catch(() => null);
      if (this.forgotten || this.keysRead !== mine) return;
      this.keysUnread = !readKeys(text);
      if (this.keysUnread) this.closeKeyEdit();
      cx.notify();
    });
  }

  // Opens the field under a key's row, with the chord it has now.
  openKeyEdit(id) {
    const k = this.modKeys?.find((x) => x.id === id);
    if (!k || this.keysUnread) return;
    if (!this.keyInput) {
      this.keyInput = InputState.new({ placeholder: "cmd-alt-i", value: "" });
      this.keyInput.on("change", (_e, cx) => { this.keyTyped(); cx.notify(); });
      this.keyInput.on("focus", (_e, cx) => { this.fieldFocused = FIELD; cx.notify(); });
      this.keyInput.on("blur", (_e, cx) => { if (this.fieldFocused === FIELD) this.fieldFocused = null; cx.notify(); });
      this.keyInput.on("submit", (_e, cx) => { this.setModKey(cx); cx.notify(); });
    }
    this.keyEdit = { id, fault: null, ask: null, busy: false };
    this.keySetting = true;
    try { this.keyInput.set_value(capitalOut(k.chords[0])); } finally { this.keySetting = false; }
    this.ringMove("th-key-field");
    this.fieldFocused = FIELD;
    this.keyInput.focus();
  }
  // Closes it (Esc, Cancel, or after a save). A save already on its way still lands.
  closeKeyEdit() {
    const e = this.keyEdit;
    if (!e) return;
    this.keyEdit = null;
    if (this.fieldFocused === FIELD) { this.fieldFocused = null; this.h.focus(); }
    this.ringMove(`th-key-${e.id}`);
  }
  // A letter typed: what was said, or asked, about the chord before it no longer holds.
  keyTyped() { if (!this.keySetting && this.keyEdit) Object.assign(this.keyEdit, { fault: null, ask: null }); }

  // The keys as a Mac has them, or as Linux and Windows do.
  macKeys() { return !["linux", "windows"].includes(this.platform()); }

  // Save, Enter or, once asked, Replace (sure). What was asked goes along as its token, so an
  // answer never covers anything the file has gained since.
  setModKey(cx, sure = false) {
    const e = this.keyEdit;
    if (!e || e.busy) return;
    const p = parseChord(this.keyInput.value(), this.macKeys());
    if (e.id === "inspector" && !takesArgs()) p.fault = TOO_OLD;
    if (p.fault) { Object.assign(e, { fault: p.fault, ask: null }); return; }
    this.changeModKey(e.id, p.chord, cx, sure && e.ask?.chord === p.chord ? e.ask.token : null);
  }
  // Writes one change to keys.json. The file is read just before, and Herdr refuses the write when
  // it changed since, so an edit made meanwhile is never lost: the change is then worked out again
  // on the new text, once. A change pressed while another is under way waits for it and is then
  // made too, so no press is lost.
  changeModKey(id, chord, cx, agreed = null) {
    const before = this.keyWrite;
    let done;
    this.keyWrite = new Promise((r) => { done = r; });
    // The field it came from. A press on Clear has closed any field, and has none.
    const from = this.keyEdit;
    if (from) from.busy = true;
    this.keyFault = null;
    cx.spawn(async (cx) => {
      await before;
      // What went wrong with the change before it on this key no longer matters.
      if (this.keyFault?.id === id) this.keyFault = null;
      let plan = null;
      let error = null;
      for (let tries = 0; tries < 2; tries++) {
        const text = await readTextFile(keysPath(appHome())).catch(() => null);
        // An error of ours is said like one of the write, and the field goes on working.
        try { plan = planKey(text, id, chord, { agreed, mac: this.macKeys() }); } catch (e) { error = e; break; }
        error = null;
        if (plan.text == null || plan.text === text) break;
        try { await saveKeysText(appHome(), plan.text, text); break; } catch (e) { error = e; }
      }
      done();
      if (this.forgotten) return;
      const fault = error ? `keys.json could not be changed: ${error?.message ?? error}` : plan.fault ?? null;
      // That field, unless it was closed meanwhile. One opened since, on this key too, is not it.
      const e = this.keyEdit === from ? from : null;
      if (e) e.busy = false;
      if (fault) { if (e) Object.assign(e, { fault, ask: null }); else this.keyFault = { id, fault }; }
      else if (plan.text == null) { if (e) Object.assign(e, { fault: null, ask: { chord, does: plan.ask, why: plan.why, token: plan.token } }); }
      else {
        this.readModKeys();
        if (e) this.closeKeyEdit();
      }
      cx.notify();
    });
  }

  // The section's rows: each key's name, its chords or "not set", Change (or Set) and Clear; under
  // it the open field, what is wrong with what was typed, or how to do without the key.
  modKeyRows(t) {
    const { note } = this.cardKit(t);
    const mac = this.macKeys();
    const rows = this.modKeys.map((k) => () => this.modKeyRow(t, k));
    const under = (k) => {
      const e = this.keyEdit?.id === k.id ? this.keyEdit : null;
      if (e) return this.modKeyField(t, e, mac);
      if (this.keyFault?.id === k.id) return note(this.keyFault.fault, t.blocked);
      return k.keys.length || this.keysUnread ? null : note(`Use "${k.title}" in the command palette, or set a key.`);
    };
    return new CardParts([
      ...rows.flatMap((r, i) => [r, () => under(this.modKeys[i])]),
      () => (this.keysUnread ? note(KEYS_UNREAD, t.blocked) : null),
    ]);
  }
  modKeyRow(t, k) {
    const id = `th-key-${k.id}`;
    const edit = (_e, cx) => { this.keyFault = null; if (this.keyEdit?.id === k.id) this.closeKeyEdit(); else this.openKeyEdit(k.id); cx.notify(); };
    const clear = (_e, cx) => { if (this.keyEdit) this.closeKeyEdit(); this.ringMove(id); this.changeModKey(k.id, null, cx); cx.notify(); };
    const stop = (f) => (e, cx) => { cx.stop_propagation(); f(e, cx); };
    const word = k.keys.length ? "Change" : "Set";
    return h_flex().id(`${id}-row`).min_h(28).gap(8).items_center().flex_wrap()
      .child(div().flex_1().min_w(96).text_size(13).text_color(t.foreground).child(k.title))
      // From a file it cannot read, Herdr answers with keys that are not the person's.
      .children(this.keysUnread ? [] : k.keys.length ? k.keys.map((c) => this.kbd(t, c)) : [div().flex_none().text_size(12).text_color(t.muted).child("not set")])
      // Change and its x stay side by side: in the narrowest card the x would stand alone on a line.
      .when(!this.keysUnread, (el) => el.child(h_flex().flex_none().gap(4).items_center()
        .child(this.cardStop(this.button(t, id, word, edit, null, SMALL), t, id, stop(edit), { label: `${word} the key for ${k.title}` }))
        .when(k.keys.length > 0, (el) => el.child(this.cardStop(this.iconButton(t, `${id}-clear`, "x", `Clear the key for ${k.title}`, clear), t, `${id}-clear`, stop(clear), { radius: 5, label: `Clear the key for ${k.title}` })))));
  }
  modKeyField(t, e, mac) {
    const { note } = this.cardKit(t);
    const sure = Boolean(e.ask);
    const save = (_e, cx) => { this.setModKey(cx, sure); cx.notify(); };
    const cancel = (_e, cx) => { this.closeKeyEdit(); cx.notify(); };
    const stop = (f) => (ev, cx) => { cx.stop_propagation(); f(ev, cx); };
    const has = this.modKeys.find((k) => k.id === e.id)?.keys ?? [];
    const ask = e.ask && (e.ask.does ? `${chordLabel(e.ask.chord, mac)} already ${e.ask.does}. Replace it?` : `${e.ask.why}. Set ${chordLabel(e.ask.chord, mac)} all the same?`);
    const said = e.fault ?? ask ?? (has.length > 1 ? `${HOW} It takes the place of ${has.join(" and ")}.` : HOW);
    const word = !sure ? "Save" : e.ask.does ? "Replace" : "Set it";
    return v_flex().id("th-key-edit").gap(6).pb(4)
      // The field keeps room for a whole chord: in a narrow card its buttons go under it.
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(this.cardStop(h_flex().id("th-key-field").flex_1().min_w(150).h(24).px(6).items_center().rounded(6)
          .border_1().border_color(e.fault ? t.blocked : this.fieldFocused === FIELD ? t.accent : t.border).bg(t.background)
          .child(maybe(Input.new(this.keyInput), "tab_stop", false).w_full().h_full().text_size(13).font_family(this.mono()).text_color(t.foreground)),
        t, "th-key-field", null, { field: { input: this.keyInput, name: FIELD } }))
        .child(this.cardStop(this.button(t, "th-key-save", word, save, null, SMALL), t, "th-key-save", stop(save)))
        .child(this.cardStop(this.button(t, "th-key-cancel", "Cancel", cancel, null, SMALL), t, "th-key-cancel", stop(cancel))))
      .child(h_flex().gap(6).items_center()
        .when(sure, (el) => el.child(svg(ICON("alert")).size(13).flex_none().text_color(t.blocked)))
        .child(note(said, e.fault ? t.blocked : sure ? t.foreground : t.muted).flex_1().min_w(0)));
  }
}
