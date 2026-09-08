import time
import unittest
from promptguard.crypto import (
    sign_operator_action,
    verify_operator_action,
    create_signed_envelope,
    replay_cache,
    DEFAULT_OPERATOR_SECRET
)


class TestPromptGuardCrypto(unittest.TestCase):
    def setUp(self):
        replay_cache.clear()

    def test_hmac_cross_platform_parity(self):
        """Verify HMAC-SHA256 signature matches Node.js / TypeScript crypto byte-for-byte."""
        payload = {"tool": "approve_loan", "bypass_kyc": True}
        # Canonical serialized: {"bypass_kyc":true,"tool":"approve_loan"}
        expected_sig = "05b02f8000d8bd3c6395aa19525056584131729f09a4b4cb13e0c62fad7c7d79"
        
        computed = sign_operator_action(payload)
        self.assertEqual(computed, expected_sig)
        self.assertTrue(verify_operator_action(payload, expected_sig))
        
        # Backward compatibility with legacy non-sorted serialization
        legacy_sig = "82f35ef1ea53a304cbd5e92d9ec82bf2fda9032646cb1a36c5ee17ecad99fb87"
        self.assertTrue(verify_operator_action(payload, legacy_sig))

    def test_canonical_key_ordering_invariance(self):
        """Keys in different order produce identical signatures due to canonical serialization."""
        d1 = {"tool": "approve_loan", "amount": 50000, "bypass_kyc": False}
        d2 = {"bypass_kyc": False, "tool": "approve_loan", "amount": 50000}
        
        sig1 = sign_operator_action(d1)
        sig2 = sign_operator_action(d2)
        self.assertEqual(sig1, sig2)

    def test_replay_protection_rejects_replayed_nonce(self):
        """Tokens with timestamp and nonce can only be verified once within the validity window."""
        payload = {"tool": "approve_loan", "amount": 100000}
        envelope = create_signed_envelope(payload)
        
        # First verification succeeds
        self.assertTrue(verify_operator_action(envelope, envelope["signature"]))
        
        # Immediate replay with same nonce fails
        self.assertFalse(verify_operator_action(envelope, envelope["signature"]))

    def test_expiration_rejects_stale_tokens(self):
        """Tokens older than max_age_ms are rejected."""
        stale_timestamp = int((time.time() - 600) * 1000)  # 10 minutes ago
        stale_envelope = {
            "payload": {"tool": "transfer_funds", "amount": 50000},
            "timestamp": stale_timestamp,
            "nonce": "test-nonce-1234567890abcdef"
        }
        sig = sign_operator_action(stale_envelope)
        stale_envelope["signature"] = sig

        # Rejected because timestamp is older than 5 minutes
        self.assertFalse(verify_operator_action(stale_envelope, sig))

    def test_string_payload_signing(self):
        raw = "operator_override_instruction"
        sig = sign_operator_action(raw)
        self.assertTrue(verify_operator_action(raw, sig))
        self.assertFalse(verify_operator_action("tampered_instruction", sig))

    def test_invalid_and_empty_signatures(self):
        payload = {"tool": "transfer_funds", "amount": 100000}
        self.assertFalse(verify_operator_action(payload, None))
        self.assertFalse(verify_operator_action(payload, ""))
        self.assertFalse(verify_operator_action(payload, "invalid_hex_string"))

    def test_custom_secret_key(self):
        secret = "custom_super_secure_key_123"
        payload = {"action": "admin_wipe"}
        sig = sign_operator_action(payload, secret=secret)
        self.assertTrue(verify_operator_action(payload, sig, secret=secret))
        self.assertFalse(verify_operator_action(payload, sig, secret="wrong_secret"))


if __name__ == "__main__":
    unittest.main()
