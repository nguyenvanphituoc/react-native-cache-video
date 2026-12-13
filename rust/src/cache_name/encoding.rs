//! Percent-encoding and query pairs, as JavaScript reads them.

fn hex_pair(bytes: &[u8]) -> Option<u8> {
    let high = char::from(*bytes.first()?).to_digit(16)?;
    let low = char::from(*bytes.get(1)?).to_digit(16)?;
    u8::try_from(high * 16 + low).ok()
}

/// Decodes what can be decoded and keeps every other `%`.
pub(super) fn percent_decode(input: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(input.len());
    let mut at = 0;
    while at < input.len() {
        match hex_pair(&input[at + 1..]) {
            Some(byte) if input[at] == b'%' => {
                output.push(byte);
                at += 3;
            }
            _ => {
                output.push(input[at]);
                at += 1;
            }
        }
    }
    output
}

/// UTF-8 as the JavaScript `Buffer` reads it: one replacement character for
/// every byte that is not part of a valid sequence.
pub(super) fn lossy(mut bytes: &[u8]) -> String {
    let mut text = String::new();
    loop {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                text.push_str(valid);
                return text;
            }
            Err(error) => {
                let (valid, rest) = bytes.split_at(error.valid_up_to());
                text.push_str(&String::from_utf8_lossy(valid));
                text.push(char::REPLACEMENT_CHARACTER);
                bytes = &rest[1..];
            }
        }
    }
}

/// JavaScript's `decodeURIComponent`: `None` where it would throw.
pub(super) fn decode_uri_component(text: &str) -> Option<String> {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('%') {
        output.push_str(&rest[..at]);
        rest = &rest[at..];
        let first = hex_pair(&rest.as_bytes()[1..])?;
        let length = match first {
            0x00..=0x7F => 1,
            0xC2..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF4 => 4,
            _ => return None,
        };
        let mut sequence = vec![first];
        for index in 1..length {
            let escape = rest.as_bytes().get(index * 3..)?;
            if escape.first() != Some(&b'%') {
                return None;
            }
            sequence.push(hex_pair(&escape[1..])?);
        }
        output.push_str(std::str::from_utf8(&sequence).ok()?);
        rest = &rest[length * 3..];
    }
    output.push_str(rest);
    Some(output)
}

/// Name and value pairs of a query, as `URLSearchParams` reads them.
pub(super) fn pairs(query: &str) -> Vec<(String, String)> {
    let decode = |part: &str| lossy(&percent_decode(part.replace('+', " ").as_bytes()));
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(name), decode(value))
        })
        .collect()
}
