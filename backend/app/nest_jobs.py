import logging
import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger("nestor.nest_jobs")

_JOB_TTL_SECONDS = 15 * 60  # Prune finished jobs after 15 minutes
_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="nestor-nest")
_LOCK = threading.Lock()
_JOBS: Dict[str, "NestJob"] = {}


@dataclass
class NestJob:
    job_id: str
    user_id: str
    engine: str
    time_limit_sec: int
    status: str = "queued"
    created_at: float = field(default_factory=time.monotonic)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    result: Optional[Dict[str, Any]] = None
    error: Optional[str] = None


def _prune_old_jobs_locked(now: float) -> None:
    expired = [
        jid
        for jid, job in _JOBS.items()
        if job.finished_at is not None and (now - job.finished_at) > _JOB_TTL_SECONDS
    ]
    for jid in expired:
        _JOBS.pop(jid, None)


def _format_job_status(job: NestJob, now: float) -> Dict[str, Any]:
    if job.started_at is None:
        elapsed = 0.0
    elif job.finished_at is not None:
        elapsed = max(0.0, job.finished_at - job.started_at)
    else:
        elapsed = max(0.0, now - job.started_at)

    if job.status == "queued":
        pct = 0
    elif job.status == "running":
        ratio = elapsed / max(1.0, float(job.time_limit_sec))
        pct = min(95, max(5, int(round(ratio * 100))))
    elif job.status == "completed":
        pct = 100
    else:
        ratio = elapsed / max(1.0, float(job.time_limit_sec))
        pct = min(100, max(0, int(round(ratio * 100))))

    return {
        "jobId": job.job_id,
        "status": job.status,
        "progressPct": pct,
        "elapsedSec": round(elapsed, 2),
        "result": job.result,
        "error": job.error,
    }


def create_job(
    user_id: str,
    engine: str,
    time_limit_sec: int,
    fn: Callable[..., Dict[str, Any]],
    fn_kwargs: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    now = time.monotonic()
    job_id = secrets.token_urlsafe(16)
    job = NestJob(
        job_id=job_id,
        user_id=str(user_id),
        engine=engine,
        time_limit_sec=int(time_limit_sec),
        status="queued",
        created_at=now,
    )
    with _LOCK:
        _prune_old_jobs_locked(now)
        _JOBS[job_id] = job

    call_kwargs = dict(fn_kwargs or {})

    def _runner() -> None:
        with _LOCK:
            if job.cancel_event.is_set():
                job.status = "cancelled"
                job.finished_at = time.monotonic()
                return
            job.status = "running"
            job.started_at = time.monotonic()

        try:
            res = fn(cancel_event=job.cancel_event, **call_kwargs)
            with _LOCK:
                job.finished_at = time.monotonic()
                if job.cancel_event.is_set():
                    job.status = "cancelled"
                    if isinstance(res, dict) and res.get("placed"):
                        job.result = res
                else:
                    job.result = res
                    job.status = "completed"
        except Exception:
            logger.exception("Background nesting job %s failed", job_id)
            with _LOCK:
                job.finished_at = time.monotonic()
                if job.cancel_event.is_set():
                    job.status = "cancelled"
                else:
                    job.status = "failed"
                    job.error = "Nesting engine encountered an internal error."

    _EXECUTOR.submit(_runner)
    return {
        "jobId": job.job_id,
        "status": job.status,
        "engine": job.engine,
        "timeLimitSec": job.time_limit_sec,
    }


def get_job(job_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    now = time.monotonic()
    with _LOCK:
        _prune_old_jobs_locked(now)
        job = _JOBS.get(job_id)
        if job is None or job.user_id != str(user_id):
            return None
        return _format_job_status(job, now)


def cancel_job(job_id: str, user_id: str) -> Optional[Dict[str, Any]]:
    now = time.monotonic()
    with _LOCK:
        _prune_old_jobs_locked(now)
        job = _JOBS.get(job_id)
        if job is None or job.user_id != str(user_id):
            return None
        job.cancel_event.set()
        if job.status in ("queued", "running"):
            job.status = "cancelled"
            if job.finished_at is None:
                job.finished_at = now
        return _format_job_status(job, now)
