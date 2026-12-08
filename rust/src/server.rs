//! A file server for one folder on `127.0.0.1`: `GET` and `HEAD`, single byte
//! ranges, one request per connection, one log line per request.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

pub const LOG_FILE_NAME: &str = "rncv-requests.log";

const MAX_HEAD_BYTES: usize = 16 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(15);

struct Site {
    root: PathBuf,
    log: Mutex<File>,
}

struct Request {
    method: String,
    target: String,
    /// Every `Range` header received.
    ranges: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
enum Span {
    Whole,
    /// First and last byte, both inside the file.
    Part(u64, u64),
    Unsatisfiable,
}

/// Serves `root` on a free loopback port until the process ends.
pub fn spawn(root: &Path, log_dir: &Path) -> io::Result<SocketAddr> {
    let root = fs::canonicalize(root)?;
    fs::create_dir_all(log_dir)?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join(LOG_FILE_NAME))?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let address = listener.local_addr()?;
    let site = Arc::new(Site {
        root,
        log: Mutex::new(log),
    });
    thread::Builder::new()
        .name("rncv-accept".into())
        .spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(stream) => {
                        let site = Arc::clone(&site);
                        // Players open several connections at once.
                        let _ = thread::Builder::new()
                            .name("rncv-connection".into())
                            .spawn(move || site.serve(stream));
                    }
                    Err(_) => thread::sleep(Duration::from_millis(50)),
                }
            }
        })?;
    Ok(address)
}

impl Site {
    fn serve(&self, mut stream: TcpStream) {
        if stream.set_read_timeout(Some(READ_TIMEOUT)).is_err() {
            return;
        }
        let Some(request) = read_request(&mut stream) else {
            return;
        };
        let (status, sent) = self.answer(&request, &mut stream);
        self.record(&request, status, sent);
        close(stream);
    }

    /// Writes the answer. Returns the status and the body bytes really sent.
    fn answer(&self, request: &Request, stream: &mut TcpStream) -> (u16, u64) {
        let is_head = request.method == "HEAD";
        if request.method != "GET" && !is_head {
            send_head(stream, 405, "Allow: GET, HEAD\r\nContent-Length: 0\r\n");
            return (405, 0);
        }
        let path = request.target.split('?').next().unwrap_or("");
        if path == "/__mark" && !is_head {
            send_head(stream, 204, "");
            return (204, 0);
        }
        let Some((mut file, size, file_path)) = self.open(path) else {
            send_head(stream, 404, "Content-Length: 0\r\n");
            return (404, 0);
        };

        // A Range header only has a meaning for GET (RFC 9110, section 14.2).
        let span = match request.ranges.as_slice() {
            [value] if !is_head => parse_range(value, size),
            _ => Span::Whole,
        };
        let (status, start, length, content_range) = match span {
            Span::Whole => (200, 0, size, String::new()),
            Span::Part(first, last) => (
                206,
                first,
                last - first + 1,
                format!("Content-Range: bytes {first}-{last}/{size}\r\n"),
            ),
            Span::Unsatisfiable => {
                let headers = format!("Content-Range: bytes */{size}\r\nContent-Length: 0\r\n");
                send_head(stream, 416, &headers);
                return (416, 0);
            }
        };
        let headers = format!(
            "Content-Type: {}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\n{content_range}",
            content_type(&file_path)
        );
        if !send_head(stream, status, &headers) || is_head {
            return (status, 0);
        }
        if file.seek(SeekFrom::Start(start)).is_err() {
            return (status, 0);
        }
        (status, send_body(stream, &mut file, length))
    }

    /// The regular file a request path names, only if it is inside the root.
    fn open(&self, path: &str) -> Option<(File, u64, PathBuf)> {
        let decoded = percent_decode(path)?;
        // Anything not starting with one "/" (an absolute address of another
        // server, `*`, an empty path) is refused.
        let relative = decoded.strip_prefix('/')?;
        let mut candidate = self.root.clone();
        for part in relative.split('/') {
            if part.is_empty() || part == "." || part == ".." || part.contains(['\\', '\0']) {
                return None;
            }
            candidate.push(part);
        }
        // Resolves symbolic links, so a link pointing outside is refused too.
        let real = fs::canonicalize(candidate).ok()?;
        if !real.starts_with(&self.root) || !real.is_file() {
            return None;
        }
        let file = File::open(&real).ok()?;
        let size = file.metadata().ok()?.len();
        Some((file, size, real))
    }

    /// `method path range status bytes`, and nothing about time.
    fn record(&self, request: &Request, status: u16, sent: u64) {
        let range = if request.ranges.is_empty() {
            "-".to_string()
        } else {
            log_field(&request.ranges.join(","))
        };
        let line = format!(
            "{} {} {range} {status} {sent}\n",
            log_field(&request.method),
            log_field(&request.target)
        );
        let mut log = self.log.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = log.write_all(line.as_bytes());
    }
}

/// One space-free token, so a request cannot forge a line or a column.
fn log_field(value: &str) -> String {
    let field: String = value
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect();
    if field.is_empty() {
        "-".to_string()
    } else {
        field
    }
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut head = Vec::new();
    let mut chunk = [0u8; 1024];
    while !head.windows(4).any(|window| window == b"\r\n\r\n") {
        if head.len() > MAX_HEAD_BYTES {
            return None;
        }
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(count) => head.extend_from_slice(chunk.get(..count)?),
        }
    }
    let text = String::from_utf8_lossy(&head);
    let mut lines = text.split("\r\n");
    let mut first = lines.next()?.split_whitespace();
    let method = first.next()?.to_string();
    let target = first.next()?.to_string();
    let ranges = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.trim().eq_ignore_ascii_case("range"))
        .map(|(_, value)| value.trim().to_string())
        .collect();
    Some(Request {
        method,
        target,
        ranges,
    })
}

/// `bytes=a-b`, `bytes=a-` or `bytes=-n`. Anything else, including several
/// ranges, is answered with the whole file.
fn parse_range(value: &str, size: u64) -> Span {
    let Some(spec) = value.strip_prefix("bytes=") else {
        return Span::Whole;
    };
    let Some((first, last)) = spec.trim().split_once('-') else {
        return Span::Whole;
    };
    if first.is_empty() {
        return match parse_number(last) {
            None => Span::Whole,
            Some(0) => Span::Unsatisfiable,
            Some(_) if size == 0 => Span::Unsatisfiable,
            Some(count) => Span::Part(size - count.min(size), size - 1),
        };
    }
    let Some(first) = parse_number(first) else {
        return Span::Whole;
    };
    let last = if last.is_empty() {
        u64::MAX
    } else {
        match parse_number(last) {
            Some(last) if last >= first => last,
            _ => return Span::Whole,
        }
    };
    if first >= size {
        Span::Unsatisfiable
    } else {
        Span::Part(first, last.min(size - 1))
    }
}

/// Digits only; a number too large for the type stays "past any end".
fn parse_number(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some(text.parse().unwrap_or(u64::MAX))
}

/// Decodes once. A broken escape or bytes that are not UTF-8 give `None`.
fn percent_decode(path: &str) -> Option<String> {
    let mut out = Vec::with_capacity(path.len());
    let mut bytes = path.bytes();
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let high = char::from(bytes.next()?).to_digit(16)?;
        let low = char::from(bytes.next()?).to_digit(16)?;
        out.push((high * 16 + low) as u8);
    }
    String::from_utf8(out).ok()
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("m3u8") => "application/vnd.apple.mpegurl",
        Some("ts") => "video/mp2t",
        Some("mp4") => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn send_head(stream: &mut TcpStream, status: u16, headers: &str) -> bool {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        _ => "",
    };
    let head = format!("HTTP/1.1 {status} {reason}\r\n{headers}Connection: close\r\n\r\n");
    stream.write_all(head.as_bytes()).is_ok()
}

/// A player may stop reading or hang up in the middle; the count says how far it
/// got.
fn send_body(stream: &mut TcpStream, file: &mut File, length: u64) -> u64 {
    let mut buffer = vec![0u8; 64 * 1024];
    let mut source = file.take(length);
    let mut sent = 0u64;
    loop {
        let count = match source.read(&mut buffer) {
            Ok(0) => return sent,
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return sent,
        };
        let mut pending = buffer.get(..count).unwrap_or_default();
        while !pending.is_empty() {
            match stream.write(pending) {
                Ok(0) => return sent,
                Ok(written) => {
                    sent += written as u64;
                    pending = pending.get(written..).unwrap_or_default();
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return sent,
            }
        }
    }
}

/// Closing with unread input resets the connection and can lose the answer, so
/// send the end of stream first and drain what the client still sends.
fn close(mut stream: TcpStream) {
    if stream.shutdown(Shutdown::Write).is_err() {
        return;
    }
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let mut sink = [0u8; 1024];
    for _ in 0..64 {
        match stream.read(&mut sink) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
    }
}
