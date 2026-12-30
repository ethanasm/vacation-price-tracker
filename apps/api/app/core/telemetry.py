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
from collections.abc import AsyncGenerator, Awaitable, Callable, Iterator
from contextlib import aclosing, contextmanager
from typing import Any, Literal

import langfuse as langfuse_sdk
from opentelemetry import context as otel_context
from opentelemetry.context import Context

from app.core.config import settings

logger = logging.getLogger(__name__)

ObservationType = Literal["span", "generation", "tool"]
_DONE = object()


@contextmanager
def _quietly() -> Iterator[None]:
    """Keep a tracing failure out of the request it happens in."""
    try:
        yield
    except Exception as error:
        logger.warning(
            "Langfuse tracing failed",
            extra={"event": "langfuse.trace_failed", "reason": type(error).__name__},
        )


def _create_client() -> langfuse_sdk.Langfuse | None:
    """The Langfuse client, or None when no keys are set."""
    if not settings.langfuse_enabled:
        return None
    client = langfuse_sdk.Langfuse(
        public_key=settings.langfuse_public_key,
        secret_key=settings.langfuse_secret_key,
        base_url=settings.langfuse_host or None,
        environment=(settings.langfuse_environment or settings.environment).lower(),
    )
    logger.info("Langfuse tracing enabled host=%s", settings.langfuse_host)
    return client


langfuse = _create_client()


def _with_attributes(**attributes: Any) -> Context | None:
    """The current context plus who and what a trace is for, or None if that failed."""
    with _quietly(), langfuse_sdk.propagate_attributes(**attributes):
        return otel_context.get_current()
    return None


class _TraceContext:
    """Adds details to the running trace. Does nothing when tracing is off."""

    def update_current_observation(self, *, usage: dict[str, int] | None = None, **details: Any) -> None:
        """Set the input, output, level or model details of the current observation."""
        if langfuse is None:
            return
        with _quietly():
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
        attributes = _with_attributes(user_id=user_id, session_id=session_id, tags=tags)
        if attributes is not None:
            # Left attached on purpose: it ends with the observation, whose own context replaces it.
            otel_context.attach(attributes)
        if input is not None:
            self.update_current_observation(input=input)


langfuse_context = _TraceContext()


@contextmanager
def conversation_trace(conversation_id: str) -> Iterator[None]:
    """File every trace started in this block under a conversation. Don't ``yield`` inside it."""
    attributes = None if langfuse is None else _with_attributes(session_id=conversation_id)
    token = None if attributes is None else otel_context.attach(attributes)
    try:
        yield
    finally:
        if token is not None:
            otel_context.detach(token)


class _Trace:
    """One running observation, and the context its function runs in."""

    def __init__(self, observation: Any, context: Context) -> None:
        self._observation = observation
        self._context = context

    @contextmanager
    def current(self) -> Iterator[None]:
        """Make this the current trace for a block, keeping what the block adds for the next one."""
        token = otel_context.attach(self._context)
        try:
            yield
        finally:
            self._context = otel_context.get_current()
            otel_context.detach(token)

    def failed(self, error: BaseException) -> None:
        # A closed chat or a shutdown stops the work, which is not a fault.
        level = "WARNING" if isinstance(error, asyncio.CancelledError) else "ERROR"
        with _quietly():
            self._observation.update(level=level, status_message=str(error) or type(error).__name__)

    def end(self) -> None:
        with _quietly():
            self._observation.end()

    def set_output(self, summarize: Callable[[list[Any]], Any], yielded: list[Any]) -> None:
        with _quietly():
            self._observation.update(output=summarize(yielded))


def _start(name: str, as_type: ObservationType) -> _Trace | None:
    """Start an observation, or return None so the function runs untraced."""
    with (
        _quietly(),
        langfuse.start_as_current_observation(name=name, as_type=as_type, end_on_exit=False) as observation,
    ):
        return _Trace(observation, otel_context.get_current())
    return None


def observe(
    name: str,
    *,
    as_type: ObservationType = "span",
    output: Callable[[list[Any]], Any] | None = None,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Trace an async function or async generator, or leave it untouched when tracing is off.

    Arguments and results are not recorded: the function adds what is worth
    keeping through ``langfuse_context``. ``output`` turns everything an async
    generator yielded into the trace's output. A failure in tracing itself is
    logged and never reaches the caller.
    """

    def decorator(func: Callable[..., Any]) -> Callable[..., Any]:
        if langfuse is None:
            return func
        if inspect.isasyncgenfunction(func):
            return _observe_generator(func, name, as_type, output)
        return _observe_coroutine(func, name, as_type)

    return decorator


def _observe_coroutine(
    func: Callable[..., Awaitable[Any]], name: str, as_type: ObservationType
) -> Callable[..., Awaitable[Any]]:
    @functools.wraps(func)
    async def traced(*args: Any, **kwargs: Any) -> Any:
        trace = _start(name, as_type)
        if trace is None:
            return await func(*args, **kwargs)
        try:
            with trace.current():
                return await func(*args, **kwargs)
        except (Exception, asyncio.CancelledError) as error:
            trace.failed(error)
            raise
        finally:
            trace.end()

    return traced


def _observe_generator(
    func: Callable[..., AsyncGenerator[Any, None]],
    name: str,
    as_type: ObservationType,
    output: Callable[[list[Any]], Any] | None,
) -> Callable[..., AsyncGenerator[Any, None]]:
    """Trace an async generator in the task that reads it.

    The SDK's own decorator runs every step in a new task. A dropped response is
    then no longer cancelled through the model call, and its spend goes uncounted.
    """

    @functools.wraps(func)
    async def traced(*args: Any, **kwargs: Any) -> AsyncGenerator[Any, None]:
        steps = func(*args, **kwargs)
        trace = _start(name, as_type)
        if trace is None:
            async with aclosing(steps):
                async for item in steps:
                    yield item
            return
        yielded: list[Any] = []
        try:
            while True:
                # The trace is current only while a step runs, never in the reader between steps.
                with trace.current():
                    item = await anext(steps, _DONE)
                if item is _DONE:
                    break
                if output:
                    yielded.append(item)
                yield item
        except (Exception, asyncio.CancelledError) as error:
            trace.failed(error)
            raise
        finally:
            try:
                with trace.current():
                    await steps.aclose()
            finally:
                if output:
                    trace.set_output(output, yielded)
                trace.end()

    return traced


def flush() -> None:
    """Send queued traces before shutdown."""
    if langfuse is not None:
        with _quietly():
            langfuse.flush()


__all__ = ["conversation_trace", "flush", "langfuse", "langfuse_context", "observe"]
