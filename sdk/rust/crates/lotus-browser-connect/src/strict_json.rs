//! Strict JSON parser enforcing max byte size, fatal UTF-8, duplicate-key
//! rejection (including escaped keys), prototype-key rejection, and no trailing data.

use std::collections::BTreeMap;
use std::fmt;

use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};

use crate::{AuthError, MAX_JSON_BYTES};

const MAX_JSON_DEPTH: usize = 16;

#[derive(Debug, Clone, PartialEq)]
pub enum StrictValue {
    Null,
    Bool(bool),
    Number(serde_json::Number),
    String(String),
    Array(Vec<StrictValue>),
    Object(BTreeMap<String, StrictValue>),
}

fn is_forbidden_key(k: &str) -> bool {
    matches!(k, "__proto__" | "constructor" | "prototype")
}

struct StrictSeed {
    depth: usize,
}

impl<'de> DeserializeSeed<'de> for StrictSeed {
    type Value = StrictValue;

    fn deserialize<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        if self.depth > MAX_JSON_DEPTH {
            return Err(de::Error::custom("JSON nesting depth exceeded"));
        }
        deserializer.deserialize_any(StrictVisitor { depth: self.depth })
    }
}

struct StrictVisitor {
    depth: usize,
}

impl<'de> Visitor<'de> for StrictVisitor {
    type Value = StrictValue;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a strict JSON value")
    }

    fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
        Ok(StrictValue::Bool(v))
    }

    fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
        Ok(StrictValue::Number(serde_json::Number::from(v)))
    }

    fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
        Ok(StrictValue::Number(serde_json::Number::from(v)))
    }

    fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E>
    where
        E: de::Error,
    {
        serde_json::Number::from_f64(v)
            .map(StrictValue::Number)
            .ok_or_else(|| de::Error::custom("non-finite JSON number"))
    }

    fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
        Ok(StrictValue::String(v.to_owned()))
    }

    fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
        Ok(StrictValue::String(v))
    }

    fn visit_unit<E>(self) -> Result<Self::Value, E> {
        Ok(StrictValue::Null)
    }

    fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
    where
        A: SeqAccess<'de>,
    {
        let mut out = Vec::new();
        while let Some(elem) = seq.next_element_seed(StrictSeed {
            depth: self.depth + 1,
        })? {
            out.push(elem);
        }
        Ok(StrictValue::Array(out))
    }

    fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
    where
        A: MapAccess<'de>,
    {
        let mut out = BTreeMap::new();
        while let Some(key) = map.next_key::<String>()? {
            if is_forbidden_key(&key) {
                return Err(de::Error::custom(format!("forbidden JSON key \"{key}\"")));
            }
            if out.contains_key(&key) {
                return Err(de::Error::custom(format!("duplicate JSON key \"{key}\"")));
            }
            let val = map.next_value_seed(StrictSeed {
                depth: self.depth + 1,
            })?;
            out.insert(key, val);
        }
        Ok(StrictValue::Object(out))
    }
}

/// Strictly parse raw UTF-8 JSON bytes into a top-level JSON object, enforcing
/// max byte length, fatal UTF-8, duplicate/escaped key rejection, prototype-key
/// rejection, and no trailing data.
pub fn parse_strict_json_object(
    raw: &[u8],
    max_bytes: usize,
) -> Result<BTreeMap<String, StrictValue>, AuthError> {
    let limit = if max_bytes == 0 {
        MAX_JSON_BYTES
    } else {
        max_bytes
    };
    if raw.is_empty() {
        return Err(AuthError::InvalidJson("JSON payload is empty.".into()));
    }
    if raw.len() > limit {
        return Err(AuthError::InvalidJson(format!(
            "JSON payload exceeds {limit}-byte limit."
        )));
    }
    let s = std::str::from_utf8(raw)
        .map_err(|_| AuthError::InvalidJson("JSON payload is not valid UTF-8.".into()))?;

    let mut de = serde_json::Deserializer::from_str(s);
    let val = StrictSeed { depth: 0 }
        .deserialize(&mut de)
        .map_err(|e| AuthError::InvalidJson(e.to_string()))?;
    de.end()
        .map_err(|e| AuthError::InvalidJson(format!("Trailing JSON data: {e}")))?;

    match val {
        StrictValue::Object(map) => Ok(map),
        _ => Err(AuthError::InvalidJson(
            "JSON payload must be an object.".into(),
        )),
    }
}
