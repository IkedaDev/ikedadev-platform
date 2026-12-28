import {
  Activity,
  Boxes,
  Building2,
  CalendarClock,
  CreditCard,
  FileText,
  Globe,
  Image as ImageIcon,
  Images,
  LayoutDashboard,
  Mail,
  Package,
  Receipt,
  RefreshCw,
  Rocket,
  Settings,
  ShieldCheck,
  Tag,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import { canAccessSection } from '../auth/permissions';
import { useTheme } from '../context/ThemeProvider';
import type { AuthUser, BffHealth, TenantFeatures } from '../types/api';
import { BrandLogo, Button, useBodyScrollLock } from '../ui';

export type NavSection =
  | 'dashboard'
  | 'clients'
  | 'catalog'
  | 'inventory'
  | 'bookings'
  | 'billing'
  | 'offers'
  | 'notifications'
  | 'content'
  | 'site-sections'
  | 'gallery'
  | 'media'
  | 'telemetry'
  | 'identity'
  | 'customer-auth'
  | 'publishing'
  | 'settings'
  | 'my-plan'
  | 'platform-tenants'
  | 'platform-billing'
  | 'platform-notifications';

export interface NavItemConfig {
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
  featureKey?: keyof TenantFeatures;
  section: 'main' | 'web' | 'admin' | 'platform';
}

export const NAV_ITEMS: NavItemConfig[] = [
  // Operación
  { id: 'dashboard', label: 'Inicio', icon: LayoutDashboard, section: 'main' },
  {
    id: 'bookings',
    label: 'Agenda y Reservas',
    icon: CalendarClock,
    featureKey: 'bookings',
    section: 'main',
  },
  { id: 'clients', label: 'Clientes', icon: Users, featureKey: 'crm', section: 'main' },
  { id: 'catalog', label: 'Catálogo', icon: Package, featureKey: 'catalog', section: 'main' },
  { id: 'inventory', label: 'Inventario', icon: Boxes, featureKey: 'inventory', section: 'main' },
  { id: 'offers', label: 'Ofertas', icon: Tag, featureKey: 'offers', section: 'main' },
  {
    id: 'billing',
    label: 'Cobros y Suscripciones',
    icon: CreditCard,
    featureKey: 'billing',
    section: 'main',
  },

  // Sitio Web y Contenido
  {
    id: 'site-sections',
    label: 'Mi Sitio Web',
    icon: Globe,
    featureKey: 'site_sections',
    section: 'web',
  },
  {
    id: 'content',
    label: 'Blog',
    icon: FileText,
    featureKey: 'blog',
    section: 'web',
  },
  {
    id: 'gallery',
    label: 'Galería',
    icon: Images,
    featureKey: 'gallery',
    section: 'web',
  },
  {
    id: 'media',
    label: 'Biblioteca de Medios',
    icon: ImageIcon,
    section: 'web',
  },

  // Administración
  {
    id: 'notifications',
    label: 'Notificaciones',
    icon: Mail,
    featureKey: 'notifications',
    section: 'admin',
  },
  { id: 'identity', label: 'Equipo y Accesos', icon: ShieldCheck, section: 'admin' },
  {
    id: 'customer-auth',
    label: 'Acceso Clientes',
    icon: UserCheck,
    featureKey: 'customer_auth',
    section: 'admin',
  },
  { id: 'publishing', label: 'Publicación Web', icon: Rocket, section: 'admin' },
  {
    id: 'telemetry',
    label: 'Actividad',
    icon: Activity,
    featureKey: 'telemetry',
    section: 'admin',
  },
  { id: 'settings', label: 'Ajustes', icon: Settings, section: 'admin' },
  { id: 'my-plan', label: 'Mi Plan', icon: CreditCard, section: 'admin' },

  // Plataforma
  { id: 'platform-tenants', label: 'Negocios', icon: Building2, section: 'platform' },
  { id: 'platform-billing', label: 'Facturación SaaS', icon: Receipt, section: 'platform' },
  {
    id: 'platform-notifications',
    label: 'Notificaciones Globales',
    icon: Mail,
    section: 'platform',
  },
];

export interface SidebarProps {
  active: NavSection;
  user: AuthUser;
  onSelect: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  health: BffHealth | null;
  healthLoading: boolean;
  onRefreshHealth: () => void;
}

export function Sidebar({
  active,
  user,
  onSelect,
  mobileOpen,
  onCloseMobile,
  health,
  healthLoading,
  onRefreshHealth,
}: SidebarProps) {
  const { settings, tenantMeta } = useTheme();
  const { branding, features } = settings;

  useBodyScrollLock(mobileOpen);

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const displayName = branding.displayName?.trim() || 'Kropy';
  const visibleItems = NAV_ITEMS.filter((item) =>
    canAccessSection(user, item.id, features, health),
  );
  const mainItems = visibleItems.filter((item) => item.section === 'main');
  const webItems = visibleItems.filter((item) => item.section === 'web');
  const adminItems = visibleItems.filter((item) => item.section === 'admin');
  const platformItems = visibleItems.filter((item) => item.section === 'platform');

  const statusClass = !health ? 'offline' : health.status === 'healthy' ? 'ok' : 'degraded';
  const statusLabel = !health
    ? 'Sin conexión'
    : health.status === 'healthy'
      ? 'Sistemas 100% operativos'
      : 'Servicio con intermitencias';

  const handleSelect = (section: NavSection) => {
    onSelect(section);
    onCloseMobile();
  };

  return (
    <>
      <div
        className={`sidebar-backdrop ${mobileOpen ? 'is-open' : ''}`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside className={`sidebar ${mobileOpen ? 'is-open' : ''}`} aria-label="Navegación principal">
        <div className="sidebar-header">
          <div className="sidebar-brand">
            <BrandLogo logoUrl={branding.logoUrl} name={displayName} className="brand-mark" />
            <div className="brand-meta">
              <div className="brand-title">{displayName}</div>
              <div className="brand-subtitle">{tenantMeta?.name || 'Portal de gestión'}</div>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="sidebar-close-btn"
            icon={<X size={18} />}
            onClick={onCloseMobile}
            aria-label="Cerrar menú"
          />
        </div>

        <nav className="sidebar-nav">
          {mainItems.length > 0 && (
            <>
              <div className="sidebar-section-label">Operación</div>
              {mainItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${active === item.id ? 'active' : ''}`}
                    onClick={() => handleSelect(item.id)}
                  >
                    <Icon size={18} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}

          {webItems.length > 0 && (
            <>
              <div className="sidebar-section-label">Sitio Web y Contenido</div>
              {webItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${active === item.id ? 'active' : ''}`}
                    onClick={() => handleSelect(item.id)}
                  >
                    <Icon size={18} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}

          {adminItems.length > 0 && (
            <>
              <div className="sidebar-section-label">Administración</div>
              {adminItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${active === item.id ? 'active' : ''}`}
                    onClick={() => handleSelect(item.id)}
                  >
                    <Icon size={18} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}

          {platformItems.length > 0 && (
            <>
              <div className="sidebar-section-label">Plataforma</div>
              {platformItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${active === item.id ? 'active' : ''}`}
                    onClick={() => handleSelect(item.id)}
                  >
                    <Icon size={18} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </>
          )}
        </nav>

        <div className="sidebar-footer">
          <div className="status-pill-footer">
            <span className="health-status-label">
              <span className={`health-dot ${statusClass}`} />
              <span>{statusLabel}</span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw size={13} className={healthLoading ? 'btn-spinner' : ''} />}
              onClick={onRefreshHealth}
              disabled={healthLoading}
              title="Actualizar estado del servicio"
              aria-label="Actualizar estado del servicio"
            />
          </div>
        </div>
      </aside>
    </>
  );
}
