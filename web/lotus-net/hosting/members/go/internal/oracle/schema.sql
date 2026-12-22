CREATE TABLE IF NOT EXISTS public.oracle_samples (
    series TEXT NOT NULL,
    observed_at BIGINT NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (series, observed_at)
);

CREATE INDEX IF NOT EXISTS idx_oracle_samples_series_time
    ON public.oracle_samples (series, observed_at DESC);
