import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';

const INTERACTIVE =
  'a, button, input, textarea, select, label, summary, [contenteditable], [tabindex], [role="button"]';
const HOLD_MS = 500;
const MOVE_THRESHOLD = 8;
const MAX_STROKES = 60;
const MAX_POINTS = 1800;

interface Gesture {
  id: number;
  x: number;
  y: number;
  timer: number;
  path?: SVGPathElement;
  data: string;
  points: number;
}

export function MarkerPaper({ children }: { children: ReactNode }) {
  const layer = useRef<SVGSVGElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [drawing, setDrawing] = useState(false);

  const finish = useCallback(() => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    window.clearTimeout(current.timer);
    if (current.path) {
      current.path.dataset.finished = 'true';
      setDrawing(false);
    }
  }, []);

  useEffect(() => {
    function finishPointer(event: globalThis.PointerEvent) {
      if (event.pointerId === gesture.current?.id) finish();
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') finish();
    }
    window.addEventListener('pointerup', finishPointer, true);
    window.addEventListener('pointercancel', finishPointer, true);
    window.addEventListener('blur', finish);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(gesture.current?.timer);
      gesture.current = null;
      window.removeEventListener('pointerup', finishPointer, true);
      window.removeEventListener('pointercancel', finishPointer, true);
      window.removeEventListener('blur', finish);
      window.removeEventListener('keydown', onKey);
    };
  }, [finish]);

  function point(paper: HTMLElement, x: number, y: number) {
    const box = paper.getBoundingClientRect();
    return `${Math.round(x - box.left)} ${Math.round(y - box.top)}`;
  }

  function start(event: PointerEvent<HTMLElement>) {
    const { currentTarget, target, pointerId, clientX, clientY } = event;
    if (
      gesture.current ||
      !event.isPrimary ||
      event.button !== 0 ||
      event.pointerType === 'touch' ||
      !(target instanceof Element) ||
      !currentTarget.contains(target) ||
      target.closest(INTERACTIVE)
    )
      return;

    const next: Gesture = {
      id: pointerId,
      x: clientX,
      y: clientY,
      data: '',
      points: 0,
      timer: window.setTimeout(() => {
        if (gesture.current !== next) return;
        currentTarget.setPointerCapture(pointerId);
        next.path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        next.data = `M${point(currentTarget, next.x, next.y)}`;
        setDrawing(true);
      }, HOLD_MS),
    };
    gesture.current = next;
  }

  function move(event: PointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current || current.id !== event.pointerId) return;
    if (!current.path) {
      if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > MOVE_THRESHOLD)
        finish();
      return;
    }

    event.preventDefault();
    if (current.points >= MAX_POINTS) return;
    const svg = layer.current;
    if (!svg) return;
    if (!current.path.parentNode) {
      if (svg.childElementCount >= MAX_STROKES) svg.firstElementChild?.remove();
      svg.append(current.path);
    }
    current.data += `L${point(event.currentTarget, event.clientX, event.clientY)}`;
    current.points += 1;
    current.path.setAttribute('d', current.data);
  }

  return (
    <div
      className="landing-page landing-paper relative min-h-dvh bg-background"
      data-drawing={drawing}
      onPointerDown={start}
      onPointerMove={move}
      onPointerLeave={() => {
        if (!gesture.current?.path) finish();
      }}
      onLostPointerCapture={(event) => {
        if (event.pointerId === gesture.current?.id) finish();
      }}
      onDragStart={(event) => {
        if (gesture.current?.path) event.preventDefault();
      }}
    >
      {children}
      <svg
        ref={layer}
        aria-hidden="true"
        className="landing-ink"
        onAnimationEnd={(event) => {
          if (event.target instanceof SVGPathElement && event.target.dataset.finished) {
            event.target.remove();
          }
        }}
      />
    </div>
  );
}
