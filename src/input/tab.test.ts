import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { typeTab, type TabTarget } from "./tab.ts";

class Field implements TabTarget {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  inputs = 0;
  constructor(value: string, start: number, end = start) {
    this.value = value;
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  setRangeText(replacement: string, start: number, end: number): void {
    this.value = this.value.slice(0, start) + replacement + this.value.slice(end);
    this.selectionStart = this.selectionEnd = start + replacement.length;
  }
  dispatchEvent(event: Event): boolean {
    if (event.type === "input") this.inputs++;
    return true;
  }
}

function key(k: string, mods: Partial<Record<"shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing", boolean>> = {}) {
  const e = {
    key: k,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    prevented: false,
    preventDefault() {
      e.prevented = true;
    },
    ...mods,
  };
  return e;
}

describe("Tab in a text node's editor", () => {
  it("writes a tab where the caret is, over any selection, and says the text changed", () => {
    const field = new Field("ab cd", 2, 3);
    const e = key("Tab");
    assert.equal(typeTab(e, field), true);
    assert.equal(field.value, "ab\tcd");
    assert.equal(field.selectionStart, 3, "the caret lands after the tab");
    assert.equal(field.inputs, 1);
    assert.equal(e.prevented, true, "focus stays in the box");
  });

  it("leaves Shift+Tab, chords and a composition to the browser", () => {
    for (const mods of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }]) {
      const field = new Field("ab", 1);
      const e = key("Tab", mods);
      assert.equal(typeTab(e, field), false);
      assert.equal(field.value, "ab");
      assert.equal(e.prevented, false);
    }
    assert.equal(typeTab(key("a"), new Field("", 0)), false);
  });
});
