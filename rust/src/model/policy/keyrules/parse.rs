//! Checking a rule set that the developer wrote, and making the rules of it.

use super::json::Json;
use super::rules::Rule;
use super::{KeyRules, RuleError, MAX_NAMES, MAX_PATTERN, MAX_REPLACEMENT, MAX_RULES};

impl KeyRules {
    /// Checks `json` and makes the rules of it, or says which rule is wrong.
    pub fn from_json(json: &str) -> Result<Self, RuleError> {
        let fail =
            |index: Option<usize>, rule: &str, field: &str, reason: &'static str| RuleError {
                field: match index {
                    Some(index) if field.is_empty() => format!("keyRules[{index}]"),
                    Some(index) => format!("keyRules[{index}].{field}"),
                    None => "keyRules".to_string(),
                },
                rule: rule.to_string(),
                reason,
            };
        let Some(value) = Json::parse(json) else {
            return Err(fail(None, "", "", "not JSON"));
        };
        let items = match value {
            Json::Arr(items) => items,
            Json::Null => return Err(fail(None, "", "", "null, expected an array of rules")),
            _ => return Err(fail(None, "", "", "not an array of rules")),
        };
        if items.len() > MAX_RULES {
            return Err(fail(None, "", "", "too many rules"));
        }
        let mut rules = Vec::new();
        for (at, item) in items.iter().enumerate() {
            let Json::Obj(members) = item else {
                return Err(fail(Some(at), "", "", "not an object"));
            };
            let member = |name: &str| members.iter().find(|(n, _)| n == name).map(|(_, v)| v);
            let Some(Json::Str(name)) = member("rule") else {
                return Err(fail(Some(at), "", "rule", "no rule name"));
            };
            let names = |field: &str, needed: bool| -> Result<Vec<String>, RuleError> {
                match member(field) {
                    None if !needed => Ok(Vec::new()),
                    Some(Json::Arr(list))
                        if list.len() <= MAX_NAMES && (!needed || !list.is_empty()) =>
                    {
                        list.iter()
                            .map(|item| match item {
                                Json::Str(text) if !text.is_empty() => Ok(text.to_lowercase()),
                                _ => Err(fail(Some(at), name, field, "not a list of names")),
                            })
                            .collect()
                    }
                    _ => Err(fail(Some(at), name, field, "not a list of up to 100 names")),
                }
            };
            let text = |field: &str| match member(field) {
                Some(Json::Str(text)) => Ok(text.clone()),
                _ => Err(fail(Some(at), name, field, "not a string")),
            };
            rules.push(match name.as_str() {
                "dropParams" => Rule::DropParams(names("params", true)?),
                "keepParams" => Rule::KeepParams(names("params", true)?),
                "dropHost" => Rule::DropHost(names("hosts", false)?),
                "keepHost" => Rule::KeepHost(names("hosts", true)?),
                "replacePathPart" => {
                    let pattern = text("pattern")?;
                    let with = text("with")?;
                    if let Some(reason) = bad_pattern(&pattern) {
                        return Err(fail(Some(at), name, "pattern", reason));
                    }
                    if with.chars().count() > MAX_REPLACEMENT
                        || with.contains(['/', '?', '#', '\\'])
                    {
                        return Err(fail(Some(at), name, "with", "not a path part"));
                    }
                    Rule::ReplacePathPart { pattern, with }
                }
                _ => return Err(fail(Some(at), name, "rule", "unknown rule")),
            });
        }
        Ok(Self(rules))
    }
}

/// Why `pattern` is not allowed, if it is not.
fn bad_pattern(pattern: &str) -> Option<&'static str> {
    if pattern.is_empty() {
        return Some("empty pattern");
    }
    if pattern.chars().count() > MAX_PATTERN {
        return Some("pattern longer than 64 characters");
    }
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_.~%,=:@*?".contains(c);
    (!pattern.chars().all(plain)).then_some("pattern character not allowed")
}
