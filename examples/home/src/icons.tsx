// Stroke icons on a 24 grid, drawn for this page.
import type { SelectionAction, ToolId } from 'drawzee';
import type { ReactNode } from 'react';

const TOOL: Record<ToolId, ReactNode> = {
  none: (
    <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-6.5a1.5 1.5 0 0 1 3 0V12m0-5a1.5 1.5 0 0 1 3 0V13m0-3a1.5 1.5 0 0 1 3 0v4a7 7 0 0 1-7 7h-1a7 7 0 0 1-5.6-2.8L4 16.5a1.6 1.6 0 0 1 2.4-2L8 16" />
  ),
  select: <path d="M5 3l14 7.5-6 1.5-3 6z" />,
  pen: (
    <>
      <path d="M4 20l1-4L16 5l3 3L8 19z" />
      <path d="M14 7l3 3" />
    </>
  ),
  brush: (
    <>
      <path d="M9.5 14.5L19 5" />
      <path d="M9 15c-2 0-3.5 1.5-3.5 3.5 0 1-.5 1.5-1.5 1.5 3 1.5 7 .5 7-3z" />
    </>
  ),
  highlighter: (
    <>
      <path d="M8 15l-2 2v3h4l2-2" />
      <path d="M8 15l8-8 4 4-8 8z" />
      <path d="M14 21h6" />
    </>
  ),
  line: <path d="M5 19L19 5" />,
  arrow: (
    <>
      <path d="M5 19L19 5" />
      <path d="M10 5h9v9" />
    </>
  ),
  rect: <rect x="4" y="6" width="16" height="12" rx="1.5" />,
  ellipse: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  text: (
    <>
      <path d="M5 6V4.5h14V6" />
      <path d="M12 4.5v15" />
      <path d="M9 19.5h6" />
    </>
  ),
  callout: <path d="M4 5h16v11H11l-4 4v-4H4z" />,
  counter: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.5 9.5L12.5 8v8" />
    </>
  ),
  stamp: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  image: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
      <circle cx="9" cy="10" r="1.75" />
      <path d="M20.5 16l-5-5-9 8.5" />
    </>
  ),
  mosaic: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="1" />
      <path d="M4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" />
    </>
  ),
  spotlight: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.5" />
      <circle cx="12" cy="12" r="4" />
    </>
  ),
  magnifier: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
      <path d="M8 10.5h5M10.5 8v5" />
    </>
  ),
  ruler: (
    <>
      <path d="M3 16.5L16.5 3l4.5 4.5L7.5 21z" />
      <path d="M7 12.5l2 2M10 9.5l2 2M13 6.5l2 2" />
    </>
  ),
  eraser: (
    <>
      <path d="M8.5 20L3.5 15a2 2 0 0 1 0-2.8L13 2.7a2 2 0 0 1 2.8 0l4.5 4.5a2 2 0 0 1 0 2.8L10.3 20z" />
      <path d="M8 8l8 8M8.5 20H20" />
    </>
  ),
  deleter: (
    <>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 13h10l1-13M9 7V4h6v3" />
    </>
  ),
  comment: (
    <>
      <path d="M12 20a8 8 0 1 0-7-4.1L4 20l4.1-1A8 8 0 0 0 12 20z" />
      <path d="M8.5 11h7M8.5 14h4" />
    </>
  ),
};

const ACTION: Record<SelectionAction, ReactNode> = {
  duplicate: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="1.5" />
      <path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8" />
    </>
  ),
  crop: <path d="M6 2v16h16M2 6h16v16" />,
  'crop-done': <path d="M5 12.5l4.5 4.5L19 7.5" />,
  group: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3" />
      <rect x="7" y="7" width="5" height="5" />
      <rect x="12" y="12" width="5" height="5" />
    </>
  ),
  ungroup: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1" />
      <rect x="13" y="13" width="8" height="8" rx="1" />
    </>
  ),
  delete: TOOL.deleter,
  front: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="1" fill="currentColor" />
      <path d="M15 5H5v10" />
    </>
  ),
  forward: <path d="M12 19V5M6 11l6-6 6 6" />,
  backward: <path d="M12 5v14M6 13l6 6 6-6" />,
  back: (
    <>
      <rect x="4" y="4" width="11" height="11" rx="1" fill="currentColor" />
      <rect x="9" y="9" width="11" height="11" rx="1" fill="var(--surface)" />
    </>
  ),
  'align-left': <path d="M4 3v18M8 7h12M8 12h7M8 17h10" />,
  'align-center': <path d="M12 3v18M5 7h14M8 12h8M6 17h12" />,
  'align-right': <path d="M20 3v18M4 7h12M9 12h7M6 17h10" />,
  'align-top': <path d="M3 4h18M7 8v12M12 8v7M17 8v10" />,
  'align-middle': <path d="M3 12h18M7 5v14M12 8v8M17 6v12" />,
  'align-bottom': <path d="M3 20h18M7 4v12M12 9v7M17 6v10" />,
  'distribute-x': <path d="M4 4v16M20 4v16M10 7v10M14 7v10" />,
  'distribute-y': <path d="M4 4h16M4 20h16M7 10h10M7 14h10" />,
  'flip-x': <path d="M12 3v18M9 7L4 17h5zM15 7l5 10h-5z" />,
  'flip-y': <path d="M3 12h18M7 9L17 4v5zM7 15l10 5v-5z" />,
  'copy-style': (
    <>
      <path d="M5 3h12v5H5z" />
      <path d="M17 5.5h2v5h-8v3" />
      <path d="M10 13.5h2V21h-2z" />
    </>
  ),
  'paste-style': (
    <>
      <path d="M9 4h6v3H9z" />
      <path d="M15 5.5h3v15H6v-15h3" />
      <path d="M9.5 12.5h5M9.5 16h3" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 7.5-2" />
    </>
  ),
  resolve: TOOL.stamp,
  reopen: (
    <>
      <path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.5" />
      <path d="M4 4v4.5h4.5" />
    </>
  ),
};

const OTHER = {
  undo: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  redo: (
    <>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </>
  ),
  clear: TOOL.deleter,
  save: (
    <>
      <path d="M12 4v11M7 10l5 5 5-5" />
      <path d="M4 17v3h16v-3" />
    </>
  ),
  open: (
    <>
      <path d="M12 15V4M7 9l5-5 5 5" />
      <path d="M4 17v3h16v-3" />
    </>
  ),
  json: (
    <path d="M9 4H7.5A1.5 1.5 0 0 0 6 5.5v4L4 12l2 2.5v4A1.5 1.5 0 0 0 7.5 20H9M15 4h1.5A1.5 1.5 0 0 1 18 5.5v4l2 2.5-2 2.5v4a1.5 1.5 0 0 1-1.5 1.5H15" />
  ),
  export: (
    <>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5.5a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5v-13a.5.5 0 0 1 .5-.5H10" />
    </>
  ),
  laser: (
    <>
      <circle cx="17" cy="7" r="3" fill="currentColor" />
      <path d="M4 20c3-1 6-4 9.5-9.5" />
    </>
  ),
  ring: (
    <>
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="8.5" strokeDasharray="2 3" />
    </>
  ),
  dot: <circle cx="12" cy="12" r="3.5" fill="currentColor" />,
} satisfies Record<string, ReactNode>;

export type OtherIcon = keyof typeof OTHER;

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const ToolIcon = ({ tool }: { tool: ToolId }) => <Svg>{TOOL[tool]}</Svg>;
export const ActionIcon = ({ action }: { action: SelectionAction }) => <Svg>{ACTION[action]}</Svg>;
export const Icon = ({ name }: { name: OtherIcon }) => <Svg>{OTHER[name]}</Svg>;
