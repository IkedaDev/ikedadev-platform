-- Rename legacy keycloak_user_id column to provider-agnostic external_user_id
ALTER TABLE clients
    RENAME COLUMN keycloak_user_id TO external_user_id;
