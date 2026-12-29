-- Run once as the PostgreSQL owner after db/northwind.sql.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS app_users (
  username text PRIMARY KEY,
  password_hash text NOT NULL
);

CREATE OR REPLACE FUNCTION check_login(p_username text, p_password text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app_users
    WHERE username = p_username
      AND password_hash = crypt(p_password, password_hash)
  );
$$;

-- Replace CHANGE_ME_USERNAME and CHANGE_ME_PASSWORD before running.
INSERT INTO app_users (username, password_hash)
VALUES ('CHANGE_ME_USERNAME', crypt('CHANGE_ME_PASSWORD', gen_salt('bf')))
ON CONFLICT (username) DO UPDATE
SET password_hash = EXCLUDED.password_hash;