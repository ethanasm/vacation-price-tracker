"""Langfuse tracing of the assistant: model calls, the tools it runs and each reply.

``observe`` marks a function to trace, and ``langfuse_context`` adds details to the
trace that is running. Without credentials both do nothing, so tests and local runs
send nothing. Spans are exported from a background thread, never in the request.
"""

from __future__ import annotations

import asyncio
import functools
import inspect
import logging
from collections.abc import AsyncGenerator, Callable
from typing import Any, Literal

import langfuse as langfuse_sdk
from opentelemetry import context as otel_context

from app.core.config import settings

logger = logging.getLogger(__name__)


def _create_client() -> langfuse_sdk.Langfuse | None:
    """The Langfuse client, or None when no keys are set."""
    if not settings.langfuse_enabled:
        return None
    client = langfuse_sdk.Langfuse(
        public_key=settings.langfuse_public_key,
        secret_key=settings.langfuse_secret_key,
        base_url=settings.langfuse_host,
        environment=(settings.langfuse_environment or settings.environment).lower(),
    )
    logger.info("Langfuse tracing enabled host=%s", settings.langfuse_host)
    return client


langfuse = _create_client()


class _TraceContext:
    """Adds details to the running trace. Does nothing when tracing is off."""

    def update_current_observation(self, *, usage: dict[str, int] | None = None, **details: Any) -> None:
        """Set the input, output, level or model details of the current observation."""
        if langfuse is None:
            return
        if usage is not None or "model" in details:
            langfuse.update_current_generation(usage_details=usage, **details)
        else:
            langfuse.update_current_span(**details)

    def update_current_trace(
        self,
        *,
        user_id: str | None = None,
        session_id: str | None = None,
        tags: list[str] | None = None,
        input: Any = None,
    ) -> None:
        """Set who and what the trace is for, on this observation and those started inside it."""
        if langfuse is None:
            return
        with langfuse_sdk.propagate_attributes(user_id=user_id, session_id=session_id, tags=tags):
            attributes = otel_context.get_current()
        # Left attached on purpose: it ends with the observation, whose own context replaces it.
        otel_context.attach(attributes)
        if input is not None:
            langfuse.update_current_span(input=input)


langfuse_context = _TraceContext()


def observe(
    name: str,
    *,
    as_type: Literal["span", "generation", "tool"] = "span",
    output: Callable[[list[Any]], Any] | None = None,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Trace an async function, or leave it untouched when tracing is off.

    Arguments and results are not recorded: the function adds what is worth
    keeping through ``langfuse_context``. ``output`` turns everything an async
    generator yielded into the trace's output.
    """

    def decorator(func: Callable[..., Any]) -> Callable[..., Any]:
        if langfuse is None:
            return func
        if inspect.isasyncgenfunction(func):
            return _observe_generator(func, name, as_type, output)
        return langfuse_sdk.observe(func, name=name, as_type=as_type, capture_input=False, capture_output=False)

    return decorator


def _observe_generator(
    func: Callable[..., AsyncGenerator[Any, None]],
    name: str,
    as_type: Literal["span", "generation", "tool"],
    output: Callable[[list[Any]], Any] | None,
) -> Callable[..., AsyncGenerator[Any, None]]:
    """Trace an async generator in the task that reads it.

    The SDK's own decorator runs every step in a new task. A dropped response is
    then no longer cancelled through the model call, and its spend goes uncounted.
    """

    @functools.wraps(func)
    async def traced(*args: Any, **kwargs: Any) -> AsyncGenerator[Any, None]:
        with langfuse.start_as_current_observation(name=name, as_type=as_type, end_on_exit=False) as observation:
            inside = otel_context.get_current()
        steps = func(*args, **kwargs)
        yielded: list[Any] = []
        try:
            while True:
                # The trace is current only while a step runs, never in the reader between steps.
                token = otel_context.attach(inside)
                try:
                    item = await anext(steps)
                except StopAsyncIteration:
                    break
                finally:
                    inside = otel_context.get_current()
                    otel_context.detach(token)
                if output:
                    yielded.append(item)
                yield item
        except (Exception, asyncio.CancelledError) as error:
            observation.update(level="ERROR", status_message=str(error) or type(error).__name__)
            raise
        finally:
            try:
                await steps.aclose()
            finally:
                if output:
                    observation.update(output=output(yielded))
                observation.end()

    return traced


def flush() -> None:
    """Send queued traces before shutdown."""
    if langfuse is not None:
        langfuse.flush()


__all__ = ["flush", "langfuse", "langfuse_context", "observe"]
