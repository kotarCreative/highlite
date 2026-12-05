import {
  ArrowRight,
  BarChart3,
  Check,
  Circle,
  FileText,
  MousePointer2,
  Play,
  RotateCcw,
  ShoppingBag,
  Square,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';

type Step = {
  action: string;
  caption: string;
  item?: string;
  detail?: string;
  value?: string;
};

type Example = {
  id: 'shop' | 'dashboard' | 'docs';
  icon: typeof ShoppingBag;
  label: string;
  site: string;
  url: string;
  title: string;
  kind: string;
  item: string;
  detail: string;
  value: string;
  recordingTitle: string;
  annotation: string;
  steps: readonly Step[];
};

const examples: readonly Example[] = [
  {
    id: 'shop',
    icon: ShoppingBag,
    label: 'Shop',
    site: 'Sunday Supply',
    url: 'sunday.example/checkout',
    title: 'Your checkout',
    kind: 'Bug',
    item: 'Everyday Tote',
    detail: 'Canvas / Oat · Qty 1',
    value: '$24.00',
    recordingTitle: 'Free shipping adds a charge',
    annotation: 'Free shipping should keep the total at $24.00.',
    steps: [
      {
        action: 'Apply free shipping',
        caption: 'Total changed from $24.00 to $32.00',
        detail: 'Canvas / Oat · +$8.00 shipping',
        value: '$32.00',
      },
      {
        action: 'Add expected total note',
        caption: 'Annotation added: expected $24.00',
      },
    ],
  },
  {
    id: 'dashboard',
    icon: BarChart3,
    label: 'Dashboard',
    site: 'Orbit Analytics',
    url: 'orbit.example/reports',
    title: 'Traffic overview',
    kind: 'Feature request',
    item: 'Unique visitors',
    detail: 'Last 7 days · All channels',
    value: '12,408',
    recordingTitle: 'Weekly report request',
    annotation: 'Email this report every Monday morning instead of exporting it by hand.',
    steps: [
      {
        action: 'Set range to last 30 days',
        caption: 'Range set to Last 30 days',
        detail: 'Last 30 days · All channels',
        value: '48,912',
      },
      {
        action: 'Export CSV',
        caption: 'Exported traffic-report.csv',
        item: 'traffic-report.csv',
        detail: 'CSV export · Last 30 days',
      },
      {
        action: 'Add weekly email note',
        caption: 'Annotation added: weekly email',
      },
    ],
  },
  {
    id: 'docs',
    icon: FileText,
    label: 'Docs',
    site: 'Fieldnotes',
    url: 'fieldnotes.example/docs',
    title: 'Getting started',
    kind: 'Walkthrough',
    item: 'Install the CLI',
    detail: 'Quickstart · Step 01',
    value: 'v2.4',
    recordingTitle: 'CLI quickstart walkthrough',
    annotation: 'The quickstart works end to end when the install guide is open.',
    steps: [
      {
        action: 'Open install guide',
        caption: 'Opened the install guide',
        detail: 'Install guide · Step 02',
      },
      {
        action: 'Add walkthrough note',
        caption: 'Annotation added: walkthrough complete',
      },
    ],
  },
];

type Phase = 'ready' | 'recording' | 'queued' | 'preview';

const controls = {
  ready: { label: 'Start demo recording', icon: Play, next: 'recording' },
  recording: { label: 'Stop & upload', icon: Square, next: 'queued' },
  queued: { label: 'View sample recording', icon: ArrowRight, next: 'preview' },
  preview: { label: 'Reset demo', icon: RotateCcw, next: 'ready' },
} satisfies Record<Phase, { label: string; icon: typeof Play; next: Phase }>;

function DemoSession({ example }: { example: Example }) {
  const [phase, setPhase] = useState<Phase>('ready');
  const [stepIndex, setStepIndex] = useState(0);
  const { icon: ActionIcon, label, next } = controls[phase];
  const { icon: SiteIcon } = example;
  const showResult = phase === 'preview';
  const nextStep = example.steps[stepIndex];
  const lastStep = example.steps[stepIndex - 1];
  const item = lastStep?.item ?? example.item;
  const detail = lastStep?.detail ?? example.detail;
  const value = lastStep?.value ?? example.value;

  return (
    <div className="landing-browser overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-3 border-b bg-muted/45 px-4 py-3">
        <span aria-hidden="true" className="flex gap-1.5">
          <i className="size-2 rounded-full bg-highlight-orange" />
          <i className="size-2 rounded-full bg-highlight" />
          <i className="size-2 rounded-full bg-foreground/25" />
        </span>
        <span className="min-w-0 flex-1 truncate rounded border bg-card px-2 py-1 text-center font-mono text-[0.625rem] text-muted-foreground">
          {example.url}
        </span>
      </div>
      <div className="landing-demo-page px-4 pt-4 pb-5 sm:px-6" data-example={example.id}>
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <SiteIcon aria-hidden="true" className="size-4" />
            {example.site}
          </p>
        </div>
        {showResult ? (
          <article className="landing-demo-annotation mt-4 border-t pt-4">
            <p className="landing-kicker">Sample recording · {example.kind}</p>
            <h3 className="mt-2 font-serif text-2xl tracking-tight">{example.recordingTitle}</h3>
            <p className="landing-kicker mt-4 text-muted-foreground">Annotation</p>
            <blockquote className="mt-1 border-l-2 border-foreground/20 pl-3 text-sm leading-6 italic">
              “{example.annotation}”
            </blockquote>
            <ol className="mt-4 space-y-2 text-xs leading-5">
              {example.steps.map((step, index) => (
                <li key={step.action} className="flex gap-3">
                  <span className="font-mono text-[0.625rem] text-muted-foreground">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span>{step.caption}</span>
                </li>
              ))}
            </ol>
          </article>
        ) : (
          <>
            <h3 className="mt-4 font-serif text-2xl tracking-tight">{example.title}</h3>
            <div className="mt-3 flex items-center gap-3 border-y py-4">
              <span className="landing-demo-tile grid size-10 shrink-0 place-items-center rounded-md">
                <SiteIcon aria-hidden="true" className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{item}</p>
                <p className="text-xs text-muted-foreground">{detail}</p>
              </div>
              <span
                data-changed={value !== example.value}
                className="landing-demo-value shrink-0 font-mono text-base font-semibold tabular-nums"
              >
                {value}
              </span>
            </div>
            <div className="mt-3 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
              {nextStep ? (
                <Button
                  type="button"
                  size="sm"
                  variant={phase === 'recording' ? 'highlight' : 'outline'}
                  disabled={phase !== 'recording'}
                  onClick={() => setStepIndex((index) => index + 1)}
                >
                  <MousePointer2 aria-hidden="true" />
                  {nextStep.action}
                </Button>
              ) : (
                <span className="flex items-center gap-1.5 text-xs font-medium">
                  <Check aria-hidden="true" className="size-3 text-success" /> Annotation added
                </span>
              )}
              <span role="status" className="text-xs font-medium">
                {nextStep ? '' : `“${example.annotation}”`}
              </span>
            </div>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
        <div role="status" className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
          {phase === 'ready' && 'Ready to capture'}
          {phase === 'recording' && (
            <span className="flex items-center gap-1.5">
              <Circle
                aria-hidden="true"
                className="landing-record-dot size-2 fill-destructive text-destructive"
              />{' '}
              {stepIndex === 0 ? 'Try the highlighted action' : lastStep?.caption}
            </span>
          )}
          {phase === 'queued' && (
            <span className="flex items-center gap-1.5">
              <Check aria-hidden="true" className="size-3 text-success" /> Capture queued
            </span>
          )}
          {phase === 'preview' && 'Sample recording ready'}
        </div>
        <Button
          type="button"
          size="sm"
          variant="highlight"
          disabled={phase === 'recording' && nextStep !== undefined}
          onClick={() => {
            if (phase === 'preview') setStepIndex(0);
            setPhase(next);
          }}
        >
          <ActionIcon aria-hidden="true" />
          {label}
        </Button>
      </div>
    </div>
  );
}

export function DemoBrowser() {
  const defaultExampleId = 'dashboard' satisfies Example['id'];
  const [selected, setSelected] = useState<Example['id']>(defaultExampleId);
  const example = examples.find((item) => item.id === selected) ?? examples[0];

  return (
    <section id="playground" aria-labelledby="playground-title" className="min-w-0 scroll-mt-6">
      <p className="landing-kicker text-muted-foreground">01 / Interactive demo</p>
      <h2 id="playground-title" className="my-3 font-serif text-3xl tracking-tight">
        Pick a moment to capture.
      </h2>
      <div role="group" aria-label="Demo site" className="mb-3 flex flex-wrap gap-1.5">
        {examples.map(({ id, icon: Icon, label }) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-none border-b-2 border-transparent aria-pressed:border-foreground"
            aria-pressed={id === selected}
            onClick={() => setSelected(id)}
          >
            <Icon aria-hidden="true" />
            {label}
          </Button>
        ))}
      </div>
      <DemoSession key={example.id} example={example} />
    </section>
  );
}
