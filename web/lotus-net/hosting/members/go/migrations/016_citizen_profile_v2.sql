ALTER TABLE citizens.profiles
    ADD COLUMN IF NOT EXISTS avatar_mode text NOT NULL DEFAULT 'lotus',
    ADD COLUMN IF NOT EXISTS avatar_data text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS back_mode text NOT NULL DEFAULT 'standard',
    ADD COLUMN IF NOT EXISTS card_tagline text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS accepts_xpi boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS show_stamps boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'profiles_avatar_mode_check'
    ) THEN
        ALTER TABLE citizens.profiles
            ADD CONSTRAINT profiles_avatar_mode_check
            CHECK (avatar_mode IN ('lotus', 'gravatar', 'upload'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'profiles_avatar_data_length_check'
    ) THEN
        ALTER TABLE citizens.profiles
            ADD CONSTRAINT profiles_avatar_data_length_check
            CHECK (char_length(avatar_data) <= 90000);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'profiles_back_mode_check'
    ) THEN
        ALTER TABLE citizens.profiles
            ADD CONSTRAINT profiles_back_mode_check
            CHECK (back_mode IN ('standard', 'handout'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'profiles_card_tagline_length_check'
    ) THEN
        ALTER TABLE citizens.profiles
            ADD CONSTRAINT profiles_card_tagline_length_check
            CHECK (char_length(card_tagline) <= 90);
    END IF;
END
$$;
