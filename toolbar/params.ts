import type { ParamDecl, ParamState, ParamValue, SelectionAction } from '#src/index.ts';

/**
 * A parameter as a bar lays it out and shows it: the part of a {@link ParamState} that
 * survives a trip to another window, where how to read it off a shape does not.
 */
export interface ShownParam {
  decl: Pick<ParamDecl, 'key' | 'group' | 'control' | 'primary' | 'label' | 'alias'>;
  value: ParamValue;
  mixed: boolean;
  /** It means nothing on any shape held. */
  disabled?: boolean;
}

/** Parameters edited together, in one popover. */
export interface ParamGroup<P extends ShownParam = ParamState> {
  key: string;
  params: readonly P[];
}

/** How a bar lays the selection's parameters out. */
export interface ParamLayout<P extends ShownParam = ParamState> {
  /** Colours common enough to stand on the bar as their own buttons. */
  primary: readonly P[];
  /** The rest, by group, in the order their first parameter is declared. */
  groups: readonly ParamGroup<P>[];
}

/** Splits the selection's parameters the way they declare: the primary colours on their own,
 *  the rest by group. */
export function layoutParams<P extends ShownParam>(params: readonly P[]): ParamLayout<P> {
  const primary: P[] = [];
  const groups = new Map<string, P[]>();
  for (const p of params) {
    if (p.decl.primary === true && p.decl.control.kind === 'color') {
      primary.push(p);
      continue;
    }
    const list = groups.get(p.decl.group);
    if (list) list.push(p);
    else groups.set(p.decl.group, [p]);
  }
  return { primary, groups: [...groups].map(([key, list]) => ({ key, params: list })) };
}

/** A group that is one choice, which needs no popover of rows: its button is the choice. */
export function soleChoice<P extends ShownParam>(group: ParamGroup<P>): P | null {
  const [only, ...rest] = group.params;
  return only && rest.length === 0 && only.decl.control.kind === 'choice' ? only : null;
}

/** The groups whose button wears what one of their choices is set to, as a group of that one
 *  choice alone would: an effect's button shows the effect. */
const WORN_CHOICE: Readonly<Record<string, string>> = { finish: 'finish' };

/** The choice a group's button wears, or null for one that shows its icon. */
export function wornChoice<P extends ShownParam>(group: ParamGroup<P>): { param: P; option: string } | null {
  const param = group.params.find((p) => p.decl.key === WORN_CHOICE[group.key]);
  const control = param?.decl.control;
  if (!param || control?.kind !== 'choice') return null;
  const option = !param.mixed && typeof param.value === 'string' ? param.value : control.options[0];
  return option === undefined ? null : { param, option };
}

/** What stands on the bar; everything else on offer goes in its menu. Unlock stands there
 *  because a locked selection is otherwise a bar of buttons that do nothing. */
const ON_BAR: readonly SelectionAction[] = ['resolve', 'reopen', 'duplicate', 'crop', 'crop-done', 'group', 'ungroup', 'unlock', 'delete'];

/** The menu's sections, in order; the align ones go in a submenu of their own. */
const MENU: readonly (readonly SelectionAction[])[] = [
  ['front', 'forward', 'backward', 'back'],
  ['flip-x', 'flip-y'],
  ['copy-style', 'paste-style'],
  ['lock'],
];
const ALIGN: readonly SelectionAction[] = [
  'align-left',
  'align-center',
  'align-right',
  'align-top',
  'align-middle',
  'align-bottom',
  'distribute-x',
  'distribute-y',
];

/** The actions that stand pressed: each says what it does, and the state it ends is on. */
export const PRESSED_ACTIONS: readonly SelectionAction[] = ['unlock', 'crop-done'];

/** How a bar lays the selection's actions out. */
export interface ActionLayout {
  /** On the bar, as buttons. */
  bar: readonly SelectionAction[];
  /** The menu's align submenu. */
  align: readonly SelectionAction[];
  /** The menu's other sections, none empty. */
  menu: readonly (readonly SelectionAction[])[];
}

/** Splits what the selection answers to between the bar and its menu, in their own order. */
export function layoutActions(actions: readonly SelectionAction[]): ActionLayout {
  const offered = (list: readonly SelectionAction[]) => list.filter((a) => actions.includes(a));
  return {
    bar: offered(ON_BAR),
    align: offered(ALIGN),
    menu: MENU.map(offered).filter((s) => s.length > 0),
  };
}
