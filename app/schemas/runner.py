"""Collection runner: run a collection's requests in order, for N iterations or once per data-file row."""
from __future__ import annotations

from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_ITERATIONS = 100
MAX_DATA_ROWS = 1000
MAX_RUN_EXECUTIONS = 1000  # iterations x requests


class CollectionRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request_ids: list[UUID] | None = Field(default=None, max_length=200, description="Requests to run, in order. Default: the whole collection (or folder), in sidebar order.")
    folder_id: UUID | None = Field(default=None, description="Run only this folder of the collection (with its folders).")
    environment_id: UUID | None = Field(default=None, description="Environment to run with. Omit to use the active one.")
    use_no_environment: bool = Field(default=False, description="Run without any environment.")
    iterations: int = Field(default=1, ge=1, le=MAX_ITERATIONS)
    delay_ms: int = Field(default=0, ge=0, le=10_000)
    stop_on_failure: bool = False
    data: list[dict[str, Any]] | None = Field(default=None, max_length=MAX_DATA_ROWS, description="Data-file rows (CSV/JSON). One iteration per row.")

    @field_validator("data")
    @classmethod
    def _flat_rows(cls, rows: list[dict[str, Any]] | None) -> list[dict[str, Any]] | None:
        if rows is None:
            return None
        for row in rows:
            if not isinstance(row, dict) or len(row) > 200:
                raise ValueError("Each data row must be an object with at most 200 fields.")
        return rows


class RunTestResult(BaseModel):
    name: str
    passed: bool
    skipped: bool = False
    error: str | None = None


class RunResultItem(BaseModel):
    iteration: int
    request_id: UUID
    name: str
    method: str
    url: str
    status_code: int | None = None
    duration_ms: float = 0
    response_size: int | None = None
    error: str | None = None
    script_error: str | None = None
    tests: list[RunTestResult] = Field(default_factory=list)
    passed: int = 0
    failed: int = 0


class RunSummary(BaseModel):
    collection_id: UUID
    collection_name: str
    environment: str | None = None
    iterations: int
    total_requests: int = 0
    failed_requests: int = 0  # errors or status >= 400
    tests_passed: int = 0
    tests_failed: int = 0
    duration_ms: float = 0
    stopped_early: str | None = None
    run_id: str | None = None  # the saved run
    results: list[RunResultItem] = Field(default_factory=list)
