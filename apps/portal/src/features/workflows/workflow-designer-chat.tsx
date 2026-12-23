import { LoaderCircle, MessageSquare, Send } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { MAX_DESIGN_ANSWER, MAX_DESIGN_TURNS } from './workflow-designer-model';
import type {
  DesignerChatMessage,
  DesignQuestion,
  SelectedDesignStep,
} from './workflow-designer-model';

export type WorkflowDesignerChatProps = {
  messages: readonly DesignerChatMessage[];
  question: DesignQuestion | null;
  selectedStep: SelectedDesignStep | null;
  composerValue: string;
  composerMaxLength?: number;
  onComposerChange: (value: string) => void;
  onSend: () => void;
  onChoice: (choice: string) => void;
  onClearSelectedStep: () => void;
  turnsCount: number;
  turnsAtLimit: boolean;
  pending: boolean;
  pendingLabel: string | null;
  disabled: boolean;
  composerLabel: string;
  composerPlaceholder: string;
  composerHelp: string;
  sendLabel: string;
  /** Allow the primary action to submit with an empty composer (for prompt-only generation). */
  canSendWithoutText?: boolean;
};

const MESSAGE_KIND_LABELS: Partial<Record<DesignerChatMessage['kind'], string>> = {
  prompt: 'Goal',
  answer: 'Clarification',
  change: 'Change request',
};

function lastQuestionIndex(messages: readonly DesignerChatMessage[]): number {
  let last = -1;
  for (let index = 0; index < messages.length; index++) {
    if (messages[index]?.kind === 'question') last = index;
  }
  return last;
}

export function WorkflowDesignerChat({
  messages,
  question,
  selectedStep,
  composerValue,
  composerMaxLength = MAX_DESIGN_ANSWER,
  onComposerChange,
  onSend,
  onChoice,
  onClearSelectedStep,
  turnsCount,
  turnsAtLimit,
  pending,
  pendingLabel,
  disabled,
  composerLabel,
  composerPlaceholder,
  composerHelp,
  sendLabel,
  canSendWithoutText = false,
}: WorkflowDesignerChatProps) {
  const headingId = useId();
  const replyId = useId();
  const helpId = `${replyId}-help`;
  const threadRef = useRef<HTMLDivElement>(null);
  const activeQuestionIndex = question ? lastQuestionIndex(messages) : -1;
  const blocked = disabled || pending || turnsAtLimit;
  const sendDisabled = blocked || (composerValue.trim().length === 0 && !canSendWithoutText);

  // Reveal the newest turn (including clarifying questions and their suggested
  // replies) on mount and when the conversation advances, without reacting to
  // composer typing or page scrolling. Keep observing content size for the
  // current turn because wrapping and spacing can settle a frame after paint.
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    const revealLatest = () => {
      thread.scrollTop = thread.scrollHeight;
    };
    revealLatest();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(revealLatest);
    observer.observe(thread);
    for (const child of thread.children) observer.observe(child);
    return () => observer.disconnect();
  }, [messages, pending, question]);

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border bg-background"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <h2 id={headingId} className="font-serif text-base font-semibold">
            Designer chat
          </h2>
        </div>
        <Badge variant="outline" className="font-normal">
          {turnsCount} / {MAX_DESIGN_TURNS} replies
        </Badge>
      </header>

      <div
        ref={threadRef}
        className="max-h-72 min-h-32 flex-1 space-y-2.5 overflow-y-auto px-3 py-3"
        aria-live="polite"
        aria-relevant="additions text"
      >
        {messages.length === 0 ? (
          <div className="rounded-md border border-dashed bg-muted/20 px-3 py-4 text-sm">
            Describe the workflow you want.
          </div>
        ) : (
          <ol className="space-y-3" aria-label="Designer conversation">
            {messages.map((message, index) => {
              const user = message.role === 'user';
              const kindLabel = MESSAGE_KIND_LABELS[message.kind];
              const suggested =
                message.kind === 'question' &&
                question !== null &&
                index === activeQuestionIndex &&
                message.choices &&
                message.choices.length > 0;
              return (
                <li key={message.id} className={cn('flex', user ? 'justify-end' : 'justify-start')}>
                  <div
                    className={cn(
                      'max-w-[92%] space-y-2 rounded-2xl border px-3.5 py-2.5 text-sm leading-6 shadow-xs',
                      user
                        ? 'border-highlight-foreground/15 bg-highlight/15 text-foreground'
                        : 'border-border bg-muted/30 text-foreground',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="font-semibold tracking-wide uppercase">
                        {user ? 'You' : 'Designer'}
                      </span>
                      {kindLabel ? (
                        <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">
                          {kindLabel}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="break-words whitespace-pre-wrap">{message.text}</p>
                    {message.selectedStep ? (
                      <p className="rounded-md border bg-background/60 px-2 py-1 text-[11px] leading-5 text-muted-foreground">
                        Selected step: <span className="font-mono">{message.selectedStep.id}</span>{' '}
                        · {message.selectedStep.title}
                      </p>
                    ) : null}
                    {suggested ? (
                      <div
                        role="group"
                        aria-label="Suggested replies"
                        className="flex flex-wrap gap-1.5 pt-1"
                      >
                        {message.choices!.map((choice) => (
                          <Button
                            key={choice}
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={blocked}
                            onClick={() => onChoice(choice)}
                          >
                            {choice}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        )}

        {pending ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 text-xs text-muted-foreground"
          >
            <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />
            {pendingLabel ?? 'Working…'}
          </div>
        ) : null}

        {turnsAtLimit ? (
          <p
            role="status"
            className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2 text-xs leading-5 text-muted-foreground"
          >
            This conversation has reached the {MAX_DESIGN_TURNS}-reply limit. Save the current plan
            or use the saved-plan patch flow for further edits.
          </p>
        ) : null}
      </div>

      <form
        className="space-y-2 border-t px-3 py-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        {selectedStep ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-2.5 py-2 text-xs">
            <span className="font-medium">Editing selected step</span>
            <span className="font-mono text-[11px] text-muted-foreground">{selectedStep.id}</span>
            <span className="min-w-0 flex-1 truncate">{selectedStep.title}</span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={onClearSelectedStep}
            >
              Clear selection
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <Label htmlFor={replyId}>{composerLabel}</Label>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {composerValue.length} / {composerMaxLength}
          </span>
        </div>
        <Textarea
          id={replyId}
          rows={2}
          maxLength={composerMaxLength}
          value={composerValue}
          disabled={blocked}
          aria-describedby={helpId}
          placeholder={composerPlaceholder}
          onChange={(event) => onComposerChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              if (!blocked && (composerValue.trim().length > 0 || canSendWithoutText)) onSend();
            }
          }}
        />
        <p id={helpId} className="text-xs leading-5 text-muted-foreground">
          {composerHelp}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="submit" size="sm" variant="highlight" disabled={sendDisabled}>
            <Send aria-hidden="true" />
            {sendLabel}
          </Button>
        </div>
      </form>
    </section>
  );
}
