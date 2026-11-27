import { TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BrandWordmark } from '@/features/portal/brand';

interface SetupNoticeProps {
  missing: string[];
}

/**
 * Rendered before the Better Auth / Convex providers when the portal
 * environment is incomplete. This keeps a misconfigured development server
 * from crashing on a blank screen, and never prints an environment value.
 */
export function SetupNotice({ missing }: SetupNoticeProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-4 py-12 sm:px-6">
        <BrandWordmark />

        <Card className="border-border/80 shadow-sm">
          <CardHeader className="gap-3">
            <div className="flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <TriangleAlert aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-2xl">Portal configuration needed</CardTitle>
            <CardDescription className="max-w-xl text-sm leading-6">
              The portal is running without its public Convex deployment settings. Add the missing
              values to <code className="font-mono text-xs">apps/portal/.env.local</code> and
              restart the dev server.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert variant="warning">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>Missing environment</AlertTitle>
              <AlertDescription>
                <ul className="mt-1 list-disc space-y-1 pl-4 font-mono text-xs">
                  {missing.map((name) => (
                    <li key={name}>{name}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>

            <div className="rounded-lg border border-border bg-muted/50 px-4 py-3 text-xs leading-6 text-muted-foreground">
              <p className="font-medium text-foreground">Public deployment metadata only.</p>
              <p>
                <code className="font-mono">VITE_CONVEX_URL</code> and{' '}
                <code className="font-mono">VITE_CONVEX_SITE_URL</code> are public Convex URLs, not
                secrets. The Better Auth secret, database credentials, and email settings belong to
                the Convex deployment environment, never to a{' '}
                <code className="font-mono">VITE_</code> variable or client code.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
