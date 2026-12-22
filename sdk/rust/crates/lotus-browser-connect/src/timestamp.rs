//! Strict RFC 3339 UTC timestamp parsing (0..6 fractional digits) and canonical
//! integer-second `Z` formatting without external date/time dependencies.

use crate::AuthError;

/// Parsed UTC timestamp with microsecond precision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Timestamp {
    /// Whole seconds since Unix epoch (1970-01-01T00:00:00Z).
    pub secs: i64,
    /// Fractional microseconds in `0..1_000_000`.
    pub micros: u32,
}

impl Timestamp {
    pub const fn from_secs(secs: i64) -> Self {
        Self { secs, micros: 0 }
    }

    pub fn now() -> Self {
        let dur = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        Self {
            secs: dur.as_secs() as i64,
            micros: dur.subsec_micros(),
        }
    }

    pub const fn truncate_to_seconds(self) -> Self {
        Self {
            secs: self.secs,
            micros: 0,
        }
    }

    pub const fn add_secs(self, delta: i64) -> Self {
        Self {
            secs: self.secs + delta,
            micros: self.micros,
        }
    }

    /// Difference in microseconds (`self - other`), saturating on overflow.
    pub const fn diff_micros(self, other: Self) -> i128 {
        (self.secs as i128 - other.secs as i128) * 1_000_000
            + (self.micros as i128 - other.micros as i128)
    }

    /// Format as canonical integer-second RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`).
    pub fn format_rfc3339_z(self) -> String {
        let days = self.secs.div_euclid(86_400);
        let sod = self.secs.rem_euclid(86_400) as u32;
        let (year, month, day) = civil_from_days(days);
        let hour = sod / 3600;
        let minute = (sod % 3600) / 60;
        let second = sod % 60;
        format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
    }
}

/// Strictly parse an RFC 3339 UTC timestamp with `0..6` fractional digits
/// (`YYYY-MM-DDTHH:MM:SS[.f{1,6}]Z`), rejecting offsets, lowercase `t`/`z`,
/// invalid calendar dates (e.g. Feb 30), and >6 fractional digits.
pub fn parse_rfc3339_utc(s: &str) -> Result<Timestamp, AuthError> {
    let b = s.as_bytes();
    if b.len() < 20 || b.len() > 27 || b[b.len() - 1] != b'Z' {
        return Err(AuthError::InvalidChallenge(
            "Timestamp must be RFC 3339 UTC with 0..6 fractional digits.".into(),
        ));
    }
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return Err(AuthError::InvalidChallenge(
            "Timestamp must be RFC 3339 UTC with 0..6 fractional digits.".into(),
        ));
    }

    let year = parse_digits(&b[0..4])? as i64;
    let month = parse_digits(&b[5..7])?;
    let day = parse_digits(&b[8..10])?;
    let hour = parse_digits(&b[11..13])?;
    let minute = parse_digits(&b[14..16])?;
    let second = parse_digits(&b[17..19])?;

    if !(1..=12).contains(&month) || hour > 23 || minute > 59 || second > 59 {
        return Err(AuthError::InvalidChallenge(
            "Invalid RFC 3339 timestamp.".into(),
        ));
    }
    let max_day = days_in_month(year, month);
    if day < 1 || day > max_day {
        return Err(AuthError::InvalidChallenge(
            "Invalid RFC 3339 calendar date.".into(),
        ));
    }

    let micros = if b.len() == 20 {
        0u32
    } else {
        if b[19] != b'.' {
            return Err(AuthError::InvalidChallenge(
                "Timestamp must be RFC 3339 UTC with 0..6 fractional digits.".into(),
            ));
        }
        let frac = &b[20..b.len() - 1];
        if frac.is_empty() || frac.len() > 6 {
            return Err(AuthError::InvalidChallenge(
                "Timestamp fractional seconds must be 1..6 digits.".into(),
            ));
        }
        let mut val = parse_digits(frac)?;
        for _ in frac.len()..6 {
            val *= 10;
        }
        val
    };

    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + (hour as i64) * 3600 + (minute as i64) * 60 + (second as i64);
    Ok(Timestamp { secs, micros })
}

fn parse_digits(bytes: &[u8]) -> Result<u32, AuthError> {
    let mut out = 0u32;
    for &c in bytes {
        if !c.is_ascii_digit() {
            return Err(AuthError::InvalidChallenge(
                "Invalid digit in RFC 3339 timestamp.".into(),
            ));
        }
        out = out * 10 + (c - b'0') as u32;
    }
    Ok(out)
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

// Howard Hinnant's civil calendar algorithms (exact for all proleptic Gregorian dates).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y, m as u32, d as u32)
}
