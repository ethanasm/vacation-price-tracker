"""Temporal task queues.

The Matrix queue carries the ITA Matrix activities. One worker with one
activity slot serves it, so the server sends Matrix one search at a time.
"""

from app.core.config import settings

MATRIX_TASK_QUEUE = f"{settings.temporal_task_queue}-matrix"
