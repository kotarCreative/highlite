import { Link } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { ArrowLeft, RefreshCw, TriangleAlert } from 'lucide-react';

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
            <CardTitle className="font-serif text-2xl">This page couldn’t load</CardTitle>
            <CardDescription className="max-w-xl text-sm leading-6">
              Something went wrong while loading it. Try again, or reload to start fresh.
            </CardDescription>
          </CardHeader>
          <CardContent>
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
                Reload page
              </Button>
              <Button asChild variant="ghost">
                <Link to="/">
                  <ArrowLeft aria-hidden="true" className="size-4" />
                  Go home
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
            <CardDescription>Check the link, or head back to the start.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild>
              <Link to="/">
                <ArrowLeft aria-hidden="true" className="size-4" />
                Go home
              </Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
