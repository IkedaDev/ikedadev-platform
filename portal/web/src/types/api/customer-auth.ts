export type CustomerOAuthProviderKey = 'google' | 'facebook';

export interface CustomerAuthConfig {
  tenant_id: string;
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  allowed_redirect_origins: string[];
  access_token_ttl_seconds: number;
  refresh_token_ttl_days: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerAuthConfigCommand {
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  allowed_redirect_origins: string[];
  access_token_ttl_seconds: number;
  refresh_token_ttl_days: number;
}

export interface CustomerOAuthProviderAdminView {
  id: string;
  tenant_id: string;
  provider: string;
  is_enabled: boolean;
  client_id: string;
  has_client_secret: boolean;
  scopes: string[];
  extra_config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerOAuthProviderCommand {
  is_enabled: boolean;
  client_id: string;
  client_secret?: string;
  scopes?: string[];
  extra_config?: Record<string, unknown>;
}

export interface CustomerIdentity {
  id: string;
  tenant_id: string;
  customer_account_id: string;
  provider: string;
  provider_subject: string;
  provider_email: string | null;
  email_verified: boolean;
  linked_at: string;
}

export interface CustomerAccountView {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  email_verified_at: string | null;
  is_active: boolean;
  crm_client_id: string | null;
  has_password: boolean;
  metadata: Record<string, unknown>;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  identities: CustomerIdentity[];
}

export interface AdminListCustomerAccountsParams {
  q?: string;
  is_active?: boolean;
  crm_client_id?: string;
  page?: number;
  limit?: number;
}

export interface AdminUpdateCustomerAccountCommand {
  is_active?: boolean;
  crm_client_id?: string | null;
  full_name?: string;
  metadata?: Record<string, unknown>;
}

export interface AdminCreateCustomerAccountCommand {
  email: string;
  full_name?: string;
  crm_client_id?: string;
  send_activation_email?: boolean;
  generate_activation_link?: boolean;
  activation_origin?: string;
}

export interface AdminCreateCustomerAccountResult {
  account: CustomerAccountView;
  email_sent: boolean;
  email_warning: string | null;
  activation_url?: string;
  expires_at?: string;
}

export interface AdminIssueActivationLinkCommand {
  send_email?: boolean;
  generate_link?: boolean;
  activation_origin?: string;
}

export interface AdminIssueActivationLinkResult {
  email_sent: boolean;
  email_warning: string | null;
  activation_url?: string;
  expires_at: string;
}

export interface RevokeCustomerSessionsResult {
  revoked_sessions: number;
}
