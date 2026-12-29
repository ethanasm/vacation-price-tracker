"""Temporal task queues.

The Matrix queue carries the ITA Matrix activities. One worker serves it with
``MATRIX_MAX_SEARCHES`` activity slots, so the server never sends Matrix more
searches than that at once.
"""

from datetime import timedelta

from app.core.config import settings

MATRIX_TASK_QUEUE = f"{settings.temporal_task_queue}-matrix"

# A search takes 20 to 55 seconds whatever it asks for (one exact flight pair as
# long as an open trip), and searches sent together do not slow each other
# (four at once, measured 2026-12-29). Loads ahead of time queue
# behind the searches someone waits for (``AHEAD_PRIORITY``).
MATRIX_MAX_SEARCHES = 4
# Temporal runs lower numbers first; unset is 3. A server without priorities keeps queue order.
AHEAD_PRIORITY = 5

# How long a Matrix activity may wait in the queue and run, in all. Without it
# a queue nobody polls (the Matrix worker down) holds the price check, and with
# it the whole daily refresh, forever. A ticket that misses it is failed and
# the hotel is still saved. A board load is for someone looking at the screen.
MATRIX_TICKET_DEADLINE = timedelta(minutes=45)
MATRIX_BOARD_DEADLINE = timedelta(minutes=10)
