//! These two need the network: one request each, to public test hosts.

use rncv_spike::certificate::check;

/// The public hosts sometimes stall past the time limit. The request is repeated
/// only when it brought no verdict on the certificate: an accepted chain or a
/// refused one is judged on the first answer.
fn verdict(url: &str) -> String {
    let mut result = check(url);
    for _ in 0..2 {
        if result.starts_with("ok ") || result.to_lowercase().contains("certificate") {
            break;
        }
        println!("certificate {url}: no verdict ({result}), trying again");
        result = check(url);
    }
    result
}

#[test]
fn a_valid_chain_is_accepted() {
    let result = verdict("https://example.com/");
    println!("certificate valid host: {result}");
    assert!(result.starts_with("ok HTTP/"), "{result}");
}

#[test]
fn an_invalid_certificate_is_refused() {
    let result = verdict("https://expired.badssl.com/");
    println!("certificate expired host: {result}");
    assert!(result.starts_with("failed: "), "{result}");
    // A refusal of the certificate, not a network that happens to be down.
    assert!(result.to_lowercase().contains("certificate"), "{result}");
}
