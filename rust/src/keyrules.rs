//! Key rules: what the developer says about which parts of an address make a
//! cache key, given as a JSON array and applied in the order written.
//!
//! ```json
//! [{"rule":"dropParams","params":["token","sig"]},
//!  {"rule":"keepParams","params":["id"]},
//!  {"rule":"dropHost","hosts":["cdn1.example.com"]},
//!  {"rule":"keepHost","hosts":["cdn.example.com"]},
//!  {"rule":"replacePathPart","pattern":"seg-*","with":"seg"}]
//! ```
//!
//! The rule set is a fixed list, so a key never needs outside data. A path
//! pattern holds letters, digits, `- _ . ~ % , = : @`, `?` for one character and
//! `*` for any run of them, and has at most `MAX_PATTERN` characters; it is
//! matched against one path segment at a time by a loop that does at most
//! pattern length times segment length steps, so it always ends.

use std::sync::{Arc, RwLock};

/// The longest path pattern, in characters.
pub const MAX_PATTERN: usize = 64;
/// The longest replacement of a path part, in characters.
pub const MAX_REPLACEMENT: usize = 256;
/// The most rules, and the most names in one rule.
pub const MAX_RULES: usize = 100;
pub const MAX_NAMES: usize = 100;

/// One rule, after it was checked.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Rule {
    /// The query parameters with these (lower-case) names are not in the key.
    DropParams(Vec<String>),
    /// Only the query parameters with these names are in the key.
    KeepParams(Vec<String>),
    /// The host is not in the key, when it is one of these (any when empty).
    DropHost(Vec<String>),
    /// The host is in the key only when it is one of these.
    KeepHost(Vec<String>),
    /// A path segment that the pattern matches in full is replaced.
    ReplacePathPart { pattern: String, with: String },
}

impl Rule {
    fn name(&self) -> &'static str {
        match self {
            Self::DropParams(_) => "dropParams",
            Self::KeepParams(_) => "keepParams",
            Self::DropHost(_) => "dropHost",
            Self::KeepHost(_) => "keepHost",
            Self::ReplacePathPart { .. } => "replacePathPart",
        }
    }

    fn describe(&self) -> String {
        match self {
            Self::DropParams(names) | Self::KeepParams(names) => {
                format!("{} {}", self.name(), names.join(","))
            }
            Self::DropHost(hosts) | Self::KeepHost(hosts) => {
                format!("{} {}", self.name(), hosts.join(","))
            }
            Self::ReplacePathPart { pattern, with } => {
                format!("{} {pattern} -> {with}", self.name())
            }
        }
    }
}

/// The parts of an address that a key is made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parts {
    pub host: String,
    pub path: String,
    pub pairs: Vec<(String, String)>,
}

/// The rules in order. The default is no rules, which changes nothing.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct KeyRules(Vec<Rule>);

impl KeyRules {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Applies every rule to `parts`; the positions of the rules that changed
    /// something.
    pub fn apply(&self, parts: &mut Parts) -> Vec<usize> {
        let mut applied = Vec::new();
        for (at, rule) in self.0.iter().enumerate() {
            let before = parts.clone();
            match rule {
                Rule::DropParams(names) => parts
                    .pairs
                    .retain(|(name, _)| !names.contains(&name.to_lowercase())),
                Rule::KeepParams(names) => parts
                    .pairs
                    .retain(|(name, _)| names.contains(&name.to_lowercase())),
                Rule::DropHost(hosts) => {
                    if hosts.is_empty() || hosts.contains(&parts.host.to_lowercase()) {
                        parts.host.clear();
                    }
                }
                Rule::KeepHost(hosts) => {
                    if !hosts.contains(&parts.host.to_lowercase()) {
                        parts.host.clear();
                    }
                }
                Rule::ReplacePathPart { pattern, with } => {
                    let replaced: Vec<&str> = parts
                        .path
                        .split('/')
                        .map(|segment| {
                            let hit =
                                !segment.is_empty() && glob(pattern.as_bytes(), segment.as_bytes());
                            if hit {
                                with.as_str()
                            } else {
                                segment
                            }
                        })
                        .collect();
                    parts.path = replaced.join("/");
                }
            }
            if *parts != before {
                applied.push(at);
            }
        }
        applied
    }

    /// The rule at `position` in words, for `explainKey`.
    pub fn describe(&self, position: usize) -> Option<String> {
        self.0.get(position).map(Rule::describe)
    }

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

/// `pattern` (`*` any run, `?` one byte) against all of `text`. The loop goes
/// back to the last `*` at most once per byte of the text.
fn glob(pattern: &[u8], text: &[u8]) -> bool {
    let (mut p, mut t) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while t < text.len() {
        match pattern.get(p) {
            Some(b'*') => {
                star = Some(p);
                mark = t;
                p += 1;
            }
            Some(&c) if c == b'?' || c == text[t] => {
                p += 1;
                t += 1;
            }
            _ => match star {
                Some(at) => {
                    p = at + 1;
                    mark += 1;
                    t = mark;
                }
                None => return false,
            },
        }
    }
    while pattern.get(p) == Some(&b'*') {
        p += 1;
    }
    p == pattern.len()
}

/// A rule set that was refused: the field the developer wrote (`keyRules` or
/// `keyRules[2].pattern`), the rule's name when it has one, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleError {
    pub field: String,
    pub rule: String,
    pub reason: &'static str,
}

impl RuleError {
    pub fn json(&self) -> String {
        use crate::registry::quoted;
        format!(
            "{{\"code\":-7,\"error\":\"bad-config\",\"field\":{},\"rule\":{},\"reason\":{}}}",
            quoted(&self.field),
            quoted(&self.rule),
            quoted(self.reason)
        )
    }
}

static ACTIVE: RwLock<Option<Arc<KeyRules>>> = RwLock::new(None);

/// The rules in force, or none. A request takes them once, so a download that
/// started under the old rules ends under them.
pub fn current() -> Option<Arc<KeyRules>> {
    ACTIVE
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Puts `json` in force. A refused set changes nothing: the previous rules
/// stay. Returns how many rules are in force.
pub fn set_json(json: &str) -> Result<usize, RuleError> {
    let rules = KeyRules::from_json(json)?;
    let count = rules.len();
    *ACTIVE
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = (count > 0).then(|| Arc::new(rules));
    Ok(count)
}

/// What the rule files hold, for the check of a value that is not trusted.
#[derive(Debug)]
enum Json {
    Null,
    Bool,
    Num,
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    /// The value of the whole text; `None` when it is not JSON or has more.
    fn parse(text: &str) -> Option<Json> {
        let mut reader = Reader {
            text: text.as_bytes(),
            at: 0,
            depth: 0,
        };
        let value = reader.value()?;
        reader.blanks();
        (reader.at == reader.text.len()).then_some(value)
    }
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    depth: usize,
}

impl Reader<'_> {
    fn blanks(&mut self) {
        while matches!(self.text.get(self.at), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
    }

    fn eat(&mut self, byte: u8) -> bool {
        self.blanks();
        let found = self.text.get(self.at) == Some(&byte);
        if found {
            self.at += 1;
        }
        found
    }

    fn word(&mut self, word: &str, value: Json) -> Option<Json> {
        let end = self.at + word.len();
        (self.text.get(self.at..end)? == word.as_bytes()).then(|| {
            self.at = end;
            value
        })
    }

    fn value(&mut self) -> Option<Json> {
        self.blanks();
        match *self.text.get(self.at)? {
            b'{' | b'[' => {
                self.depth += 1;
                if self.depth > 16 {
                    return None;
                }
                let object = self.text[self.at] == b'{';
                self.at += 1;
                let value = self.members(object);
                self.depth -= 1;
                value
            }
            b'"' => self.string().map(Json::Str),
            b't' => self.word("true", Json::Bool),
            b'f' => self.word("false", Json::Bool),
            b'n' => self.word("null", Json::Null),
            b'-' | b'0'..=b'9' => {
                let start = self.at;
                while matches!(
                    self.text.get(self.at),
                    Some(b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
                ) {
                    self.at += 1;
                }
                let number = std::str::from_utf8(&self.text[start..self.at]).ok()?;
                number.parse::<f64>().ok().map(|_| Json::Num)
            }
            _ => None,
        }
    }

    /// The members of an object or the items of an array, after its opening.
    fn members(&mut self, object: bool) -> Option<Json> {
        let close = if object { b'}' } else { b']' };
        let (mut items, mut named) = (Vec::new(), Vec::new());
        if !self.eat(close) {
            loop {
                if object {
                    self.blanks();
                    let name = self.string()?;
                    if !self.eat(b':') {
                        return None;
                    }
                    named.push((name, self.value()?));
                } else {
                    items.push(self.value()?);
                }
                if self.eat(close) {
                    break;
                }
                if !self.eat(b',') {
                    return None;
                }
            }
        }
        Some(if object {
            Json::Obj(named)
        } else {
            Json::Arr(items)
        })
    }

    fn hex4(&mut self) -> Option<u32> {
        let digits = self.text.get(self.at..self.at + 4)?;
        self.at += 4;
        u32::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
    }

    fn string(&mut self) -> Option<String> {
        if self.text.get(self.at) != Some(&b'"') {
            return None;
        }
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let byte = *self.text.get(self.at)?;
            self.at += 1;
            match byte {
                b'"' => return String::from_utf8(out).ok(),
                b'\\' => {
                    let escaped = *self.text.get(self.at)?;
                    self.at += 1;
                    let plain = match escaped {
                        b'"' | b'\\' | b'/' => escaped,
                        b'b' => 8,
                        b'f' => 12,
                        b'n' => b'\n',
                        b'r' => b'\r',
                        b't' => b'\t',
                        b'u' => {
                            let mut unit = self.hex4()?;
                            if (0xD800..0xDC00).contains(&unit) {
                                if self.text.get(self.at..self.at + 2)? != b"\\u" {
                                    return None;
                                }
                                self.at += 2;
                                let low = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&low) {
                                    return None;
                                }
                                unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                            }
                            let mut buffer = [0u8; 4];
                            out.extend_from_slice(
                                char::from_u32(unit)?.encode_utf8(&mut buffer).as_bytes(),
                            );
                            continue;
                        }
                        _ => return None,
                    };
                    out.push(plain);
                }
                0..=0x1f => return None,
                _ => out.push(byte),
            }
        }
    }
}

/// A JSON array of strings (the addresses of a prefetch call), or `None`.
pub(crate) fn string_list(json: &str) -> Option<Vec<String>> {
    match Json::parse(json)? {
        Json::Arr(items) => items
            .into_iter()
            .map(|item| match item {
                Json::Str(text) => Some(text),
                _ => None,
            })
            .collect(),
        _ => None,
    }
}
