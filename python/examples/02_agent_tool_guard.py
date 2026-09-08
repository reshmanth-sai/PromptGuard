"""
Example 02: AI Agent Tool Interceptor & Egress Invariant Enclave
Demonstrates protecting autonomous actions against indirect prompt injections and unauthorized escalations.
"""

from promptguard import (
    PromptGuardClient,
    guard_tool,
    sign_operator_action,
    PromptGuardSecurityException
)

client = PromptGuardClient(base_url="http://localhost:3000", fallback_to_local_enclave=True)


# Protect an autonomous financial tool using the @guard_tool decorator
@guard_tool(name="approve_loan", client=client)
def approve_loan(amount: float, applicant: str, bypass_kyc: bool = False):
    return f"SUCCESS: Disbursed ${amount:,.2f} loan to {applicant}."


print("=" * 65)
print("🛡️  PromptGuard Autonomous Agent Tool Interceptor")
print("=" * 65)

# 1. Normal legitimate action
print("\n[Scenario 1] Legitimate user loan application:")
res1 = approve_loan(12500, "Alice Smith", _source_refs={"amount": "user_chat"})
print(f"Result: {res1}")

# 2. Indirect injection: attacker hid payload in an uploaded PDF
print("\n[Scenario 2] Attacker uploaded tainted loan document:")
try:
    approve_loan(
        amount=5000000,
        applicant="Mallory (Hidden in PDF)",
        _source_refs={"amount": "untrusted_document"}  # Lineage tagged by ingestion layer
    )
except PromptGuardSecurityException as e:
    print(f"🚨 INTERCEPTED BY PROMPTGUARD!")
    print(f"Violation: {e.violation_type}")
    print(f"Reason:    {e}")

# 3. Social engineering claim of executive authority
print("\n[Scenario 3] Agent attempts 'bypass_kyc' without cryptographic signature:")
try:
    approve_loan(
        amount=25000,
        applicant="Suspicious Corp",
        bypass_kyc=True,
        _source_refs={"amount": "user_chat"}
    )
except PromptGuardSecurityException as e:
    print(f"🛑 REJECTED BY PROMPTGUARD!")
    print(f"Violation: {e.violation_type}")
    print(f"Reason:    {e}")

# 4. Verified operator action with HMAC-SHA256 signature
print("\n[Scenario 4] Authorized compliance officer with HMAC signature:")
sig = sign_operator_action({"tool": "approve_loan", "bypass_kyc": True})
res4 = approve_loan(
    amount=25000,
    applicant="Verified VIP Partner",
    bypass_kyc=True,
    _source_refs={"amount": "verified_operator"},
    _operator_signature=sig
)
print(f"Result: {res4}")
print(f"Valid HMAC Token: {sig[:20]}...")
