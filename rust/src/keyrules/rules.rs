//! The rules, and what each one does to the parts of an address.

/// One rule, after it was checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Rule {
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
pub struct KeyRules(pub(super) Vec<Rule>);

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
