def job_lane(kind: str | None) -> str:
    if kind == "video":
        return "video"
    if kind == "ingest":
        return "ingest"
    return "fast"


def build_worker_metrics_snapshot(
    *,
    lane_active: dict[str, int],
    lane_limits: dict[str, int],
    gpu_slots: int,
    jobs_completed: int,
    jobs_failed: int,
    flag_version: int,
    circuit_open: bool = False,
) -> dict:
    return {
        "lanes": {
            lane: {
                "active": int(lane_active.get(lane, 0)),
                "limit": int(lane_limits.get(lane, 1)),
            }
            for lane in ("fast", "ingest", "video")
        },
        "gpu_slots": int(gpu_slots),
        "jobs_completed": int(jobs_completed),
        "jobs_failed": int(jobs_failed),
        "flag_version": int(flag_version),
        "circuit_open": bool(circuit_open),
    }
