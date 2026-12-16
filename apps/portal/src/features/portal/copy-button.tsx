import { Check, Copy, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import { writeClipboardText } from '@/features/portal/clipboard';

type CopyState = 'idle' | 'copied' | 'failed';

type CopyButtonProps = Omit<ComponentProps<typeof Button>, 'children' | 'onClick'> & {
  value: string;
  label?: string;
  copiedLabel?: string;
  /** Render only the status icon, keeping the label for assistive tech. */
  iconOnly?: boolean;
};

/**
 * Small clipboard affordance with visible, screen-reader-friendly feedback.
 */
export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  iconOnly = false,
  disabled,
  ...buttonProps
}: CopyButtonProps) {
  const [state, setState] = useState<CopyState>('idle');
  const resetTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    };
  }, []);

  async function handleCopy() {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
    }

    try {
      await writeClipboardText(value);
      setState('copied');
    } catch {
      setState('failed');
    }

    resetTimer.current = window.setTimeout(() => {
      setState('idle');
      resetTimer.current = null;
    }, 2_000);
  }

  const feedback = state === 'copied' ? copiedLabel : state === 'failed' ? 'Copy failed' : label;
  const ariaLabel = buttonProps['aria-label'] ?? (iconOnly ? label : undefined);
  const title = buttonProps.title ?? (iconOnly ? label : undefined);

  return (
    <Button
      {...buttonProps}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      title={title}
      onClick={() => {
        void handleCopy();
      }}
      aria-live="polite"
    >
      {state === 'copied' ? (
        <Check aria-hidden="true" className="size-4" />
      ) : state === 'failed' ? (
        <TriangleAlert aria-hidden="true" className="size-4" />
      ) : (
        <Copy aria-hidden="true" className="size-4" />
      )}
      <span className={iconOnly ? 'sr-only' : undefined}>{feedback}</span>
    </Button>
  );
}
