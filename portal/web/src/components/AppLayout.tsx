import { ArrowLeft, Building2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { AuthUser, BffHealth } from '../types/api';
import { Button } from '../ui';
import { Sidebar, type NavSection } from './Sidebar';
import { Topbar } from './Topbar';

export interface AppLayoutProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  user: AuthUser;
  onLogout: () => void;
  onChangePassword: () => void;
  onExitImpersonation?: () => void;
  exitingImpersonation?: boolean;
  health: BffHealth | null;
  healthLoading: boolean;
  onRefreshHealth: () => void;
  children: ReactNode;
}

export function AppLayout({
  active,
  onSelect,
  user,
  onLogout,
  onChangePassword,
  onExitImpersonation,
  exitingImpersonation = false,
  health,
  healthLoading,
  onRefreshHealth,
  children,
}: AppLayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const impersonating = user.impersonating_tenant;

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
        <main className="page-container">{children}</main>
      </div>
    </div>
  );
}
