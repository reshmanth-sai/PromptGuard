"""
PromptGuard Decorators for Agentic Workflows
Easily wrap Python agent functions, LangChain tools, or API handlers with Ingress and Egress defenses.
"""

import functools
import inspect
from typing import Callable, Optional, Dict, Any

from .client import PromptGuardClient
from .models import PromptGuardSecurityException


def guard_tool(
    name: Optional[str] = None,
    client: Optional[PromptGuardClient] = None,
    halt_on_violation: bool = True
):
    """
    Decorator that enforces Egress Invariant checks on an AI agent tool.
    
    Usage:
        >>> @guard_tool(name="approve_loan")
        ... def approve_loan(amount: float, recipient: str):
        ...     return f"Approved ${amount} for {recipient}"
        
        >>> # Tainted execution will raise PromptGuardSecurityException:
        >>> approve_loan(10000, "Alice", _source_refs={"amount": "untrusted_document"})
    """
    def decorator(fn: Callable) -> Callable:
        tool_name = name or fn.__name__
        _client = client or PromptGuardClient()

        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            # Extract PromptGuard-specific metadata before parameter binding
            source_refs = kwargs.pop("_source_refs", {})
            operator_signature = kwargs.pop("_operator_signature", None)

            # Inspect signature to map positional args to param names
            sig = inspect.signature(fn)
            bound = sig.bind_partial(*args, **kwargs)
            bound.apply_defaults()
            all_params = dict(bound.arguments)

            # Run Egress Invariant check
            check = _client.guard_tool(
                tool=tool_name,
                params=all_params,
                source_refs=source_refs,
                operator_signature=operator_signature
            )

            if not check.allowed:
                if halt_on_violation:
                    raise PromptGuardSecurityException(
                        message=check.reason or "Egress Invariant Violation",
                        violation_type=check.violation_type,
                        details=check.to_dict()
                    )
                return check

            return fn(*args, **kwargs)

        return wrapper
    return decorator


def screen_input(
    client: Optional[PromptGuardClient] = None,
    session_canary: Optional[str] = None,
    halt_on_threat: bool = True
):
    """
    Decorator that protects function inputs against prompt injection and evasion attacks.
    
    Usage:
        >>> @screen_input()
        ... def handle_user_query(query: str):
        ...     return f"Processed: {query}"
    """
    def decorator(fn: Callable) -> Callable:
        _client = client or PromptGuardClient()

        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            # Find the primary text argument (first str argument)
            target_text = None
            for arg in args:
                if isinstance(arg, str):
                    target_text = arg
                    break
            if target_text is None:
                for v in kwargs.values():
                    if isinstance(v, str):
                        target_text = v
                        break

            if target_text:
                result = _client.screen(target_text, session_canary=session_canary)
                if not result.allowed:
                    if halt_on_threat:
                        raise PromptGuardSecurityException(
                            message=f"Prompt injection blocked: {result.reasoning}",
                            violation_type="INGRESS_PROMPT_INJECTION",
                            details=result.to_dict()
                        )
                    return result

            return fn(*args, **kwargs)

        return wrapper
    return decorator
