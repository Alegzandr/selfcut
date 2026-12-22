//! Knowing a secret without saying it. Anyone can listen on our ports before we
//! do, so neither side hands over a secret, or anything that opens the other
//! side, before the other has proved itself. "Proving who answers" in the
//! contract; `schema/proofs.json` has worked examples for both sides.

use crate::util::{Hash, base64url, same, sha256, sign, unbase64url};

/// The hash of a secret: the page token as it is stored, and the key here.
#[derive(Clone, Copy)]
pub struct Key<'a>(pub &'a Hash);

impl Key<'_> {
    /// Says which secret is meant, and opens nothing.
    pub fn id(self) -> Hash {
        sha256([b"selfcut-id".as_slice(), self.0].concat())
    }

    /// The Companion on `port` knows this secret.
    pub fn prove(self, port: u16, nonce: &str) -> Hash {
        sign(self.0, &["selfcut-prove", &port.to_string(), nonce])
    }

    /// The page knows the code that came with the link.
    pub fn pair_client(self, port: u16, nonce: &str) -> Hash {
        sign(self.0, &["selfcut-pair", "client", &port.to_string(), nonce])
    }

    /// So does whoever answers it with a token.
    pub fn pair_server(self, port: u16, nonce: &str, token: &str) -> Hash {
        sign(self.0, &["selfcut-pair", "server", &port.to_string(), nonce, token])
    }
}

/// Whether `text` is `expected`, in constant time.
pub fn matches(expected: &Hash, text: &str) -> bool {
    unbase64url(text).is_some_and(|given| same(expected, &given))
}

pub fn encode(hash: &Hash) -> String {
    base64url(hash)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Example {
        secret: String,
        port: u16,
        nonce: String,
        token: String,
        id: String,
        pair_client: String,
        pair_server: String,
        prove: String,
    }

    #[test]
    fn the_examples_both_sides_share() {
        let examples: Vec<Example> =
            serde_json::from_str(include_str!("../schema/proofs.json")).unwrap();
        assert!(examples.len() >= 2 && examples[0].port != examples[1].port);
        for example in &examples {
            let hash = sha256(&example.secret);
            let (key, port, nonce) = (Key(&hash), example.port, &*example.nonce);
            assert_eq!(encode(&key.id()), example.id);
            assert_eq!(encode(&key.pair_client(port, nonce)), example.pair_client);
            let server = key.pair_server(port, nonce, &example.token);
            assert_eq!(encode(&server), example.pair_server);
            assert_eq!(encode(&key.prove(port, nonce)), example.prove);
            assert!(matches(&key.prove(port, nonce), &example.prove));
            assert!(!matches(&key.prove(port + 1, nonce), &example.prove));
        }
    }
}
