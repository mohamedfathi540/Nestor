from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


class NestRequest(BaseModel):
    mode: Literal["product", "fabric"] = "fabric"
    groupKey: str = Field(..., min_length=1, max_length=200)
    rollWidthCm: float = Field(default=150.0, ge=10.0, le=500.0)
    selvageCm: float = Field(default=2.0, ge=0.0, le=50.0)
    spacingCm: float = Field(default=0.4, ge=0.0, le=20.0)
    truePoly: bool = True
    allow180Global: bool = True
    allow90Global: bool = False
    allowMirrorGlobal: bool = False
    rectSnap: bool = True
    engine: Literal["auto", "sparrow", "python"] = "auto"
    timeLimitSec: int = Field(default=15, ge=2, le=120)
    parallelRuns: int = Field(default=1, ge=1, le=4)
    patterns: Optional[List[Dict[str, Any]]] = None
    orderItems: Optional[List[Dict[str, Any]]] = None


class NestJobCreatedResponse(BaseModel):
    jobId: str
    status: str
    engine: str
    timeLimitSec: int


class NestJobStatusResponse(BaseModel):
    jobId: str
    status: Literal["queued", "running", "completed", "cancelled", "failed"]
    progressPct: int
    elapsedSec: float
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


class SavedNestCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    savedDate: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    notes: str = Field(default="", max_length=4000)
    result: Dict[str, Any]


class SavedNestUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    savedDate: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    notes: Optional[str] = Field(default=None, max_length=4000)
    result: Optional[Dict[str, Any]] = None
