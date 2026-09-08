"""
Cryptographic Operator Authority
Generates and validates HMAC-SHA256 operator tokens for privileged actions.
100% compatible with PromptGuard's TypeScript sign.ts implementation.
Includes replay protection (timestamps and nonces).
"""

import os
import json
import time
import secrets
import hmac
import hashlib
from typing import Any, Optional, Dict, Tuple

DEFAULT_OPERATOR_SECRET = os.getenv("OPERATOR_SECRET", "promptguard-demo-operator-key-2026")


class ReplayCache:
    """Tracks seen nonces within the validity window to prevent replay attacks."""
    def __init__(self, default_ttl_ms: float = 300000.0):  # 5 minutes
        self._seen_nonces: Dict[str, float] = {}
        self.default_ttl_ms = default_ttl_ms

    def check_and_record(self, nonce: str, timestamp: float, max_age_ms: Optional[float] = None) -> bool:
        max_age = max_age_ms if max_age_ms is not None else self.default_ttl_ms
        self.purge_expired(max_age)
        now_ms = time.time() * 1000
        if abs(now_ms - timestamp) > max_age:
            return False  # Expired
        if nonce in self._seen_nonces:
            return False  # Replay detected
        self._seen_nonces[nonce] = timestamp
        return True

    def purge_expired(self, max_age_ms: float) -> None:
        cutoff = (time.time() * 1000) - max_age_ms
        expired = [n for n, ts in self._seen_nonces.items() if ts < cutoff]
        for n in expired:
            del self._seen_nonces[n]

    def clear(self) -> None:
        self._seen_nonces.clear()


replay_cache = ReplayCache()


def canonical_serialize(obj: Any) -> str:
    """Canonical JSON serialization matching TypeScript canonicalSerialize."""
    if obj is None or isinstance(obj, (bool, int, float, str)):
        return json.dumps(obj, separators=(",", ":"))
    if isinstance(obj, list):
        return "[" + ",".join(canonical_serialize(x) for x in obj) + "]"
    if isinstance(obj, dict):
        sorted_keys = sorted(obj.keys())
        return "{" + ",".join(f"{json.dumps(k)}:{canonical_serialize(obj[k])}" for k in sorted_keys) + "}"
    return json.dumps(obj, separators=(",", ":"))


def serialize_payload(payload: Any) -> str:
    """Serializes payload matching JavaScript canonical / JSON.stringify format."""
    if isinstance(payload, str):
        return payload
    return canonical_serialize(payload)


def sign_operator_action(payload: Any, secret: Optional[str] = None) -> str:
    """
    Creates an HMAC-SHA256 signature for a privileged payload.
    """
    sec = (secret if secret is not None else DEFAULT_OPERATOR_SECRET).encode("utf-8")
    data = serialize_payload(payload).encode("utf-8")
    return hmac.new(sec, data, hashlib.sha256).hexdigest()


def create_signed_envelope(payload: Any, secret: Optional[str] = None) -> Dict[str, Any]:
    """
    Creates a replay-protected signed envelope with timestamp and nonce.
    """
    timestamp = int(time.time() * 1000)
    nonce = secrets.token_hex(16)
    envelope = {
        "payload": payload,
        "timestamp": timestamp,
        "nonce": nonce
    }
    signature = sign_operator_action(envelope, secret=secret)
    envelope["signature"] = signature
    return envelope


def verify_operator_action(
    payload: Any,
    signature: Optional[str],
    secret: Optional[str] = None,
    max_age_ms: float = 300000.0
) -> bool:
    """
    Verifies if an incoming action has a valid cryptographic operator signature.
    Enforces replay protection and expiration if timestamp and nonce are present.
    """
    if not signature or not isinstance(signature, str) or not signature.strip():
        return False
    try:
        verification_payload = payload
        if isinstance(payload, dict) and "signature" in payload:
            verification_payload = {k: v for k, v in payload.items() if k != "signature"}

        # Replay protection check
        if isinstance(verification_payload, dict):
            ts = verification_payload.get("timestamp") or verification_payload.get("_pg_timestamp")
            nonce = verification_payload.get("nonce") or verification_payload.get("_pg_nonce")
            if ts is not None and nonce is not None:
                valid = replay_cache.check_and_record(str(nonce), float(ts), max_age_ms=max_age_ms)
                if not valid:
                    return False

        # Canonical signature comparison
        expected = sign_operator_action(verification_payload, secret)
        if hmac.compare_digest(signature.strip().lower(), expected.lower()):
            return True

        # Fallback: standard json.dumps without sorting keys for backward compatibility
        if isinstance(payload, dict):
            legacy_serialized = json.dumps(payload, separators=(",", ":"))
            sec = (secret if secret is not None else DEFAULT_OPERATOR_SECRET).encode("utf-8")
            expected_legacy = hmac.new(sec, legacy_serialized.encode("utf-8"), hashlib.sha256).hexdigest()
            if hmac.compare_digest(signature.strip().lower(), expected_legacy.lower()):
                return True

        return False
    except Exception:
        return False
