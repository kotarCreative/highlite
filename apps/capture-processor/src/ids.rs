//! Opaque capture identifiers.
//!
//! The portal generates `cap_` IDs and the Convex routes enforce the same
//! shape. The processor revalidates before it uses an ID as a directory name or
//! a path segment. This function is intentionally stricter than a "safe file
//! name" check: an ID is either an exact match or it is rejected.

/// `^cap_[A-Za-z0-9_-]{20,64}$`
pub fn is_capture_session_id(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("cap_") else {
        return false;
    };
    (20..=64).contains(&rest.len())
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// `^clm_[A-Za-z0-9_-]{20,64}$` — one server-issued processor claim lease.
pub fn is_capture_claim_token(value: &str) -> bool {
    let Some(rest) = value.strip_prefix("clm_") else {
        return false;
    };
    (20..=64).contains(&rest.len())
        && rest
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// A bounded opaque token used for processor and artifact credentials.
pub fn is_valid_secret(value: &str) -> bool {
    (32..=512).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_portal_ids() {
        assert!(is_capture_session_id(
            "cap_0123456789abcdefghijABCDEFGHIJ-_"
        ));
        assert!(is_capture_session_id(&format!("cap_{}", "a".repeat(64))));
    }

    #[test]
    fn rejects_unsafe_or_short_ids() {
        for value in [
            "",
            "cap_",
            "cap_short",
            "cap_0123456789abcdefghij/..",
            "cap_0123456789abcdefghij.",
            "CAP_0123456789abcdefghijABCD",
            "cap_0123456789abcdefghijABC DEF",
            "xcap_0123456789abcdefghijABCD",
        ] {
            assert!(!is_capture_session_id(value), "{value:?}");
        }
        assert!(!is_capture_session_id(&format!("cap_{}", "a".repeat(65))));
    }

    #[test]
    fn accepts_only_server_shaped_claim_tokens() {
        assert!(is_capture_claim_token(&format!("clm_{}", "a".repeat(32))));
        let short = format!("clm_{}", "a".repeat(19));
        let long = format!("clm_{}", "a".repeat(65));
        for value in [
            "",
            "clm_",
            short.as_str(),
            long.as_str(),
            "cap_aaaaaaaaaaaaaaaaaaaaaaaa",
            "clm_aaaaaaaaaaaaaaaaaaaa/",
        ] {
            assert!(!is_capture_claim_token(value), "{value:?}");
        }
    }

    #[test]
    fn requires_high_entropy_shaped_secrets() {
        assert!(is_valid_secret(&"a".repeat(32)));
        assert!(!is_valid_secret(&"a".repeat(31)));
        assert!(!is_valid_secret(&format!("{} ", "a".repeat(31))));
        assert!(!is_valid_secret(&format!("{}é", "a".repeat(31))));
        assert!(!is_valid_secret(&format!("{}=", "a".repeat(31))));
    }
}
