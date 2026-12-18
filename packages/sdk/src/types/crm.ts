/**
 * Multi-tenant CRM client entity (`services/crm-api`).
 */
export interface CrmClient {
  id: string;
  tenant_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  tax_id: string | null;
  address: string | null;
  notes: string | null;
  external_user_id: string | null;
  is_active: boolean;
  tags: string[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/**
 * Payload for `POST /v1/clients`.
 */
export interface CreateCrmClientPayload {
  full_name: string;
  email?: string | null;
  phone?: string | null;
  tax_id?: string | null;
  address?: string | null;
  notes?: string | null;
  external_user_id?: string | null;
  is_active?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
}
