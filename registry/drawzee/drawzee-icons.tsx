import { look, type SelectionAction, type SizeMeaning, type ToolId } from 'drawzee';
import { type HistoryAction, optionLabel } from 'drawzee/toolbar';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowDownToLine,
  ArrowRight,
  ArrowUp,
  ArrowUpToLine,
  Brush,
  BrushCleaning,
  CaseSensitive,
  Check,
  Circle,
  CircleCheck,
  CircleQuestionMark,
  ClipboardPaste,
  Columns3,
  Copy,
  Crop,
  Droplet,
  Eraser,
  Flashlight,
  FlipHorizontal2,
  FlipVertical2,
  Grid2x2,
  Grid3x3,
  Hand,
  Hash,
  Hexagon,
  Highlighter,
  Image,
  Lock,
  type LucideIcon,
  Maximize2,
  MessageCircle,
  MessageSquareQuote,
  MousePointer2,
  Paintbrush,
  Pen,
  PenTool,
  Redo2,
  RotateCcw,
  Rows3,
  Ruler,
  Scan,
  Search,
  Signature,
  SlidersHorizontal,
  Sparkle,
  Square,
  SquareDashed,
  SquaresExclude,
  SquaresUnite,
  SquareX,
  Stamp,
  Strikethrough,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Trash2,
  TriangleExclamationPoint,
  Type,
  Underline,
  Undo2,
  X,
  ZoomIn,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A straight stroke from one end to the other, its ends marked where they were set down. */
function LineToolIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
      <path d="M7 17 17 7" />
      <circle cx={5.5} cy={18.5} r={2} fill="currentColor" stroke="none" />
      <circle cx={18.5} cy={5.5} r={2} fill="currentColor" stroke="none" />
    </svg>
  );
}

/** An arrow as the tool draws one: a shaft under a solid head. */
function ArrowToolIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M5 19 14.5 9.5" />
      <path d="M19 5 9.5 7.5 16.5 14.5Z" fill="currentColor" />
    </svg>
  );
}

/** A square gone to blocks, some darker than others: what the mosaic leaves of a picture. */
function MosaicToolIcon({ className }: { className?: string }) {
  const cells = [
    [0, 0, 1],
    [1, 0, 0.35],
    [2, 0, 0.7],
    [0, 1, 0.5],
    [1, 1, 1],
    [2, 1, 0.35],
    [0, 2, 0.8],
    [1, 2, 0.45],
    [2, 2, 1],
  ] as const;
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      {cells.map(([x, y, opacity]) => (
        <rect key={`${x}${y}`} x={3.5 + x * 6} y={3.5 + y * 6} width={5} height={5} rx={1} opacity={opacity} />
      ))}
    </svg>
  );
}

export const TOOL_ICONS: Record<ToolId, ComponentType<{ className?: string }>> = {
  none: Hand,
  select: MousePointer2,
  pen: Pen,
  brush: Brush,
  highlighter: Highlighter,
  line: LineToolIcon,
  arrow: ArrowToolIcon,
  rect: Square,
  ellipse: Circle,
  text: Type,
  callout: MessageSquareQuote,
  counter: Hash,
  stamp: Stamp,
  mosaic: MosaicToolIcon,
  spotlight: Flashlight,
  magnifier: ZoomIn,
  ruler: Ruler,
  eraser: Eraser,
  deleter: SquareX,
  image: Image,
  comment: MessageCircle,
};

export const ACTION_ICONS: Record<SelectionAction, LucideIcon> = {
  duplicate: Copy,
  crop: Crop,
  'crop-done': Crop,
  group: SquaresUnite,
  ungroup: SquaresExclude,
  delete: Trash2,
  front: ArrowUpToLine,
  forward: ArrowUp,
  backward: ArrowDown,
  back: ArrowDownToLine,
  'align-left': AlignStartVertical,
  'align-center': AlignCenterVertical,
  'align-right': AlignEndVertical,
  'align-top': AlignStartHorizontal,
  'align-middle': AlignCenterHorizontal,
  'align-bottom': AlignEndHorizontal,
  'distribute-x': Columns3,
  'distribute-y': Rows3,
  'flip-x': FlipHorizontal2,
  'flip-y': FlipVertical2,
  'copy-style': Paintbrush,
  'paste-style': ClipboardPaste,
  lock: Lock,
  unlock: Lock,
  resolve: CircleCheck,
  reopen: RotateCcw,
};

/** What the size control stands for: a stroke's width, a glyph's size, an eraser's reach, a
 *  mosaic's coarseness. */
export const SIZE_ICONS: Record<SizeMeaning, LucideIcon> = {
  size: Signature,
  font: CaseSensitive,
  eraser: Eraser,
  strength: Grid2x2,
};

export const HISTORY_ICONS: Record<HistoryAction, LucideIcon> = {
  undo: Undo2,
  redo: Redo2,
  clear: BrushCleaning,
};

/** The Counter tool's face: the number it stamps next, ringed like the badge it places. Past
 *  99 a plus, since three digits never read in the ring at this size. */
export function CounterIcon({ n, className }: { n: number; className?: string }) {
  const shown = Number.isInteger(n) && n >= 0 && n <= 99 ? String(n) : '+';
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <circle cx="12" cy="12" r="10" />
      <text
        x="12"
        y="12"
        dy="0.35em"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
        fontSize={shown.length > 1 ? 10 : 12}
        fontWeight={700}
        fontFamily="ui-sans-serif, system-ui, sans-serif"
      >
        {shown}
      </text>
    </svg>
  );
}

/** A tool's face: its icon, or for the Counter the number it stamps next. */
export function ToolIcon({ tool, next, className }: { tool: ToolId; next: number; className?: string }) {
  if (tool === 'counter') return <CounterIcon n={next} className={className} />;
  const Icon = TOOL_ICONS[tool];
  return <Icon className={className} />;
}

/** Lines getting heavier: what a line's options are about. A single segment is already the
 *  line tool's. */
export function WeightGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} stroke="currentColor" strokeLinecap="round" aria-hidden>
      <line x1={2.5} y1={3.5} x2={13.5} y2={3.5} strokeWidth={1.25} />
      <line x1={2.5} y1={8} x2={13.5} y2={8} strokeWidth={2} />
      <line x1={2.5} y1={12.75} x2={13.5} y2={12.75} strokeWidth={3} />
    </svg>
  );
}

/** The built-in parameter groups; another is drawn by {@link GroupIcon}'s fallback. */
export const GROUP_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  stroke: WeightGlyph,
  ends: ArrowRight,
  text: CaseSensitive,
  effect: Grid3x3,
  ink: PenTool,
  band: Highlighter,
  badge: Hash,
  frame: Scan,
  finish: Sparkle,
  spot: Flashlight,
  lens: Search,
  stamp: Stamp,
};

export function GroupIcon({ group, className = 'size-4' }: { group: string; className?: string }) {
  const Icon = GROUP_ICONS[group] ?? SlidersHorizontal;
  return <Icon className={className} />;
}

/** The options an icon says best, by parameter and option. */
const OPTION_ICONS: Readonly<Record<string, Readonly<Record<string, LucideIcon>>>> = {
  effect: { mosaic: Grid3x3, blur: Droplet, honeycomb: Hexagon },
  band: { marker: Highlighter, underline: Underline, strike: Strikethrough, box: SquareDashed },
  'badge-shape': { circle: Circle, square: Square },
  count: { numbers: Hash, letters: CaseSensitive },
  align: { left: TextAlignStart, center: TextAlignCenter, right: TextAlignEnd },
  spot: { rect: Square, ellipse: Circle },
  'lens-shape': { ellipse: Circle, rect: Square },
  stamp: { check: Check, cross: X, warning: TriangleExclamationPoint, question: CircleQuestionMark },
  sizing: { flexible: Maximize2, fixed: SquareDashed },
};

/** A small drawing of an option, in the stroke weight of the icons beside it. */
function Sketch({ children, className = 'h-3 w-6', viewBox = '0 0 24 12' }: { children: ReactNode; className?: string; viewBox?: string }) {
  return (
    <svg
      viewBox={viewBox}
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

function dashOf(option: string): string | undefined {
  if (option === 'dashed') return '4 3.5';
  return option === 'dotted' ? '0 3.5' : undefined;
}

/** An arrow's end, drawn on a stub of line and aimed the way it sits on the arrow. */
function EndGlyph({ paramKey, option }: { paramKey: string; option: string }) {
  const at = paramKey === 'middle' ? 12 : 19;
  const reach = option === 'none' || paramKey === 'middle' ? 22 : at - 1;
  return (
    <svg
      viewBox="0 0 24 12"
      className={cn('h-3 w-6', paramKey === 'start' && '-scale-x-100')}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <line x1={2} y1={6} x2={reach} y2={6} />
      {option === 'arrow' && <polyline points={`${at - 4},2 ${at + 1},6 ${at - 4},10`} />}
      {option === 'triangle' && <polygon points={`${at - 5},2 ${at + 2},6 ${at - 5},10`} fill="currentColor" />}
      {option === 'dot' && <circle cx={at} cy={6} r={3} fill="currentColor" stroke="none" />}
      {option === 'circle' && <circle cx={at} cy={6} r={3} />}
      {option === 'bar' && <line x1={at + 1} y1={1.5} x2={at + 1} y2={10.5} />}
    </svg>
  );
}

/** An option's picture: its icon, a sketch of the line, path, plate or effect it makes, its
 *  face for a font, an arrow's end, and failing all of those its name: `label`, the app's own
 *  word for it, or drawzee's. */
export function OptionGlyph({ paramKey, option, label }: { paramKey: string; option: string; label?: string }) {
  const Icon = OPTION_ICONS[paramKey]?.[option];
  if (Icon) return <Icon className="size-4" />;
  switch (paramKey) {
    case 'dash':
      return (
        <Sketch>
          <line x1={3} y1={6} x2={21} y2={6} strokeDasharray={dashOf(option)} strokeWidth={option === 'dotted' ? 2.25 : 1.75} />
        </Sketch>
      );
    case 'path':
      return (
        <Sketch viewBox="0 0 16 16" className="size-4">
          {option === 'straight' && <line x1={2.5} y1={13.5} x2={13.5} y2={2.5} />}
          {option === 'curved' && <path d="M2.5 13.5 Q2.5 2.5 13.5 2.5" />}
          {option === 'elbow' && <polyline points="2.5,13.5 8,13.5 8,2.5 13.5,2.5" />}
        </Sketch>
      );
    case 'font':
      return (
        <span className="text-[13px] leading-none" style={{ fontFamily: (look().fonts as Readonly<Record<string, string>>)[option] }}>
          Aa
        </span>
      );
    case 'plate':
      return (
        <Sketch viewBox="0 0 16 16" className="size-4">
          {option === 'none' && <path d="M4 4.5h8M8 4.5v8" />}
          {option === 'bubble' && <path d="M4.5 3h7a3 3 0 0 1 3 3v1a3 3 0 0 1-3 3H7l-3.5 3v-3a3 3 0 0 1-2-3V6a3 3 0 0 1 3-3z" />}
          {(option === 'pill' || option === 'outline') && (
            <rect x={1.5} y={4} width={13} height={8} rx={4} fill={option === 'pill' ? 'currentColor' : 'none'} />
          )}
        </Sketch>
      );
    case 'finish':
      return (
        <Sketch viewBox="0 0 16 16" className="size-4">
          {option === 'shadow' && <rect x={5} y={5} width={9} height={9} rx={1.5} fill="currentColor" stroke="none" opacity={0.45} />}
          {option === 'soft' && <rect x={4} y={5} width={10} height={10} rx={3} fill="currentColor" stroke="none" opacity={0.25} />}
          {option === 'sticker' && <rect x={1} y={1} width={12} height={12} rx={3} strokeWidth={1.25} />}
          {option === 'outline' && <rect x={2} y={2} width={10} height={10} rx={2} strokeWidth={0.75} />}
          <rect x={3} y={3} width={8} height={8} rx={1.5} />
        </Sketch>
      );
    case 'look':
      return (
        <Sketch viewBox="0 0 16 16" className="size-4">
          <circle cx={8} cy={8} r={5.5} fill={option === 'filled' ? 'currentColor' : 'none'} />
        </Sketch>
      );
    case 'start':
    case 'end':
    case 'middle':
      return <EndGlyph paramKey={paramKey} option={option} />;
    default:
      return <span className="px-1 text-[11px]">{label ?? optionLabel(paramKey, option)}</span>;
  }
}
