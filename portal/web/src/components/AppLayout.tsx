import { ArrowLeft, Building2, Eye } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { formatPrimaryRoleLabel } from '../auth/permissions';
import type { AuthUser, BffHealth, ViewAsSessionState } from '../types/api';
import { Button } from '../ui';
import { Sidebar, type NavSection } from './Sidebar';
import { Topbar } from './Topbar';

export interface AppLayoutProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  user: AuthUser;
  viewAs?: ViewAsSessionState | null;
  onLogout: () => void;
  onChangePassword: () => void;
  onExitImpersonation?: () => void;
  exitingImpersonation?: boolean;
  onExitViewAs?: () => void;
  exitingViewAs?: boolean;
  health: BffHealth | null;
  healthLoading: boolean;
  onRefreshHealth: () => void;
  children: ReactNode;
}

export function AppLayout({
  active,
  onSelect,
  user,
  viewAs = null,
  onLogout,
  onChangePassword,
  onExitImpersonation,
  exitingImpersonation = false,
  onExitViewAs,
  exitingViewAs = false,
  health,
  healthLoading,
  onRefreshHealth,
  children,
}: AppLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const impersonating = user.impersonating_tenant;
  const viewAsRoleLabel = viewAs ? formatPrimaryRoleLabel(viewAs.targetUser.roles) : '';

  return (
    <div className="app-shell">
      <Sidebar
        active={active}
        user={user}
        onSelect={onSelect}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        health={health}
        healthLoading={healthLoading}
        onRefreshHealth={onRefreshHealth}
      />
      <div className="app-main">
        <Topbar
          active={active}
          user={user}
          viewAsActive={Boolean(viewAs?.active)}
          onSelect={onSelect}
          onLogout={onLogout}
          onChangePassword={onChangePassword}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />
        {impersonating && (
          <div className="impersonation-banner" role="status" aria-live="polite">
            <div className="impersonation-banner-info">
              <Building2 size={16} aria-hidden="true" />
              <span>
                Operando en <strong>{impersonating.name}</strong>{' '}
                <code className="platform-slug-code">{impersonating.slug}</code>
              </span>
            </div>
            {onExitImpersonation && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<ArrowLeft size={14} />}
                isLoading={exitingImpersonation}
                onClick={onExitImpersonation}
              >
                Volver a mi negocio
              </Button>
            )}
          </div>
        )}
        {viewAs?.active && (
          <div className="view-as-banner" role="status" aria-live="polite">
            <div className="view-as-banner-info">
              <Eye size={16} className="view-as-banner-icon" aria-hidden="true" />
              <div className="view-as-banner-meta">
                <span>
                  Viendo como: <strong>{viewAs.targetUser.fullName}</strong> ({viewAsRoleLabel}) ·{' '}
                  <span className="view-as-readonly-pill">Solo lectura</span>
                </span>
                <span className="view-as-banner-email">{viewAs.targetUser.email}</span>
              </div>
            </div>
            {onExitViewAs && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={<ArrowLeft size={14} />}
                isLoading={exitingViewAs}
                onClick={onExitViewAs}
              >
                Volver a mi cuenta
              </Button>
            )}
          </div>
        )}
        <main className="page-container">{children}</main>
      </div>
    </div>
  );
}
