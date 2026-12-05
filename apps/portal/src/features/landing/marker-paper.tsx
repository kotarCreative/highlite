import { Highlighter, Trash2, X } from 'lucide-react';
import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';

const INTERACTIVE = 'a, button, input, textarea, select, [contenteditable], [role="button"]';
const MAX_STROKES = 60;
const MAX_POINTS = 1800;

export function MarkerPaper({
  active,
  onExit,
  children,
}: {
  active: boolean;
  onExit: () => void;
  children: ReactNode;
}) {
  const layer = useRef<SVGSVGElement>(null);
  const stroke = useRef<{ id: number; path: SVGPathElement; data: string; points: number } | null>(
    null,
  );

  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onExit();
    }
    window.addEventListener('keydown', onKey);
    return () => {
      stroke.current = null;
      window.removeEventListener('keydown', onKey);
    };
  }, [active, onExit]);

  function point(event: PointerEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return `${Math.round(event.clientX - box.left)} ${Math.round(event.clientY - box.top)}`;
  }

  function start(event: PointerEvent<HTMLElement>) {
    const svg = layer.current;
    if (
      !active ||
      !svg ||
      !event.isPrimary ||
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest(INTERACTIVE))
    )
      return;

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const data = `M${point(event)}`;
    path.setAttribute('d', `${data}l0.1 0`);
    if (svg.childElementCount >= MAX_STROKES) svg.firstElementChild?.remove();
    svg.append(path);
    stroke.current = { id: event.pointerId, path, data, points: 1 };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const current = stroke.current;
    if (!current || current.id !== event.pointerId || current.points >= MAX_POINTS) return;
    current.data += `L${point(event)}`;
    current.points += 1;
    current.path.setAttribute('d', current.data);
  }

  function finish(event: PointerEvent<HTMLElement>) {
    if (stroke.current?.id === event.pointerId) stroke.current = null;
  }

  return (
    <>
      <main
        className="landing-paper relative"
        data-marker={active}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      >
        {children}
        {active && <svg ref={layer} aria-hidden="true" className="landing-ink" />}
      </main>
      {active && (
        <aside
          className="landing-marker-tools fixed right-4 bottom-4 left-4 z-30 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-card-foreground shadow-xl sm:left-auto"
          aria-label="Marker tools"
        >
          <p role="status" className="mr-auto flex items-center gap-2 text-xs font-semibold">
            <Highlighter aria-hidden="true" className="size-4" /> Drag to draw
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              stroke.current = null;
              layer.current?.replaceChildren();
            }}
          >
            <Trash2 aria-hidden="true" /> Clear
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onExit}>
            <X aria-hidden="true" /> Exit marker
          </Button>
        </aside>
      )}
    </>
  );
}
