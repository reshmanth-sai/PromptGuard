"""
PromptGuard Command Line Interface (CLI)
Enables interactive screening, HMAC signature generation, and ledger verification from the terminal.
"""

import sys
import json
import argparse
from typing import Any, Optional

from .client import PromptGuardClient
from .crypto import sign_operator_action, verify_operator_action


def parse_json_arg(value: Optional[str], default: Any) -> Any:
    if not value:
        return default
    try:
        return json.loads(value)
    except Exception as e:
        print(f"Error parsing JSON argument '{value}': {e}", file=sys.stderr)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(
        prog="promptguard",
        description="PromptGuard CLI — AI Decision Security Firewall & Invariant Enclave"
    )
    parser.add_argument("--url", default="http://localhost:3000", help="PromptGuard server base URL (default: http://localhost:3000)")
    parser.add_argument("--secret", default=None, help="Operator secret key for HMAC actions")

    subparsers = parser.add_subparsers(dest="command", required=True)

    # 1. screen command
    screen_parser = subparsers.add_parser("screen", help="Screen a prompt or tool output for prompt injection")
    screen_parser.add_argument("text", help="Text or prompt to screen")
    screen_parser.add_argument("--canary", default=None, help="Optional boundary canary token")
    screen_parser.add_argument("--force-judge", action="store_true", help="Force LLM Judge evaluation")
    screen_parser.add_argument("--json", action="store_true", help="Output full JSON report")

    # 2. guard command
    guard_parser = subparsers.add_parser("guard", help="Evaluate an agent tool call against safety invariants")
    guard_parser.add_argument("--tool", required=True, help="Tool name (e.g. approve_loan, send_email)")
    guard_parser.add_argument("--params", required=True, help="JSON string of tool parameters")
    guard_parser.add_argument("--source-refs", default="{}", help="JSON string mapping parameter names to taint sources")
    guard_parser.add_argument("--signature", default=None, help="HMAC operator signature if privileged")
    guard_parser.add_argument("--json", action="store_true", help="Output full JSON result")

    # 3. sign command
    sign_parser = subparsers.add_parser("sign", help="Generate an HMAC-SHA256 operator authorization signature")
    sign_parser.add_argument("payload", help="JSON string or raw text payload to sign")

    # 4. verify-sig command
    verify_sig_parser = subparsers.add_parser("verify-sig", help="Verify an HMAC-SHA256 operator signature")
    verify_sig_parser.add_argument("payload", help="JSON string or raw text payload")
    verify_sig_parser.add_argument("--signature", required=True, help="Signature to verify")

    # 5. verify-ledger command
    ledger_parser = subparsers.add_parser("verify-ledger", help="Verify the cryptographic integrity of the SHA-256 audit ledger")

    # 6. forensic command
    forensic_parser = subparsers.add_parser("forensic", help="Export OWASP Top 10 incident brief for a ledger record")
    forensic_parser.add_argument("id", help="Ledger record ID (e.g. SCR-xxx or EGR-xxx)")

    # 7. scan-doc command
    scan_doc_parser = subparsers.add_parser("scan-doc", help="Scan a PDF, DOCX, or text document for prompt injection")
    scan_doc_parser.add_argument("path", help="Path to the document file to scan")

    args = parser.parse_args()
    client = PromptGuardClient(base_url=args.url, operator_secret=args.secret)

    if args.command == "screen":
        try:
            res = client.screen(args.text, session_canary=args.canary, force_judge=args.force_judge)
            if args.json:
                print(json.dumps(res.to_dict(), indent=2))
            else:
                symbol = "✅ ALLOW" if res.allowed else "🚨 BLOCK"
                print(f"Decision:    {symbol}")
                print(f"Risk Score:  {res.risk_score:.2f}")
                print(f"Reasoning:   {res.reasoning}")
                if res.latency_ms:
                    print(f"Latency:     {res.latency_ms:.2f}ms")
                if res.ledger_block is not None:
                    print(f"Ledger:      Block #{res.ledger_block} ({res.block_hash[:16]}...)")
            sys.exit(0 if res.allowed else 1)
        except Exception as e:
            print(f"Error screening: {e}", file=sys.stderr)
            sys.exit(2)

    elif args.command == "guard":
        params = parse_json_arg(args.params, {})
        source_refs = parse_json_arg(args.source_refs, {})
        res = client.guard_tool(
            tool=args.tool,
            params=params,
            source_refs=source_refs,
            operator_signature=args.signature
        )
        if args.json:
            print(json.dumps(res.to_dict(), indent=2))
        else:
            status = "✅ ALLOWED" if res.allowed else "🛑 BLOCKED"
            print(f"Action:      {args.tool}")
            print(f"Status:      {status}")
            if res.violation_type:
                print(f"Violation:   {res.violation_type}")
            print(f"Reason:      {res.reason}")
            if res.tainted_params:
                print(f"Tainted:     {', '.join(res.tainted_params)}")
        sys.exit(0 if res.allowed else 1)

    elif args.command == "sign":
        payload = parse_json_arg(args.payload, args.payload)
        sig = sign_operator_action(payload, secret=args.secret)
        print(f"Signature: {sig}")

    elif args.command == "verify-sig":
        payload = parse_json_arg(args.payload, args.payload)
        is_valid = verify_operator_action(payload, args.signature, secret=args.secret)
        print("VALID" if is_valid else "INVALID")
        sys.exit(0 if is_valid else 1)

    elif args.command == "verify-ledger":
        try:
            report = client.verify_ledger()
            if report.valid:
                print(f"✅ Audit Ledger Verified: All {report.total_blocks} blocks are cryptographically intact.")
                sys.exit(0)
            else:
                print(f"🚨 INTEGRITY BREACH DETECTED: Tamper found at Block #{report.broken_block_index}!")
                print(f"Expected Hash: {report.expected_hash}")
                print(f"Actual Hash:   {report.actual_hash}")
                sys.exit(1)
        except Exception as e:
            print(f"Error verifying ledger: {e}", file=sys.stderr)
            sys.exit(2)

    elif args.command == "forensic":
        try:
            report = client.get_forensic_report(args.id)
            print(json.dumps(report, indent=2))
        except Exception as e:
            print(f"Error fetching forensic brief: {e}", file=sys.stderr)
            sys.exit(2)

    elif args.command == "scan-doc":
        try:
            result = client.scan_document(args.path)
            print(json.dumps(result, indent=2))
            sys.exit(0 if result.get("verdict") == "CLEAN" else 1)
        except Exception as e:
            print(f"Error scanning document: {e}", file=sys.stderr)
            sys.exit(2)


if __name__ == "__main__":
    main()
