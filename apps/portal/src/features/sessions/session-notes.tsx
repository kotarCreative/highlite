import { FileText, MessagesSquare } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * Summary and comments are displayed as preformatted plain text.
 * No markdown, HTML, or link parsing is applied to either field.
 */
export function SessionSummaryCard({ summary }: { summary?: string }) {
  const text = summary?.trim();

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-serif text-lg">
          <FileText aria-hidden="true" className="size-4 text-muted-foreground" />
          Summary
        </CardTitle>
      </CardHeader>
      <CardContent>
        {text ? (
          <p className="max-w-3xl text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
            {text}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">No summary was included.</p>
        )}
      </CardContent>
    </Card>
  );
}

export function SessionCommentsCard({ comments }: { comments?: string }) {
  const text = comments?.trim();
  if (!text) return null;

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 font-serif text-lg">
          <MessagesSquare aria-hidden="true" className="size-4 text-muted-foreground" />
          Comments
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="max-w-3xl text-sm leading-6 break-words whitespace-pre-wrap text-foreground">
          {text}
        </p>
      </CardContent>
    </Card>
  );
}
