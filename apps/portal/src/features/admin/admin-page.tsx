import { Link } from '@tanstack/react-router';
import { ArrowRight, LockKeyhole } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { PageHeading } from '@/components/portal/page-heading';
import { StatePanel } from '@/components/portal/state-panel';
import { SiteConfiguration } from '@/features/embeds/embeds-page';

interface AdminPageProps {
  expectedOrgId: string;
  workspaceName: string;
  isAdmin: boolean;
}

interface AdminAccessDeniedProps {
  workspaceName: string;
}

/**
 * Direct-link guard for members.
 *
 * This renders instead of the admin console, so the site list query, admin
 * forms, and invitation controls are never mounted for a role that cannot use
 * them. The server still rejects every write independently of this view.
 */
export function AdminAccessDenied({ workspaceName }: AdminAccessDeniedProps) {
  return (
    <div className="space-y-8">
      <PageHeading
        eyebrow={workspaceName}
        title="Sites"
        description="Site setup is limited to workspace owners and admins."
      />

      <StatePanel
        icon={LockKeyhole}
        titleAs="h2"
        title="You have member access"
        description="Ask an owner or admin to change your role if you need to register sites or invite teammates."
        action={
          <>
            <Button asChild>
              <Link to="/sessions">
                View sessions
                <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/workspace">View team</Link>
            </Button>
          </>
        }
      />
    </div>
  );
}

/**
 * Signed-in admin console.
 *
 * The route supplies the live `WorkspaceApp` snapshot, so the role gate and
 * labels come from the coherent active workspace rather than a cached profile
 * or token claim. `isAdmin` also controls presentation only; Convex and Better
 * Auth recheck the current membership for every tenant read and write.
 */
export function AdminPage({ expectedOrgId, workspaceName, isAdmin }: AdminPageProps) {
  if (!isAdmin) {
    return <AdminAccessDenied workspaceName={workspaceName} />;
  }

  return (
    <div className="space-y-6">
      <PageHeading
        eyebrow={workspaceName}
        title="Sites"
        description="Register the exact origins that load the recorder. Each site gets a publishable key and an install snippet."
      />

      <SiteConfiguration expectedOrgId={expectedOrgId} isAdmin={true} />
    </div>
  );
}
