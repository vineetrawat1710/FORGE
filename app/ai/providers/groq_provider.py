from __future__ import annotations

import asyncio
import time
import json
import math
import re
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.logging import get_logger

logger = get_logger("ai.groq")


class GroqError(RuntimeError):
    """Raised when Groq cannot produce a completion. `code` is a short machine-readable reason."""

    def __init__(self, message: str, code: str = "provider_error", status_code: int | None = None, failed_generation: str | None = None):
        super().__init__(message)
        self.code = code
        self.status_code = status_code
        # On tool_use_failed Groq returns what the model actually wrote; often a usable answer.
        self.failed_generation = failed_generation


class GroqProvider:
    name = "groq"
    # model -> monotonic time until which its daily quota is known to be spent (shared across instances)
    _exhausted_until: dict[str, float] = {}

    def __init__(self, model: str | None = None):
        settings = get_settings()
        if not settings.groq_api_key:
            raise ValueError("GROQ_API_KEY is required for GroqProvider.")
        self.api_key = settings.groq_api_key
        self.base_url = settings.groq_base_url.rstrip("/")
        self.model = model or settings.ai_model
        self.temperature = settings.ai_temperature
        self.max_tokens = settings.ai_max_tokens
        self.timeout_seconds = settings.ai_timeout_seconds
        self.retries = settings.ai_retries
        # Used when the main model's daily quota is spent (Groq free tier: ~100 requests/day per model).
        fallback = settings.ai_fast_model
        self.fallback_model = fallback if fallback and fallback != self.model else None

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json"}

    def generate(self, system_prompt: str, user_prompt: str) -> str:
        payload = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
        }
        with httpx.Client(base_url=self.base_url, timeout=self.timeout_seconds) as client:
            response = client.post("/chat/completions", headers=self._headers(), content=json.dumps(payload))
            response.raise_for_status()
            data = response.json()
        choices = data.get("choices", [])
        if not choices:
            return ""
        message = choices[0].get("message", {})
        return str(message.get("content", "")).strip()

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        response_format: dict[str, Any] | None = None,
        max_tokens: int | None = None,
    ) -> dict[str, Any]:
        """One chat completion with optional tool calling. Returns the assistant message dict
        (`content` and possibly `tool_calls`). Retries rate limits and transient server errors."""
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": self.temperature,
            "max_tokens": max_tokens or self.max_tokens,
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice or "auto"
        if response_format:
            payload["response_format"] = response_format
        if self.model.startswith("openai/gpt-oss"):
            # Reasoning tokens count against output and the per-minute token budget; low is enough here.
            payload["reasoning_effort"] = "low"

        if self.fallback_model and GroqProvider._exhausted_until.get(self.model, 0) > time.monotonic():
            payload["model"] = self.fallback_model  # skip a request we know will be refused

        attempt = 0
        async with httpx.AsyncClient(base_url=self.base_url, timeout=self.timeout_seconds) as client:
            while True:
                try:
                    response = await client.post("/chat/completions", headers=self._headers(), json=payload)
                except httpx.TimeoutException as exc:
                    raise GroqError("The AI provider timed out.", code="timeout") from exc
                except httpx.HTTPError as exc:
                    raise GroqError(f"Could not reach the AI provider: {exc}", code="unreachable") from exc

                if response.status_code == 200:
                    data = response.json()
                    choices = data.get("choices") or []
                    if not choices:
                        raise GroqError("The AI provider returned no answer.", code="empty")
                    return choices[0].get("message") or {}

                if response.status_code == 429 and _is_daily_limit(response.text):
                    # Waiting cannot help with a per-day quota: switch models once, else fail fast with a clear message.
                    GroqProvider._exhausted_until[payload["model"]] = time.monotonic() + _reset_seconds(response.text)
                    if self.fallback_model and payload["model"] != self.fallback_model:
                        logger.warning(f"Groq daily limit reached for {payload['model']}; falling back to {self.fallback_model}")
                        payload["model"] = self.fallback_model
                        continue
                    logger.warning("Groq daily limit reached for every configured model; set another AI_CHAT_MODEL or upgrade the Groq plan.")
                    raise GroqError(
                        "The AI has reached its daily request limit. "
                        f"It will be available again in {_friendly_wait(_reset_seconds(response.text))}. "
                        "Requests you send yourself still work as normal.",
                        code="daily_limit", status_code=429,
                    )

                retryable = response.status_code == 429 or response.status_code >= 500
                max_attempts = max(self.retries, 3) if response.status_code == 429 else self.retries
                if retryable and attempt < max_attempts:
                    attempt += 1
                    delay = _retry_delay(response, attempt)
                    logger.warning(f"Groq returned {response.status_code}; retrying in {delay:.1f}s (attempt {attempt})")
                    await asyncio.sleep(delay)
                    continue

                error_body = _error_body(response)
                code = error_body.get("code") or ("rate_limited" if response.status_code == 429 else "provider_error")
                message = error_body.get("message") or f"AI provider returned HTTP {response.status_code}."
                raise GroqError(message, code=str(code), status_code=response.status_code, failed_generation=error_body.get("failed_generation") or None)


def _reset_seconds(text: str) -> float:
    """'try again in 14m24.5s' -> 864.5; defaults to 10 minutes when Groq does not say."""
    match = re.search(r"try again in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)", text)
    if not match or not match.group(1):
        return 600.0
    total = 0.0
    for value, unit in re.findall(r"([\d.]+)([hms])", match.group(1)):
        total += float(value) * {"h": 3600, "m": 60, "s": 1}[unit]
    return total or 600.0


def _friendly_wait(seconds: float) -> str:
    """864.5 -> 'about 15 minutes'; 5400 -> 'about 1 h 30 min'."""
    minutes = max(1, math.ceil(seconds / 60))
    if minutes < 2:
        return "about a minute"
    if minutes < 60:
        return f"about {minutes} minutes"
    hours, rest = divmod(minutes, 60)
    return f"about {hours} h" + (f" {rest} min" if rest else "")


def _is_daily_limit(text: str) -> bool:
    lowered = text.lower()
    return "per day" in lowered or "(rpd)" in lowered or "(tpd)" in lowered


def _retry_delay(response: httpx.Response, attempt: int) -> float:
    # Groq says exactly how long to wait in the message ("Please try again in 2.025s"); prefer that.
    match = re.search(r"try again in ([0-9.]+)(ms|s)", response.text)
    if match:
        value = float(match.group(1)) / (1000 if match.group(2) == "ms" else 1)
        return min(value + 0.25, 10.0)
    header = response.headers.get("retry-after")
    try:
        if header is not None:
            return min(float(header), 10.0)
    except ValueError:
        pass
    return min(0.75 * (2 ** (attempt - 1)), 4.0)


def _error_body(response: httpx.Response) -> dict[str, Any]:
    try:
        error = response.json().get("error") or {}
        return error if isinstance(error, dict) else {"message": str(error)}
    except ValueError:
        return {"message": response.text[:300]}
