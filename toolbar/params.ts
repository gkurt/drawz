import type { ParamState } from '#src/index.ts';

/** Parameters edited together, in one popover. */
export interface ParamGroup {
  key: string;
  params: readonly ParamState[];
}

/** How a bar lays the selection's parameters out. */
export interface ParamLayout {
  /** Common enough to stand on the bar as their own buttons. */
  primary: readonly ParamState[];
  /** The rest, by group, in the order their first parameter is declared. */
  groups: readonly ParamGroup[];
}

/** Splits the selection's parameters the way they declare: the primary ones on their own,
 *  the rest by group. */
export function layoutParams(params: readonly ParamState[]): ParamLayout {
  const primary: ParamState[] = [];
  const groups = new Map<string, ParamState[]>();
  for (const p of params) {
    if (p.decl.primary === true) {
      primary.push(p);
      continue;
    }
    const list = groups.get(p.decl.group);
    if (list) list.push(p);
    else groups.set(p.decl.group, [p]);
  }
  return { primary, groups: [...groups].map(([key, list]) => ({ key, params: list })) };
}
