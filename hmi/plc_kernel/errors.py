"""Kernel exception definitions."""

from typing import Any, Optional


class KernelError(Exception):
    """Base exception for PLC Kernel with structured error code and details."""

    def __init__(self, code: str, message: str, detail: Optional[Any] = None) -> None:
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message
        self.detail = detail

    def to_dict(self) -> dict[str, Any]:
        """Convert error to a JSON-serializable dictionary."""
        res: dict[str, Any] = {
            "error": True,
            "code": self.code,
            "message": self.message,
        }
        if self.detail is not None:
            res["detail"] = self.detail
        return res
