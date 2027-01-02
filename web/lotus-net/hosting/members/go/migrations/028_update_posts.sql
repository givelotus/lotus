-- Lotus Updates: the posts of lotus.net/updates/, its feed and the update
-- emails. summary and body are Markdown; the account service is the only thing
-- that turns them into HTML. slug is the anchor of a post on the page, so
-- changing one breaks links to it.
-- The table and the posts that were on the site before it are made together,
-- once. A later deploy finds the table and leaves every post as its author
-- last saved it, and every deleted post deleted.
DO $once$
BEGIN
    IF to_regclass('citizens.update_posts') IS NOT NULL THEN
        RETURN;
    END IF;
    CREATE TABLE citizens.update_posts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
        posted_on date NOT NULL,
        created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        title text NOT NULL CHECK (title <> ''),
        summary text NOT NULL CHECK (summary <> ''),
        body text NOT NULL CHECK (body <> ''),
        published boolean NOT NULL DEFAULT false
    );
    INSERT INTO citizens.update_posts (published, slug, posted_on, created_at, title, summary, body)
    SELECT true, slug, posted_on::date, created_at::timestamptz, title, summary, body FROM (VALUES
    ('lotus-compiler-v0-2-0-and-lrc20-standard', '2026-12-05', '2026-12-05 12:59+00',
     $x$Lotus Compiler v0.2.0, built-in std library & LRC-20 token standard$x$,
     $x$@givelotus/compiler v0.2.0 is live on npm with a zero-config built-in `std@0.2.0` package, canonical LRC-20 token metadata commitments, the lotus-token CLI, and stateful split/merge & in-place upgrade contracts.$x$,
     $x$- Any lotus.toml project can now depend on `std@0.2.0` with zero network fetch and import std::lrc20, std::stateful_token, and std::upgradable while staying pinned by content digests in lotus.lock. [Read the Lotus Language Reference](/developers/specs/lotus-language/).
- The new lotus-token CLI and lotus/token-metadata/1 schema commit canonical BLAKE3 token metadata directly into token_id so wallets and Explorer can verify name, symbol, and decimals without trusting a central registry. [Install @givelotus/compiler v0.2.0](/downloads/).
- Added compile-verified examples for stateful token splits and 2-to-1 UTXO merges (StatefulTokenRules) plus asynchronous in-place governance contract upgrades (UpgradableRules). [Open the Developer Portal](/developers/).$x$),
    ('lotus-net-14-languages-and-ecosystem', '2026-12-05', '2026-12-05 12:58+00',
     $x$Lotus.net in 14 languages, Why Lotus comparison & ecosystem expansion$x$,
     $x$Lotus.net now supports 14 world languages with automatic browser detection, adds a full head-to-head comparison against fiat and top cryptocurrencies, and expands the Built on Lotus ecosystem.$x$,
     $x$- Added Spanish, Vietnamese, Thai, Tagalog, Chinese, Japanese, Korean, Indonesian, Portuguese, Russian, French, German, and Hindi alongside English with automated parity checks on every build. [Explore Why Lotus](/why-lotus/).
- Published the Economic Rapture monetary and adoption breakdown alongside expanded protocol comparisons covering 8,192-bit VM math, static cu bounds, Snowstorm agreement, and difficulty-governed issuance. [Read about the Economic Rapture](/economic-rapture/).
- Featured LearnGains and Lotus Top Up in the Built on Lotus directory alongside PadmaSwap, ClearForecasts, Rapture, and FairClassifieds. [View the Lotus ecosystem](/ecosystem/).$x$),
    ('rust-sdk-and-covenant-treasury', '2026-12-04', '2026-12-04 12:57+00',
     $x$Pure-Rust Lotus SDK & open-source covenant treasury$x$,
     $x$Shipped the zero-C-dependency Rust SDK (lotus-core, lotus-chronik, lotus-rpc) and launched the open-source lotus-treasury covenant vault suite.$x$,
     $x$- The standalone Rust SDK provides native types, Chronik indexing client, and RPC bindings with zero C++ build dependencies for wallets, bots, and backend services. [Browse developer tools](/developers/).
- Released public givelotus/lotus-treasury with compile-verified unvault-window, XPI treasury, and token-treasury covenant contracts paired with an ACID Rust policy engine. [Explore wallets and custody](/wallets/).$x$),
    ('a-gameplan-for-the-first-meetup', '2026-11-27', '2026-11-27 12:56+00',
     $x$A gameplan for the first meetup$x$,
     $x$Start with three people and one job. We’ve published how a small group can make a first payment useful to more than one person.$x$,
     $x$- The Gameplan lays out how local communities can build a real circle of trade—starting with a first gift and growing into everyday commerce. [Read the Gameplan](/gameplan/).
- Print and share a free sheet of 24 Lotus stickers at your next local meetup or storefront. [Get the sticker sheet](/community/stickers/).$x$)
    ) AS earlier (slug, posted_on, created_at, title, summary, body);
END
$once$;
