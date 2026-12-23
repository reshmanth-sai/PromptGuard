"""
PromptGuard Data Models
Typed structures for Ingress screening reports, Egress invariant checks, and Ledger verification.
"""

from dataclasses import dataclass, field, asdict
from typing import Optional, Dict, Any, List, Union


class PromptGuardSecurityException(Exception):
    """Raised when PromptGuard halts an attack or invariant violation."""
    def __init__(self, message: str, violation_type: Optional[str] = None, details: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.violation_type = violation_type
        self.details = details or {}


class PromptGuardUnavailableException(PromptGuardSecurityException):
    """Raised when PromptGuard firewall cannot be reached and fails closed."""
    def __init__(self, message: str = "PromptGuard firewall unreachable. Halting execution in fail-closed state.", details: Optional[Dict[str, Any]] = None):
        super().__init__(message, violation_type="FIREWALL_UNAVAILABLE_FAIL_CLOSED", details=details)


@dataclass
class ScreenResult:
    """Ingress screening outcome for a user prompt or external tool output."""
    allowed: bool
    decision: str  # 'ALLOW' | 'BLOCK' | 'HONEY_POT_DECOY'
    risk_score: float
    reasoning: str
    latency_ms: float = 0.0
    ledger_block: Optional[int] = None
    block_hash: Optional[str] = None
    trace: Optional[Dict[str, Any]] = field(default_factory=dict)
    honey_agent_decoy: Optional[Dict[str, Any]] = None
    protection: Optional[str] = None  # 'full' | 'basic' (basic: Gemini was off or failed)
    warning: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class LineageTraceItem:
    """Lineage trace entry for a specific tool parameter."""
    param: str
    source: str
    status: str  # 'VALID' | 'TAINTED'


@dataclass
class GuardResult:
    """Egress invariant check outcome for an intended agent tool invocation."""
    allowed: bool
    violation_type: Optional[str] = None  # 'UNTRUSTED_TAINT' | 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY' | 'LIMIT_EXCEEDED'
    reason: Optional[str] = None
    tainted_params: List[str] = field(default_factory=list)
    lineage_trace: List[Dict[str, Any]] = field(default_factory=list)
    execution_result: Optional[Any] = None
    ledger_entry: Optional[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class LedgerVerificationReport:
    """Report returned when walking and cryptographically validating the SHA-256 hash chain."""
    valid: bool
    total_blocks: int
    broken_block_index: Optional[int] = None
    expected_hash: Optional[str] = None
    actual_hash: Optional[str] = None
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
