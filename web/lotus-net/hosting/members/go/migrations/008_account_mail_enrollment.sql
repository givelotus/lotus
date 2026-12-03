ALTER TABLE citizens.account_mail_queue
    DROP CONSTRAINT account_mail_queue_kind_check,
    ADD CONSTRAINT account_mail_queue_kind_check
        CHECK (kind IN ('verification', 'password-reset', 'enrollment'));
