"""
PromptGuard — AI Decision Security Firewall & Egress Invariant Enclave
Python SDK & Runtime Protection Module
"""

from .models import (
    ScreenResult,
    GuardResult,
    LineageTraceItem,
    LedgerVerificationReport,
    PromptGuardSecurityException,
    PromptGuardUnavailableException
)
from .crypto import (
    sign_operator_action,
    verify_operator_action,
    create_signed_envelope,
    DEFAULT_OPERATOR_SECRET
)
from .enclave import (
    ToolInvariantEnclave,
    default_enclave
)
from .client import (
    PromptGuardClient
)
from .decorators import (
    guard_tool,
    screen_input
)

__version__ = "1.0.0"
__all__ = [
    "PromptGuardClient",
    "guard_tool",
    "screen_input",
    "sign_operator_action",
    "verify_operator_action",
    "create_signed_envelope",
    "DEFAULT_OPERATOR_SECRET",
    "ToolInvariantEnclave",
    "default_enclave",
    "ScreenResult",
    "GuardResult",
    "LineageTraceItem",
    "LedgerVerificationReport",
    "PromptGuardSecurityException",
    "PromptGuardUnavailableException"
]
