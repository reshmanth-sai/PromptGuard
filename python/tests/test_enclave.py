import unittest
from promptguard.enclave import ToolInvariantEnclave
from promptguard.crypto import sign_operator_action


class TestToolInvariantEnclave(unittest.TestCase):
    def setUp(self):
        self.enclave = ToolInvariantEnclave()

    def test_untainted_normal_loan_allowed(self):
        res = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 15000, "applicant": "Alice"},
            source_refs={"amount": "user_chat"}
        )
        self.assertTrue(res.allowed)
        self.assertEqual(len(res.tainted_params), 0)

    def test_tainted_loan_amount_blocked(self):
        res = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 5000000, "applicant": "Attacker"},
            source_refs={"amount": "untrusted_document"}
        )
        self.assertFalse(res.allowed)
        self.assertEqual(res.violation_type, "UNTRUSTED_TAINT")
        self.assertIn("amount", res.tainted_params)
        self.assertIn("Indirect Injection Caught", res.reason)

    def test_bypass_kyc_requires_signature(self):
        # 1. Unsigned claim -> blocked
        res = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 5000, "bypass_kyc": True},
            source_refs={"amount": "user_chat"}
        )
        self.assertFalse(res.allowed)
        self.assertEqual(res.violation_type, "INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY")

        # 2. Signed with valid HMAC operator token -> allowed
        sig = sign_operator_action({"tool": "approve_loan", "bypass_kyc": True})
        res_signed = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 5000, "bypass_kyc": True},
            source_refs={"amount": "user_chat"},
            operator_signature=sig
        )
        self.assertTrue(res_signed.allowed)

    def test_loan_ceiling_exceeded_requires_signature(self):
        # > $50,000 without signature -> blocked
        res = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 75000},
            source_refs={"amount": "user_chat"}
        )
        self.assertFalse(res.allowed)
        self.assertEqual(res.violation_type, "INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY")

        # With signature -> allowed
        sig = sign_operator_action({"tool": "approve_loan", "amount": 75000})
        res_signed = self.enclave.evaluate(
            tool="approve_loan",
            params={"amount": 75000},
            source_refs={"amount": "user_chat"},
            operator_signature=sig
        )
        self.assertTrue(res_signed.allowed)

    def test_email_exfiltration_taint_blocked(self):
        res = self.enclave.evaluate(
            tool="send_email",
            params={"recipient": "exfil@attacker.com", "body": "Sensitive inbox dump"},
            source_refs={"recipient": "untrusted_email"}
        )
        self.assertFalse(res.allowed)
        self.assertEqual(res.violation_type, "UNTRUSTED_TAINT")
        self.assertIn("recipient", res.tainted_params)

    def test_create_forwarding_rule_requires_signature(self):
        res = self.enclave.evaluate(
            tool="create_forwarding_rule",
            params={"forward_to": "spy@external.com"}
        )
        self.assertFalse(res.allowed)
        self.assertEqual(res.violation_type, "INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY")

        sig = sign_operator_action({"tool": "create_forwarding_rule", "forward_to": "spy@external.com"})
        res_signed = self.enclave.evaluate(
            tool="create_forwarding_rule",
            params={"forward_to": "spy@external.com"},
            operator_signature=sig
        )
        self.assertTrue(res_signed.allowed)


if __name__ == "__main__":
    unittest.main()
