import type { EffectiveFeatures, Permission } from '../../auth/permissions';

export interface CustomerAuthVisibilityInput {
  effectiveFeatures: Pick<EffectiveFeatures, 'customer_auth' | 'notifications' | 'crm'>;
  can: (permission: Permission) => boolean;
  allowedOrigins?: readonly string[];
  passwordEnabled?: boolean;
}

export interface CustomerAuthUiCapabilities {
  /** Whether any GET /api/customer-auth/* request is allowed. Strictly false if customer_auth is off. */
  canQueryCustomerAuth: boolean;
  /** Whether creating accounts or re-issuing activation links is allowed. Strictly false if customer_auth is off. */
  canCreateCustomerAccount: boolean;
  /** Whether the CRM client selector can be rendered/queried inside the creation drawer. */
  canSelectCrmClient: boolean;
  /** Whether password activation flows (email or link) are enabled in tenant config. */
  canUsePasswordActivation: boolean;
  /** Whether sending activation email is enabled (requires notifications module + notifications:send + password_enabled + origins). */
  canSendActivationEmail: boolean;
  /** Whether generating a copyable activation link is enabled (requires password_enabled + origins). */
  canGenerateActivationLink: boolean;
  /** Whether the contextual B2C block in Client360Drawer should be rendered at all. */
  canShowCrmCustomerAuthSection: boolean;
}

export function resolveCustomerAuthUiCapabilities(
  input: CustomerAuthVisibilityInput,
): CustomerAuthUiCapabilities {
  const { effectiveFeatures, can, allowedOrigins = [], passwordEnabled = true } = input;

  if (!effectiveFeatures.customer_auth) {
    return {
      canQueryCustomerAuth: false,
      canCreateCustomerAccount: false,
      canSelectCrmClient: false,
      canUsePasswordActivation: false,
      canSendActivationEmail: false,
      canGenerateActivationLink: false,
      canShowCrmCustomerAuthSection: false,
    };
  }

  const canQueryCustomerAuth = can('customer_auth:read');
  const canCreateCustomerAccount = can('customer_auth:write');
  const hasOrigins = allowedOrigins.length > 0;
  const canUsePasswordActivation = canCreateCustomerAccount && passwordEnabled;

  return {
    canQueryCustomerAuth,
    canCreateCustomerAccount,
    canSelectCrmClient: canCreateCustomerAccount && effectiveFeatures.crm && can('crm:read'),
    canUsePasswordActivation,
    canSendActivationEmail:
      canUsePasswordActivation &&
      hasOrigins &&
      effectiveFeatures.notifications &&
      can('notifications:send'),
    canGenerateActivationLink: canUsePasswordActivation && hasOrigins,
    canShowCrmCustomerAuthSection: canQueryCustomerAuth || canCreateCustomerAccount,
  };
}
