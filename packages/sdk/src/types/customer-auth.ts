export type CustomerAuthTokenPurpose = 'VERIFY_EMAIL' | 'RESET_PASSWORD' | 'LOGIN_OTP';

export type CustomerOAuthProviderName = 'google' | 'facebook' | (string & {});

export interface PublicOAuthProviderInfo {
  provider: CustomerOAuthProviderName;
  is_enabled: boolean;
}

export interface CustomerAuthPublicConfig {
  tenant_slug: string;
  tenant_name: string;
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  oauth_providers: PublicOAuthProviderInfo[];
}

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

export interface UpsertCustomerAuthConfigPayload {
  allow_self_registration: boolean;
  password_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  allowed_redirect_origins?: string[];
  access_token_ttl_seconds?: number;
  refresh_token_ttl_days?: number;
}

export interface CustomerOAuthProviderAdminView {
  id: string;
  tenant_id: string;
  provider: CustomerOAuthProviderName;
  is_enabled: boolean;
  client_id: string;
  has_client_secret: boolean;
  scopes: string[];
  extra_config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface UpsertCustomerOAuthProviderPayload {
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
  provider: CustomerOAuthProviderName;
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

export interface CustomerAuthTokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  customer: CustomerAccountView;
}

export interface CustomerOAuthStartResponse {
  authorization_url: string;
  state: string;
  expires_in: number;
}

export interface IssuedCustomerAuthDelivery {
  customer_account_id: string;
  email: string;
  full_name: string | null;
  code: string;
  purpose: CustomerAuthTokenPurpose;
  expires_at: string;
}

export interface CustomerAuthCodeRequestResponse {
  issued: boolean;
  delivery?: IssuedCustomerAuthDelivery;
}

export interface CustomerRegisterPayload {
  email: string;
  password: string;
  full_name?: string;
  metadata?: Record<string, unknown>;
}

export interface CustomerLoginPayload {
  email: string;
  password: string;
}

export interface CustomerOtpVerifyPayload {
  email: string;
  code: string;
}

export interface CustomerPasswordResetPayload {
  email: string;
  token: string;
  new_password: string;
}

export interface CustomerEmailVerifyPayload {
  email: string;
  token: string;
}

export interface CustomerOAuthStartPayload {
  redirect_uri: string;
}

export interface CustomerOAuthExchangePayload {
  code: string;
  state: string;
}

export interface UpdateCustomerProfilePayload {
  full_name?: string;
  avatar_url?: string;
  metadata?: Record<string, unknown>;
}

export interface AdminListCustomerAccountsParams {
  q?: string;
  is_active?: boolean;
  crm_client_id?: string;
  page?: number;
  limit?: number;
}

export interface AdminUpdateCustomerAccountPayload {
  is_active?: boolean;
  crm_client_id?: string | null;
  full_name?: string;
  metadata?: Record<string, unknown>;
}

export interface RevokeCustomerSessionsResult {
  revoked_sessions: number;
}
