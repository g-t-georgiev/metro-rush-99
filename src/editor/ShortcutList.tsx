const GROUPS: Array<[string, Array<[string, string]>]> = [
  [
    'The view',
    [
      ['Drag', 'pan the plan, orbit in 3D'],
      ['Middle-drag', 'pan with any tool'],
      ['Wheel or pinch', 'zoom'],
    ],
  ],
  [
    'What is selected',
    [
      ['Click', 'select'],
      ['Shift + click', 'add or take out'],
      ['Shift + drag', 'select all in a box (plan)'],
      ['Drag it', 'move'],
      ['M', 'pick up, click to put down'],
      ['Arrows', 'nudge 1 m, with Shift 10 m'],
      ['Q / E', 'turn left / right'],
      ['Ctrl + D', 'copy'],
      ['Del', 'delete'],
      ['Esc', 'cancel, or select nothing'],
    ],
  ],
  [
    'Tools',
    [
      ['S', 'Select'],
      ['V', 'Pan'],
      ['R', 'Grid: straight roads'],
      ['P', 'Roads at any angle'],
      ['K', 'Shortcuts for racers and police'],
      ['A', 'Areas: water, parks'],
      ['B', 'Blocks'],
      ['C', 'Checkpoints'],
      ['L', 'Traffic lights'],
    ],
  ],
  [
    'The level',
    [
      ['Ctrl + Z', 'undo'],
      ['Ctrl + Shift + Z', 'redo'],
      ['Ctrl + S', 'save or download'],
      ['Drop a file', 'open a level'],
      ['?', 'show or hide this list'],
    ],
  ],
];

/** Every shortcut, over the bottom right of the map. */
export function ShortcutList({ onClose }: { onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Shortcuts"
      data-testid="shortcuts"
      className="absolute right-2 bottom-12 z-10 w-[34rem] max-w-[calc(100%-1rem)] max-h-[calc(100%-4rem)] overflow-y-auto bg-slate-950/95 border border-slate-600 p-3 text-xs text-slate-300"
    >
      <div className="flex items-center mb-2">
        <h2 className="text-sm font-semibold text-amber-400">Shortcuts</h2>
        <button type="button" aria-label="Close shortcuts" onClick={onClose} className="ml-auto px-2 text-base text-slate-400 hover:text-amber-300 cursor-pointer">
          ×
        </button>
      </div>
      <div className="sm:columns-2 gap-6">
        {GROUPS.map(([title, rows]) => (
          <section key={title} className="break-inside-avoid mb-3">
            <h3 className="text-slate-500 mb-1">{title}</h3>
            <dl className="grid grid-cols-[7.5rem_1fr] gap-x-2 gap-y-0.5">
              {rows.map(([keys, does]) => (
                <div key={keys} className="contents">
                  <dt className="font-semibold text-slate-100">{keys}</dt>
                  <dd>{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
