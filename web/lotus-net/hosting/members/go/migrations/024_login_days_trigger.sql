-- Start recording sign-in days. See migration 023.
CREATE OR REPLACE TRIGGER sessions_record_login_day AFTER INSERT ON citizens.sessions
    FOR EACH ROW EXECUTE FUNCTION citizens.record_login_day();
