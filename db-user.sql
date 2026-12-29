-- Database owner/admin se ek dafa chalayein. Password badal lein.
CREATE ROLE mcp_app LOGIN PASSWORD 'CHANGE_ME';
GRANT USAGE ON SCHEMA public TO mcp_app;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO mcp_app;
REVOKE ALL ON app_users FROM PUBLIC, mcp_app;
GRANT INSERT ON customers, orders, order_details TO mcp_app;
GRANT UPDATE (phone) ON customers TO mcp_app;
GRANT UPDATE (units_in_stock) ON products TO mcp_app;
ALTER FUNCTION check_login(text, text) SECURITY DEFINER SET search_path = public, pg_temp;
GRANT EXECUTE ON FUNCTION check_login(text, text) TO mcp_app;
