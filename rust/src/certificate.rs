//! One HTTPS request whose certificate chain is judged by the platform verifier.
//! Not an origin client: it reads the status line and hangs up.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use rustls::pki_types::ServerName;
use rustls::{ClientConfig, ClientConnection, StreamOwned};
use rustls_platform_verifier::BuilderVerifierExt;

const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_STATUS_LINE: usize = 4096;

/// `ok <HTTP status line>` when the chain was accepted, else `failed: <reason>`.
/// Blocks: call it off the main thread.
pub fn check(url: &str) -> String {
    match request_status_line(url) {
        Ok(status) => format!("ok {status}"),
        Err(reason) => format!("failed: {reason}"),
    }
}

fn request_status_line(url: &str) -> Result<String, String> {
    let (host, port, path) = split_url(url)?;
    // The Android verifier panics when used before its start-up.
    #[cfg(target_os = "android")]
    if !crate::android::verifier_ready() {
        return Err("certificate verifier not initialised".into());
    }

    // Marked deprecated for lacking post-quantum key exchange; the alternative
    // provider needs CMake and is far larger.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .with_platform_verifier()
        .map_err(|error| error.to_string())?
        .with_no_client_auth();
    let name = ServerName::try_from(host.to_string()).map_err(|error| error.to_string())?;
    let connection =
        ClientConnection::new(Arc::new(config), name).map_err(|error| error.to_string())?;

    let socket = connect(host, port)?;
    let mut stream = StreamOwned::new(connection, socket);
    let authority = if port == 443 {
        host.to_string()
    } else {
        format!("{host}:{port}")
    };
    let request = format!(
        "HEAD {path} HTTP/1.1\r\nHost: {authority}\r\nUser-Agent: rncv-spike\r\nConnection: close\r\n\r\n"
    );
    // The handshake, and so the certificate check, happens inside this write.
    stream
        .write_all(request.as_bytes())
        .map_err(|error| error.to_string())?;

    let mut answer = Vec::new();
    let mut chunk = [0u8; 512];
    loop {
        if let Some(end) = answer.windows(2).position(|window| window == b"\r\n") {
            let line = String::from_utf8_lossy(answer.get(..end).unwrap_or_default()).into_owned();
            return if line.starts_with("HTTP/") {
                Ok(line)
            } else {
                Err("answer is not HTTP".into())
            };
        }
        if answer.len() > MAX_STATUS_LINE {
            return Err("status line too long".into());
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Err("connection closed before a status line".into()),
            Ok(count) => answer.extend_from_slice(chunk.get(..count).unwrap_or_default()),
            Err(error) => return Err(error.to_string()),
        }
    }
}

fn connect(host: &str, port: u16) -> Result<TcpStream, String> {
    let addresses = (host, port)
        .to_socket_addrs()
        .map_err(|error| error.to_string())?;
    let mut last = "host has no address".to_string();
    for address in addresses {
        match TcpStream::connect_timeout(&address, TIMEOUT) {
            Ok(socket) => {
                socket
                    .set_read_timeout(Some(TIMEOUT))
                    .and_then(|()| socket.set_write_timeout(Some(TIMEOUT)))
                    .map_err(|error| error.to_string())?;
                return Ok(socket);
            }
            Err(error) => last = error.to_string(),
        }
    }
    Err(last)
}

/// `https://host[:port][/path]`. No user part and no bracketed IPv6 address.
fn split_url(url: &str) -> Result<(&str, u16, String), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or("address must start with https://")?;
    if rest.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("address holds a space or a control character".into());
    }
    let rest = rest.split('#').next().unwrap_or_default();
    let cut = rest.find(['/', '?']).unwrap_or(rest.len());
    let (authority, path) = rest.split_at(cut);
    if authority.contains(['@', '[']) {
        return Err("address form not supported".into());
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, port.parse().map_err(|_| "bad port")?),
        None => (authority, 443),
    };
    if host.is_empty() {
        return Err("address has no host".into());
    }
    let path = if path.starts_with('/') {
        path.to_string()
    } else {
        format!("/{path}")
    };
    Ok((host, port, path))
}

#[cfg(test)]
mod tests {
    use super::split_url;

    #[test]
    fn splits_https_addresses() {
        assert_eq!(
            split_url("https://example.com"),
            Ok(("example.com", 443, "/".to_string()))
        );
        assert_eq!(
            split_url("https://example.com:8443/a?b=1#c"),
            Ok(("example.com", 8443, "/a?b=1".to_string()))
        );
    }

    #[test]
    fn refuses_other_addresses() {
        for url in [
            "http://example.com/",
            "https://",
            "https://user@example.com/",
            "https://example.com/\r\nX-Injected: 1",
            "https://example.com:notaport/",
        ] {
            assert!(split_url(url).is_err(), "{url:?}");
        }
    }
}
