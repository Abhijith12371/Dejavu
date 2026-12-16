"""Thin, defensive LLM client (Groq's OpenAI-compatible API by default).

Handles the failure modes the hackathon brief warns about: models that wrap
JSON in prose or <think> tags, JSON-mode validation errors, rate limits, and
falling back to a second model.
"""
from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any

import httpx

log = logging.getLogger("dejavu.llm")


class LLMError(RuntimeError):
    pass


class LLM:
    def __init__(self, api_key: str | None = None, base_url: str | None = None, models: list[str] | None = None,
                 use_env: bool = True) -> None:
        """With use_env=False (a user's own workspace) nothing comes from the server's environment."""
        env = (lambda k, d="": os.getenv(k, d)) if use_env else (lambda k, d="": d)
        self.api_key = (api_key or env("GROQ_API_KEY").strip() or env("LLM_API_KEY").strip() or "").strip()
        self.base_url = (base_url or env("LLM_BASE_URL", "https://api.groq.com/openai/v1")).rstrip("/")
        self.models = models or [m.strip() for m in env(
            "LLM_MODELS", "openai/gpt-oss-120b,qwen/qwen3-32b").split(",") if m.strip()]

    @property
    def available(self) -> bool:
        return bool(self.api_key)

    def _post(self, model: str, messages: list[dict], json_mode: bool, temperature: float,
              max_tokens: int = 2500) -> str:
        body: dict[str, Any] = {"model": model, "messages": messages, "temperature": temperature,
                                "max_tokens": max_tokens}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        r = httpx.post(f"{self.base_url}/chat/completions", json=body, timeout=150,
                       headers={"Authorization": f"Bearer {self.api_key}"})
        if r.status_code == 429:
            wait = float(r.headers.get("retry-after", "2"))
            time.sleep(min(wait, 8))
            raise LLMError("rate limited")
        if r.status_code in (401, 403):
            raise LLMError(f"your AI provider at {self.base_url} rejected the AI key ({r.status_code}). Check the key and the model name.")
        if r.status_code >= 400:
            raise LLMError(f"{r.status_code}: {r.text[:300]}")
        return r.json()["choices"][0]["message"]["content"] or ""

    def chat(self, messages: list[dict], *, json_mode: bool = False, temperature: float = 0.2,
             max_tokens: int = 2500) -> str:
        if not self.available:
            raise LLMError("no AI key: add your own AI key (in VS Code: run \"DejaVu: Set Up\")")
        last: Exception | None = None
        for model in self.models:
            for attempt in range(2):
                try:
                    # Some providers reject json_mode when the model emits malformed JSON;
                    # the second attempt drops json_mode and relies on extract_json.
                    return self._post(model, messages, json_mode and attempt == 0, temperature, max_tokens)
                except (LLMError, httpx.HTTPError, KeyError) as e:
                    last = e
                    log.warning("LLM %s attempt %d failed: %s", model, attempt + 1, e)
        raise LLMError(f"all models failed: {last}")

    def chat_json(self, messages: list[dict], temperature: float = 0.2, max_tokens: int = 2500) -> dict:
        raw = self.chat(messages, json_mode=True, temperature=temperature, max_tokens=max_tokens)
        try:
            return extract_json(raw)
        except ValueError:
            repair = messages + [{"role": "assistant", "content": raw},
                                 {"role": "user", "content": "That was not valid JSON. Reply with ONLY the JSON object."}]
            return extract_json(self.chat(repair, json_mode=False, temperature=0, max_tokens=max_tokens))


def extract_json(text: str) -> dict:
    text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
    fence = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, flags=re.S)
    if fence:
        text = fence.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise ValueError("no JSON object in model output")
    return json.loads(text[start:end + 1])
