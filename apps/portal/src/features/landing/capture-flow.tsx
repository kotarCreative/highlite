import { useState } from 'react';

import { Button } from '@/components/ui/button';

const examples = [
  {
    label: 'Feature request',
    instruction: 'Turn the suggestion into a request for the product backlog.',
    title: 'Schedule a weekly report email',
    result:
      'Let me subscribe to the last 30 days of traffic so I can skip the manual CSV export each week.',
  },
  {
    label: 'Step-by-step guide',
    instruction: 'Write the steps a teammate needs to repeat this export.',
    title: 'Export a rolling 30-day traffic report',
    result: (
      <ol className="list-inside list-decimal">
        <li>Open Traffic overview.</li>
        <li>Set the date range to Last 30 days.</li>
        <li>Select Export CSV to download the report.</li>
      </ol>
    ),
  },
  {
    label: 'Validate a report',
    instruction: 'Check the claim that the export button is missing. Cite what the session shows.',
    title: 'The export button is present',
    result:
      'The reviewer selects Export CSV after changing the date range. Their request is for scheduled delivery, not a missing export control.',
  },
] as const;

export function CaptureFlow() {
  const [selected, setSelected] = useState(0);
  const example = examples[selected] ?? examples[0];

  return (
    <section id="how-it-works" aria-labelledby="flow-title" className="landing-flow scroll-mt-8">
      <div className="landing-shell grid gap-8 py-12 lg:grid-cols-2 lg:gap-16 lg:py-16">
        <div>
          <p className="landing-kicker text-highlight">01 / Automation examples</p>
          <h2
            id="flow-title"
            className="mt-4 max-w-[15ch] font-serif text-5xl leading-[1.04] tracking-tight sm:text-6xl"
          >
            One capture. <em>Three outcomes.</em>
          </h2>
          <p className="mt-5 max-w-sm text-sm leading-6 opacity-80">
            A teammate exports a traffic report. Choose an automation to see how it uses the same
            key frames and narration.
          </p>
          <div className="mt-5 max-w-md rounded-lg bg-background p-5 text-foreground">
            <p className="landing-kicker text-muted-foreground">Sample key frame</p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold">Traffic overview</p>
                <p className="text-xs text-muted-foreground">Last 30 days</p>
              </div>
              <span className="-rotate-2 rounded-md bg-highlight px-3 py-2 text-sm font-semibold text-highlight-foreground">
                Export CSV
              </span>
            </div>
            <svg
              aria-hidden="true"
              viewBox="0 0 400 60"
              className="mt-3 w-full fill-highlight-orange/20 stroke-highlight-orange"
              strokeWidth="3"
            >
              <path
                d="M0 54L44 31 82 43 132 22 169 37 211 29 260 42 309 13 356 26 400 4V60H0"
                stroke="none"
              />
              <path
                d="M0 54L44 31 82 43 132 22 169 37 211 29 260 42 309 13 356 26 400 4"
                fill="none"
              />
            </svg>
          </div>
          <blockquote className="mt-5 max-w-md border-l-2 border-highlight pl-4 font-serif text-xl italic">
            “I do this every week. Could this report just land in my inbox?”
          </blockquote>
        </div>
        <div className="self-center">
          <fieldset>
            <legend className="landing-kicker mb-2 opacity-75">Choose a workflow</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {examples.map(({ label }, index) => (
                <Button
                  key={label}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={selected === index}
                  onClick={() => setSelected(index)}
                  className="rounded-none border-b-2 border-transparent px-0 hover:bg-transparent hover:text-highlight aria-pressed:border-highlight aria-pressed:text-highlight"
                >
                  {label}
                </Button>
              ))}
            </div>
          </fieldset>
          <div
            aria-live="polite"
            aria-atomic="true"
            className="mt-5 min-h-64 rounded-xl border border-current/20 bg-white/5 p-6"
          >
            <div key={example.label} className="landing-outcome">
              <p className="landing-kicker opacity-75">Instruction</p>
              <p className="mt-2 font-serif text-xl">{example.instruction}</p>
              <p className="landing-kicker mt-5 text-highlight">Example output</p>
              <h3 className="mt-2 text-lg font-semibold">{example.title}</h3>
              <div className="mt-1 text-sm leading-6 opacity-80">{example.result}</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
