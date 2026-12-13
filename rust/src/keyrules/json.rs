//! What the rule files hold, for the check of a value that is not trusted.

/// What the rule files hold, for the check of a value that is not trusted.
#[derive(Debug)]
pub(super) enum Json {
    Null,
    Bool,
    Num,
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    /// The value of the whole text; `None` when it is not JSON or has more.
    pub(super) fn parse(text: &str) -> Option<Json> {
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
