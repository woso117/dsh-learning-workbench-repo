"""Convert one uploaded file to Markdown with MarkItDown.

Usage: python markitdown_cli.py <path>
Writes UTF-8 Markdown to stdout; failures go to stderr with exit code 1.
"""
import sys


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: markitdown_cli.py <path>", file=sys.stderr)
        return 2
    try:
        from markitdown import MarkItDown
    except Exception as error:  # noqa: BLE001
        print(f"No module named 'markitdown': {error}", file=sys.stderr)
        return 1
    try:
        result = MarkItDown().convert(sys.argv[1])
        text = getattr(result, "text_content", "") or ""
    except Exception as error:  # noqa: BLE001
        print(f"markitdown conversion failed: {error}", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(text.encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
