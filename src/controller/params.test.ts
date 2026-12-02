import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Controller } from "../controller.ts";
import {
  type CounterGeometry,
  type ImageGeometry,
  type SegmentGeometry,
  type TextGeometry,
  badgeOf,
  markersOf,
} from "../model/shapes.ts";
import { textLayout } from "../render/measure.ts";
import { scaleTranslate } from "../model/matrix.ts";

function solo(selectionBar = false): Controller {
  return new Controller({ author: "a", emitOps: () => {}, onChange: () => {}, selectionBar });
}

function drag(c: Controller, tool: Parameters<Controller["setTool"]>[0], from: [number, number], to: [number, number]): string {
  c.setTool(tool);
  c.pointerDown({ x: from[0], y: from[1] });
  c.pointerMove({ x: to[0], y: to[1] });
  c.pointerUp({ x: to[0], y: to[1] });
  return c.scene.shapes().at(-1)!.id;
}

const keys = (c: Controller) => c.selectionParams().map((p) => p.decl.key);
const FINISH = ["finish", "finish-color", "finish-size"];

describe("selection parameters", () => {
  it("calls a secondary colour what each kind calls it, and Secondary across kinds", () => {
    const c = solo();
    const box = drag(c, "rect", [20, 20], [120, 90]);
    const name = () => c.selectionParams().find((p) => p.decl.key === "secondary")!.decl.alias;
    assert.equal(name(), "fill");
    c.setTool("counter");
    c.pointerDown({ x: 300, y: 300 });
    c.pointerUp({ x: 300, y: 300 });
    const badge = c.scene.shapes().at(-1)!.id;
    const secondary = () => c.selectionParams().find((p) => p.decl.key === "secondary")!;
    assert.equal(secondary().decl.alias, undefined);
    assert.equal(secondary().value, "#FFFFFF", "a dark badge's digits read white until set");
    c.setTool("select");
    c.selectAll();
    assert.deepEqual(new Set(c.getSelectedIds()), new Set([box, badge]));
    assert.equal(name(), undefined, "a box's fill and a badge's digits are one secondary colour");
    c.setParam("secondary", "#fde047");
    assert.equal(c.scene.get(box)!.style.fill, "#fde047");
    assert.equal(c.scene.get(badge)!.style.fill, "#fde047");
    c.setParam("secondary", null);
    assert.equal(secondary().value, null, "a box without a fill shows none, whatever the badge reads");
  });

  it("keeps a contrasting background clear once it is picked clear, where a fill goes", () => {
    const c = solo();
    const box = drag(c, "rect", [100, 100], [200, 160]);
    const badge = drag(c, "counter", [300, 300], [300, 300]);
    const control = (id: string) => {
      c.select(id);
      return c.selectionParams().find((p) => p.decl.key === "secondary")!.decl.control;
    };
    // A box with no fill has none; a badge with none wears a contrasting colour, so clear is a colour.
    assert.deepEqual(control(box), { kind: "color", alpha: true, none: true });
    assert.deepEqual(control(badge), { kind: "color", alpha: true, none: true, keepsClear: true });
    c.setParam("secondary", "#c8102e00");
    const read = c.selectionParams().find((p) => p.decl.key === "secondary")!.value;
    assert.equal(read, "#c8102e00", "read back clear, not as the contrast");
  });

  it("offers a mixed selection only what every shape in it has", () => {
    const c = solo();
    const rect = drag(c, "rect", [20, 20], [120, 90]);
    const arrow = drag(c, "arrow", [200, 200], [300, 260]);
    c.setTool("select");
    c.selectAll();
    assert.deepEqual(new Set(c.getSelectedIds()), new Set([rect, arrow]));
    assert.deepEqual(keys(c), ["color", "width", "dash", ...FINISH], "no fill for the arrow, no ends for the box");
  });

  it("sets a parameter on all of them and says when they disagree", () => {
    const c = solo();
    const a = drag(c, "rect", [20, 20], [120, 90]);
    drag(c, "ellipse", [200, 200], [300, 260]);
    c.select(a);
    c.setParam("width", 9);
    c.setTool("select");
    c.selectAll();
    const width = c.selectionParams().find((p) => p.decl.key === "width")!;
    assert.equal(width.mixed, true);
    c.setParam("width", 3);
    const after = c.selectionParams().find((p) => p.decl.key === "width")!;
    assert.deepEqual([after.value, after.mixed], [3, false]);
  });

  it("writes into an option bag without losing its other options", () => {
    const c = solo();
    const id = drag(c, "arrow", [20, 20], [120, 90]);
    c.setParam("start", "dot");
    const m = markersOf(c.scene.get(id)!.style);
    assert.deepEqual([m.a, m.b], ["dot", "arrow"]);
  });

  it("reads a parameter the style has nothing for as its fallback", () => {
    const c = solo();
    drag(c, "rect", [20, 20], [120, 90]);
    const read = (key: string) => c.selectionParams().find((p) => p.decl.key === key)!.value;
    assert.deepEqual([read("dash"), read("radius")], ["solid", 0]);
  });

  it("sets an arrow's path, which is its route and its bow", () => {
    const c = solo();
    const id = drag(c, "arrow", [20, 20], [120, 90]);
    const path = () => c.selectionParams().find((p) => p.decl.key === "path")!.value;
    assert.equal(path(), "straight");
    c.setParam("path", "curved");
    assert.equal(path(), "curved");
    assert.ok((c.scene.get(id)!.geometry as SegmentGeometry).curve, "a bow to bend");
    c.setParam("path", "elbow");
    assert.deepEqual([path(), c.scene.get(id)!.style.route], ["elbow", "elbow"]);
    c.setParam("path", "straight");
    assert.equal(c.scene.get(id)!.style.route, undefined);
    assert.equal((c.scene.get(id)!.geometry as SegmentGeometry).curve, null);
    c.undo();
    assert.equal(path(), "elbow", "each change is its own undo");
  });

  it("renumbers a counter and restyles its badge", () => {
    const c = solo();
    c.setTool("counter");
    c.pointerDown({ x: 50, y: 50 });
    c.pointerUp({ x: 50, y: 50 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setParam("number", 7);
    c.setParam("count", "letters");
    const shape = c.scene.get(id)!;
    assert.equal((shape.geometry as CounterGeometry).n, 7);
    assert.deepEqual(badgeOf(shape.style), { look: "filled", shape: "circle", count: "letters" });
  });

  it("refits a text node's box to the face it is set in", () => {
    const c = solo();
    c.setTool("text");
    c.pointerDown({ x: 50, y: 50 });
    c.pointerUp({ x: 50, y: 50 });
    const id = c.scene.shapes().at(-1)!.id;
    c.setText(id, "wider when bold");
    c.select(id);
    const before = c.scene.get(id)!.geometry;
    c.setParam("font", "mono");
    const after = c.scene.get(id)!;
    assert.equal(after.style.font, "mono");
    assert.notDeepEqual(after.geometry, before, "the box follows the face");
  });

  it("folds a slider's run of sets into one undo", () => {
    const c = solo();
    const id = drag(c, "rect", [20, 20], [120, 90]);
    const was = c.scene.get(id)!.style.size;
    for (const w of [5, 6, 7, 8]) c.setParam("width", w);
    c.undo();
    assert.equal(c.scene.get(id)!.style.size, was);
  });

  it("gives a finish a colour and a size, each its kind's own until chosen", () => {
    const c = solo();
    const id = drag(c, "rect", [20, 20], [120, 90]);
    const param = (key: string) => c.selectionParams().find((p) => p.decl.key === key)!;
    assert.equal(param("finish-color").disabled, true, "nothing to colour without a finish");
    assert.equal(param("finish-size").disabled, true);
    c.setParam("finish-size", 12);
    assert.equal(c.scene.get(id)!.style.finishSize, undefined, "and nothing is written to it");
    c.setParam("finish", "sticker");
    assert.deepEqual([param("finish-color").value, param("finish-size").value], ["#FFFFFF", 4]);
    assert.equal(param("finish-color").disabled, undefined);
    c.setParam("finish", "soft");
    assert.deepEqual([param("finish-color").value, param("finish-size").value], ["#00000059", 10]);
    c.setParam("finish-color", "#2563eb80");
    for (const size of [11, 12, 13]) c.setParam("finish-size", size);
    assert.deepEqual(
      [c.scene.get(id)!.style.finishColor, c.scene.get(id)!.style.finishSize],
      ["#2563eb80", 13],
    );
    c.setParam("finish", "shadow");
    assert.deepEqual(
      [param("finish-color").value, param("finish-size").value],
      ["#2563eb80", 13],
      "a soft shadow's colour and size carry to a hard one",
    );
    c.setParam("finish", "sticker");
    assert.deepEqual(
      [param("finish-color").value, param("finish-size").value],
      ["#FFFFFF", 4],
      "a sticker starts from its own",
    );
    c.undo();
    assert.equal(c.scene.get(id)!.style.finishSize, 13);
    c.undo();
    assert.equal(c.scene.get(id)!.style.finish, "soft");
    c.undo();
    assert.equal(c.scene.get(id)!.style.finishSize, undefined, "a size dragged is one undo");
  });

  it("reads a finish's colour off the shapes that wear one", () => {
    const c = solo();
    const a = drag(c, "rect", [20, 20], [120, 90]);
    const b = drag(c, "ellipse", [200, 200], [300, 260]);
    c.select(a);
    c.setParam("finish", "shadow");
    c.setTool("select");
    c.selectAll();
    const color = c.selectionParams().find((p) => p.decl.key === "finish-color")!;
    assert.deepEqual([color.value, color.mixed, color.disabled], ["#00000073", false, undefined]);
    c.setParam("finish-color", "#ff0000");
    assert.equal(c.scene.get(a)!.style.finishColor, "#ff0000");
    assert.equal(c.scene.get(b)!.style.finishColor, undefined, "the one without a finish keeps none");
  });

  it("knows which grouping verbs apply", () => {
    const c = solo();
    drag(c, "rect", [20, 20], [120, 90]);
    assert.deepEqual(c.grouping(), { group: false, ungroup: false });
    drag(c, "rect", [200, 200], [300, 260]);
    c.setTool("select");
    c.selectAll();
    assert.deepEqual(c.grouping(), { group: true, ungroup: false });
    c.groupSelection();
    assert.equal(c.grouping().ungroup, true);
  });

  it("stands the bar beside the frame, and puts it away for a gesture", () => {
    const c = solo(true);
    drag(c, "rect", [20, 20], [120, 90]);
    const v = scaleTranslate(2, 10, 0);
    const place = c.selectionBarPlace(v)!;
    assert.deepEqual(
      [place.left, place.top, place.right, place.bottom].map(Math.round),
      [50, 40, 250, 180],
      "the frame's box through the viewport",
    );
    c.pointerDown({ x: 70, y: 35 });
    c.pointerMove({ x: 90, y: 60 });
    assert.equal(c.selectionBarPlace(v), null, "not while the selection is being moved");
    c.pointerUp({ x: 90, y: 60 });
    assert.notEqual(c.selectionBarPlace(v), null);
  });

  it("leaves the delete handle off a frame whose surface has a bar", () => {
    const c = solo(true);
    drag(c, "rect", [20, 20], [120, 90]);
    c.setTool("select");
    assert.equal(c.liveLayer().selection!.del, null);
    const plain = solo();
    drag(plain, "rect", [20, 20], [120, 90]);
    plain.setTool("select");
    assert.notEqual(plain.liveLayer().selection!.del, null);
  });
});

describe("sizing", () => {
  const sizing = (c: Controller) => c.selectionParams().find((p) => p.decl.key === "sizing")!.value;

  it("closes a fixed text box round its writing where the alignment set it", () => {
    const c = solo();
    const id = drag(c, "text", [100, 100], [500, 200]);
    c.setText(id, "Hello");
    c.select(id);
    c.setParam("align", "center");
    assert.equal(sizing(c), "fixed");
    const before = c.scene.get(id)!;
    const fitted = textLayout(before);
    c.setParam("sizing", "flexible");
    const after = c.scene.get(id)!;
    assert.equal(sizing(c), "flexible");
    assert.equal((after.geometry as TextGeometry).constrained, undefined);
    assert.equal(after.style.fontSize, fitted.fontSize, "the writing keeps the size it was fitted to");
    const g = after.geometry as TextGeometry;
    // The line's centre is where the fixed box centred it.
    assert.ok(Math.abs(after.transform[4] + g.w / 2 - (100 + 400 / 2)) < 1e-6);
    assert.equal(after.transform[5], 100);
    c.undo();
    assert.deepEqual(c.scene.get(id)!.transform, before.transform);
    assert.deepEqual(c.scene.get(id)!.geometry, before.geometry);
  });

  it("fixes a flexible text box at the size its writing already is", () => {
    const c = solo();
    const id = c.addText(50, 50, 40);
    c.setText(id, "Hi");
    c.select(id);
    const before = textLayout(c.scene.get(id)!);
    c.setParam("sizing", "fixed");
    const after = c.scene.get(id)!;
    assert.equal((after.geometry as TextGeometry).constrained, true);
    assert.ok(Math.abs(textLayout(after).fontSize - before.fontSize) < 1e-6);
  });

  it("closes a fixed picture's box onto the picture the fit put in it", () => {
    const c = solo();
    const id = c.addImage("data:", 400, 100, 300, 300, { hash: "h", w: 200, h: 100, type: "image/png" }, true);
    c.select(id);
    assert.equal(sizing(c), "fixed");
    c.setParam("sizing", "flexible");
    const after = c.scene.get(id)!;
    const g = after.geometry as ImageGeometry;
    assert.deepEqual([g.w, g.h, g.constrained], [200, 100, undefined]);
    assert.deepEqual([after.transform[4], after.transform[5]], [200, 250]);
    c.setParam("sizing", "fixed");
    assert.equal((c.scene.get(id)!.geometry as ImageGeometry).constrained, true);
  });
});
