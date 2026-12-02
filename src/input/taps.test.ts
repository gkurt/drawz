import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { TapCounter } from "./taps.ts";

describe("TapCounter", () => {
  it("counts presses in the same place as one run", () => {
    const taps = new TapCounter();
    assert.equal(taps.press(100, 100), 1);
    assert.equal(taps.press(102, 103), 2);
    assert.equal(taps.press(101, 101), 3);
  });

  it("starts over for a press somewhere else", () => {
    const taps = new TapCounter();
    assert.equal(taps.press(100, 100), 1);
    assert.equal(taps.press(400, 100), 1);
  });

  it("starts over after a pause", async () => {
    const taps = new TapCounter();
    assert.equal(taps.press(100, 100), 1);
    await new Promise((settle) => setTimeout(settle, 500));
    assert.equal(taps.press(100, 100), 1);
  });

  it("forgets the run when told to", () => {
    const taps = new TapCounter();
    taps.press(100, 100);
    taps.reset();
    assert.equal(taps.press(100, 100), 1);
  });
});
