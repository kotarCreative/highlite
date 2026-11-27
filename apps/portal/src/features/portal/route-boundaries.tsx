import { Link } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { ArrowLeft, RefreshCw, TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BrandWordmark } from '@/features/portal/brand';

/**
 * Route-level fallback for unexpected render errors.
 *
 * Raw error text can include upstream details, so the UI shows a fixed message
 * and points at a reload. The route still renders inside the app document.
 */
export function RouteErrorScreen({ reset }: ErrorComponentProps) {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-4 py-12 sm:px-6">
        <BrandWordmark />
        <Card className="border-border/80 shadow-sm">
          <CardHeader className="gap-3">
            <div className="flex size-10 items-center justify-center rounded-full bg-secondary text-muted-foreground">
              <TriangleAlert aria-hidden="true" className="size-5" />
            </div>
            <CardTitle className="font-serif text-2xl">This view couldn’t load</CardTitle>
            <CardDescription className="max-w-xl text-sm leading-6">
              The portal hit an unexpected problem. Reloading rebuilds the signed session and the
              active workspace; no workspace data is shown in the meantime.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Alert>
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>Nothing was changed</AlertTitle>
              <AlertDescription>
                Tenant writes require a signed server request. This page error did not submit one.
              </AlertDescription>
            </Alert>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={() => {
                  reset();
                }}
              >
                <RefreshCw aria-hidden="true" className="size-4" />
                Try again
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  window.location.reload();
                }}
              >
                Reload portal
              </Button>
              <Button asChild variant="ghost">
                <Link to="/">
                  <ArrowLeft aria-hidden="true" className="size-4" />
                  Back to portal
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function RouteNotFoundScreen() {
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-8 px-4 py-12 sm:px-6">
        <BrandWordmark />
        <Card className="border-border/80 shadow-sm">
          <CardHeader className="gap-3">
            <CardTitle className="font-serif text-2xl">That page doesn’t exist</CardTitle>
            <CardDescription>
              Check the link, or return to the portal to open an embed or team workspace.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link to="/">
                <ArrowLeft aria-hidden="true" className="size-4" />
                Back to portal
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
