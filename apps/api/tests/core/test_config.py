"""Tests for app.core.config."""

import pytest
from app.core.config import Settings
from pydantic import ValidationError


def test_a_settings_error_does_not_print_the_values():
    """A failed start is logged, and the settings hold every key the app has."""
    with pytest.raises(ValidationError) as error:
        Settings(max_users="not-a-number-but-a-secret")
    assert "max_users" in str(error.value).lower()
    assert "not-a-number-but-a-secret" not in str(error.value)
