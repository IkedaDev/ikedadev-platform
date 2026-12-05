use serde::{Deserialize, Deserializer};

pub mod preview_token;
pub mod rbac;
pub mod use_cases;

/// Deserializes a JSON PATCH field into `Option<Option<T>>`:
/// - absent key (paired with `#[serde(default)]`) -> `None` (no change)
/// - explicit `null` -> `Some(None)` (clear field to SQL `NULL`)
/// - value `v` -> `Some(Some(v))` (set field)
pub fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests;
