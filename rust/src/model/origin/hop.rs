//! What a redirect changes for the headers of the next request.

use reqwest::Url;

/// Whether `to` is the same origin as `from`: the same scheme, host and port
/// (the default port of the scheme when none is written). Credentials stay on
/// the same origin only.
pub(crate) fn same_origin(from: &Url, to: &Url) -> bool {
    from.scheme() == to.scheme()
        && from.host_str() == to.host_str()
        && from.port_or_known_default() == to.port_or_known_default()
}

/// Whether the hop goes from an encrypted address to a plain one. No header of a
/// rule and no credential header of the caller is sent over it.
pub(crate) fn downgrades(from: &Url, to: &Url) -> bool {
    from.scheme() == "https" && to.scheme() == "http"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn a_default_port_written_or_not_is_the_same_origin() {
        assert!(same_origin(
            &url("https://a.test/x"),
            &url("https://a.test:443/y")
        ));
        assert!(same_origin(
            &url("http://a.test/x"),
            &url("http://a.test:80/y")
        ));
    }

    #[test]
    fn another_scheme_host_or_port_is_another_origin() {
        let from = url("https://a.test/x");
        assert!(!same_origin(&from, &url("http://a.test/x")));
        assert!(!same_origin(&from, &url("https://b.test/x")));
        assert!(!same_origin(&from, &url("https://a.test:8443/x")));
    }

    #[test]
    fn only_https_to_http_is_a_downgrade() {
        assert!(downgrades(&url("https://a.test/"), &url("http://a.test/")));
        assert!(!downgrades(&url("http://a.test/"), &url("https://a.test/")));
        assert!(!downgrades(
            &url("https://a.test/"),
            &url("https://b.test/")
        ));
        assert!(!downgrades(&url("http://a.test/"), &url("http://b.test/")));
    }
}
