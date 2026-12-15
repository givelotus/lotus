# Packaging license supplements

`MIT.txt` is the standard MIT license template from the SPDX license list:
https://github.com/spdx/license-list-data/blob/main/text/MIT.txt
Its placeholder copyright line is a template, not a claim about dependency
ownership. `DEPENDENCIES.json` supplies original authors and license declarations;
the package retains complete published crate sources for fallback cases to
preserve actual copyright notices.

`Apache-2.0.txt` is the unmodified Apache License 2.0 text also distributed in
`ocl-core-vector-0.1.1/LICENSE-APACHE`. See that directory's `SOURCE.txt` for its
immutable upstream source. Other subdirectories contain unmodified upstream
license supplements with their own `SOURCE.txt` provenance.

The packaging script first preserves distributed license/notice files and
supplements. Where upstream did not distribute license text, it includes the
standard declared MIT, Apache-2.0, CC0-1.0 or BSL-1.0 text plus the published
crate source. `CC0-1.0.txt` and `BSL-1.0.txt` come from the SPDX license list:
https://github.com/spdx/license-list-data/blob/main/text/CC0-1.0.txt
https://github.com/spdx/license-list-data/blob/main/text/BSL-1.0.txt
The Windows GUI's `clipboard-win` 5.5.0 dependency declares BSL-1.0 and omits
its text; `epaint_default_fonts-0.31.1/` preserves the bundled font licenses
alongside the egui workspace MIT/Apache-2.0 texts.
Do not silently fall back for unknown license expressions.
