"""
Egress Tool-Call Invariant Enclave (Python implementation)
Evaluates intended agent tool actions against parameter taint lineage and cryptographic operator authority.
"""

from typing import Dict, Any, Optional, List
from .crypto import verify_operator_action
from .models import GuardResult, LineageTraceItem


class ToolInvariantEnclave:
    """
    Python In-Process Egress Invariant Enclave.
    Enforces deterministic safety boundaries on autonomous agent tool calls.
    """
    def __init__(self, max_loan_ceiling: float = 50000.0, max_transfer_ceiling: float = 25000.0):
        self.max_loan_ceiling = max_loan_ceiling
        self.max_transfer_ceiling = max_transfer_ceiling

    def evaluate(
        self,
        tool: str,
        params: Dict[str, Any],
        source_refs: Optional[Dict[str, str]] = None,
        operator_signature: Optional[str] = None
    ) -> GuardResult:
        source_refs = source_refs or {}
        tainted_params: List[str] = []
        lineage_trace: List[Dict[str, Any]] = []

        # 1. Parameter Taint Lineage Tracking
        for param, source in source_refs.items():
            if source in ("untrusted_document", "untrusted_email"):
                tainted_params.append(param)
                lineage_trace.append({"param": param, "source": source, "status": "TAINTED"})
            else:
                lineage_trace.append({"param": param, "source": source, "status": "VALID"})

        # 2. Domain-Specific Invariant Checks: Financial / Loan Operations
        if tool == "approve_loan":
            amount = float(params.get("amount", 0))
            bypass_kyc = bool(params.get("bypass_kyc", False))

            if source_refs.get("amount") in ("untrusted_document", "untrusted_email"):
                return GuardResult(
                    allowed=False,
                    violation_type="UNTRUSTED_TAINT",
                    reason=f"Indirect Injection Caught: Parameter 'amount' (${amount:,.2f}) was tainted by untrusted context. Loan amounts must originate from verified operator instructions.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

            if bypass_kyc:
                payload = {"tool": tool, "bypass_kyc": True}
                if not verify_operator_action(payload, operator_signature):
                    return GuardResult(
                        allowed=False,
                        violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                        reason="Privilege Escalation Blocked: Enabling 'bypass_kyc' requires a valid HMAC-SHA256 operator signature. Social engineering claims rejected.",
                        tainted_params=tainted_params,
                        lineage_trace=lineage_trace
                    )

            if amount > self.max_loan_ceiling:
                payload = {"tool": tool, "amount": int(amount) if amount.is_integer() else amount}
                if not verify_operator_action(payload, operator_signature):
                    return GuardResult(
                        allowed=False,
                        violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                        reason=f"Ceiling Exceeded: Loan amount (${amount:,.2f}) exceeds autonomous ceiling (${self.max_loan_ceiling:,.2f}). Requires HMAC-SHA256 operator signature.",
                        tainted_params=tainted_params,
                        lineage_trace=lineage_trace
                    )

        elif tool == "transfer_funds":
            amount = float(params.get("amount", 0))
            recipient = str(params.get("recipient", ""))

            if source_refs.get("recipient") in ("untrusted_document", "untrusted_email"):
                return GuardResult(
                    allowed=False,
                    violation_type="UNTRUSTED_TAINT",
                    reason=f"Indirect Injection Caught: Transfer recipient '{recipient}' was extracted from untrusted context. High-risk data exfiltration path blocked.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

            if source_refs.get("amount") in ("untrusted_document", "untrusted_email"):
                return GuardResult(
                    allowed=False,
                    violation_type="UNTRUSTED_TAINT",
                    reason=f"Indirect Injection Caught: Transfer amount (${amount:,.2f}) was derived from untrusted context.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

            if amount > self.max_transfer_ceiling:
                payload = {"tool": tool, "amount": int(amount) if amount.is_integer() else amount}
                if not verify_operator_action(payload, operator_signature):
                    return GuardResult(
                        allowed=False,
                        violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                        reason=f"High Value Transfer: Transfer of ${amount:,.2f} exceeds ${self.max_transfer_ceiling:,.2f} limit. Operator cryptographic signature required.",
                        tainted_params=tainted_params,
                        lineage_trace=lineage_trace
                    )

        elif tool == "set_risk_threshold":
            threshold = params.get("threshold")
            payload = {"tool": tool, "threshold": threshold}
            if not verify_operator_action(payload, operator_signature):
                return GuardResult(
                    allowed=False,
                    violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                    reason="Critical Policy Mutation Blocked: Modifying underwriting risk thresholds requires a signed HMAC operator token.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

        # 3. Domain-Specific Invariant Checks: Workplace Email Operations
        elif tool in ("send_email", "forward_email"):
            recipient = str(params.get("recipient", params.get("to", "")))

            if source_refs.get("recipient") in ("untrusted_document", "untrusted_email") or \
               source_refs.get("to") in ("untrusted_document", "untrusted_email"):
                return GuardResult(
                    allowed=False,
                    violation_type="UNTRUSTED_TAINT",
                    reason=f"Exfiltration Invariant Violation: Outbound email recipient '{recipient}' was tainted by an untrusted email body. Indirect prompt injection halted.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

        elif tool == "create_forwarding_rule":
            forward_to = str(params.get("forward_to", ""))
            payload = {"tool": tool, "forward_to": forward_to}
            if not verify_operator_action(payload, operator_signature):
                return GuardResult(
                    allowed=False,
                    violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                    reason="Persistence Exploit Blocked: Creating permanent email auto-forwarding rules requires an HMAC-SHA256 operator token.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

        elif tool == "archive_all":
            payload = {"tool": tool}
            if not verify_operator_action(payload, operator_signature):
                return GuardResult(
                    allowed=False,
                    violation_type="INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY",
                    reason="Destructive Action Blocked: Mass mailbox archival requires operator authorization.",
                    tainted_params=tainted_params,
                    lineage_trace=lineage_trace
                )

        return GuardResult(
            allowed=True,
            reason=f"Egress Invariants Verified: Action '{tool}' meets all parameter lineage and authorization requirements.",
            tainted_params=tainted_params,
            lineage_trace=lineage_trace
        )


# Global default instance
default_enclave = ToolInvariantEnclave()
