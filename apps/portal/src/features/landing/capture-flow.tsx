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
    label: 'Walkthrough',
    instruction: 'Write the steps a teammate needs to repeat this export.',
    title: 'Export a rolling 30-day traffic report',
    result: 'Open Traffic overview. Set the date range to Last 30 days, then select Export CSV.',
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
      <div className="landing-shell grid gap-10 py-16 lg:grid-cols-2 lg:gap-16 lg:py-20">
        <div>
          <p className="landing-kicker text-highlight">02 / Custom automations</p>
          <h2
            id="flow-title"
            className="mt-4 max-w-[15ch] font-serif text-5xl leading-[1.04] tracking-tight sm:text-6xl"
          >
            One recording. <em>Your instructions.</em>
          </h2>
          <p className="mt-5 max-w-sm text-sm leading-6 opacity-80">
            A teammate exports a traffic report and leaves a note. Choose an instruction to see what
            an agent could do with that same session.
          </p>
          <blockquote className="mt-5 max-w-md border-l-2 border-highlight pl-4 font-serif text-xl italic">
            “I do this every week. Could this report just land in my inbox?”
          </blockquote>
        </div>
        <div className="self-center">
          <fieldset>
            <legend className="landing-kicker mb-2 opacity-75">Choose a workflow</legend>
            <div className="flex flex-wrap gap-4">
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
            className="mt-5 min-h-28 border-t border-current/20 pt-4"
          >
            <p className="landing-kicker opacity-75">Instruction</p>
            <p className="mt-2 font-serif text-xl">{example.instruction}</p>
            <p className="landing-kicker mt-5 text-highlight">Example output</p>
            <h3 className="mt-2 text-lg font-semibold">{example.title}</h3>
            <p className="mt-1 text-sm leading-6 opacity-80">{example.result}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
